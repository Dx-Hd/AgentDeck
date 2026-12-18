'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {workspace,file,manual,acceptance,proposal,review,config}=require('./fixtures/long-goal.cjs');
const {goalMarkdown,goalReport}=require('../core/workflow-goal.cjs');
const {bound}=require('../core/goal-cost.cjs');

const other={...manual,id:'other',text:'核对图标'};
const confirm=(f,item,state='passed')=>f.change('confirm',{manual:{itemId:item.id,state,note:'仅本机留存的核对细节'}});
const markdown=f=>goalMarkdown(f.thread(),f.run(),f.engine);
const stored=f=>f.store.readArchivedThread(f.ids.threadId).runs[0];

test('two manual decisions update the paused report and its export without rewriting the first check or dispatching a review',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual,other)});
  await f.settle();
  const initial=stored(f);
  const first=f.report();
  assert.ok(first.canConfirm && first.canResume);
  assert.equal(first.canResumeNow,false);
  assert.deepEqual(first.rounds[0].missingItems,[manual.text,other.text]);
  await assert.rejects(f.change('resume'),/待人工确认/);
  await confirm(f,manual);
  const partial=f.report();
  assert.ok(partial.canConfirm && !partial.canResumeNow);
  assert.deepEqual(partial.todo,[other.text]);
  assert.match(partial.next,/人工/);
  assert.deepEqual(partial.rounds[0].missing,[other.id]);
  assert.deepEqual(partial.rounds[0].missingItems,[other.text]);
  assert.equal(partial.rounds[0].state,'unverified');
  assert.match(markdown(f),/缺证项 · 核对图标/);
  await assert.rejects(f.change('resume'),/待人工确认/);
  await confirm(f,other);
  const ready=f.report();
  assert.equal(ready.state,'paused');
  assert.equal(ready.canAdopt,false);
  assert.equal(ready.canConfirm,false);
  assert.equal(ready.canResumeNow,true);
  assert.equal(ready.rounds[0].state,'passed');
  assert.deepEqual(ready.rounds[0].missingItems,[]);
  assert.deepEqual(ready.rounds[0].failedItems,[]);
  assert.equal(ready.rounds[0].signature,initial.goal.rounds[0].signature);
  assert.match(ready.todo[0],/恢复/);
  assert.match(ready.next,/恢复/);
  assert.deepEqual(f.engine.goalOverview({project:f.project,state:'pending'}).rows,[ready]);
  const text=markdown(f);
  assert.doesNotMatch(text,/缺证项|仅本机留存的核对细节/);
  assert.match(text,/人工操作 · 确认 · 由用户确认显示 · 通过/);
  assert.match(text,/人工操作 · 确认 · 核对图标 · 通过/);
  const updated=stored(f);
  assert.equal(updated.deliveryChecks.length,3);
  assert.deepEqual(updated.deliveryChecks[0],initial.deliveryChecks[0]);
  assert.deepEqual(updated.goal.rounds,initial.goal.rounds);
  assert.deepEqual(updated.goal.actions,initial.goal.actions);
  assert.equal(updated.goal.remaining,initial.goal.remaining);
  await f.reopen();
  assert.deepEqual(f.report(),ready);
  assert.equal(markdown(f),text);
  assert.deepEqual(stored(f),updated);
  assert.deepEqual(f.calls,['write']);
  await f.change('resume');
  await f.settle();
  assert.deepEqual(f.calls,['write','review']);
  assert.equal(f.report().canAdopt,true);
  assert.equal(f.report().canResumeNow,false);
  assert.deepEqual(stored(f).deliveryChecks[0],initial.deliveryChecks[0]);
  assert.equal(await f.read(),f.initial);
});

test('a failed manual item remains a failure, optional evidence never blocks resumption and expiry keeps the corrected history',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual,{...other,required:false})});
  await f.settle();
  await confirm(f,manual,'failed');
  const paused=f.report();
  assert.equal(paused.state,'paused');
  assert.equal(paused.rounds[0].state,'failed');
  assert.deepEqual(paused.rounds[0].failed,[manual.id]);
  assert.deepEqual(paused.rounds[0].failedItems,[manual.text]);
  assert.deepEqual(paused.rounds[0].missingItems,[]);
  assert.deepEqual(paused.todo,[manual.text]);
  assert.ok(paused.canResumeNow && paused.canConfirm && !paused.canAdopt);
  assert.match(markdown(f),/失败项 · 由用户确认显示/);
  t.mock.timers.enable({apis:['Date'],now:paused.endsAt});
  const late=f.report();
  assert.ok(!late.canConfirm && !late.canResume && !late.canResumeNow);
  assert.match(late.next,/截止/);
  assert.deepEqual(late.rounds,paused.rounds);
  assert.deepEqual(f.calls,['write']);
});

