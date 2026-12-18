'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {goalMarkdown,normalizeGoal}=require('../core/workflow-goal.cjs');
const {Automations}=require('../core/automations.cjs');

const target='没有匹配的商品，请换个关键词';
const file={id:'copy',kind:'file',required:true,text:'空结果文案',path:'search.js',contains:target,freshness:'changed'};
const check={id:'tests',kind:'test',required:true,text:'搜索三态回归',scriptId:'node:test'};
const manual={id:'manual',kind:'manual',required:true,text:'人工核对界面'};
const criteria=(...items)=>({version:1,items});
const config=()=>({allowedPaths:['search.js'],deadline:Date.now()+120000,maxRounds:3,maxReworks:1,maxActions:12,prohibited:['联网下载'],acceptance:criteria(file,check)});

async function waitUntil(predicate,label) {
  const deadline=Date.now()+30000;
  while(!predicate()) {
    if(Date.now()>deadline) throw new Error('等待超时 '+label);
    await delay(10);
  }
}

async function shop(context) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-goal-'));
  const project=path.join(root,'shop'),db=path.join(root,'workspace.sqlite');
  await fs.cp(path.join(__dirname,'../sample'),project,{recursive:true});
  const source=await fs.readFile(path.join(project,'search.js'),'utf8');
  const fixture={project,root,source,content:source.replace('暂无记录',target),calls:[],
    workflow:{id:'search-copy',project,name:'商城搜索',text:'请修改商城搜索空结果提示，保留网络异常和正常搜索。',
      steps:[{id:'edit',kind:'work',goal:'更新空结果文案',access:'write',roleId:'developer',dependsOn:[]}]}};
  const open=async()=>{
    fixture.store=new Store(db);
    const providers={probeTools:async()=>[],runStep:async request=>{
      assert.notEqual(request.project,project);
      assert.equal(request.role.access,'read');
      assert.equal(request.sessionId,undefined);
      assert.match(request.prompt,/联网下载/);
      const kind=request.schema?.properties?.edits?'edit':request.schema?.properties?.approved?'review':'read';
      fixture.calls.push(kind);
      request.beforePrompt?.(request.role);
      if(fixture.respond) return fixture.respond(request,kind);
      return kind==='read'?{text:'只读分析完成'}:{text:JSON.stringify(kind==='review'?{approved:true,detail:'复核已有回执'}:
        {summary:'已检查搜索',edits:[{path:'search.js',content:fixture.content}]})};
    }};
    fixture.engine=new Engine(fixture.store,providers,()=>{},new ProposalWorkspaces(root));
    fixture.engine.goalCommands=new ProjectCommands();
    await fixture.engine.setProject(project);
  };
  const close=async()=>{await fixture.engine.stop();await fixture.engine.goalCommands.close();fixture.store.close();};
  fixture.reopen=async checkpoint=>{
    await close();
    if(checkpoint) {
      const interrupted=new Store(db);
      try {interrupted.save(checkpoint);}
      finally {interrupted.close();}
    }
    await open();
    await fixture.engine.recoverDeliveries();
    fixture.engine.recoverAutomationRuns();
  };
  fixture.start=async(options={},source)=>{
    const ids=await fixture.engine.dispatchWorkflow({project,workflow:fixture.workflow,goal:{...config(),...options},source});
    fixture.ids=ids;
    return ids;
  };
  fixture.run=()=>fixture.engine.resolve(fixture.ids).run;
  fixture.settle=async()=>{
    await waitUntil(()=>!fixture.engine.active.has(fixture.ids.runId) && !['queued','running'].includes(fixture.run().state),'目标结束');
    return fixture.run();
  };
  fixture.change=(action,extra={})=>fixture.engine.changeGoal({...fixture.ids,version:fixture.run().goal.version,action,...extra});
  fixture.report=()=>fixture.engine.goalOverview({project}).find(item=>item.runId===fixture.ids.runId);
  fixture.read=()=>fs.readFile(path.join(project,'search.js'),'utf8');
  context.after(async()=>{await close();await fs.rm(root,{recursive:true,force:true,maxRetries:4});});
  await open();
  return fixture;
}

