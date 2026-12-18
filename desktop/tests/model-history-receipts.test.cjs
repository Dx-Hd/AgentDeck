'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {verifyDelivery,captureDeliveryBaseline}=require('../core/delivery-check.cjs');
const {assessCriteria}=require('../core/delivery-criteria.cjs');
const {EfficiencyIndex,firstCheck}=require('../core/efficiency.cjs');
const {evidenceRun,checklistRefs}=require('../core/project-evidence-view.cjs');
const {recommend}=require('../core/model-strategy-history.cjs');

const policy={replyContains:'收据 ABC'};
const choices=['alpha','beta'].map(model=>({choice:{provider:'codex',model}}));
const writer={roleId:'developer',access:'write',kind:'work'};
function record(acceptance=policy,output='收据 ABC') {
  const step={...writer,id:'answer',state:'completed',attempt:1,provider:'codex',confirmedModel:'beta',output,
    startedAt:11,finishedAt:20};
  return {id:'run',state:'completed',startedAt:10,finishedAt:30,steps:[step],acceptance,deliveryChecks:[]};
}
async function inspect(run,project=__dirname) {
  const answer=run.steps.at(-1);
  const proof=await verifyDelivery(project,run.acceptance,answer.output,run.deliveryBaseline);
  run.deliveryChecks.push({...proof,replyStepId:answer.id});
}

function compare(run,expected,project=__dirname) {
  const thread={id:'task',project,runs:[run]};
  const before=structuredClone(thread),store={threads:new Map([[thread.id,thread]])};
  const actual=evidenceRun(thread,run);
  const expectedKnown=Number(expected!=='unverified'),expectedPassed=Number(expected==='passed');
  assert.equal(firstCheck(actual),expected);
  const row=new EfficiencyIndex(store).query({groupBy:'project'}).rows[0];
  assert.deepEqual([row.samples,row.known,row.passed],[1,expectedKnown,expectedPassed]);
  const report=recommend(store,project,writer,'普通任务',choices,'quality').rows[1];
  assert.deepEqual([report.samples,report.known,report.passed],[1,expectedKnown,expectedPassed]);
  assert.deepEqual(thread,before);
}

test('contradictory legacy replies never qualify a model or turn a failed delivery into a pass',async()=>{
  const thread={id:'history',project:__dirname,runs:[]};
  for(let i=0;i<6;i++) {
    const run=record(policy,'还没有交付');
    run.id='r'+i;
    run.state='failed';
    await inspect(run);
    if(i<3) run.steps[0].confirmedModel='alpha';
    else run.deliveryChecks[0].state='passed';
    thread.runs.push(run);
  }
  const store={threads:new Map([[thread.id,thread]])};
  const result=recommend(store,thread.project,writer,'普通任务',choices,'quality');
  assert.equal(result.selected,null);
  assert.match(result.reason,/样本不足/);
  assert.deepEqual(result.rows.map(row=>[row.known,row.passed]),[[3,0],[0,0]]);
  const efficiency=new EfficiencyIndex(store).query({groupBy:'model'});
  assert.equal(efficiency.rows.find(row=>row.label.includes('beta')).passRate,null);
});

test('real single-reply results, sparse legacy rows and stale identifiers stay distinguishable',async()=>{
  for(const passed of [true,false]) {
    const run=record(policy,passed?'收据 ABC':'收据_DEF');
    await inspect(run);
    const state=passed?'passed':'failed';
    compare(run,state);
    const legacy=structuredClone(run);
    legacy.deliveryChecks=[{state,replyStepId:'answer',checkedAt:25}];
    delete legacy.steps[0].output;
    compare(legacy,state);
    for(const patch of [{replySHA256:'1'.repeat(64)},{replyStepId:'other'},{attempt:2},{runId:'other'},{kind:'file'},
      {threadId:'other'},{project:path.dirname(__dirname)},{replyMatched:!passed},{checkedAt:15},
      {failureKinds:passed?['reply']:[]},{failureKinds:['file']},{state:passed?'failed':'passed'}]) {
      const changed=structuredClone(run);
      Object.assign(changed.deliveryChecks[0],patch);
      compare(changed,'unverified');
    }
    run.steps[0].output+='（文字被替换）';
    compare(run,'unverified');
  }
});

test('combined file and reply receipts require consistent individual outcomes for both success and failure',async t=>{
  const project=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-history-proof-')));
  const file=path.join(project,'report.txt');
  t.after(async()=>{await fs.unlink(file);await fs.rmdir(project);});
  const spec={...policy,path:'report.txt',contains:'已核对',freshness:'changed'};
  await fs.writeFile(file,'原内容',{flag:'wx'});
  const baseline=await captureDeliveryBaseline(project,spec);
  for(const fileOK of [true,false]) for(const replyOK of [true,false]) {
    const run=record(spec,replyOK?'收据 ABC':'未完工');
    run.deliveryBaseline=baseline;
    await fs.writeFile(file,fileOK?'已核对':'缺少证明');
    await inspect(run,project);
    compare(run,fileOK && replyOK?'passed':'failed',project);
    for(const patch of [{fileState:fileOK?'failed':'passed'},{path:'wrong.txt'},{replyMatched:!replyOK},
      {replySHA256:'0'.repeat(64)},{failureKinds:['file','file']},{sha256:baseline.sha256}]) {
      const changed=structuredClone(run);
      Object.assign(changed.deliveryChecks[0],patch);
      compare(changed,'unverified',project);
    }
  }
});

test('reply remediation preserves a trusted failed first check and cannot rebind it to the new answer',async t=>{
  const project=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-history-repair-')));
  t.after(()=>fs.rmdir(project));
  for(const checklist of [false,true]) for(const recheck of [false,true]) {
    const spec=checklist?{version:1,items:[{...policy,id:'must',required:true,text:'提供收据',kind:'reply'}]}:policy;
    const run=record(spec,'尚未交付');
    const thread={id:'task',project,runs:[run]};
    const assess=async()=>{
      if(!checklist) return inspect(run,project);
      const proof=await assessCriteria(thread,run);
      run.deliveryChecks.push({...proof,replyStepId:run.steps.at(-1).id});
    };
    await assess();
    const first=run.deliveryChecks[0];
    assert.equal(first.state,'failed');
    if(recheck) {
      await delay(2);
      await assess();
      assert.ok(run.deliveryChecks.at(-1).checkedAt>first.checkedAt);
    }
    run.steps.push({...run.steps[0],id:'repair',access:'read',output:'收据 ABC',
      startedAt:Date.now(),finishedAt:Date.now(),
      deliveryRemediation:{stepId:'answer',checkAt:run.deliveryChecks.at(-1).checkedAt,scopes:['reply']}});
    await assess();
    assert.equal(run.deliveryChecks.at(-1).state,'passed');
    compare(run,'failed',project);
    assert.equal(evidenceRun(thread,run).deliveryChecks.at(-1).state,'passed');
    assert.deepEqual(checklistRefs(thread,run,first),[],'historical proof cannot validate the current revision');
    run.steps[0].output='收据 ABC';
    compare(run,'unverified',project);
  }
});
