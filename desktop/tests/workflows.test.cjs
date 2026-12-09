'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {Workflows}=require('../core/workflows.cjs');

async function fixture(t,runStep) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-recipe-test-'));
  const f={root,first:path.join(root,'来源 [A]'),next:path.join(root,'目标 B'),db:path.join(root,'recipe.sqlite')};
  await Promise.all([fs.mkdir(f.first),fs.mkdir(f.next)]);
  f.open=()=>{
    f.store=new Store(f.db);f.engine=new Engine(f.store,{runStep});
    f.flows=new Workflows({store:f.store});
  };
  f.close=async()=>{if(f.engine){await f.engine.stop();f.store.close();f.engine=null;}};
  t.after(async()=>{await f.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:35});});
  f.open();await f.engine.setProject(f.first);
  return f;
}

async function settle(f,ids) {
  for(let i=0;i<400;i++) {
    const {run}=f.engine.resolve(ids);
    if(!['queued','running'].includes(run.state) && !f.engine.active.has(run.id)) return run;
    await delay(10);
  }
  throw new Error('Test run did not settle');
}

function receipt(call,action,reply,targetRoleId='',goal='') {
  const schema=call.schema.properties;
  return {text:JSON.stringify({protocol:schema.protocol.enum[0],stepId:schema.stepId.enum[0],action,reply,targetRoleId,goal})};
}
const passed={text:JSON.stringify({verdict:'pass',summary:'独立验收完成',checks:['已读取项目文件']})};
const at=new Date(2027,0,4,9,15);

