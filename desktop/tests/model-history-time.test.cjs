'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EfficiencyIndex}=require('../core/efficiency.cjs');
const {recommend}=require('../core/model-strategy-history.cjs');

const writer={roleId:'developer',kind:'work',access:'write'};
const choices=['alpha','beta'].map(model=>({choice:{provider:'codex',model}}));
const candidate=(model='beta')=>({...writer,id:'work',state:'completed',startedAt:100,finishedAt:101,attempt:1,
  provider:'codex',confirmedModel:model,confirmedCost:{amount:model==='alpha'?4:1,currency:'USD'},output:'已收到'});
const sample=(step,patch={})=>({id:'run',state:'completed',createdAt:50,startedAt:100,finishedAt:300,steps:[step],
  acceptance:{replyContains:'已收到'},deliveryChecks:[{replyStepId:step.id,state:'passed',checkedAt:310}],...patch});
function history(runs) {
  const row={id:'sample',runs:runs.map((run,i)=>({...run,id:'run-'+i})),project:__dirname};
  const store={threads:new Map([[row.id,row]])};
  return {report:new EfficiencyIndex(store),choose:strategy=>recommend(store,row.project,writer,'普通任务',choices,strategy)};
}

test('future steps cannot win the speed strategy, even when each has a positive elapsed time',t=>{
  t.mock.method(Date,'now',()=>1000);
  const runs=[];
  for(let i=0;i<3;i++) {
    runs.push(sample({...candidate('alpha'),finishedAt:200}));
    runs.push(sample({...candidate(),startedAt:2000,finishedAt:2001}));
  }
  const {choose}=history(runs);
  const result=choose('speed');
  assert.equal(result.selected,null);
  assert.match(result.reason,/样本不足/);
  assert.deepEqual(result.rows.map(row=>[row.samples,row.durationSamples,row.medianMs]),[[3,3,100],[3,0,null]]);
  assert.equal(choose('economy').selected.model,'beta');
});

test('step timing uses the round bounds and one query clock without discarding independent evidence',t=>{
  let reads=0;
  t.mock.method(Date,'now',()=>{reads++;return 1000;});
  for(const [step,run] of [
    [{startedAt:99},{}],[{finishedAt:301},{}],[{startedAt:-1},{}],[{finishedAt:99},{}],
    [{finishedAt:1001},{finishedAt:1001}],[{finishedAt:1001},{finishedAt:undefined}],
    [{},{createdAt:110}],[{},{startedAt:undefined,createdAt:101}],
  ]) {
    const {choose}=history([sample({...candidate(),...step},run)]);
    const row=choose('speed').rows[1];
    assert.deepEqual([row.samples,row.durationSamples,row.medianMs,row.costSamples,row.medianCost],[1,0,null,1,1]);
  }
  const old=sample(candidate(),{startedAt:undefined,finishedAt:undefined,createdAt:undefined});
  const valid=sample({...candidate(),startedAt:100,finishedAt:300});
  const tied=sample({...candidate(),startedAt:100,finishedAt:100});
  const rows=[old,valid,tied].map(run=>({...run,deliveryChecks:[],acceptance:null}));
  const {choose}=history(rows);
  reads=0;
  const row=choose('speed').rows[1];
  assert.deepEqual([row.samples,row.durationSamples,row.medianMs],[3,3,1]);
  assert.equal(reads,1);
  const independent=history([sample({...candidate(),startedAt:99})]).choose('quality').rows[1];
  assert.deepEqual([independent.passed,independent.known,independent.durationSamples,independent.costSamples],[1,1,0,1]);
});

test('retry timings respect adjacent attempts and count a model at most once per round',t=>{
  t.mock.method(Date,'now',()=>1000);
  const prior={...candidate(),state:'failed',finishedAt:180};
  const current={...candidate(),attempt:2,attemptHistory:[prior],startedAt:180,finishedAt:200};
  const same=history([sample(current)]).choose('speed').rows[1];
  assert.deepEqual([same.samples,same.known,same.durationSamples,same.medianMs,same.costSamples],[1,0,1,20,1]);
  const old={...candidate('alpha'),finishedAt:180};
  const different={...current,attemptHistory:[old]};
  const both=history([sample(different)]).choose('speed').rows;
  assert.deepEqual(both.map(row=>[row.samples,row.medianMs]),[[1,80],[1,20]]);
  const overlap=history([sample({...different,startedAt:179})]).choose('speed').rows;
  assert.deepEqual(overlap.map(row=>[row.durationSamples,row.costSamples]),[[0,1],[0,1]]);
});

test('cached dashboard durations follow clock changes and keep valid finish times at the boundary',t=>{
  let at=299;
  t.mock.method(Date,'now',()=>at);
  const {report}=history([sample(candidate(),{deliveryChecks:[],acceptance:null})]);
  const read=()=>report.query({groupBy:'model'}).rows[0];
  for(const [now,expected] of [[299,null],[300,200],[301,200],[250,null],[320,200]]) {
    at=now;
    const row=read();
    assert.deepEqual([row.samples,row.durationSamples,row.medianMs,row.cost],[1,expected==null?0:1,expected,1]);
  }
  const {report:invalid}=history([sample(candidate(),{startedAt:-1}),sample(candidate(),{startedAt:20,createdAt:25})]);
  assert.equal(invalid.query({groupBy:'model'}).rows[0].durationSamples,0);
});
