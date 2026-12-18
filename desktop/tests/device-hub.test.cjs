'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {backup}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {DeviceHub}=require('../core/device-hub.cjs');

const manual={version:1,items:[{id:'private',kind:'manual',required:true,text:'内部人工核对项，不对外提供'}]};
const original='项目交付信息与绝对路径不可发送';
const replyText='设备留言，不允许转为模型的输入要求。';
const managerTool={id:'codex',available:true,access:['read','write'],path:'target-only-cli'};

function testBridge(options) {
  const members=new Map();
  const bridge={...options,
    async open() {
      return {url:'http://127.0.0.1:8000/',expiresAt:options.now()+900000,...this.issue()};
    },
    issue() {return {code:'本机专用配对码',codeExpiresAt:options.now()+120000};},
    join(id='aa1234567890') {
      const device={id,expiresAt:options.now()+900000};
      members.set(id,device);
      return {id,read:()=>options.onState(device),act:body=>options.onAction(device,body)};
    },
    devices:()=>[...members.values()],
    valid:id=>members.has(id) && members.get(id).expiresAt>options.now(),
    revoke:id=>members.delete(id),
    async close() {members.clear();},
  };
  return bridge;
}

async function until(predicate) {
  const end=Date.now()+12000;
  while(!predicate()) {
    if(Date.now()>end) throw new Error('等待模拟工作台超时');
    await delay(5);
  }
}

async function workspace(context) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-devices-'));
  const db=path.join(root,'profile.sqlite');
  const project=path.join(root,'first','shop'),other=path.join(root,'second','shop');
  for(const folder of [project,other]) {
    await fs.mkdir(folder,{recursive:true});
    await fs.writeFile(path.join(folder,'search.js'),original);
  }
  const fixture={root,project,other,calls:[],time:Date.now()};
  const open=async()=>{
    const store=fixture.store=new Store(db);
    const engine=fixture.engine=new Engine(store,{runStep:async call=>{
      fixture.calls.push(call);
      call.beforePrompt?.(call.role);
      if(fixture.respond) return fixture.respond(call);
      return {text:'完成只读分析 '+original+' '+project,confirmedModel:'target-confirmed'};
    }},()=>{},new ProposalWorkspaces(root));
    engine.tools=[{...managerTool}];
    await engine.setProject(other);
    await engine.setProject(project);
    const hub=fixture.hub=new DeviceHub(engine,{now:()=>fixture.time,
      createBridge:options=>fixture.bridge=testBridge(options)});
    fixture.status=(pathName=project)=>hub.status({project:pathName});
    fixture.enable=async(permissions={},folder=project)=>{
      const result=await hub.control({project:folder,operation:'enable',permissions});
      fixture.sessionId=result.sessionId;
      return result;
    };
    fixture.control=(operation,fields={})=>hub.control({project,operation,sessionId:fixture.sessionId,...fields});
  };
  const close=async()=>{await fixture.hub.close();await fixture.engine.stop();fixture.store.close();};
  fixture.restart=async()=>{await close();await open();};
  fixture.settle=async ids=>{
    const {thread,run}=fixture.engine.resolve(ids);
    await until(()=>!fixture.engine.active.has(run.id) && !['running','queued'].includes(run.state));
    return {thread,run};
  };
  fixture.send=async(extra={})=>fixture.settle(await fixture.engine.send({
    text:'@开发工程师 请只读核对项目，禁止二次委派。'+original,...extra}));
  context.after(async()=>{await close();await fs.rm(root,{recursive:true,force:true,maxRetries:4});});
  await open();
  return fixture;
}

function operation(task,action,text) {
  const {ref,version,actions}=task;
  const entry=actions.find(item=>item.action===action);
  assert.ok(entry,'应提供操作 '+action);
  return {id:entry.id,ref,version,action,...(text===undefined?{}:{text})};
}

function route(state,text='只读核对库存。@开发工程师 不得产生新派发。') {
  const {id:ref,version,actionId:id}=state.target;
  assert.ok(id);
  return {id,ref,version,action:'route',text};
}