test('sample shop goal passes once with bound child process evidence, persists, and requires local adoption',async context=>{
  const fixture=await shop(context);
  fixture.store.saveProjectTeam(fixture.project,{roleIds:['manager','developer'],profiles:{},requiredTest:'node:test'});
  fixture.workflow.acceptance={path:'search.js',contains:'网络连接失败'};
  await fixture.start({acceptance:criteria(file)});
  const run=await fixture.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(fixture.calls,['edit','review']);
  assert.deepEqual(run.acceptance.items.map(item=>item.id),['copy','inherited-file','inherited-test']);
  assert.equal(run.verifications[0].exitCode,0);
  assert.equal(run.verifications[0].workbenchTest,true);
  assert.equal(run.deliveryChecks[0].items[2].verificationId,run.verifications[0].id);
  assert.equal(run.goal.remaining,9);
  assert.equal(await fixture.read(),fixture.source);
  assert.deepEqual(fixture.report().files,['search.js']);
  assert.equal(fixture.report().canAdopt,true);
  assert.match((await fixture.change('diff')).diff,/没有匹配的商品/);
  assert.match(goalMarkdown(fixture.engine.resolve(fixture.ids).thread,run),/搜索.*\n[\s\S]*退出码 0/);
  await fixture.reopen();
  assert.equal(fixture.report().canAdopt,true);
  const updated=fixture.change('adopt');
  await assert.rejects(fixture.change('adopt'),/使用|更新/);
  assert.ok((await updated).adoptedAt);
  await assert.rejects(fixture.change('adopt'),/不允许|偏离/);
  assert.equal(await fixture.read(),fixture.content);
  assert.deepEqual(fixture.calls,['edit','review']);
});

test('one rework uses only failed items, repeats real verification on the new version and never writes the original',async context=>{
  const fixture=await shop(context);
  const final=fixture.content;
  fixture.respond=async(request,kind)=>{
    if(kind==='review') return {text:JSON.stringify({approved:true,detail:'证据可追溯'})};
    if(fixture.calls.length>1) assert.match(request.prompt,/仅返工以下已失败项/);
    return {text:JSON.stringify({summary:'调整空结果',edits:[{path:'search.js',content:fixture.calls.length===1?fixture.source.replace('暂无记录','第一版'):final}]})};
  };
  await fixture.start();
  const run=await fixture.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(run.goal.rounds.map(entry=>entry.failed),[['copy'],[]]);
  assert.equal(run.goal.actions.length,6);
  assert.equal(new Set(run.goal.actions.map(item=>item.id)).size,6);
  assert.equal(run.verifications.length,2);
  assert.notEqual(run.verifications[0].id,run.verifications[1].id);
  assert.equal(await fixture.read(),fixture.source);
});

test('two identical failure sets and evidence pause without weakening requirements',async context=>{
  const fixture=await shop(context);
  fixture.content=fixture.source.replace('暂无记录','还没写对');
  await fixture.start();
  const run=await fixture.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/连续两轮/);
  assert.equal(run.goal.round,2);
  assert.deepEqual(fixture.calls,['edit','review','edit','review']);
  assert.equal(fixture.report().canAdopt,false);
  await assert.rejects(fixture.change('resume'),/不允许/);
  await assert.rejects(fixture.change('adopt'),/不允许/);
});

test('missing proof never generates a rework, manual proof must match this draft and action version',async context=>{
  const fixture=await shop(context);
  await fixture.start({acceptance:criteria(file,manual)});
  const run=await fixture.settle();
  assert.equal(run.goal.state,'paused',run.error);
  assert.equal(run.goal.stage,'proof',run.error);
  assert.deepEqual(fixture.calls,['edit']);
  const version=run.goal.version;
  const proof={manual:{itemId:'manual',state:'passed',note:'已核对界面'}};
  await fixture.change('confirm',proof);
  await assert.rejects(fixture.change('confirm',{...proof,version}),/更新/);
  await fixture.change('resume');
  const done=await fixture.settle();
  assert.equal(done.goal.state,'passed',done.error);
  assert.deepEqual(fixture.calls,['edit','review']);
  assert.equal(done.deliveryChecks.at(-1).items[1].manualNote,'已核对界面');
});

test('actions, deadlines and unmetered costs are hard stops, with no implicit rewrite privilege',async context=>{
  const fixture=await shop(context);
  for(const invalid of [{maxRounds:4},{maxActions:0},{maxReworks:2},{deadline:1},{acceptance:criteria({...file,required:false})}])
    assert.throws(()=>normalizeGoal({...config(),...invalid}));
  await assert.rejects(fixture.start({maxCost:1}),/无法计量/);
  assert.equal(fixture.calls.length,0);
  await fixture.start({maxActions:1});
  const run=await fixture.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/预算/);
  assert.equal(run.goal.remaining,0);
  assert.deepEqual(fixture.calls,['edit']);
  assert.equal(await fixture.read(),fixture.source);
});