test('successful normal planning extracts concrete dependencies, persists a portable recipe, and executes current roles and fresh deliveries in another project',async t=>{
  const calls=[];
  const oldLeaf='manifest-2026-11-30.md',newLeaf='本周交付.md';
  let failReview=false;
  const f=await fixture(t,async call=>{
    const first=call.project===f.first,props=call.schema?.properties;
    calls.push({project:call.project,role:call.role.id,model:call.role.model,sessionId:call.sessionId,prompt:call.prompt,planning:Boolean(props?.tasks)});
    if(!first) {
      assert.ok(!call.prompt.includes(f.first));assert.ok(!call.prompt.includes('ONLY-OLD-DELIVERY'));assert.ok(!call.prompt.includes(oldLeaf));
      assert.doesNotMatch(call.sessionId || '',/^old-session/);
    }
    if(props?.tasks) return {sessionId:'old-session-plan',text:JSON.stringify({reply:'ONLY-OLD-DELIVERY-PLANNER',tasks:[
      {key:'concept',role:'designer',goal:'整理 '+f.first+' 中 2026-11-30 的原始数据',after:[]},
      {key:'write',role:'developer',goal:'按同事提供的要点生成 reports/'+oldLeaf,after:['concept']},
      {key:'review',role:'reviewer',goal:'独立读取 reports/'+oldLeaf+' 并核对要点',after:['write']},
    ]})};
    if(call.role.id==='designer') return {text:first?'ONLY-OLD-DELIVERY-DESIGN':'FRESH-UPSTREAM-27',sessionId:first?'old-session-design':'new-session-design'};
    if(call.role.id==='developer') {
      assert.ok(call.prompt.includes(first?'ONLY-OLD-DELIVERY-DESIGN':'FRESH-UPSTREAM-27'));
      const leaf=first?oldLeaf:newLeaf;await fs.mkdir(path.join(call.project,'reports'),{recursive:true});
      await fs.writeFile(path.join(call.project,'reports',leaf),first?'验收2026-11-30':'验收2027-01-04');
      return {text:first?'ONLY-OLD-DELIVERY-WRITER':'FRESH-WRITER-27',sessionId:first?'old-session-writer':'new-session-writer'};
    }
    if(call.role.id==='reviewer') {
      assert.equal(call.role.access,'read');
      return failReview?{text:JSON.stringify({verdict:'fail',summary:'人工待核对',checks:['一个条件还未通过']})}:passed;
    }
    assert.equal(call.role.id,'manager');
    return {text:'最终答复已完成',sessionId:first?'old-session-summary':'new-session-summary'};
  });
  const ids=await f.engine.send({text:'请在 '+f.first+' 根据 2026-11-30 的数据写 reports/'+oldLeaf+'，再由同事验收。',
    acceptance:{path:'reports/'+oldLeaf,contains:'验收2026-11-30',replyContains:'最终答复',freshness:'changed'}});
  const source=await settle(f,ids);assert.equal(source.state,'completed',source.error);
  const draft=f.flows.preview(ids);
  assert.deepEqual(draft.source,ids);
  assert.deepEqual(draft.steps.map(s=>[s.kind,s.roleId,s.dependsOn]),[
    ['work','designer',[]],['work','developer',['step-1']],['review','reviewer',['step-2']],['summary','manager',['step-1','step-2','step-3']],
  ]);
  assert.equal(draft.acceptance.path,'reports/{{filename}}');assert.equal(draft.acceptance.contains,'验收{{date}}');
  assert.deepEqual(draft.parameters.map(p=>p.id),['project','date','filename']);
  assert.equal(draft.literalDraft.acceptance.path,'reports/'+oldLeaf);
  const saved=f.flows.save({...draft,name:'交付小组'});
  const data=JSON.stringify(saved);
  for(const secret of [f.first,oldLeaf,'2026-11-30','ONLY-OLD-DELIVERY','old-session','literalDraft']) assert.ok(!data.includes(secret),secret);
  await f.close();f.open();
  assert.deepEqual(f.flows.snapshot(),[saved]);
  f.store.updateRole({id:'designer',name:'数据整理',model:'selected-today'});
  const ready=f.flows.resolve({id:saved.id,values:{filename:newLeaf}},{project:f.next,at});
  assert.ok(ready.text.includes(f.next));assert.ok(ready.text.includes('2027-01-04'));assert.equal(ready.acceptance.path,'reports/'+newLeaf);
  const replay=await f.engine.dispatchWorkflow({project:f.next,workflow:ready});
  const result=await settle(f,replay);assert.equal(result.state,'completed',result.error);
  assert.equal(result.deliveryChecks.at(-1).freshness,'created');assert.equal(result.deliveryChecks.at(-1).state,'passed');
  assert.deepEqual(result.workflow,{id:saved.id,name:'交付小组'});assert.equal(result.source.kind,'workflow');
  assert.deepEqual(result.steps.map(s=>s.workflowStepId),saved.steps.map(s=>s.id));
  const nextCalls=calls.filter(c=>c.project===f.next);
  assert.deepEqual(nextCalls.map(c=>c.role),['designer','developer','reviewer','manager']);assert.equal(nextCalls[0].model,'selected-today');
  assert.equal(calls.filter(c=>c.planning).length,1);
  assert.throws(()=>f.flows.preview(replay),/任务/);
  failReview=true;
  const failing=await f.engine.dispatchWorkflow({project:f.next,workflow:ready});
  const failed=await settle(f,failing);assert.equal(failed.state,'failed');assert.equal(failed.steps.length,4);
  assert.equal(failed.steps[3].state,'queued');assert.ok(!failed.steps.some(step=>step.repairOfStepId));
});

test('native handoff and return replay the fixed assignments once and exclude a successful delivery correction',async t=>{
  const old=[],fresh=[];
  const f=await fixture(t,async call=>{
    const source=call.project===f.first;
    const list=source?old:fresh;list.push(call);
    if(source && list.length===1) return {...receipt(call,'delegate','OLD-OUTBOUND-RECEIPT','designer','请提供具体的展示标题'),sessionId:'old-session'};
    if(call.role.id==='designer') {
      if(!source) assert.ok(call.prompt.includes('新一轮交接事项'));
      return source?receipt(call,'complete','OLD-COLLEAGUE-RECEIPT'):{text:'新同事给出的标题'};
    }
    if(source && list.length===3) return receipt(call,'complete','原写作者首次答复');
    if(!source && list.length===1) return {text:'新一轮交接事项',sessionId:'fresh-session'};
    if(!source && list.length===3) {
      assert.ok(call.prompt.includes('同事交付原文：\n新同事给出的标题'));assert.equal(call.sessionId,'fresh-session');
      assert.ok(!call.prompt.includes('OLD-'));
    }
    await fs.writeFile(path.join(call.project,source?'output.txt':'new-result.txt'),'verified');
    return {text:'文件已提交'};
  });
  const ids=await f.engine.send({text:'@开发工程师 制作 output.txt，先请同事提供展示标题。',acceptance:{path:'output.txt',contains:'verified',freshness:'changed'}});
  const initial=await settle(f,ids);assert.equal(initial.state,'failed');
  f.engine.remediateDelivery({...ids,expectedCheckAt:initial.deliveryChecks.at(-1).checkedAt});
  const resolved=await settle(f,ids);assert.equal(resolved.state,'completed',resolved.error);assert.equal(resolved.steps.length,4);
  const saved=f.flows.save({source:ids,name:'跨职位接力'});assert.equal(saved.steps.length,3);
  assert.deepEqual(saved.steps.map(s=>s.dependsOn),[[],['step-1'],['step-2']]);
  assert.equal(saved.steps[2].resumeFromStepId,'step-1');assert.equal(saved.steps[2].returnFromStepId,'step-2');
  const next=f.flows.resolve({id:saved.id,values:{filename:'new-result.txt'}},{project:f.next,at});
  const result=await settle(f,await f.engine.dispatchWorkflow({project:f.next,workflow:next}));
  assert.equal(result.state,'completed',result.error);
  assert.deepEqual(fresh.map(c=>c.role.id),['developer','designer','developer']);
  assert.ok(fresh.every(c=>!c.schema));assert.equal(result.steps[0].handoff.childStepId,result.steps[1].id);
  assert.equal(result.steps[2].returnFromStepId,result.steps[1].id);
  assert.equal(result.deliveryChecks.at(-1).freshness,'created');
});