test('closed by default, only the registered project and the latest round are visible with no prompt, identity or raw evidence',async context=>{
  const fixture=await workspace(context);
  assert.equal(fixture.status().enabled,false);
  assert.equal(fixture.bridge,undefined);
  await assert.rejects(fixture.enable({},fixture.root),/登记/);
  await assert.rejects(fixture.enable({adopt:true}),/权限/);
  await fixture.engine.setProject(fixture.other);
  const excluded=await fixture.send();
  await fixture.engine.setProject(fixture.project);
  const first=await fixture.send();
  const {thread,run}=await fixture.send({threadId:first.thread.id,acceptance:manual});
  const session=await fixture.enable();
  const device=fixture.bridge.join();
  const state=await device.read();
  assert.equal(state.tasks.length,1);
  assert.equal(state.tasks[0].round,2);
  assert.deepEqual(state.tasks[0].checked,{passed:0,failed:0,unverified:1});
  assert.deepEqual(state.tasks[0].actions,[]);
  assert.equal(state.target,undefined);
  for(const text of [original,fixture.root,session.code,session.sessionId,excluded.thread.id,thread.id,run.id,
    '内部人工核对项','target-confirmed','target-only-cli','workspaceVersion','secret','工作台专用']) {
    assert.ok(!JSON.stringify(state).includes(text));
  }
  assert.equal(fixture.status().code,undefined);
  const blocked=fixture.status(fixture.other);
  assert.equal(blocked.occupied,true);
  assert.equal(blocked.url,undefined);
  assert.deepEqual(blocked.tasks,[]);
  await assert.rejects(fixture.control('stop',{project:fixture.other}),/授权/);
  await assert.rejects(fixture.enable({reply:true}),/已有设备会话/);
  await fixture.control('stop');
  await assert.rejects(device.read(),/授权/);
  assert.equal(fixture.status().enabled,false);
});

test('each reply binds the device, task and revision, collapses double clicks and never becomes a queued instruction',async context=>{
  const fixture=await workspace(context);
  const {thread,run}=await fixture.send();
  const source=fixture.store.projectExperience.info({project:fixture.project,threadId:thread.id,runId:run.id}).source;
  fixture.store.projectExperience.confirm(fixture.project,{threadId:thread.id,runId:run.id,roleId:'developer',
    sourceRevision:source.revision,topic:'独立检查',body:'逐项核实结论',confirmed:true});
  await fixture.enable({reply:true});
  const device=fixture.bridge.join(),peer=fixture.bridge.join('bb1234567890');
  const [view]=(await device.read()).tasks;
  const body=operation(view,'reply',replyText);
  const stale=operation((await peer.read()).tasks[0],'reply',replyText);
  await assert.rejects(peer.act(body),/版本/);
  for(const action of ['push','adopt','migrate','publish','approve','pause','resume','transfer','cancel']) {
    await assert.rejects(device.act({...body,action}),/版本/);
  }
  for(const extra of [{threadId:thread.id},{runId:run.id},{path:fixture.project},{project:fixture.other},
    {text:' '.repeat(10)},{text:'x'.repeat(501)},{ref:'0'.repeat(16)},{version:'f'.repeat(64)}]) {
    await assert.rejects(device.act({...body,...extra}),/版本/);
  }
  const outcomes=await Promise.all([device.act(body),device.act(body)]);
  assert.deepEqual(outcomes.map(item=>item.duplicate),[false,true]);
  await assert.rejects(device.act({...body,text:'改了内容'}),/版本/);
  await assert.rejects(peer.act(stale),/版本/);
  assert.deepEqual(run.deviceReplies,[{deviceId:device.id,at:fixture.time,text:replyText}]);
  assert.equal(run.supplements,undefined);
  assert.equal(fixture.store.projectExperience.info({project:fixture.project}).items[0].sourceAvailable,true);
  assert.equal(fixture.status().activity.length,1);
  assert.equal(fixture.status().activity[0].state,'applied');
  assert.ok(!JSON.stringify(await device.read()).includes(replyText));
  const old=operation((await device.read()).tasks[0],'reply','另一条');
  await fixture.send({threadId:thread.id});
  assert.equal(fixture.calls.length,2);
  assert.ok(!fixture.calls.at(-1).prompt.includes(replyText));
  await assert.rejects(device.act(old),/版本/);
  await fixture.restart();
  assert.equal(fixture.status().enabled,false);
  assert.equal(fixture.status().activity.length,1);
  assert.equal(fixture.store.threads.get(thread.id).runs[0].deviceReplies[0].text,replyText);
  await assert.rejects(device.read(),/授权/);
});

