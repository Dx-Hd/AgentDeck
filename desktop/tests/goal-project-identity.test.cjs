'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const test=require('node:test');
const {Store}=require('../core/store.cjs');
const {workspace,file,acceptance,check,benchmark,manual,config}=require('./fixtures/long-goal.cjs');

const performanceGoal={acceptance:acceptance(file,check),performance:benchmark};
const bound=f=>f.store.projectExperience.hasMatchingDirectory(f.project,f.ids.threadId);

async function replaceProject(f) {
  const old=path.join(f.root,'original');
  await fs.rename(f.project,old);
  await fs.cp(old,f.project,{recursive:true});
  await fs.writeFile(f.filePath,'另一个项目');
  await fs.writeFile(path.join(f.project,'check.test.cjs'),"require('node:test')('replacement-only',()=>{});");
  assert.equal(bound(f),false);
  return old;
}

async function waiting(t,config={}) {
  const f=await workspace(t);
  f.engine.setProjectBusy(f,true);
  await f.start(config);
  assert.equal(f.run().goal.state,'queued');
  assert.equal(bound(f),true);
  assert.deepEqual(f.run().goal.actions,[]);
  return f;
}

function release(f) {
  f.engine.setProjectBusy(f,false);
  f.engine.pump();
}

function blockedReports(f) {
  const detail=f.engine.threadDetail(f.ids.threadId).runs.at(-1).goal;
  for(const report of [f.report(),detail]) {
    assert.equal(report.canResume,false);
    assert.equal(report.canConfirm,false);
    assert.equal(report.canAdopt,false);
    assert.match([report.reason,report.next,...report.todo || []].join(' '),/目录|项目文件夹/);
  }
}

async function stoppedBeforeCopy(f,{resume=false}={}) {
  const copies=[];
  const prepare=f.engine.proposals.createDevelopment.bind(f.engine.proposals);
  f.engine.proposals.createDevelopment=async(...args)=>{
    copies.push(args[0]);
    return prepare(...args);
  };
  let refusal;
  if(resume) {
    try {await f.change('resume');}
    catch(error) {refusal=error.message;}
  } else release(f);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused',run.error);
  assert.match(refusal || run.error,/目录|原项目|授权|核对/);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual((run.verifications || []).map(record=>[record.scriptId,record.exitCode]),[]);
  assert.deepEqual(run.goal.actions,[]);
  assert.equal(run.goal.remaining,run.goal.config.maxActions);
  assert.equal(run.goal.spent,0);
  assert.deepEqual(copies,[]);
  assert.equal(run.goal.directory,undefined);
  assert.equal(f.report().canAdopt,false);
  assert.equal(bound(f),false);
  blockedReports(f);
  const saved=f.store.readArchivedThread(f.ids.threadId).runs.at(-1);
  assert.equal(saved.goal.state,'paused');
  assert.equal(saved.goal.directory,undefined);
  assert.deepEqual(saved.goal.actions,[]);
}

for(const mode of ['queued','paused before startup','interrupted before startup']) {
  test('a performance goal cannot copy or benchmark a replacement at its original path · '+mode,async t=>{
    const f=await waiting(t,performanceGoal);
    if(mode==='paused before startup') await f.change('pause');
    const snapshot=f.store.readArchivedThread(f.ids.threadId);
    const old=await replaceProject(f);
    if(mode!=='queued') {
      await f.reopen(mode==='interrupted before startup'?snapshot:undefined);
      assert.equal(f.run().goal.state,'paused');
      assert.equal(bound(f),false);
    }
    await stoppedBeforeCopy(f,{resume:mode!=='queued'});
    assert.equal(await f.read(),'另一个项目');
    assert.equal(await fs.readFile(path.join(old,file.path),'utf8'),f.initial);
  });
}

test('opening an old queued goal with no directory evidence cannot grant the current folder to it',async t=>{
  const f=await waiting(t);
  const snapshot=f.store.readArchivedThread(f.ids.threadId);
  const forget=f.store.db.prepare('DELETE FROM project_experience_threads_v1 WHERE threadId=?');
  assert.equal(forget.run(f.ids.threadId).changes,1);
  await f.reopen(snapshot);
  assert.equal(bound(f),false);
  await stoppedBeforeCopy(f,{resume:true});
  await f.reopen();
  assert.equal(bound(f),false);
  assert.equal(f.run().goal.state,'paused');
  assert.equal(await f.read(),f.initial);
});