test('a corrupted manual receipt cannot become a pass in the current round readout',async t=>{
  const f=await workspace(t);
  await f.start({acceptance:acceptance(file,manual)});
  await f.settle();
  await confirm(f,manual);
  const copy=structuredClone(f.thread());
  const run=copy.runs[0];
  run.deliveryChecks.at(-1).items[1].manualNote='被更改的证据';
  const projection=goalReport(copy,run,f.engine);
  assert.equal(projection.items[1].state,'unverified');
  assert.equal(projection.rounds[0].state,'unverified');
  assert.ok(projection.rounds[0].missingItems.includes(manual.text));
  assert.equal(projection.canResumeNow,false);
  assert.equal(projection.canAdopt,false);
  assert.deepEqual(f.calls,['write']);
});

for(const partial of [false,true]) test('an altered manual failure cannot be re-signed by '+(partial?'confirming a different item':'resuming the goal'),async t=>{
  const f=await workspace(t);
  await f.start({acceptance:partial?acceptance(file,manual,other):acceptance(file,manual)});
  await f.settle();
  await confirm(f,manual,'failed');
  const thread=f.store.readArchivedThread(f.ids.threadId);
  const previous=thread.runs[0].deliveryChecks;
  previous.at(-1).items[1].state='passed';
  await f.reopen(thread);
  assert.equal(f.report().items[1].state,'unverified');
  if(partial) {
    await confirm(f,other);
    assert.equal(f.report().items[2].state,'passed');
    assert.equal(f.report().items[1].state,'unverified');
    assert.equal(stored(f).deliveryChecks.at(-1).items[1].manualNote,undefined);
  }
  await assert.rejects(f.change('resume'),/待人工确认/);
  assert.deepEqual(stored(f).deliveryChecks.slice(0,previous.length),previous);
  assert.equal(f.report().canAdopt,false);
  assert.equal(f.report().canResumeNow,false);
  assert.deepEqual(f.calls,['write']);
  await confirm(f,manual);
  await f.change('resume');
  await f.settle();
  assert.equal(f.report().canAdopt,true);
  assert.deepEqual(f.calls,['write','review']);
  assert.equal(await f.read(),f.initial);
});

test('confirming a later repair updates only the matching round and preserves its earlier failure',async t=>{
  const f=await workspace(t);
  let writes=0;
  f.handler=kind=>kind==='review'?review():proposal(++writes===1?'初稿':'完成');
  await f.start({acceptance:acceptance(file,manual)});
  await f.settle();
  await confirm(f,manual);
  await f.change('resume');
  await f.settle();
  const before=f.report();
  assert.equal(before.round,2);
  assert.deepEqual(before.rounds[0].failedItems,[file.text]);
  assert.equal(before.canResumeNow,false);
  assert.deepEqual(before.rounds[1].missingItems,[manual.text]);
  const history=stored(f).goal.rounds;
  await confirm(f,manual);
  const ready=f.report();
  assert.deepEqual(ready.rounds[0],before.rounds[0]);
  assert.equal(ready.rounds[1].state,'passed');
  assert.deepEqual(ready.rounds[1].missingItems,[]);
  assert.deepEqual(stored(f).goal.rounds,history);
  assert.equal(ready.canResumeNow,true);
  assert.equal(ready.canAdopt,false);
  assert.deepEqual(f.calls,['write','review','write']);
  await f.change('resume');
  await f.settle();
  assert.deepEqual(f.calls,['write','review','write','review']);
  assert.equal(f.report().canAdopt,true);
});