test('approval is offered only for listed unverified manual items at activation, binds the original workspace and never runs a provider',async context=>{
  const fixture=await workspace(context);
  const {run}=await fixture.send({acceptance:manual});
  assert.equal(run.deliveryChecks.at(-1).state,'unverified');
  await fixture.enable({approve:true});
  const device=fixture.bridge.join();
  const [task]=(await device.read()).tasks;
  assert.deepEqual(task.actions.map(entry=>[entry.action,entry.item]),[['approve',1]]);
  assert.deepEqual(fixture.status().tasks[0].manual,[1]);
  const body=operation(task,'approve','已在隔离设备检查页面呈现');
  await assert.rejects(device.act({...body,item:2}),/版本/);
  await assert.rejects(device.act({...body,text:''}),/版本/);
  const twice=await Promise.all([device.act(body),device.act(body)]);
  assert.equal(twice.filter(result=>!result.duplicate).length,1);
  assert.equal(run.deliveryChecks.length,2);
  const proof=run.deliveryChecks.at(-1);
  assert.equal(proof.state,'passed');
  assert.ok(proof.items[0].manualNote.includes(body.text));
  const [decision]=fixture.status().activity;
  assert.equal(decision.runId,run.id);
  assert.equal(decision.itemId,'private');
  assert.ok(!JSON.stringify(decision).includes(body.text));
  assert.equal(fixture.calls.length,1);
  assert.deepEqual((await device.read()).tasks[0].actions,[]);
  const later=await fixture.send({acceptance:manual});
  assert.equal(later.run.deliveryChecks.at(-1).state,'unverified');
  assert.ok((await device.read()).tasks.every(entry=>!entry.actions.length));
});

test('manual approval is not written after file drift or revocation during verification',async context=>{
  const fixture=await workspace(context);
  const first=await fixture.send({acceptance:manual});
  await fixture.enable({approve:true});
  const device=fixture.bridge.join();
  const body=operation((await device.read()).tasks[0],'approve','核对后确认');
  await fs.writeFile(path.join(fixture.project,'search.js'),'新文件版本');
  await assert.rejects(device.act(body),/变化|更新/);
  assert.equal(first.run.deliveryChecks.length,1);
  assert.equal(fixture.status().activity[0].state,'rejected');
  await fixture.control('stop');
  const next=await fixture.send({acceptance:manual});
  await fixture.enable({approve:true});
  const peer=fixture.bridge.join('bb1234567890');
  const action=operation((await peer.read()).tasks[0],'approve','新的核对');
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  const check=fixture.engine.recordDelivery.bind(fixture.engine);
  fixture.engine.recordDelivery=async(...args)=>{started.resolve();await release.promise;return check(...args);};
  const pending=peer.act(action);
  await started.promise;
  await fixture.control('revoke',{deviceId:peer.id});
  release.resolve();
  await assert.rejects(pending,/授权/);
  assert.equal(next.run.deliveryChecks.length,1);
  assert.equal(next.run.deliveryChecks.at(-1).state,'unverified');
  assert.equal(fixture.engine.busyProjects.size,0);
});

test('a newly unverified item in the same round is outside the earlier per-item authorization',async context=>{
  const fixture=await workspace(context);
  const otherItem={...manual.items[0],id:'other-check',text:'人工核对第二项'};
  const {thread,run}=await fixture.send({acceptance:{version:1,items:[...manual.items,otherItem]}});
  await fixture.engine.recheckDelivery({threadId:thread.id,runId:run.id,expectedCheckAt:run.deliveryChecks.at(-1).checkedAt,
    manual:{itemId:otherItem.id,state:'failed',note:'明确未通过'}});
  await fixture.enable({approve:true});
  const device=fixture.bridge.join();
  assert.deepEqual(fixture.status().tasks[0].manual,[1]);
  const current=run.deliveryChecks.at(-1);
  const replaced=structuredClone(current);
  replaced.checkedAt++;
  replaced.items[1]={id:otherItem.id,state:'unverified'};
  run.deliveryChecks.push(replaced);
  fixture.engine.save(thread);
  const next=await device.read();
  assert.deepEqual(next.tasks[0].actions.map(item=>item.item),[1]);
  assert.deepEqual(fixture.status().tasks[0].manual,[1]);
});

