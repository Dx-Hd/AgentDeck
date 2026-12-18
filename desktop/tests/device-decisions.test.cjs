'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {DeviceHub}=require('../core/device-hub.cjs');
const {sign}=require('../core/device-actions.cjs');

const text='@开发工程师 请只读核对，禁止二次委派。保密请求-5731';
const reply={id:'answer',required:true,kind:'reply',text:'保密条件-5731',replyContains:'达标答复'};
const permissions={resume:true,rework:true,cancel:true,decision:true};

async function workspace(context,{iphoneSharing=false}={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-mobile-'));
  const project=path.join(root,'private-project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'secret.js'),'初始正文');
  const store=new Store(path.join(root,'temporary.sqlite'));
  const setup={project,store,time:Date.now(),calls:[],online:true,verified:true};
  const engine=setup.engine=new Engine(store,{runStep:async call=>{
    setup.calls.push(call);
    call.beforePrompt?.(call.role);
    if(setup.respond) return setup.respond(call);
    if(call.schema?.properties?.approved) return {text:JSON.stringify({approved:true,detail:'模拟复核'})};
    return {text:'达标答复'};
  }},()=>{},new ProposalWorkspaces(root));
  engine.tools=[{id:'codex',available:true,access:['read','write'],path:'model-stub'}];
  const hub=setup.hub=new DeviceHub(engine,{iphoneSharing,now:()=>setup.time,createBridge:options=>{
    setup.options=options;
    const devices=new Map();
    return {
      open:async()=>({url:'http://127.0.0.1:9999/',expiresAt:setup.time+900000,network:options.network}),
      online:()=>setup.online,verifyNetwork:async()=>setup.verified,
      devices:()=>[...devices.values()],valid:id=>devices.get(id)?.expiresAt>setup.time,
      revoke:id=>devices.delete(id),close:async()=>devices.clear(),
      join(id,life) {
        const device={id,expiresAt:setup.time+life};
        devices.set(id,device);
        return {read:()=>options.onState(device),act:body=>options.onAction(device,body)};
      },
    };
  }});
  context.after(async()=>{
    await hub.close();
    await engine.stop();
    store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  await engine.setProject(project);
  setup.enable=(grants=permissions,network)=>hub.control({operation:'enable',project,permissions:grants,network});
  setup.status=()=>hub.status({project});
  setup.join=(id='mobile',life=900000)=>hub.session.bridge.join(id,life);
  setup.settle=async ids=>{
    const {thread,run}=engine.resolve(ids);
    const deadline=Date.now()+10000;
    while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
      if(Date.now()>deadline) assert.fail('模拟任务未结束');
      await delay(5);
    }
    return {thread,run};
  };
  setup.send=async acceptance=>setup.settle(await engine.send({text,acceptance}));
  setup.paused=async(overrides={})=>{
    const workflow={id:'audit',name:'模拟核对',project,text,steps:[
      {id:'check',roleId:'developer',kind:'work',access:'read',goal:'执行只读核对',dependsOn:[]}]};
    const goal={allowedPaths:[],deadline:Date.now()+120000,maxActions:3,maxRounds:1,maxReworks:0,
      acceptance:{version:1,items:[reply]},...overrides};
    const ids=await engine.dispatchWorkflow({project,workflow,goal});
    const {run}=engine.resolve(ids);
    await engine.changeGoal({...ids,version:run.goal.version,action:'pause'});
    return {ids,run};
  };
  return setup;
}

function actionFor(task,action,fields={}) {
  const entry=task.actions.find(candidate=>candidate.action===action);
  assert.ok(entry,'缺少操作 '+action+' · '+JSON.stringify(task));
  return {action,id:entry.id,version:task.version,ref:task.ref,...fields};
}

test('移交锁仅允许停用状态查询，移除的项目仍拒绝，网络参数只能指定对端',async context=>{
  const setup=await workspace(context);
  await assert.rejects(setup.enable(permissions,{peerId:'peer',address:'0.0.0.0'}),/对端/);
  const network={peerId:'peer'};
  const enabled=await setup.enable(permissions,network);
  assert.deepEqual(enabled.network,network);
  network.peerId='changed';
  assert.deepEqual(setup.options.network,{peerId:'peer'});
  const device=setup.join();
  const locked=()=>{throw new Error('移交锁定');};
  setup.store.relayLock.assert=locked;
  assert.equal(setup.status().enabled,false);
  await assert.rejects(device.read(),/失效/);
  await assert.rejects(setup.enable(),/移交锁定/);
  setup.store.isProjectRemoved=()=>true;
  assert.throws(()=>setup.status(),/登记/);
});

test('只读摘要仅含进度、白名单风险和去重计数，默认拒绝即使可构造有效签名的新动作',async context=>{
  const setup=await workspace(context);
  const {thread,run}=await setup.send();
  const step=run.steps[0];
  step.files=[path.join(setup.project,'secret.js')];
  step.diff='--- a/secret.js\n+++ b/secret.js\n@@ -1 +1,2 @@\n-初始正文\n+第一行秘密\n+第二行秘密';
  run.steps.push({...step,id:'private-step',diff:'',files:['SECRET.js'],state:'failed',
    failure:{recoverableKind:'quota'},error:'内部错误-5731'});
  run.state='failed';
  setup.engine.save(thread);
  const enabled=await setup.enable({});
  assert.deepEqual(enabled.permissions,{pause:false,reply:false,approve:false,route:false});
  const device=setup.join();
  const data=await device.read(),[task]=data.tasks;
  assert.deepEqual(task.progress,{completed:1,total:2});
  assert.deepEqual(task.changes,{files:1,added:2,removed:1});
  assert.deepEqual(task.risks,['待决策','额度不足','执行失败']);
  assert.deepEqual(task.actions,[]);
  assert.doesNotMatch(JSON.stringify(data),/secret|private|5731|初始正文|行秘密|达标答复|开发工程师|ad-mobile/i);
  for(const action of Object.keys(permissions)) {
    const {ref,version}=task;
    const id=sign(setup.hub.session,['action',data.deviceId,ref,version,action,undefined]);
    await assert.rejects(device.act({id,ref,version,action,...(action==='decision'?{text:'答复'}:{})}),/授权/);
  }
  assert.equal(setup.calls.length,1);
  assert.equal(setup.status().activity.length,0);
});

test('待决策回复只发给本机，过期、跨设备、超长和篡改重放均拒绝，处理意见仅写一次',async context=>{
  const setup=await workspace(context);
  setup.respond=()=>{throw new Error('本机故障-5731');};
  const {run}=await setup.send();
  await setup.enable({decision:true});
  const expired=setup.join('short',50),device=setup.join();
  const note={text:'建议暂缓处理-5731'};
  const expiredAction=actionFor((await expired.read()).tasks[0],'decision',note);
  await assert.rejects(device.act(expiredAction),/授权/);
  setup.time+=51;
  await assert.rejects(expired.act(expiredAction),/失效/);
  const body=actionFor((await device.read()).tasks[0],'decision',note);
  for(const value of [' ','文'.repeat(501),'禁止\u202e覆盖']) await assert.rejects(device.act({...body,text:value}),/授权/);
  await assert.rejects(device.act({...body,action:'reply'}),/授权/);
  const results=await Promise.all([device.act(body),device.act(body)]);
  assert.deepEqual(results.map(row=>row.duplicate),[false,true]);
  await assert.rejects(device.act({...body,text:'不同意见'}),/授权/);
  const state=await device.read();
  assert.deepEqual(state.tasks[0].actions,[]);
  assert.doesNotMatch(JSON.stringify(state),/5731/);
  assert.equal(run.deviceReplies.length,1);
  assert.equal(run.deviceReplies[0].text,note.text);
  assert.equal(run.deviceReplies[0].kind,'decision');
  assert.equal(run.supplements,undefined);
  assert.equal(setup.calls.length,1);
  assert.equal(setup.status().activity[0].action,'decision');
});

test('仅允许原职位只读补答失败回复，审计绑定条目，防止重放、重复消耗和文件写回',async context=>{
  const setup=await workspace(context);
  setup.respond=()=>({text:'缺项'});
  const file={id:'file',required:true,kind:'file',text:'文件条件',path:'secret.js',contains:'尚未写入'};
  const {run,thread}=await setup.send({version:1,items:[file,reply]});
  assert.equal(run.state,'failed');
  await setup.enable({rework:true});
  const device=setup.join();
  const [task]=(await device.read()).tasks;
  assert.deepEqual(task.actions.map(entry=>[entry.action,entry.item]),[['rework',2]]);
  const body=actionFor(task,'rework');
  await assert.rejects(device.act({...body,text:'任意命令'}),/授权/);
  await assert.rejects(device.act({...body,item:1}),/授权/);
  const results=await Promise.all([device.act(body),device.act(body)]);
  assert.equal(results.filter(row=>!row.duplicate).length,1);
  await setup.settle({threadId:thread.id,runId:run.id});
  assert.equal(run.steps.at(-1).deliveryRemediation.itemId,reply.id);
  assert.equal(run.steps.at(-1).noDelegation,true);
  assert.deepEqual(setup.calls.map(call=>[call.role.id,call.role.access]),[['developer','read'],['developer','read']]);
  assert.equal(setup.status().activity[0].itemId,reply.id);
  assert.deepEqual((await device.read()).tasks[0].actions,[]);
  assert.equal((await device.act(body)).duplicate,true);
  assert.equal(await fs.readFile(path.join(setup.project,'secret.js'),'utf8'),'初始正文');
});

test('工作区漂移及原职位停用会阻断返工',async context=>{
  const setup=await workspace(context);
  setup.respond=()=>({text:'缺项'});
  await setup.send({version:1,items:[reply]});
  await setup.enable({rework:true});
  const device=setup.join(),body=actionFor((await device.read()).tasks[0],'rework');
  setup.engine.setRoleEnabled('developer',false);
  await assert.rejects(device.act(body),/授权/);
  setup.engine.setRoleEnabled('developer',true);
  await fs.writeFile(path.join(setup.project,'secret.js'),'版本漂移');
  await assert.rejects(device.act(body),/变化/);
  assert.equal(setup.calls.length,1);
  assert.equal(setup.status().activity[0].state,'rejected');
});

test('持续目标继续沿用原预算和隔离草稿；取消版本失效；不接受外部预算、采纳或模型参数',async context=>{
  const setup=await workspace(context);
  const {run,ids}=await setup.paused();
  await setup.enable();
  const device=setup.join(),[task]=(await device.read()).tasks;
  const body=actionFor(task,'resume'),cancel=actionFor(task,'cancel');
  for(const changes of [{action:'adopt'},{modelOverride:{}},{remaining:40},{text:'额外要求'}])
    await assert.rejects(device.act({...body,...changes}),/授权/);
  const results=await Promise.all([device.act(body),device.act(body)]);
  assert.deepEqual(results.map(row=>row.duplicate),[false,true]);
  await assert.rejects(device.act(cancel),/授权/);
  await setup.settle(ids);
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.goal.remaining,1);
  assert.deepEqual(run.goal.interventions.map(item=>item.action),['pause','resume']);
  assert.equal(setup.calls.length,2);
  for(const call of setup.calls) {
    assert.equal(call.role.access,'read');
    assert.notEqual(call.project,setup.project);
  }
  assert.deepEqual((await device.read()).tasks[0].actions,[]);
  assert.equal(run.goal.adoptedAt,undefined);
});

test('长期目标到达运行时长上限，手机按实际截止时间拒绝旧续做请求',async context=>{
  const setup=await workspace(context);
  setup.engine.goalTrial=true;
  const {run}=await setup.paused({version:2,durationMinutes:1,parallelism:1,deadline:Date.now()+600000});
  await setup.enable();
  const device=setup.join();
  const pending=actionFor((await device.read()).tasks[0],'resume');
  setup.time=run.createdAt+60000;
  assert.ok(setup.time<run.goal.config.deadline);
  assert.equal(require('../core/device-mobile.cjs').taskDetails(run).report.deadline,setup.time);
  const [task]=(await device.read()).tasks;
  assert.ok(task.risks.includes('已过截止时间'));
  assert.ok(!task.actions.some(item=>item.action==='resume'));
  await assert.rejects(device.act(pending),/授权/);
  assert.equal(run.goal.state,'paused');
  assert.equal(setup.calls.length,0);
});

for(const cap of ['运行时长','指定截止']) test('手机与工作台共同保留截止状态 · 时钟回拨 · '+cap,async context=>{
  const setup=await workspace(context,{iphoneSharing:true});
  const {engine,store,project}=setup;
  engine.goalTrial=true;
  const deadline=Date.now()+90000;
  const {ids,run}=await setup.paused({version:2,durationMinutes:cap==='运行时长'?1:10,parallelism:1,deadline});
  const end=cap==='运行时长'?run.createdAt+60000:deadline;
  const original=()=>store.db.prepare('SELECT body FROM threads WHERE id=?').get(ids.threadId).body;
  const body=original();
  const desktop=()=>engine.goalOverview({project}).find(row=>row.runId===ids.runId);
  setup.time=run.createdAt+10000;
  context.mock.timers.enable({apis:['Date'],now:setup.time});
  const clock=at=>{setup.time=at;context.mock.timers.setTime(at);};
  const enabled=await setup.enable({details:true,resume:true,cancel:true,rework:true,approve:true,pause:true},
    {peerId:'ios-fixture'});
  assert.equal(enabled.iphoneOnly,true);
  const device=setup.join();
  const mobile=async()=> (await device.read()).tasks[0];
  const live=await mobile(),pending=actionFor(live,'resume');
  assert.equal(live.details.report.deadline,end);
  assert.ok(!live.risks.includes('已过截止时间'));
  assert.equal(desktop().canResumeNow,true);
  for(const at of [end,end-15000]) {
    clock(at);
    const task=await mobile(),report=desktop();
    assert.equal(report.phase,'已截止');
    assert.ok(!report.canResume && !report.canResumeNow && !report.canConfirm && !report.canAdopt);
    assert.equal(task.details.report.deadline,end);
    assert.deepEqual(task.actions.map(item=>item.action),['cancel']);
    await assert.rejects(device.act(pending),/授权/);
    await assert.rejects(engine.changeGoal({...ids,version:run.goal.version,action:'resume'}),/截止/);
    assert.equal(setup.calls.length,0);
    assert.equal(original(),body);
    assert.ok(task.risks.includes('已过截止时间'),at===end?'到期时应立即提示':'回拨后手机仍应显示已截止');
  }
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM device_action_v1').get().n,0);
  // A newly loaded object cannot rely on the first connection's in-memory clock.
  const reopened=new Store(path.join(path.dirname(project),'temporary.sqlite'));
  try {
    const thread=reopened.threads.get(ids.threadId);
    const restored=thread.runs.find(item=>item.id===ids.runId);
    const {risks}=require('../core/device-decisions.cjs').deviceSummary(thread,restored,live.checked,Date.now());
    assert.ok(restored!==run && risks.includes('已过截止时间'));
    assert.equal(original(),body);
  } finally {reopened.close();}
});

test('动作额度、金额上限及截止时间分别阻止继续，已暂停目标仍可取消一次',async context=>{
  const setup=await workspace(context);
  setup.engine.adapters.goalChargeBound=()=>1;
  const {run}=await setup.paused({maxCost:1});
  await setup.enable();
  const device=setup.join(),body=actionFor((await device.read()).tasks[0],'resume');
  for(const [field,limit] of [['remaining',0],['spent',1]]) {
    const original=run.goal[field];
    run.goal[field]=limit;
    const [task]=(await device.read()).tasks;
    assert.ok(task.risks.includes('预算耗尽'));
    assert.ok(!task.actions.some(item=>item.action==='resume'));
    await assert.rejects(device.act(body),/授权/);
    run.goal[field]=original;
  }
  setup.time=run.goal.config.deadline;
  await assert.rejects(device.act(body),/授权/);
  const [task]=(await device.read()).tasks;
  assert.ok(task.risks.includes('已过截止时间'));
  const cancel=actionFor(task,'cancel');
  await device.act(cancel);
  assert.equal((await device.act(cancel)).duplicate,true);
  assert.equal(run.goal.state,'cancelled');
  assert.equal(setup.calls.length,0);
});

test('取消普通排队任务使用引擎队列，网络离线后旧设备失效',async context=>{
  const setup=await workspace(context);
  await setup.enable({cancel:true},{peerId:'peer'});
  const device=setup.join();
  const ids=await setup.engine.send({text});
  const body=actionFor((await device.read()).tasks[0],'cancel');
  await device.act(body);
  assert.equal(setup.engine.resolve(ids).run.state,'cancelled');
  assert.equal(setup.engine.pending.length,0);
  setup.online=false;
  await assert.rejects(device.act(body),/失效/);
  assert.equal(setup.status().enabled,false);
  assert.equal(setup.calls.length,0);
});

test('原轮单步只读继续禁止追加权限、跨版本和补发已有答复，恢复后只调用一次原职位',async context=>{
  const setup=await workspace(context);
  const {thread,run}=await setup.send();
  const [step]=run.steps;
  Object.assign(run,{state:'interrupted',finishedAt:undefined});
  Object.assign(step,{state:'interrupted',finishedAt:undefined});
  setup.engine.save(thread);
  await setup.enable({resume:true});
  const device=setup.join();
  const latest=async()=>(await device.read()).tasks[0];
  assert.deepEqual((await latest()).actions,[]);
  Object.assign(step,{output:'',rawOutput:''});
  const stale=actionFor(await latest(),'resume');
  for(const extra of [{access:'write'},{attempt:2},{failure:{recoverableKind:'quota'}}]) {
    const before=structuredClone(step);
    Object.assign(step,extra);
    await assert.rejects(device.act(stale),/授权/);
    run.steps[0]=Object.assign(step,before,{failure:before.failure});
  }
  run.supplements=[{mode:'next',id:'queued',text:'后续可能写入的要求'}];
  await assert.rejects(device.act(stale),/授权/);
  run.supplements=[];
  await assert.rejects(device.act(stale),/授权/);
  const body=actionFor(await latest(),'resume');
  await device.act(body);
  await setup.settle({threadId:thread.id,runId:run.id});
  assert.equal((await device.act(body)).duplicate,true);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps.length,1);
  assert.equal(step.attempt,2);
  assert.deepEqual(setup.calls.map(call=>call.role.access),['read','read']);
});

test('网络对端身份失效时本机接受只读申请也不得派发',async context=>{
  const setup=await workspace(context);
  const {sessionId}=await setup.enable({route:true},{peerId:'peer'});
  const device=setup.join();
  const {target}=await device.read();
  assert.ok(target.actionId);
  await device.act({id:target.actionId,ref:target.id,version:target.version,action:'route',text:'只读核对'});
  setup.verified=false;
  await assert.rejects(setup.hub.control({project:setup.project,operation:'accept',sessionId,id:target.actionId,
    version:target.version}),/失效/);
  assert.equal(setup.calls.length,0);
  assert.equal(setup.store.threads.size,0);
});

test('普通留言与待决策回复共享原轮 16 条限额，不能换设备续写或当作审批',async context=>{
  const setup=await workspace(context);
  setup.respond=()=>{throw new Error('等待本机处理');};
  const {run}=await setup.send();
  await setup.enable({reply:true,decision:true});
  const first=setup.join(),second=setup.join('another');
  for(let count=0;count<15;count++) {
    const [task]=(await first.read()).tasks;
    await first.act(actionFor(task,'reply',{text:'本机留言 '+count}));
  }
  const [prior]=(await second.read()).tasks;
  const body=actionFor(prior,'decision',{text:'处理意见'});
  await assert.rejects(second.act({...body,action:'approve'}),/授权/);
  await first.act(actionFor((await first.read()).tasks[0],'reply',{text:'最后一条'}));
  await assert.rejects(second.act(body),/授权/);
  assert.deepEqual((await second.read()).tasks[0].actions,[]);
  assert.equal(run.deviceReplies.length,16);
  assert.equal(setup.calls.length,1);
});

test('持续目标仍需本机人工证据，不能借继续、留言、返工或普通审批跨过补证',async context=>{
  const setup=await workspace(context);
  const acceptance={version:1,items:[{id:'human',text:'仅本机核验',kind:'manual',required:true}]};
  const {ids,run}=await setup.paused({acceptance});
  await setup.enable({...permissions,approve:true,reply:true});
  const device=setup.join();
  const resume=actionFor((await device.read()).tasks[0],'resume');
  await device.act(resume);
  await setup.settle(ids);
  assert.equal(run.goal.stage,'proof',run.error);
  const [task]=(await device.read()).tasks;
  assert.ok(task.risks.includes('待补证'));
  assert.deepEqual(task.actions.map(item=>item.action),['reply','cancel']);
  await device.act(actionFor(task,'reply',{text:'通过并继续'}));
  assert.equal(run.goal.state,'paused');
  assert.equal(run.deliveryChecks.at(-1).state,'unverified');
  assert.equal(setup.calls.length,1);
});
