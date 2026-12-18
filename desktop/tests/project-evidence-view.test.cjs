'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');
const {taskEntry,latestTasks}=require('../core/device-actions.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');
const {captureCriteria,assessCriteria}=require('../core/delivery-criteria.cjs');
const {evidenceRun,checklistRefs}=require('../core/project-evidence-view.cjs');

function inspect(thread) {
  const store={threads:new Map([[thread.id,thread]]),removedProjects:[]};
  const engine={store};
  const feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({})});
  const [board]=feed.teamActivity({view:'projects'}).rows;
  const [metrics]=feed.efficiencyReport({groupBy:'project'}).rows;
  const session={projectKey:projectTeamKey(thread.project),key:Buffer.alloc(32),permissions:{details:true}};
  const phone=taskEntry(engine,session,'local-fixture',thread,thread.runs[0]);
  return {board,metrics,phone};
}

async function fixture(t,draft=false) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-evidence-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const project=path.join(root,'origin'),directory=path.join(root,'draft');
  await fs.mkdir(project);
  await fs.mkdir(directory);
  const run={id:'run-1',state:'completed',startedAt:Date.now(),steps:[],
    acceptance:{version:1,items:[{id:'required',kind:'file',path:'expected.txt',contains:'after',
      freshness:'changed',text:'核对原文',required:true}]}};
  if(draft) run.goal={directory,state:'passed',round:1,config:{},files:['expected.txt'],draftVersion:'f'.repeat(64)};
  const thread={id:'thread-1',project,runs:[run]};
  const source=draft?{...thread,project:directory}:thread;
  const file=path.join(source.project,'expected.txt');
  await fs.writeFile(file,'before');
  run.deliveryBaseline=await captureCriteria(source,run);
  await fs.writeFile(file,'after');
  run.steps=[{id:'writer',roleId:'developer',kind:'work',attempt:1,access:draft?'read':'write',state:'completed',
    output:'本机原文',startedAt:run.startedAt,finishedAt:Date.now()}];
  const receipt=await assessCriteria(source,run);
  assert.equal(receipt.state,'passed');
  run.deliveryChecks=[receipt];
  run.finishedAt=Date.now();
  return thread;
}

test('project comparison, efficiency and mobile details reject the same stale acceptance without altering the archived run',async t=>{
  const original=await fixture(t);
  const valid=inspect(original);
  assert.equal(valid.board.metrics.passRate,1);
  assert.equal(valid.metrics.known,1);
  assert.equal(valid.phone.checked.passed,1);
  for(const kind of ['path','baseline','revision','workspace','hash','attempt','freshness','duplicate','project','role-output']) {
    const thread=structuredClone(original);
    const run=thread.runs[0],proof=run.deliveryChecks[0],file=proof.items[0];
    if(kind==='path') file.path='other.txt';
    if(kind==='baseline') run.deliveryBaseline.items[0].sha256='a'.repeat(64);
    if(kind==='revision') proof.revision='a'.repeat(64);
    if(kind==='workspace') file.workspaceVersion='wrong';
    if(kind==='hash') delete file.sha256;
    if(kind==='attempt') file.attempt=2;
    if(kind==='freshness') file.freshness='unchanged';
    if(kind==='duplicate') proof.items.push({...file});
    if(kind==='project') thread.project=path.join(path.dirname(thread.project),'other');
    if(kind==='role-output') run.steps[0].output='replaced';
    const before=structuredClone(thread);
    const {board,metrics,phone}=inspect(thread);
    assert.equal(board.review,1,kind);
    for(const result of [metrics,board.metrics]) {
      assert.equal(result.known,0,kind);
      assert.equal(result.passRate,null,kind);
      assert.equal(result.unverified,1,kind);
    }
    assert.deepEqual(phone.checked,{passed:0,failed:0,unverified:1},kind);
    assert.equal(phone.details.checks[0].state,'unverified',kind);
    assert.deepEqual(phone.actions,[]);
    assert.deepEqual(thread,before,kind);
  }
});

test('draft checks stay on the draft until adoption and missing performance bindings cannot report success',async t=>{
  const thread=await fixture(t,true);
  const {board,metrics,phone}=inspect(thread);
  assert.equal(board.adopt,1);
  assert.equal(metrics.passRate,null);
  assert.equal(phone.details.changes.scope,'draft');
  assert.equal(phone.details.checks[0].state,'passed');
  const [run]=thread.runs;
  assert.equal(checklistRefs(thread,run,run.deliveryChecks[0]).length,1);
  run.goal.config.performance={scriptId:'node:test',samples:3,minImprovementPercent:1};
  const stale=inspect(thread);
  assert.equal(stale.board.adopt,0);
  assert.equal(stale.phone.checked.passed,0);
  assert.equal(stale.phone.details.report.state,'unverified');
  assert.equal(stale.phone.details.checks[0].state,'unverified');
});

test('legacy labels do not acquire new evidence and an explicitly mismatched historical target cannot be reused',()=>{
  const condition={id:'manual',kind:'manual',required:true,text:'已核对'};
  const run={id:'old',state:'completed',steps:[],acceptance:{version:1,items:[condition]},
    deliveryChecks:[{state:'passed',items:[{id:'manual',state:'passed',manualNote:'原始记录'}]}]};
  const thread={id:'history',project:'D:/version-one',runs:[run]};
  assert.equal(evidenceRun(thread,run),run);
  assert.deepEqual(checklistRefs(thread,run,run.deliveryChecks[0]),[]);
  Object.assign(condition,{kind:'file',path:'expected.txt',freshness:'changed'});
  Object.assign(run.deliveryChecks[0].items[0],{path:'wrong.txt',kind:'file'});
  assert.equal(inspect(thread).phone.details.checks[0].state,'unverified');
});