test('only an active goal exposes pause, repeated pause cannot cancel, resume or spend more actions',async context=>{
  const fixture=await workspace(context);
  const gate=Promise.withResolvers();
  fixture.respond=()=>gate.promise;
  const project=fixture.project;
  const workflow={id:'shop',name:'核对商城',text:'核对商城页面',project,
    steps:[{id:'first',roleId:'developer',kind:'work',goal:'检查空结果',access:'write',dependsOn:[]}]};
  const goal={allowedPaths:['search.js'],deadline:Date.now()+120000,maxRounds:2,maxActions:8,maxReworks:1,acceptance:manual};
  const ids=await fixture.engine.dispatchWorkflow({project,workflow,goal});
  await until(()=>fixture.calls.length===1 || fixture.engine.resolve(ids).run.state==='interrupted');
  const {run}=fixture.engine.resolve(ids);
  assert.equal(fixture.calls.length,1,run.error);
  await fixture.enable({pause:true,approve:true});
  const device=fixture.bridge.join();
  const [task]=(await device.read()).tasks;
  assert.deepEqual(task.actions.map(item=>item.action),['pause']);
  const pause=operation(task,'pause');
  await assert.rejects(device.act({...pause,text:'请求执行额外命令'}),/版本/);
  const remaining=run.goal.remaining;
  const results=await Promise.all([device.act(pause),device.act(pause)]);
  assert.equal(results.filter(item=>!item.duplicate).length,1);
  gate.resolve({text:'延迟结果'});
  await fixture.settle(ids);
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.remaining,remaining);
  assert.equal(run.goal.interventions.length,1);
  assert.equal(fixture.calls.length,1);
  assert.deepEqual((await device.read()).tasks[0].actions,[]);
  assert.equal(await fs.readFile(path.join(project,'search.js'),'utf8'),original);
});

test('a new task stays pending on the receiving machine and uses only its own manager and provider once after local acceptance',async context=>{
  const sender=await workspace(context),receiver=await workspace(context);
  const source=await sender.send();
  const previous=structuredClone(source.run);
  receiver.store.saveProjectTeam(receiver.project,{roleIds:['manager','developer'],profiles:{},requiredTest:'node:test'});
  const result=await receiver.enable({route:true});
  assert.equal(result.target.available,true);
  assert.match(result.target.baseline,/^[a-f\d]{16}$/);
  const device=receiver.bridge.join(),peer=receiver.bridge.join('bb1234567890');
  const view=await device.read();
  const body=route(view);
  assert.equal(view.target.baseline,result.target.baseline);
  for(const extra of [{threadId:source.thread.id},{runId:source.run.id},{roleId:'developer'},{provider:'sender-only'},
    {credentials:'not-forwardable'},{access:'write'},{project:sender.project},{action:'migrate'},{action:'accept'}]) {
    await assert.rejects(device.act({...body,...extra}),/版本/);
  }
  await assert.rejects(peer.act(body),/版本/);
  const replies=await Promise.all([device.act(body),device.act(body)]);
  assert.deepEqual(replies,[{state:'pending',duplicate:false},{state:'pending',duplicate:true}]);
  assert.equal(receiver.calls.length,0);
  assert.equal(receiver.store.threads.size,0);
  assert.equal((await device.read()).target.actionId,undefined);
  const [pending]=receiver.status().requests;
  assert.equal(pending.text,body.text);
  const controls={id:pending.id,version:pending.version};
  await assert.rejects(receiver.control('accept',{...controls,version:'wrong'}),/版本/);
  await assert.rejects(receiver.control('accept',{...controls,project:receiver.other}),/授权/);
  const applied=await Promise.allSettled([receiver.control('accept',controls),receiver.control('accept',controls)]);
  assert.equal(applied.filter(item=>item.status==='fulfilled').length,1,applied.map(item=>item.reason?.message).join(','));
  assert.equal(receiver.status().requests.length,0);
  const [accepted]=receiver.store.threads.values();
  const {run}=await receiver.settle({threadId:accepted.id,runId:accepted.runs[0].id});
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.requiredTest,undefined);
  assert.equal(run.source.kind,'device');
  assert.equal(run.noDelegation,true);
  assert.equal(run.reviewOnly,true);
  assert.equal(receiver.calls.length,1);
  const [request]=receiver.calls;
  assert.deepEqual([request.project,request.role.id,request.role.provider,request.role.access,request.sessionId],
    [receiver.project,'manager','codex','read',undefined]);
  assert.equal(request.prompt.includes(body.text),true);
  assert.equal(request.prompt.includes(sender.root),false);
  assert.equal((await device.act(body)).duplicate,true);
  assert.equal(receiver.calls.length,1);
  assert.deepEqual(source.run,previous);
  assert.equal(sender.calls.length,1);
  assert.equal(receiver.status().activity.filter(entry=>entry.state==='applied').length,2);
  assert.ok(receiver.status().activity.every(entry=>entry.runId===run.id && entry.threadId===accepted.id));
  await receiver.restart();
  assert.equal(receiver.store.threads.size,1);
  assert.equal(receiver.calls.length,1);
  await assert.rejects(device.act(body),/授权/);
  assert.equal(await fs.readFile(path.join(receiver.project,'search.js'),'utf8'),original);
});

