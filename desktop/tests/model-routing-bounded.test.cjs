'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {workspace,config,proposal,review}=require('./fixtures/long-goal.cjs');
const {preview}=require('../core/model-routing.cjs');
const budget=require('../core/goal-cost.cjs');

const capped={provider:'offline-priced',model:'bounded',effort:''};
const free={provider:'codex',model:'included',effort:''};
const cap={version:1,enforcement:'hard',maxPerRequest:0.15,currency:'USD'};
const text='@开发工程师 只读核对此项目，不修改文件，禁止二次委派。';

// No adapter executable is installed. The mock records entry before checking
// the ceiling, so even an attempted call rejected at the bridge is visible.
async function setup(t,source='both') {
  const f=await workspace(t);
  const adapter={id:capped.provider,access:['read','write'],
    ...(['registration','both'].includes(source)?{costControl:cap}:{})};
  f.store.set('cliAdaptersV1',[adapter]);
  f.engine.tools=[adapter.id,free.provider].map(id=>({id,available:true,access:['read','write']}));
  f.opened=[];
  f.sent=[];
  f.catalog={provider:capped.provider,defaultModel:capped.model,models:[{id:capped.model,paid:true}],
    ...(['catalog','both'].includes(source)?{costControl:cap}:{})};
  const adapters=f.engine.adapters;
  adapters.meteredGoals=true;
  adapters.goalChargeBound=(role,goal)=>budget.bound(role.provider===adapter.id?adapter:null,goal);
  adapters.listModels=async({provider})=>{
    if(provider===adapter.id) return structuredClone(f.catalog);
    assert.equal(provider,free.provider);
    return {provider,defaultModel:free.model,models:[{id:free.model,...f.freeLimits},{id:'spare'}]};
  };
  adapters.runStep=async call=>{
    const {role,chargeLimit}=call;
    f.opened.push([role.id,role.model,chargeLimit]);
    if(role.provider===adapter.id && adapter.costControl && !chargeLimit)
      throw Error('计费适配器需要本次目标明确授权的费用硬上限，未发送。');
    call.beforePrompt({...role,...f.session});
    f.sent.push(role.model);
    if(f.unavailable===role.model) throw Error('model unavailable');
    if(f.fail) throw Error('permission denied');
    const response=call.schema?.properties?.approved?review():call.schema?.properties?.edits?proposal():
      {text:role.id==='manager'?JSON.stringify({items:['标题需要人工确认']}):'已核对。'};
    return {...response,confirmedModel:role.model,...(chargeLimit?{confirmedCost:{amount:0.11,currency:'USD'}}:{})};
  };
  adapters.runStep.reportsSubmission=true;
  f.configure=({first=capped,role='developer',manager=free,...patch}={})=>f.store.saveProjectTeam(f.project,{
    roleIds:['manager','developer'],profiles:{manager,developer:free,[role]:first},
    modelGroups:{[role]:{enabled:true,allowPaid:true,allowCrossProvider:true,maxRetries:1,autoFailover:true,
      candidates:[first===free?capped:free],...patch}},
  });
  f.preview=(patch={})=>preview(f.engine,{project:f.project,roleId:'developer',taskType:'只读任务',...patch});
  f.send=async options=>{
    f.ids=await f.engine.send({text,...options});
    return f.settle();
  };
  f.configure();
  return f;
}

for(const source of ['registration','catalog','both']) {
  test('a project paid grant alone cannot select a hard-capped adapter · '+source,async t=>{
    const f=await setup(t,source);
    f.configure({strategy:source==='catalog'?'economy':'fixed'});
    const choice=await f.preview();
    assert.deepEqual(f.opened,[]);
    const run=await f.send();
    assert.equal(run.state,'completed',run.error);
    assert.deepEqual(f.opened,[['developer',free.model,undefined]]);
    for(const decision of [choice,run.steps[0].modelDecision]) {
      assert.equal(decision.selected.model,free.model);
      assert.match(decision.skipped[0].detail,/费用硬上限/);
      assert.equal(decision.skipped[0].model,capped.model);
      assert.ok(!decision.recommendation?.rows.some(item=>item.provider===capped.provider));
      assert.match(decision.reason,/按顺序检查/);
    }
    assert.equal(run.steps[0].confirmedModel,choice.selected.model);
    assert.equal(run.steps[0].modelDecision.reason,choice.reason);
  });
}

for(const mode of ['disabled','provider','workspace','access']) {
  test('skipping an ineligible capped adapter preserves '+mode+' restrictions',async t=>{
    const f=await setup(t);
    f.configure({autoFailover:mode!=='disabled',allowCrossProvider:mode!=='provider'});
    if(mode==='workspace') f.freeLimits={workspace:f.root};
    if(mode==='access') f.freeLimits={access:['write']};
    const run=await f.send();
    assert.equal(run.state,'failed');
    assert.deepEqual(f.opened,[]);
    const {skipped,selected}=run.steps[0].modelDecision;
    assert.equal(selected,null);
    assert.match(skipped[0].detail,/费用硬上限/);
    if(mode==='disabled') assert.equal(skipped.length,1);
    else assert.equal(skipped[1].reason,mode);
  });
}

