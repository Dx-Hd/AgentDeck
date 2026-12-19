'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createQuotaReader,antigravityQuota,claudeQuota}=require('../core/account-quota.cjs');
const now=Date.parse('2026-12-18T01:00:00Z');
const future='2026-12-18T05:00:00Z';
const group=(name,values)=>({name,buckets:values.map(([window,remaining_fraction,reset_time])=>({window,remaining_fraction,reset_time}))});
const agy=(...groups)=>antigravityQuota({status:'SUCCESS',command:{data:{groups}}},now);
const account={agent:'claude',active:true,on:true,user:'private',windows:[
  {name:'5h',remaining:0,resetsAt:future},{name:'Weekly',used:23.5},{name:'On-demand',text:true,remaining:100}
]};
test('Antigravity groups stay independent and percentages are fractions',()=>{
  const q=agy(group('Gemini Models',[['weekly',.7676,future],['5h',0]]),group('Claude and GPT models',[['5h',1]]));
  assert.equal(q.status,'ready');
  assert.deepEqual(q.windows.map(w=>[w.group,w.label,Number(w.remainingPercent.toFixed(2)),w.resetsAt]),[
    ['Gemini Models','每周',76.76,Date.parse(future)/1000],['Gemini Models','5 小时',0,null],['Claude and GPT models','5 小时',100,null]]);
});
test('invalid, missing and expired readings never become 0 or 100',()=>{
  assert.equal(agy(group('Test',[['5h',null],['weekly','1'],['5h',1.2],['5h',.2,'bad'],['weekly',.9,'2020-10-11']])).status,'invalid');
  assert.equal(claudeQuota([{...account,windows:[{name:'7d',used:110},{name:'5h',remaining:50,resetsAt:'2020-10-11'}]}],now).status,'missing');
});
test('Claude only displays active subscription windows and omits account identity',()=>{
  const other={...account,agent:'codex'};
  assert.equal(claudeQuota([other],now).status,'missing');
  assert.equal(claudeQuota([{...account,active:false}],now).status,'missing');
  assert.equal(claudeQuota([account,account],now).status,'ambiguous');
  assert.equal(claudeQuota([{...account,error:'private'}],now).status,'failed');
  const q=claudeQuota([account,other],now);
  assert.deepEqual(q.windows.map(w=>[w.label,w.remainingPercent]),[['5 小时',0],['每周',76.5]]);
  assert.ok(!JSON.stringify(q).includes('private'));
});
test('each refresh rechecks eligibility, coalesces parallel requests and discards obsolete responses',async()=>{
  const id='claude-code',tool={id,path:'local',available:true},engine={tools:[tool]};
  let calls=0;
  const reader=createQuotaReader(async()=>claudeQuota(++calls===1?[]:[account],now));
  assert.equal(reader.read(engine,'unknown').status,'unavailable');
  const first=reader.read(engine,id);
  assert.equal(reader.read(engine,id),first);
  assert.equal((await first).status,'missing');
  assert.equal((await reader.read(engine,id)).status,'ready');
  const pending=reader.read(engine,id);engine.tools=[{...tool}];
  assert.equal((await pending).status,'cancelled');
  const last=reader.read(engine,id);reader.cancel();
  assert.equal((await last).status,'cancelled');
});