test('a directory change during the initial quota lookup cannot start a draft with stale authority',async t=>{
  const f=await workspace(t);
  f.engine.setProjectBusy(f,true);
  let reads=0;
  f.engine.readAutomationQuota=async()=>{
    if(++reads===1) await replaceProject(f);
    return {status:'ready',aboveReserve:true,windows:[{remainingPercent:95}]};
  };
  await f.start({}, {kind:'automation',trigger:'manual',id:'fixture',name:'项目额度',occurrence:'manual:1',codexReservePercent:25});
  await stoppedBeforeCopy(f);
  assert.equal(reads,1);
  assert.equal(await f.read(),'另一个项目');
});

test('draft creation rechecks the original directory inside the copy operation',async t=>{
  const f=await waiting(t);
  const create=f.engine.proposals.createDevelopment.bind(f.engine.proposals);
  let entered=0;
  f.engine.proposals.createDevelopment=async(...args)=>{
    entered++;
    await replaceProject(f);
    return create(...args);
  };
  release(f);
  const run=await f.settle();
  assert.equal(entered,1);
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.directory,undefined);
  assert.deepEqual(run.goal.actions,[]);
  assert.deepEqual(f.calls,[]);
  const artifacts=await fs.readdir(f.root,{recursive:true});
  assert.ok(!artifacts.some(name=>name.endsWith(path.join('project',file.path))));
  assert.equal(await f.read(),'另一个项目');
  blockedReports(f);
});

test('the named benchmark rechecks the source directory immediately before launching its test process',async t=>{
  const f=await waiting(t,performanceGoal);
  const commands=f.engine.goalCommands;
  const runTest=commands.runNamedTest.bind(commands),launch=commands.launch.bind(commands);
  let discovered=0,started=0;
  commands.runNamedTest=async(...args)=>{
    if(++discovered===1) await replaceProject(f);
    return runTest(...args);
  };
  commands.launch=(...args)=>{started++;return launch(...args);};
  release(f);
  const run=await f.settle();
  assert.equal(discovered,1);
  assert.equal(started,0);
  assert.equal(run.goal.state,'paused');
  assert.deepEqual(f.calls,[]);
  assert.ok(!run.verifications?.some(item=>item.workbenchTest || item.exitCode!=null || item.state==='passed'));
  assert.equal(run.goal.performanceBaseline,undefined);
  assert.equal(await f.read(),'另一个项目');
  blockedReports(f);
});

for(const action of ['confirm','adopt']) {
  test('revoking the persisted directory binding disables '+action+' without new evidence or writes',async t=>{
    const f=await workspace(t);
    await f.start(action==='confirm'?{acceptance:acceptance(file,manual)}:{});
    const run=await f.settle();
    assert.ok(action==='confirm'?f.report().canConfirm:f.report().canAdopt);
    const previous=structuredClone(run.deliveryChecks),calls=f.calls.slice();
    const other=new Store(f.db);
    try {
      assert.equal(other.db.prepare('DELETE FROM project_experience_threads_v1 WHERE threadId=?')
        .run(f.ids.threadId).changes,1);
    } finally {other.close();}
    assert.equal(bound(f),false);
    const proof=action==='confirm'?{manual:{itemId:manual.id,state:'passed',note:'不得保存这一回执'}}:{};
    await assert.rejects(f.change(action,proof),/目录|项目文件夹|授权|核对/);
    blockedReports(f);
    assert.deepEqual(run.deliveryChecks,previous);
    assert.equal(run.goal.adoptedAt,undefined);
    assert.equal(await f.read(),f.initial);
    assert.deepEqual(f.calls,calls);
    await f.reopen();
    blockedReports(f);
    assert.equal(bound(f),false);
    assert.equal(f.run().goal.adoptedAt,undefined);
    assert.deepEqual(f.run().deliveryChecks,previous);
    assert.equal(await f.read(),f.initial);
    assert.deepEqual(f.calls,calls);
  });
}