test('rejecting, revoking, timing out or stopping a route before the local decision leaves no receiving run',async context=>{
  const fixture=await workspace(context);
  const start=await fixture.enable({route:true});
  let device=fixture.bridge.join();
  const send=async()=>{
    const body=route(await device.read());
    await device.act(body);
    const [item]=fixture.status().requests;
    return {id:item.id,version:item.version};
  };
  const declined=await send();
  await fixture.control('decline',declined);
  await assert.rejects(fixture.control('accept',declined),/版本/);
  const expired=await send();
  fixture.time+=120001;
  await assert.rejects(fixture.control('accept',expired),/版本/);
  const revoked=await send();
  await fixture.control('revoke',{deviceId:device.id});
  await assert.rejects(fixture.control('accept',revoked),/版本/);
  await assert.rejects(device.read(),/授权/);
  device=fixture.bridge.join('bb1234567890');
  const stopped=await send();
  await fixture.control('stop');
  await fixture.enable({route:true});
  await assert.rejects(fixture.control('accept',{...stopped,sessionId:start.sessionId}),/授权/);
  await assert.rejects(fixture.control('accept',stopped),/版本/);
  fixture.time+=900001;
  assert.equal(fixture.status().enabled,false);
  assert.equal(fixture.store.threads.size,0);
  assert.equal(fixture.calls.length,0);
  assert.equal(fixture.status().activity.filter(item=>item.action==='route' && item.state==='rejected').length,4);
});

test('workspace drift at request, local confirmation and dispatch is rejected before the provider reads anything',async context=>{
  const fixture=await workspace(context);
  const file=path.join(fixture.project,'search.js');
  await fixture.enable({route:true});
  const first=fixture.bridge.join();
  const old=route(await first.read());
  await fs.writeFile(file,'申请前更新');
  await assert.rejects(first.act(old),/基线/);
  assert.equal((await first.read()).target.available,false);
  await fixture.control('stop');
  await fixture.enable({route:true});
  const second=fixture.bridge.join();
  const next=route(await second.read());
  await second.act(next);
  await fs.writeFile(file,'采纳前更新');
  await assert.rejects(fixture.control('accept',{id:next.id,version:next.version}),/基线/);
  assert.equal(fixture.store.threads.size,0);
  await fixture.control('stop');
  await fixture.enable({route:true});
  const third=fixture.bridge.join();
  const last=route(await third.read());
  await third.act(last);
  const pump=fixture.engine.pump.bind(fixture.engine);
  fixture.engine.pump=()=>{};
  await fixture.control('accept',{id:last.id,version:last.version});
  await fs.writeFile(file,'派发前更新');
  fixture.engine.pump=pump;
  pump();
  const [thread]=fixture.store.threads.values();
  const {run}=await fixture.settle({threadId:thread.id,runId:thread.runs[0].id});
  assert.equal(run.state,'failed');
  assert.match(run.steps[0].error,/基线/);
  assert.equal(fixture.calls.length,0);
  assert.equal(await fs.readFile(file,'utf8'),'派发前更新');
});

test('a missing local read provider is not replaced by a different tool or a sender credential',async context=>{
  const fixture=await workspace(context);
  fixture.engine.tools[0].access=['write'];
  const status=await fixture.enable({route:true});
  assert.equal(status.target.available,false);
  const device=fixture.bridge.join();
  assert.equal((await device.read()).target.actionId,undefined);
  await fixture.control('stop');
  fixture.engine.tools[0].access=['read'];
  await fixture.enable({route:true});
  const second=fixture.bridge.join();
  const request=route(await second.read());
  await second.act(request);
  fixture.engine.tools[0].path='another-local-tool';
  await assert.rejects(fixture.control('accept',{id:request.id,version:request.version}),/基线/);
  assert.equal(fixture.calls.length,0);
});