test('saved workflows dispatch complete, bounded file receipts only to reviews that depend on their writers',async t=>{
  const calls=[];
  const paths=(letter,count)=>Array.from({length:count},(_,index)=>'assets/'+letter.repeat(188)+index+'.txt');
  const longRecord={toolCallId:'oversized',kinds:['delete'],paths:paths('x',22)};
  const failedRecord={toolCallId:'failed-edit',kinds:['edit'],paths:['failed.txt']};
  const cancelledRecord={toolCallId:'cancelled-edit',kinds:['edit'],paths:['cancelled.txt']};
  const currentRecord={committed:true,paths:['current.txt',...paths('a',6)]};
  const secondRecord={toolCallId:'second-edit',kinds:['move'],paths:['from.txt',...paths('y',8)]};
  const overflowRecord={toolCallId:'second-overflow',kinds:['edit'],paths:paths('z',8)};
  const sideRecord={toolCallId:'unrelated-edit',kinds:['edit'],paths:['unrelated.txt']};
  const laterRecord={toolCallId:'later-edit',kinds:['edit'],paths:['later.txt']};
  const goals={side:'写入旁支文件',first:'开发主交付',second:'实施第二份交付',empty:'写入无回执文件',
    observer:'整理主交付说明',early:'审查无回执交付',review:'审查两份主交付',later:'审查完成后写入后置文件'};
  let replay,attempts=0;
  const f=await fixture(t,async call=>{
    const goal=Object.keys(goals).find(key=>call.prompt.includes('你负责的部分：\n'+goals[key]+'\n'));
    calls.push({goal,role:call.role,prompt:call.prompt});
    if(call.schema?.properties.verdict) return passed;
    if(goal==='observer') return {text:'阶段完成'};
    await fs.writeFile(path.join(call.project,goal+'.txt'),'项目交付');
    if(goal==='first') {
      attempts++;
      if(attempts===1) throw Object.assign(new Error('执行失败'),{unverifiedFileChanges:[longRecord,failedRecord]});
      if(attempts===2) {
        f.engine.cancel(replay);
        return {text:'收到取消前的回执',unverifiedFileChanges:[cancelledRecord]};
      }
    }
    const records={side:[sideRecord],first:[currentRecord],second:[secondRecord,overflowRecord],later:[laterRecord]};
    return {text:'写入阶段完成',unverifiedFileChanges:records[goal]};
  });
  f.store.updateRole({id:'developer',provider:'antigravity',model:''});
  const secondWriter=f.store.createRole({name:'交付开发',prompt:'负责第二份文件交付。',access:'write',provider:'antigravity'});
  const source={threadId:'receipt-source',runId:'receipt-source-run'};
  // A completed source with independent branches, as saved by the workflow editor.
  // The planner adds extra review dependencies, so seed this exact graph as a completed run.
  const steps=[
    ['side','developer',[]],
    ['first','developer',[]],
    ['second',secondWriter.id,[]],
    ['empty','developer',[]],
    ['observer','designer',['first']],
    ['early','reviewer',['empty']],
    ['review','reviewer',['observer','second','empty']],
    ['later','developer',['review']],
  ].map(([id,roleId,dependsOn])=>{
    const role=f.store.findRole(roleId);
    return {id,roleId,roleName:role.name,access:role.access,kind:roleId==='reviewer'?'review':'work',
      state:'completed',goal:goals[id],dependsOn,output:'原阶段完成'};
  });
  f.store.save({id:source.threadId,project:f.first,title:'文件回执工作流来源',createdAt:Date.now(),updatedAt:Date.now(),
    runs:[{id:source.runId,prompt:'请实现项目交付，完成开发、独立审查与后续写入。',state:'completed',steps}]});
  const saved=f.flows.save({source,name:'按实际依赖审查文件回执'});
  await f.close();f.open();
  const workflow=f.flows.resolve({id:saved.id},{project:f.next,at});
  replay=await f.engine.dispatchWorkflow({project:f.next,workflow});
  const archived=()=>f.store.readArchivedThread(replay.threadId).runs.find(run=>run.id===replay.runId);
  const byGoal=(run,key)=>run.steps.find(step=>step.goal===goals[key]);

  for(const [state,records] of [['failed',[longRecord,failedRecord]],['cancelled',[cancelledRecord]]]) {
    const run=await settle(f,replay);
    assert.equal(run.state,state,run.error);
    const writer=byGoal(archived(),'first');
    assert.equal(writer.state,state);
    assert.deepEqual(writer.unverifiedFileChanges,records);
    assert.deepEqual(calls.map(call=>call.goal),['side',...Array(attempts).fill('first')]);
    f.engine.retry({...replay,stepId:writer.id});
  }
  const result=await settle(f,replay);
  assert.equal(result.state,'completed',result.error);
  assert.equal(result.workflow.id,saved.id);
  assert.deepEqual(calls.map(call=>call.goal).sort(),['side','first','first','first','second','empty','observer','early','review','later'].sort());
  const first=byGoal(archived(),'first'),second=byGoal(archived(),'second');
  assert.deepEqual(first.attemptHistory.map(item=>[item.attempt,item.state,item.unverifiedFileChanges]),[
    [1,'failed',[longRecord,failedRecord]],[2,'cancelled',[cancelledRecord]],
  ]);
  assert.deepEqual(first.unverifiedFileChanges,[currentRecord]);
  assert.deepEqual(second.unverifiedFileChanges,[secondRecord,overflowRecord]);
  assert.equal(byGoal(archived(),'empty').unverifiedFileChanges,undefined);

  const heading='Antigravity 文件变更待验证';
  const reviewCall=calls.find(call=>call.goal==='review'),earlyCall=calls.find(call=>call.goal==='early');
  assert.equal(reviewCall.role.access,'read');
  assert.equal(earlyCall.role.access,'read');
  assert.ok(calls.filter(call=>['first','second'].includes(call.goal)).every(call=>call.role.access==='write'));
  assert.ok(!earlyCall.prompt.includes(heading));
  assert.ok(!calls.find(call=>call.goal==='observer').prompt.includes(heading));
  assert.ok(!calls.find(call=>call.goal==='later').prompt.includes(heading));
  const receiptSection=reviewCall.prompt.split(heading)[1].split('\n\n')[0];
  const [,json,omission]=receiptSection.split('\n');
  assert.ok(json.length<=4000);
  const entry=(step,attempt,record)=>({步骤:step.id,尝试:attempt,记录:record});
  assert.deepEqual(JSON.parse(json),[
    entry(first,3,currentRecord),entry(first,1,failedRecord),entry(first,2,cancelledRecord),
    entry(second,second.attempt,secondRecord),
  ]);
  assert.match(omission,/已省略 2 条待验证记录/);
  assert.ok(omission.includes(`步骤 ${first.id} 第 1 次、步骤 ${second.id} 第 ${second.attempt} 次`));
  assert.match(omission,/「文件变更待验证」.*「尝试记录」/);
  for(const record of [sideRecord,laterRecord,longRecord,overflowRecord]) {
    assert.ok(!reviewCall.prompt.includes(record.toolCallId),record.toolCallId);
    assert.ok(!earlyCall.prompt.includes(record.toolCallId),record.toolCallId);
  }
  assert.ok(calls.findIndex(call=>call.goal==='side')<calls.indexOf(earlyCall));
  assert.ok(calls.indexOf(earlyCall)<calls.indexOf(reviewCall));
  assert.ok(calls.indexOf(reviewCall)<calls.findIndex(call=>call.goal==='later'));
});