async function priced(t,{maxCost,alternative,check=true}) {
  const f=await workspace(t);
  const make=(id,maxPerRequest)=>({id,access:['read','write'],
    costControl:{version:1,enforcement:'hard',currency:'USD',maxPerRequest}});
  const primary=make('manual-primary',0.15),offers=[primary];
  const choice=provider=>({provider,model:'local',effort:''});
  const team={roleIds:['manager','developer'],profiles:{developer:choice(primary.id),manager:choice(primary.id)}};
  if(alternative!=null) {
    const second=make('manual-secondary',alternative);
    offers.push(second);
    team.modelGroups={manager:{enabled:true,maxRetries:1,allowPaid:true,allowCrossProvider:true,candidates:[choice(second.id)]}};
  }
  f.store.set('cliAdaptersV1',offers);
  f.store.saveProjectTeam(f.project,team);
  const offer=id=>offers.find(entry=>entry.id===id);
  const adapters=f.engine.adapters;
  adapters.meteredGoals=true;
  adapters.goalChargeBound=(role,goal)=>bound(offer(role.provider),goal);
  adapters.listModels=async({provider})=>({provider,defaultModel:'local',costControl:offer(provider).costControl,
    models:[{id:'local',paid:true}]});
  adapters.runStep=async call=>{
    const {role,chargeLimit}=call;
    call.beforePrompt(role);
    f.calls.push([role.id,role.provider,chargeLimit.maximum]);
    return {...(role.id==='manager'?review():proposal()),confirmedModel:role.model,
      confirmedCost:{amount:Math.min(0.12,chargeLimit.maximum),currency:'USD'}};
  };
  adapters.runStep.reportsSubmission=true;
  f.engine.tools=offers.map(({id,access})=>({id,access,available:true}));
  const goal={...config(),maxCost,allowMetered:true,costCurrency:'USD',acceptance:check?acceptance(file,manual):acceptance(file)};
  const {version,ticket}=f.engine.previewGoal(f.workflow,goal).billing;
  f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,costApproval:version,costTicket:ticket});
  await f.settle();
  return f;
}

for(const [maxCost,alternative] of [[0.15,undefined],[0.299999,undefined],[0.2,0.050001]])
test('a ceiling of '+maxCost+' keeps manual evidence available but cannot spend a review action',async t=>{
  const f=await priced(t,{maxCost,alternative});
  const before=f.report();
  assert.equal(before.spent,0.15);
  assert.ok(before.canConfirm && !before.canResume && !before.canResumeNow);
  await confirm(f,manual);
  const saved=stored(f),record=f.report();
  assert.equal(record.state,'paused');
  assert.equal(record.items[1].state,'passed');
  assert.equal(record.reviewBudgetBlocked,true);
  assert.equal(record.canResume,false);
  assert.equal(record.canResumeNow,false);
  assert.equal(record.canAdopt,false);
  assert.ok(record.todo.some(text=>/费用.*复核/.test(text)));
  assert.match(record.next,/费用.*复核/);
  assert.doesNotMatch(record.next,/请恢复/);
  assert.deepEqual(record.reportedCosts,[{amount:0.12,currency:'USD'}]);
  assert.equal(record.remaining,before.remaining);
  await f.reopen();
  assert.deepEqual(f.report(),record);
  for(let i=0;i<2;i++) await assert.rejects(f.change('resume'),/费用.*复核/);
  assert.deepEqual(stored(f),saved);
  assert.deepEqual(f.calls,[['developer','manual-primary',0.15]]);
  assert.equal(await f.read(),f.initial);
});

test('a review with no affordable signed offer does not consume an action on automatic progression',async t=>{
  const f=await priced(t,{maxCost:0.2,check:false});
  const record=f.report();
  assert.equal(record.state,'paused');
  assert.match(record.reason,/费用.*复核/);
  assert.equal(record.canResumeNow,false);
  assert.deepEqual(record.actions.map(row=>row.kind),['work']);
  assert.equal(record.remaining,record.config.maxActions-1);
  assert.deepEqual(f.calls,[['developer','manual-primary',0.15]]);
});

for(const [maxCost,alternative] of [[0.3,undefined],[0.2,0.05],[0.15,0]]) {
  test('an approved review still fits its exact reservation · '+maxCost,async t=>{
    const f=await priced(t,{maxCost,alternative});
    await confirm(f,manual);
    assert.ok(f.report().canResumeNow);
    await f.change('resume');
    await f.settle();
    const record=f.report();
    assert.equal(record.state,'passed',record.reason);
    assert.equal(record.spent,maxCost);
    assert.equal(record.canAdopt,true);
    assert.deepEqual(record.actions.map(row=>row.costBound),[0.15,alternative ?? 0.15]);
    assert.deepEqual(f.calls,[['developer','manual-primary',0.15],
      ['manager',alternative==null?'manual-primary':'manual-secondary',alternative ?? 0.15]]);
    assert.equal(await f.read(),f.initial);
  });
}