test('revocation can interrupt local intake and a disconnected device cannot replay after restart',async context=>{
  const fixture=await workspace(context);
  await fixture.enable({route:true});
  const device=fixture.bridge.join();
  const request=route(await device.read(),'本地待核对的全新申请，不允许持久化到审计日志。');
  await device.act(request);
  const prepare=fixture.engine.prepareThread.bind(fixture.engine);
  const started=Promise.withResolvers(),wait=Promise.withResolvers();
  fixture.engine.prepareThread=async(...args)=>{started.resolve();await wait.promise;return prepare(...args);};
  const decision=fixture.control('accept',{id:request.id,version:request.version});
  await started.promise;
  await fixture.control('revoke',{deviceId:device.id});
  wait.resolve();
  await assert.rejects(decision,/授权/);
  assert.equal(fixture.calls.length,0);
  const other=fixture.bridge.join('ab0005667800');
  const queued=route(await other.read());
  await other.act(queued);
  const rows=fixture.store.db.prepare('SELECT * FROM device_action_v1').all();
  const archive=JSON.stringify(rows);
  for(const value of [request.text,request.id,queued.text,queued.id,fixture.project]) assert.ok(!archive.includes(value));
  const pending=rows.find(row=>row.state==='pending');
  assert.ok(pending);
  const checkpoint=path.join(fixture.root,'abrupt-restart.sqlite');
  await backup(fixture.store.db,checkpoint);
  const restored=new Store(checkpoint);
  const restoredEngine=new Engine(restored,{runStep:async()=>assert.fail('中断的设备申请不应自动派发')});
  const restoredHub=new DeviceHub(restoredEngine);
  try {
    const status=restoredHub.status({project:fixture.project});
    assert.equal(status.enabled,false);
    assert.equal(status.requests.length,0);
    assert.deepEqual(status.activity.filter(item=>item.state==='uncertain').map(item=>item.action),['route']);
    assert.equal(restored.threads.size,0);
  } finally {
    await restoredHub.close();
    await restoredEngine.stop();
    restored.close();
  }
  await fixture.restart();
  assert.equal(fixture.status().requests.length,0);
  assert.equal(fixture.store.threads.size,0);
  await assert.rejects(other.act(queued),/授权/);
  assert.equal(fixture.calls.length,0);
});

test('removing a project or replacing its directory invalidates every issued task and device',async context=>{
  const fixture=await workspace(context);
  await fixture.send();
  await fixture.enable({reply:true});
  const device=fixture.bridge.join();
  const msg=operation((await device.read()).tasks[0],'reply','旧文件夹');
  await fs.rename(fixture.project,path.join(fixture.root,'archived'));
  await fs.mkdir(fixture.project);
  await assert.rejects(device.act(msg),/授权/);
  assert.equal(fixture.status().enabled,false);
  await fixture.enable();
  const other=fixture.bridge.join();
  fixture.engine.removeProject(fixture.project);
  await fixture.hub.removeProject(fixture.project);
  await assert.rejects(other.read(),/授权/);
  await assert.rejects(fixture.enable(),/已从工作台删除/);
  assert.equal(fixture.status(fixture.other).occupied,false);
});

test('device routes accept resolved CLI defaults and reject a changed identity, requested profile or new charge before sending',async t=>{
  for(const mode of ['defaults','identity','paid','model','effort','provider','access']) await t.test(mode,async t=>{
    const f=await workspace(t);
    if(['model','effort'].includes(mode)) f.store.updateRole({id:'manager',model:'explicit',effort:'medium'});
    let signature='registered';
    f.engine.adapters.cliIdentity=()=>({binary:'local.exe',identity:{signature}});
    const sent=[];
    f.engine.adapters.runStep=async({role,beforePrompt,onUpdate})=>{
      const profile={model:'fixture-default',effort:'high'};
      if(mode==='identity') signature='replaced';
      if(mode==='paid') profile.paid=true;
      if(mode==='provider') profile.provider='other';
      if(mode==='access') profile.access='write';
      if(mode==='model') profile.effort=role.effort;
      if(mode==='effort') profile.model=role.model;
      onUpdate({model:profile.model,effort:profile.effort});
      beforePrompt(profile);
      sent.push(profile);
      return {text:'已核对',confirmedModel:profile.model,confirmedEffort:profile.effort};
    };
    await f.enable({route:true});
    const peer=f.bridge.join();
    await peer.act(route(await peer.read()));
    const [pending]=f.status().requests;
    await f.control('accept',{id:pending.id,version:pending.version});
    const [thread]=f.store.threads.values();
    const {run}=await f.settle({threadId:thread.id,runId:thread.runs[0].id});
    assert.equal(run.state,mode==='defaults'?'completed':'failed',run.error);
    assert.equal(sent.length,mode==='defaults'?1:0,mode);
    assert.equal(run.reviewOnly,true);
  });
});