for(const mode of ['unchanged','restored']) {
  test('a user may resume the original bound folder exactly once after recovery · '+mode,async t=>{
    const f=await waiting(t);
    const snapshot=f.store.readArchivedThread(f.ids.threadId);
    if(mode==='restored') {
      const old=await replaceProject(f);
      await fs.rename(f.project,path.join(f.root,'replacement'));
      await fs.rename(old,f.project);
    }
    await f.reopen(snapshot);
    assert.equal(bound(f),true);
    assert.deepEqual(f.calls,[]);
    assert.equal(f.report().canResume,true);
    await f.change('resume');
    const run=await f.settle();
    assert.equal(run.goal.state,'passed',run.error);
    assert.deepEqual(f.calls,['write','review']);
    assert.equal(run.goal.remaining,run.goal.config.maxActions-2);
    assert.equal(await f.read(),f.initial);
    await f.reopen();
    assert.equal(f.report().canAdopt,true);
    await f.change('adopt');
    assert.equal(await f.read(),'完成');
    assert.deepEqual(f.calls,['write','review']);
    if(mode==='restored') assert.equal(await fs.readFile(path.join(f.root,'replacement',file.path),'utf8'),'另一个项目');
  });
}

function recoveryReports(f,canRetain) {
  for(const report of [f.report(),f.engine.threadDetail(f.ids.threadId).runs.at(-1).goal]) {
    assert.equal(report.canRetain,canRetain);
    assert.equal(report.canAdopt,false);
    assert.equal(report.canResume,false);
    assert.equal(report.canConfirm,false);
  }
}

test('rollback keeps a passed draft readable and lets the user retain it without adopting or trapping the conversation',async t=>{
  const f=await workspace(t);
  await f.start();
  const done=await f.settle();
  assert.equal(done.goal.state,'passed',done.error);
  const originalChecks=structuredClone(done.deliveryChecks);
  await f.reopen();
  f.engine.goalTrial=false;
  recoveryReports(f,true);
  const diff=await f.change('diff');
  assert.deepEqual(diff.files,[file.path]);
  await assert.rejects(f.change('adopt'));
  await assert.rejects(f.change('retain'));
  await f.change('retain',{confirmed:true});
  assert.ok(f.run().goal.retainedAt);
  assert.equal(f.run().goal.adoptedAt,undefined);
  assert.deepEqual(f.calls,['write','review']);
  assert.equal(await f.read(),f.initial);
  await f.reopen();
  f.engine.goalTrial=false;
  assert.ok(f.run().goal.retainedAt);
  assert.deepEqual(f.run().deliveryChecks,originalChecks);
  recoveryReports(f,false);
  const later=[];
  f.engine.adapters.runStep=async call=>{
    assert.equal(call.project,f.project);
    assert.equal(call.role.access,'read');
    call.beforePrompt(call.role);
    later.push(call.role.id);
    return {text:'只读说明。'};
  };
  const threadId=f.ids.threadId;
  f.ids=await f.engine.send({threadId,text:'@开发工程师 请只读说明原交付，禁止二次委派。'});
  assert.equal(f.ids.threadId,threadId);
  assert.equal((await f.settle()).state,'completed');
  assert.deepEqual(later,['developer']);
  assert.equal(await f.read(),f.initial);
});

test('rollback keeps old evidence but refuses fresh proof and resumed work, and still permits cancellation',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual)});
  const paused=await f.settle();
  assert.equal(f.report().canConfirm,true);
  const checks=structuredClone(paused.deliveryChecks);
  await f.reopen();
  f.engine.goalTrial=false;
  recoveryReports(f,false);
  await assert.rejects(f.change('confirm',{manual:{itemId:manual.id,state:'passed',note:'不能登记'}}));
  await assert.rejects(f.change('resume'));
  assert.deepEqual((await f.change('diff')).files,[file.path]);
  await f.change('cancel');
  assert.equal(f.run().goal.state,'cancelled');
  assert.deepEqual(f.run().deliveryChecks,checks);
  assert.deepEqual(f.calls,['write']);
  assert.equal(await f.read(),f.initial);
});

test('rollback still allows stopping an already queued goal while declining new long goals',async t=>{
  const f=await waiting(t);
  f.engine.goalTrial=false;
  await f.change('pause');
  assert.equal(f.run().goal.state,'paused');
  recoveryReports(f,false);
  await f.change('cancel');
  release(f);
  assert.equal(f.run().goal.state,'cancelled');
  await assert.rejects(f.start(),/隔离|开放/);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.engine.pending.length,0);
  assert.equal(await f.read(),f.initial);
});

test('rollback does not take away the existing bounded workflow goal or require a long-goal grant',async t=>{
  const f=await workspace(t);
  f.engine.goalTrial=false;
  const {version,durationMinutes,parallelism,decompose,...goal}=config();
  f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal:{...goal,maxRounds:2,maxReworks:1}});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(f.report().canAdopt,true);
  await f.change('adopt');
  assert.equal(await f.read(),'完成');
  assert.deepEqual(f.calls,['write','review']);
});