test('arguments, declared permissions and file enclosure are checked before dispatch, while source topology cannot be forged',async t=>{
  const f=await fixture(t,async call=>{await fs.writeFile(path.join(call.project,'a.txt'),'ready');return {text:'done'};});
  const ids=await f.engine.send({text:'@开发工程师 独立写 a.txt。',acceptance:{path:'a.txt'}});
  assert.equal((await settle(f,ids)).state,'completed');
  const draft=f.flows.preview(ids),step=draft.steps[0];
  assert.throws(()=>f.flows.save({...draft,steps:[{...step,roleId:'manager'}]}),/与来源一致/);
  assert.throws(()=>f.flows.save({...draft,steps:[{...step,dependsOn:['extra']}]}),/与来源一致/);
  for(const value of ['../{{filename}}','C:/private/file','{{project}}/file','/search']) assert.throws(()=>f.flows.save({...draft,acceptance:{path:value}}),/路径|目录/);
  assert.throws(()=>f.flows.save({...draft,text:'把文件放在 D:\\别的项目\\private.txt'}),/项目以外/);
  const saved=f.flows.save({...draft,name:'可移植'}),resolve=values=>f.flows.resolve({id:saved.id,values},{project:f.next,at});
  for(const filename of [undefined,'','../a','C:\\other','x/y','bad:stream','CON.txt','a.','a ','LPT².log','{{project}}']) assert.throws(()=>resolve({filename}),/文件名/);
  assert.throws(()=>resolve({filename:'ok',date:'2099-01-01'}),/无效的工作流参数/);
  const linked=f.flows.save({...draft,name:'嵌套文件',acceptance:{path:'linked/{{filename}}'}});
  await fs.symlink(f.first,path.join(f.next,'linked'),'junction');
  assert.throws(()=>f.flows.resolve({id:linked.id,values:{filename:'a.txt'}},{project:f.next,at}),/项目之外/);
  const prepared=resolve({filename:'a.log'});
  await assert.rejects(f.engine.dispatchWorkflow({project:f.first,workflow:prepared}),/项目已更换/);
  f.store.setRoleEnabled('developer',false);
  assert.throws(()=>resolve({filename:'a.log'}),/已停用/);
  await assert.rejects(f.engine.dispatchWorkflow({project:f.next,workflow:prepared}),/已停用/);
  f.store.setRoleEnabled('developer',true);f.store.updateRole({id:'developer',access:'read'});
  assert.equal(resolve({filename:'a.log'}).steps[0].access,'read');
  const run=await settle(f,await f.engine.dispatchWorkflow({project:f.next,workflow:prepared}));assert.equal(run.steps[0].access,'read');
  f.store.roles=f.store.roles.filter(r=>r.id!=='developer');
  assert.throws(()=>resolve({filename:'a.log'}),/不存在/);
  assert.equal(f.flows.remove(saved.id),true);assert.equal(f.flows.remove(saved.id),false);
  assert.throws(()=>resolve({filename:'a.log'}),/工作流不存在/);
});