async function routeFixture(t) {
  const f=await workspace(t);
  const reader={id:'reader',efforts:['medium','high'],defaultEffort:'medium'};
  f.catalog={provider:'codex',defaultModel:'reader',defaultEffort:'medium',models:[reader,{id:'backup'}]};
  f.opened=[];
  f.submitted=[];
  f.floors=[];
  f.engine.adapters.listModels=async({project,provider})=>{
    assert.equal(project,f.project);
    assert.equal(provider,f.catalog.provider);
    return structuredClone(f.catalog);
  };
  f.engine.adapters.runStep=async({role,project,onUpdate,beforePrompt})=>{
    f.opened.push(role.model);
    assert.equal(role.id,'manager');
    assert.equal(role.access,'read');
    assert.equal(project,f.project);
    // Built-in providers resolve CLI defaults, then report session restrictions
    // just before sending the actual prompt.
    const actual={sessionId:'local-fixture',model:'reader',effort:'medium',...f.actual};
    onUpdate({model:actual.model,effort:actual.effort});
    beforePrompt(actual);
    f.submitted.push({model:actual.model,access:role.access});
    return {text:'只读核对完成',confirmedModel:actual.model,confirmedEffort:actual.effort};
  };
  f.configure=({group,project,paid=false}={})=>{
    const profile=model=>({provider:'codex',model,effort:''});
    f.store.saveProjectTeam(f.project,{roleIds:['manager'],profiles:{manager:profile('reader')},
      modelGroups:{manager:{enabled:true,maxRetries:2,autoFailover:true,allowCrossProvider:false,allowPaid:paid,
        ...(group!=null?{codexReservePercent:group}:{}),candidates:[profile('backup')]}},
      ...(project!=null?{antigravityQuotaFallback:{...profile('backup'),codexReservePercent:project}}:{})});
  };
  f.quota=remaining=>{
    f.engine.adapters.readCodexRateLimits=async()=>assert.fail('模型额度必须通过本地模拟读取');
    f.engine.readAutomationQuota=async(_signal,reserve)=>{
      f.floors.push(reserve);
      const remainingPercent=typeof remaining==='function'?remaining(f.floors.length):remaining;
      return remainingPercent==null?{status:'unknown'}:
        {status:'ready',aboveReserve:remainingPercent>reserve,windows:[{remainingPercent}]};
    };
  };
  f.accept=async()=>{
    await f.enable({route:true});
    const peer=f.bridge.join();
    await peer.act(route(await peer.read()));
    const [pending]=f.status().requests;
    assert.equal(f.submitted.length,0);
    await f.control('accept',{id:pending.id,version:pending.version});
    const [thread]=f.store.threads.values();
    const {run}=await f.settle({threadId:thread.id,runId:thread.runs[0].id});
    assert.equal(run.source.kind,'device');
    assert.equal(run.reviewOnly,true);
    assert.equal(run.noDelegation,true);
    assert.equal(run.steps.length,1);
    assert.equal(run.steps[0].attempt,1);
    assert.equal(await fs.readFile(path.join(f.project,'search.js'),'utf8'),original);
    return run;
  };
  return f;
}

test('device intake respects session restrictions even after a matching manager catalogue',async t=>{
  for(const mode of ['defaults','read scope','access','other workspace','other allowlist','workspace unavailable',
      'disconnected','unavailable','quota','zero remaining','paid']) await t.test(mode,async t=>{
    const f=await routeFixture(t);
    const limits={
      'read scope':{access:['read'],workspaces:[f.project]},access:{access:['write']},
      'other workspace':{workspace:f.other},'other allowlist':{workspaces:[f.other]},
      'workspace unavailable':{workspaceAvailable:false},disconnected:{connected:false},unavailable:{available:false},
      quota:{quotaExhausted:true},'zero remaining':{remainingPercent:0},paid:{paid:true},
    }[mode];
    if(limits) f.actual={limits};
    const run=await f.accept();
    const allowed=['defaults','read scope'].includes(mode);
    assert.equal(f.opened.length,1);
    assert.deepEqual(f.submitted,allowed?[{model:'reader',access:'read'}]:[]);
    assert.equal(run.state,allowed?'completed':'failed',run.error);
    if(!allowed) assert.ok(run.error);
  });
});