test('stop in flight ignores late replies, freezes the ledger, and never dispatches follow-up work on restart',async context=>{
  const fixture=await shop(context);
  for(const operation of ['pause','cancel']) {
    let finish;
    fixture.respond=()=>new Promise(resolve=>{finish=resolve;});
    await fixture.start();
    await waitUntil(()=>finish,'开始派发');
    const current=fixture.calls.length;
    const version=fixture.report().version;
    await fixture.change(operation);
    await assert.rejects(fixture.change(operation,{version}),/更新/);
    finish({text:JSON.stringify({summary:'迟到回复',edits:[{path:'search.js',content:fixture.content}]})});
    const stopped=await fixture.settle();
    assert.equal(stopped.goal.state,operation==='pause'?'paused':'cancelled');
    assert.equal(stopped.goal.actions.length,1);
    assert.deepEqual(stopped.goal.files,[]);
    assert.equal(await fixture.read(),fixture.source);
    await fixture.reopen();
    assert.equal(fixture.calls.length,current);
    if(operation==='pause') await fixture.change('cancel');
    await assert.rejects(fixture.change('resume'),/不允许/);
    assert.equal(fixture.report().state,'cancelled');
  }
});

test('simulated power loss after dispatch, during apply and after writing never replays an uncertain action',async context=>{
  const fixture=await shop(context);
  const checkpoints=new Map();
  const persist=fixture.store.save.bind(fixture.store);
  fixture.store.save=thread=>{
    const action=thread.runs.at(-1)?.goal?.actions.at(-1);
    if(action?.kind==='work' && action.state==='running') {
      for(const field of ['dispatchedAt','applyingAt','appliedAt'])
        if(action[field] && !checkpoints.has(field)) checkpoints.set(field,structuredClone(thread));
    }
    return persist(thread);
  };
  await fixture.start({acceptance:criteria(file)});
  assert.equal((await fixture.settle()).goal.state,'passed');
  assert.equal(checkpoints.size,3);
  for(const checkpoint of checkpoints.values()) {
    await fixture.reopen(checkpoint);
    const report=fixture.report();
    assert.equal(report.state,'paused');
    assert.equal(report.canResume,false);
    assert.equal(report.actions[0].state,'interrupted');
    assert.equal(report.remaining,11);
    assert.match(report.reason,/不自动重发/);
    assert.deepEqual(fixture.calls,['edit','review']);
    assert.equal(await fixture.read(),fixture.source);
  }
});

test('mis-scoped proposals, revoked writers, original drift, and review refusal cannot lead to adoption',async context=>{
  const fixture=await shop(context);
  fixture.respond=async()=>({text:JSON.stringify({summary:'越界',edits:[{path:'search.test.cjs',content:'invalid'}]})});
  await fixture.start({acceptance:criteria(file)});
  assert.equal((await fixture.settle()).goal.state,'paused');
  assert.deepEqual(fixture.calls,['edit']);
  fixture.respond=async(request,kind)=>({text:JSON.stringify(kind==='edit'?{summary:'已调整',edits:[{path:'search.js',content:fixture.content}]}:
    {approved:false,detail:'证据存在疑点'})});
  await fixture.start({acceptance:criteria(file)});
  assert.match((await fixture.settle()).error,/未认可/);
  assert.equal(fixture.report().canAdopt,false);
  fixture.respond=null;
  await fixture.start({acceptance:criteria(file)});
  assert.equal((await fixture.settle()).goal.state,'passed');
  fixture.store.setRoleEnabled('developer',false);
  await assert.rejects(fixture.change('adopt'),/权限/);
  fixture.store.setRoleEnabled('developer',true);
  await fs.appendFile(path.join(fixture.project,'search.js'),'\n');
  await assert.rejects(fixture.change('adopt'),/偏离|变化/);
  assert.equal(await fixture.read(),fixture.source+'\n');
});

test('one automation occurrence owns one goal and a manual pause also disables its rule',async context=>{
  const fixture=await shop(context);
  const service=new Automations({store:fixture.store,resolveWorkflow:async()=>fixture.workflow,
    dispatch:job=>fixture.engine.dispatchWorkflow(job)});
  context.after(()=>service.stop());
  fixture.engine.pauseGoalRule=id=>service.toggle(id,false);
  const rule=await service.save({enabled:true,name:'夜间检查',project:fixture.project,workflow:{id:fixture.workflow.id,values:{}},
    goal:config(),schedule:{type:'manual'}});
  const gate=Promise.withResolvers();
  fixture.respond=()=>gate.promise;
  await service.run(rule.id);
  const entry=service.get(rule.id).history.at(-1);
  fixture.ids={threadId:entry.threadId,runId:entry.runId};
  await waitUntil(()=>fixture.calls.length===1,'自动化执行');
  assert.deepEqual(fixture.run().goal.config.allowedPaths,['search.js']);
  const replay=await fixture.start({},fixture.run().source);
  assert.equal(replay.runId,entry.runId);
  await fixture.change('pause');
  gate.resolve({text:'迟到'});
  await fixture.settle();
  assert.equal(service.get(rule.id).enabled,false);
  assert.deepEqual(fixture.calls,['edit']);
});