test('a device reads at most its 30 latest tasks, leaving other projects and older conversations cold',()=>{
  const cold=new Map(),loads=[];
  for(let i=0;i<50;i++) {
    const id='task-'+i;
    cold.set(id,{id,project:i%4?'D:/first/shop':'D:/second/shop',updatedAt:i,latestRunState:'completed'});
  }
  const threads={cold,keys:()=>cold.keys(),get(id){
    loads.push(id);
    return {...cold.get(id),runs:[{id:'r-'+id,state:'completed'}]};
  }};
  const tasks=latestTasks({store:{threads}},{projectKey:projectTeamKey('D:/first/shop')});
  assert.equal(tasks.length,30);
  assert.equal(loads.length,30);
  assert.ok(loads.every(id=>cold.get(id).project==='D:/first/shop'));
  assert.equal(tasks[0].thread.id,'task-49');
});

test('an unrelated test or a zero-case local process cannot make a required check successful on a phone',()=>{
  const run={id:'test',state:'completed',steps:[],requiredTest:'node:test'};
  const thread={id:'history',project:'D:/fixture',runs:[run]};
  const record={kind:'test',workbenchTest:true,state:'passed',exitCode:0,startedAt:100,finishedAt:110,id:'result'};
  for(const required of [true,false]) {
    run.verifications=[{...record,scriptId:'npm:lint',required}];
    assert.equal(inspect(thread).phone.checked.unverified,1);
    assert.equal(inspect(thread).metrics.known,0);
  }
  for(const scriptId of ['python:unittest','go:test']) {
    run.requiredTest=scriptId;
    run.verifications=[{...record,scriptId,required:true,localTest:{complete:false,passed:0}}];
    assert.equal(inspect(thread).phone.checked.unverified,1);
    assert.equal(inspect(thread).metrics.known,0);
  }
});

test('a draft performance comparison needs the unchanged measurements and the final same-round test receipt',async t=>{
  const {ProjectCommands,isTestProcessResult}=require('../core/project-commands.cjs');
  const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
  const {prepareDraft,inspectDraft,applyEdits,testDraft}=require('../core/goal-workspace.cjs');
  const {goalKey}=require('../core/workflow-goal.cjs');
  const {verificationBinding,verificationSeal}=require('../core/delivery-criteria.cjs');
  const {savedReviewWorkspaceKey}=require('../core/saved-review-files.cjs');
  const metrics=require('../core/goal-performance.cjs');
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-view-performance-')));
  const commands=new ProjectCommands({testTimeoutMs:30000});
  t.after(async()=>{await commands.close();await fs.rm(root,{recursive:true,force:true,maxRetries:4});});
  const project=path.join(root,'origin'),proposals=new ProposalWorkspaces(path.join(root,'data'));
  await fs.mkdir(project);
  const paths=['delay.cjs'],id='performance-check',scriptId='node:test';
  await fs.writeFile(path.join(project,paths[0]),'module.exports = 900;\n');
  await fs.writeFile(path.join(project,'timing.test.cjs'),[
    "const test=require('node:test');",
    "test('timing fixture',async()=>require('node:timers/promises').setTimeout(require('./delay.cjs')));",
  ].join('\n'));
  const {directory,baseline}=await prepareDraft(proposals,id,project,paths);
  const inspectCopy=()=>inspectDraft(proposals,id,project,paths,baseline);
  const original=await inspectCopy();
  const goal={directory,baseline,originVersion:original.version,originContent:original.contentVersion,
    config:{performance:{scriptId,samples:3,minImprovementPercent:5}},round:1,state:'passed',files:paths};
  const run={goal,id,startedAt:Date.now(),state:'completed',steps:[],verifications:[],
    acceptance:{version:1,items:[{id:'test',kind:'test',scriptId,required:true,text:'时长回归'}]}};
  goal.binding=goalKey(run);
  const thread={id:'history',project,runs:[run]},target={...thread,project:directory};
  for(const round of [0,1]) {
    if(round) await applyEdits(directory,paths,[{path:paths[0],content:'module.exports = 1;\n'}]);
    const view=await inspectCopy();
    Object.assign(goal,{draftVersion:view.version,contentVersion:view.contentVersion});
    const workspace=await savedReviewWorkspaceKey(directory);
    for(let i=0;i<4;i++) {
      const result=await testDraft(commands,directory,scriptId);
      assert.equal(isTestProcessResult(result),true);
      assert.equal(result.state,'passed',result.log);
      const record={id:'test-'+round+'-'+i,kind:'test',goalRound:round,...result,workbenchTest:true};
      record.criteriaBinding=verificationSeal(verificationBinding(target,run,record,workspace),record);
      metrics.capture(run,record,result,i);
      run.verifications.push(record);
    }
  }
  const proof=metrics.attach(run,await assessCriteria(target,run));
  assert.equal(proof.state,'passed',proof.performance.detail);
  run.deliveryChecks=[proof];
  run.finishedAt=Date.now();
  const current=inspect(thread);
  assert.equal(current.phone.details.checks[0].state,'passed');
  assert.equal(current.board.adopt,1);
  assert.equal(current.metrics.passRate,null);
  for(const drift of ['measurement','id','round','missing']) {
    const copy=structuredClone(thread),history=copy.runs[0],latest=history.deliveryChecks[0];
    if(drift==='measurement') latest.performance.after.medianMs++;
    if(drift==='id') latest.items[0].verificationId='test-1-2';
    if(drift==='round') history.goal.round=2;
    if(drift==='missing') history.verifications.pop();
    assert.equal(inspect(copy).phone.details.checks[0].state,'unverified',drift);
  }
});