test('plugin chats and previous automations can be saved, URL routes and technical braces survive, and individual suggested constants can be retained',async t=>{
  const f=await fixture(t,async call=>{
    if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'模型自己的答复应当剔除',tasks:[]})};
    await fs.writeFile(path.join(call.project,'contract.md'),'2026-10-04');return {text:'完成交付'};
  });
  const technical=String.fromCharCode(92).repeat(2)+'d+';
  const plugin=await f.engine.send({text:'检查 /api/orders 和 /search，参考 https://example.com/search。解释 {{ order.total }}、{{...}} 与 '+technical+'。'},{kind:'plugin',commands:[]});
  assert.equal((await settle(f,plugin)).state,'completed');
  const manager=f.flows.save({source:plugin,text:'访问 /api/orders 和 /search ，保留 {{ order.total }}、{{...}}、{{{date}}}。'});
  const resolved=f.flows.resolve({id:manager.id},{project:f.next,at});
  assert.deepEqual(resolved.steps.map(s=>[s.roleId,s.kind,s.access]),[['manager','work','read']]);
  assert.ok(resolved.text.includes('{{ date }}') || resolved.text.includes('{{date}}'));assert.ok(resolved.text.includes('{{...}}'));
  assert.equal(resolved.steps[0].goal,f.engine.resolve(plugin).run.prompt);
  const source={kind:'automation',id:'original-rule',name:'旧规则',occurrence:'one',acceptance:{path:'contract.md',contains:'2026-10-04'}};
  const job=await f.engine.dispatchAutomation({project:f.first,text:'保存 contract.md 并核对 2026-10-04。',roleId:'developer',source});
  assert.equal((await settle(f,job)).state,'completed');
  const literal=f.flows.preview({...job,parameterize:{filename:false,date:false}});
  assert.deepEqual(literal.parameters,[]);assert.equal(literal.acceptance.path,'contract.md');assert.equal(literal.acceptance.contains,'2026-10-04');
  const saved=f.flows.save({source:job,name:'法律文档',parameterize:{date:false}});
  const portable=f.flows.resolve({id:saved.id,values:{filename:'statement.md'}},{project:f.next,at});
  assert.equal(portable.acceptance.path,'statement.md');assert.equal(portable.acceptance.contains,'2026-10-04');
  const edited=f.flows.save({...f.flows.preview(job),text:'按 2026-10-04 核查',name:'保留指定日期',acceptance:{path:'contract.md',contains:'2026-10-04'}});
  assert.equal(edited.acceptance.path,'contract.md');assert.ok(edited.text.includes('2026-10-04'));
});