test('a read-only workflow can verify a reply but cannot acquire write authorization from a goal',async context=>{
  const fixture=await shop(context);
  fixture.workflow.steps[0].access='read';
  fixture.workflow.text='只读分析当前商城的搜索行为。';
  const acceptance=criteria({id:'reply',kind:'reply',required:true,text:'分析完成',replyContains:'只读分析'});
  await assert.rejects(fixture.start({acceptance}),/只读/);
  await fixture.start({acceptance,allowedPaths:[]});
  const run=await fixture.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(fixture.calls,['read','review']);
  assert.equal(fixture.report().canAdopt,false);
});

test('a changed candidate and a network retry consume the same goal allowance as verification and repair',async context=>{
  const fixture=await shop(context);
  const candidate=model=>({provider:'codex',model,effort:''});
  fixture.store.saveProjectTeam(fixture.project,{roleIds:['manager','developer'],profiles:{developer:candidate('first')},
    modelGroups:{developer:{enabled:true,maxRetries:2,allowPaid:false,allowCrossProvider:false,candidates:[candidate('next')]}}});
  fixture.engine.adapters.listModels=async request=>{
    assert.equal(request.project,fixture.run().goal.directory);
    return {defaultModel:'first',models:[{id:'first'},{id:'next'}]};
  };
  const models=[];
  fixture.respond=async request=>{
    models.push(request.role.model);
    if(models.length===1) throw new Error('network ECONNRESET');
    if(models.length===2) throw new Error('model unavailable');
    return {text:JSON.stringify({summary:'已交付',edits:[{path:'search.js',content:fixture.content}]})};
  };
  await fixture.start({maxActions:3,acceptance:criteria(file)});
  const run=await fixture.settle();
  assert.deepEqual(models,['first','first','next'],run.error);
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.remaining,0);
  assert.equal(run.goal.actions.length,3);
  assert.equal(run.recovery.used,2);
  assert.match(run.error,/预算/);
  assert.equal(await fixture.read(),fixture.source);
});

test('reserved model charges, stale quota snapshots and elapsed deadlines block further requests',async context=>{
  const fixture=await shop(context);
  fixture.engine.adapters.goalChargeBound=()=>0.75;
  await fixture.start({maxCost:1,acceptance:criteria(file)});
  let run=await fixture.settle();
  assert.equal(run.goal.spent,0.75);
  assert.match(run.error,/费用/);
  assert.deepEqual(fixture.calls,['edit']);
  fixture.engine.readAutomationQuota=async()=>({status:'ready',aboveReserve:false,minimumRemainingPercentText:'10',windows:[{remainingPercent:10}]});
  await fixture.start({acceptance:criteria(file)},{kind:'automation',id:'reserve',occurrence:'once',name:'保留额度',codexReservePercent:25});
  run=await fixture.settle();
  assert.match(run.error,/额度/);
  assert.deepEqual(fixture.calls,['edit']);
  fixture.respond=async request=>{
    await new Promise(resolve=>request.signal.addEventListener('abort',resolve,{once:true}));
    return {text:'不应采纳'};
  };
  await fixture.start({deadline:Date.now()+500});
  run=await fixture.settle();
  assert.equal(run.goal.state,'paused');
  assert.match(run.error,/截止时间/);
  assert.equal(fixture.report().canResume,false);
});

test('a resumed manual proof cannot be attached after the draft changes or bypass the original verification rule',async context=>{
  const fixture=await shop(context);
  await fixture.start({acceptance:criteria(file,manual)});
  const run=await fixture.settle();
  await assert.rejects(fixture.change('resume'),/人工/);
  assert.throws(()=>fixture.engine.retryTarget({...fixture.ids,stepId:run.steps[0].id}),/持续目标/);
  assert.equal(fixture.engine.deliveryActions(fixture.engine.resolve(fixture.ids).thread,run).canRecheck,false);
  await fs.appendFile(path.join(run.goal.directory,'search.js'),'changed');
  await assert.rejects(fixture.change('confirm',{manual:{itemId:'manual',state:'passed',note:'待核验'}}),/偏移|变化/);
  assert.equal(fixture.report().items[1].state,'unverified');
  assert.deepEqual(fixture.calls,['edit']);
});