test('a first-round preference can fall back but a manual model retry cannot silently switch',async t=>{
  const f=await setup(t,'catalog');
  f.configure({first:free});
  const initial=await f.send({modelOverrides:{developer:capped}});
  assert.equal(initial.state,'completed',initial.error);
  assert.equal(initial.steps[0].modelDecision.skipped[0].origin,'round');
  assert.deepEqual(f.opened,[['developer',free.model,undefined]]);
  f.fail=true;
  const failed=await f.send();
  assert.equal(failed.state,'failed');
  f.fail=false;
  const step=failed.steps[0];
  f.engine.retry({...f.ids,stepId:step.id,expectedAttempt:step.attempt,modelOverride:capped});
  const retry=await f.settle();
  assert.equal(retry.state,'failed');
  assert.deepEqual(f.opened.map(call=>call[1]),[free.model,free.model]);
  assert.equal(retry.steps[0].modelDecision.selected,null);
  assert.match(retry.steps[0].modelDecision.skipped[0].detail,/费用硬上限/);
});

test('a manager cannot use a hard-capped adapter for checklist extraction',async t=>{
  const f=await setup(t,'catalog');
  f.configure({role:'manager'});
  const result=await f.engine.suggestCriteria({text:'标题需要人工确认',project:f.project});
  assert.deepEqual(result,['标题需要人工确认']);
  assert.deepEqual(f.opened,[['manager',free.model,undefined]]);
  assert.equal(f.store.threads.size,0);
});

test('a model failure skips the capped fallback without consuming a second retry or losing the original decision',async t=>{
  const f=await setup(t,'catalog');
  f.configure({first:free,candidates:[capped,{...free,model:'spare'}]});
  f.unavailable=free.model;
  const run=await f.send();
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(f.sent,[free.model,'spare']);
  const step=run.steps[0];
  assert.equal(step.attemptHistory[0].modelDecision.selected.model,free.model);
  assert.equal(step.modelDecision.selected.model,'spare');
  assert.match(step.modelDecision.skipped.find(item=>item.model===capped.model).detail,/费用硬上限/);
  assert.equal(run.recovery.used,1);
  assert.equal(run.recovery.events[0].to.model,'spare');
});

test('a newly reported hard limit stops a previously eligible session before prompt submission',async t=>{
  const f=await setup(t,'none');
  f.session={costControl:cap};
  const run=await f.send();
  assert.equal(run.state,'failed');
  assert.equal(f.opened.length,1);
  assert.deepEqual(f.sent,[]);
  assert.match(run.steps[0].modelDecision.blocked,/费用硬上限/);
  assert.equal(run.steps[0].modelDecision.submittedAt,undefined);
});

test('an unbounded goal uses the permitted fallback and does not pre-debit a forbidden call',async t=>{
  const f=await setup(t);
  await f.start();
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.goal.spent,0);
  assert.equal(run.goal.actions.length,2);
  assert.deepEqual(f.opened,[['developer',free.model,undefined],['manager',free.model,undefined]]);
  assert.match(run.steps[0].modelDecision.skipped[0].detail,/费用硬上限/);
  assert.equal(await f.read(),f.initial);
});

test('an explicitly authorized goal keeps its capped group and direct manager, with distinct reservations',async t=>{
  const f=await setup(t);
  f.configure({manager:capped});
  const goal={...config(),maxCost:0.3,allowMetered:true,costCurrency:'USD'};
  const {version,ticket}=f.engine.previewGoal(f.workflow,goal).billing;
  f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,costApproval:version,costTicket:ticket});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.goal.spent,0.3);
  assert.deepEqual(f.report().reportedCosts,[{amount:0.22,currency:'USD'}]);
  assert.deepEqual(f.opened.map(([role,model])=>[role,model]),[['developer',capped.model],['manager',capped.model]]);
  assert.equal(run.steps[0].modelDecision.selected.model,capped.model);
  assert.equal(run.steps[1].modelDecision,undefined);
  assert.deepEqual(f.opened.map(row=>row[2]),run.goal.actions.map(({id})=>({version:1,id,maximum:0.15,currency:'USD'})));
  assert.notEqual(f.opened[0][2].id,f.opened[1][2].id);
  assert.equal(await f.read(),f.initial);
});

test('non-capped paid candidates keep their existing project authorization rules',async t=>{
  const f=await setup(t,'none');
  assert.equal((await f.send()).steps[0].confirmedModel,capped.model);
  f.configure({allowPaid:false});
  const next=await f.send();
  assert.equal(next.steps[0].confirmedModel,free.model);
  assert.equal(next.steps[0].modelDecision.skipped[0].reason,'paid');
  assert.deepEqual(f.opened.map(call=>call[1]),[capped.model,free.model]);
});