test('a project job replacing a workflow output directory with an external link while queued prevents its first CLI call',async t=>{
  let startHolding,release,calls=0;
  const started=new Promise(resolve=>{startHolding=resolve;}),gate=new Promise(resolve=>{release=resolve;});
  const f=await fixture(t,async call=>{
    if(call.role.id==='reviewer') {startHolding();await gate;return {text:'已完成'};}
    if(call.project===f.next) {calls++;return {text:'unexpected CLI invocation'};}
    await fs.mkdir(path.join(f.first,'reports'));
    await fs.writeFile(path.join(f.first,'reports','old.txt'),'initial');
    return {text:'已交付'};
  });
  const ids=await f.engine.send({text:'@开发工程师 独立写 reports/old.txt。',acceptance:{path:'reports/old.txt'}});
  assert.equal((await settle(f,ids)).state,'completed');
  const saved=f.flows.save({source:ids});
  const workflow=f.flows.resolve({id:saved.id,values:{filename:'future.txt'}},{project:f.next,at});
  await f.engine.setProject(f.next);
  const holder=await f.engine.send({text:'@审查员 独立核对项目。'});
  let queued;
  try {
    await started;queued=await f.engine.dispatchWorkflow({project:f.next,workflow});
    assert.equal(f.engine.resolve(queued).run.state,'queued');
    await fs.symlink(f.first,path.join(f.next,'reports'),'junction');
  } finally {release();}
  await settle(f,holder);
  const run=await settle(f,queued);
  assert.equal(run.state,'failed');assert.match(run.error,/当前项目之外/);assert.equal(calls,0);
  assert.ok(!run.steps[0].startedAt);
});

test('an automation occurrence has exactly one saved run during a race and after restart even when its recipe was removed',async t=>{
  let count=0;
  const f=await fixture(t,async()=>({text:'阶段完成 '+ ++count}));
  const origin=await f.engine.send({text:'@审查员 独立检查订单。'});assert.equal((await settle(f,origin)).state,'completed');
  const recipe=f.flows.save({source:origin,name:'定时审查'}),workflow=f.flows.resolve({id:recipe.id},{project:f.next,at});
  const source={kind:'automation',id:'rule-id',name:'自动运行',occurrence:'schedule:1'};
  const payload={project:f.next,workflow,source};
  const [first,duplicate]=await Promise.all([f.engine.dispatchWorkflow(payload),f.engine.dispatchWorkflow(payload)]);
  assert.deepEqual(first,duplicate);
  const run=await settle(f,first);
  assert.equal(run.source.kind,'automation');assert.equal(run.source.workflowId,recipe.id);assert.equal(run.source.occurrence,source.occurrence);
  await f.close();f.open();f.flows.remove(recipe.id);
  assert.deepEqual(await f.engine.dispatchWorkflow({source}),first);
  assert.deepEqual(await f.engine.dispatchAutomation({source}),first);assert.equal(count,2);
});
