'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {getTaskBoard}=require('../core/task-board.cjs');
const {runOutcome,withOutcome,recoverySummary}=require('../core/run-outcome.cjs');
const {summarize}=require('../core/history-projection.cjs');
const {finalDeliveryCopy}=require('../core/automation-delivery-preview.cjs');
const {withWriteVersion}=require('../core/project-verification.cjs');

const example=patch=>({id:'thread',project:'D:/shop',title:'商品搜索',runs:[{
  id:'current',state:'completed',prompt:'区分网络故障和空结果',createdAt:100,finishedAt:200,
  steps:[
    {id:'edit',kind:'work',roleId:'developer',access:'write',state:'completed',startedAt:102,finishedAt:150,output:'已调整提示'},
    {id:'read',kind:'review',roleId:'reviewer',access:'read',state:'completed',verdict:'pass',startedAt:175,finishedAt:199,output:'未发现问题。'},
  ],...patch,
}]});
const testRecord={id:'test',kind:'test',workbenchTest:true,exitCode:0,state:'passed',startedAt:152,finishedAt:165,scriptId:'npm:test'};
const page={id:'page',kind:'browser',state:'passed',startedAt:160,finishedAt:170};
const labels=outcome=>outcome.items.map(item=>item.label);

test('chat, completed board and copy agree on scope without altering the original reply',()=>{
  for(const [records,expected] of [
    [[],['审查通过','项目测试暂无回执']],
    [[page],['审查通过','项目测试暂无回执','浏览器验证通过']],
    [[testRecord,page],['审查通过','项目测试通过','浏览器验证通过']],
    [[{...testRecord,workbenchTest:false}],['审查通过','项目测试待核实']],
    [[{...testRecord,startedAt:115}],['审查通过','项目测试回执已过期']],
  ]) {
    const thread=example({verifications:records});
    const outcome=runOutcome(thread.runs[0]);
    const [board]=getTaskBoard([thread],{view:'completed'});
    const copy=finalDeliveryCopy(thread,'current',true);
    assert.deepEqual(labels(outcome),expected);
    assert.deepEqual(board.outcome,outcome);
    assert.deepEqual(copy.outcome,outcome);
    assert.equal(copy.output,'未发现问题。');
    assert.equal(finalDeliveryCopy(thread,'current').output,copy.output);
    for(const label of expected) assert.ok(withOutcome(copy.output,copy.outcome).includes(label));
  }
});

test('a missing or obsolete required test cannot be replaced by a browser or unrelated test success',async()=>{
  const {runStatusView}=await import('../ui/run-status-view.mjs');
  for(const record of [null,{...testRecord,required:true,preReview:{writeVersion:'older-write'}},
    {...testRecord,required:true,startedAt:110}]){
    const thread=example({requiredTest:'npm:test',verifications:[record,page,{...testRecord,id:'manual',scriptId:'npm:lint'}].filter(Boolean)});
    const [row]=getTaskBoard([thread]);
    assert.equal(row.panel,'verification');
    assert.equal(row.outcome.needsTest,true);
    assert.equal(row.outcome.items.find(item=>item.required).state,record?'stale':'missing');
    assert.equal(getTaskBoard([thread],{view:'completed'}).length,0);
    const projected=withWriteVersion(thread.runs[0]);
    const view=runStatusView({...thread,runs:[projected]});
    assert.equal(view.stageLabel,'待补项目测试');
    assert.equal(view.verificationTarget.recordId,record?.id);
    assert.deepEqual(row.outcome,runOutcome(projected));
  }
});

test('a later unrelated success does not hide a failure or promote it to a final copy',()=>{
  const thread=example({verifications:[{...testRecord,state:'failed',exitCode:2},page,
    {...testRecord,id:'lint',scriptId:'npm:lint'}]});
  const [board]=getTaskBoard([thread]);
  assert.equal(board.recordId,'test');
  assert.deepEqual(labels(board.outcome),['审查通过','项目测试失败','浏览器验证通过']);
  assert.equal(finalDeliveryCopy(thread,'current',true),null);
});

test('the recovery action targets only the failed review attempt and honors later rounds',()=>{
  const thread=example({state:'failed'});
  const run=thread.runs[0];
  Object.assign(run.steps[1],{state:'failed',attempt:3,verdict:undefined,failure:{kind:'network'}});
  const [board]=getTaskBoard([thread]);
  assert.equal(board.recovery.previous,'开发已完成');
  assert.equal(board.recovery.label,summarize(thread).latestProblem);
  assert.equal(board.recovery.label,recoverySummary(run).label);
  assert.equal(board.recovery.canRetry,true);
  assert.equal(board.recovery.stepId,'read');
  assert.equal(board.recovery.attempt,3);
  thread.runs.push({...example({}).runs[0],id:'newer'});
  assert.equal(getTaskBoard([thread]).some(row=>row.runId==='current' && row.recovery?.canRetry),false);
});