test('device intake cannot borrow a group payment grant or choose an available backup',async t=>{
  for(const mode of ['other repository','paid model','paid default effort','no model','late charge']) await t.test(mode,async t=>{
    const f=await routeFixture(t);
    f.configure({paid:true});
    const reader=f.catalog.models[0];
    if(mode==='other repository') f.catalog.workspaces=[f.other];
    if(mode==='paid model') reader.limits={requiresPayment:true};
    if(mode==='paid default effort') reader.effortLimits={medium:{billing:'paid'}};
    if(mode==='no model') f.catalog.models.shift();
    if(mode==='late charge') f.actual={paid:true,limits:{paid:true}};
    const run=await f.accept();
    assert.deepEqual(f.opened,mode==='late charge'?['reader']:[]);
    assert.deepEqual(f.submitted,[]);
    assert.equal(run.state,'failed');
    assert.ok(run.error);
  });
});

test('device intake takes the stricter local reserve and rechecks the current session without switching',async t=>{
  for(const mode of ['group floor','project floor','unknown','session','above']) await t.test(mode,async t=>{
    const f=await routeFixture(t);
    const groupHigher=mode==='group floor';
    f.configure({group:groupHigher?60:30,project:groupHigher?30:60});
    f.quota(mode==='unknown'?null:['session','above'].includes(mode)?80:60);
    if(mode==='session') f.actual={limits:{remainingPercent:60}};
    const run=await f.accept();
    assert.ok(f.floors.length && f.floors.every(floor=>floor===60));
    assert.deepEqual(f.opened,['session','above'].includes(mode)?['reader']:[]);
    assert.deepEqual(f.submitted,mode==='above'?[{model:'reader',access:'read'}]:[]);
    assert.equal(run.state,mode==='above'?'completed':'failed',run.error);
  });
});

test('device intake cannot assume that an external CLI without cost information is free',async t=>{
  const f=await routeFixture(t);
  const id='external-reader';
  f.store.set('cliAdaptersV1',[{id,access:['read']}]);
  f.store.updateRole({id:'manager',provider:id,model:'reader'});
  f.engine.tools=[{id,path:'fixture-only',available:true,access:['read']}];
  f.catalog.provider=id;
  const status=await f.enable({route:true});
  assert.equal(status.target.available,false);
  const peer=f.bridge.join();
  assert.equal((await peer.read()).target.actionId,undefined);
  assert.deepEqual(f.status().requests,[]);
  assert.equal(f.store.threads.size,0);
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.submitted,[]);
});

test('device intake distinguishes exhausted quota from unknown quota without a configured floor',async t=>{
  for(const mode of ['exhausted','unknown']) await t.test(mode,async t=>{
    const f=await routeFixture(t);
    const exhausted=mode==='exhausted';
    f.quota(exhausted?0:null);
    const run=await f.accept();
    assert.deepEqual(f.floors,exhausted?[0]:[0,0]);
    assert.equal(f.opened.length,exhausted?0:1);
    assert.deepEqual(f.submitted,exhausted?[]:[{model:'reader',access:'read'}]);
    assert.equal(run.state,exhausted?'failed':'completed',run.error);
  });
});

test('device intake rechecks quota after selection and stops before tool startup on a late drop',async t=>{
  const f=await routeFixture(t);
  f.configure({group:60,project:30});
  f.quota(read=>read===1?80:10);
  const run=await f.accept();
  assert.deepEqual(f.floors,[60,60]);
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.submitted,[]);
  assert.equal(run.state,'failed');
});

test('a changed reserve while reading the catalogue stops the stale device grant before any quota query',async t=>{
  const f=await routeFixture(t);
  f.configure({group:60});
  f.quota(90);
  const list=f.engine.adapters.listModels;
  f.engine.adapters.listModels=async request=>{
    const response=await list(request);
    f.configure({group:70});
    return response;
  };
  const run=await f.accept();
  assert.deepEqual(f.floors,[]);
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.submitted,[]);
  assert.equal(run.state,'failed');
});
