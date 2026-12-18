'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {workspace,file,config,proposal,review}=require('./fixtures/long-goal.cjs');
const budget=require('../core/goal-cost.cjs');

// Both the catalogue and the submission boundary are local. No CLI, account
// or external model is used. The original project and the allowed draft have
// different paths, just as in a direct, user-initiated workflow.
async function direct(t,{defaults=false,external=false,metered=false}={}) {
  const f=await workspace(t);
  const provider=external || metered?'fixture-cli':'codex';
  const cap={version:1,enforcement:'hard',currency:'USD',maxPerRequest:0.15};
  const adapter={id:provider,access:['read','write'],...(metered?{costControl:cap}:{})};
  if(provider!=='codex') f.store.set('cliAdaptersV1',[adapter]);
  const profile={provider,model:defaults?'':'intended',effort:defaults?'':'medium'};
  f.store.saveProjectTeam(f.project,{roleIds:['manager','developer'],profiles:{developer:profile,manager:profile}});
  f.engine.tools=[{id:provider,available:true,access:['read','write']}];
  f.probes=[];
  f.opened=[];
  f.sent=[];
  f.quota=[];
  f.catalogue={provider,defaultModel:'intended',defaultEffort:'medium',
    models:[{id:'intended',efforts:['medium','high'],defaultEffort:'medium',...(metered?{paid:true}:{})},{id:'other'}],
    ...(metered?{costControl:cap}:{})};
  const adapters=f.engine.adapters;
  adapters.meteredGoals=true;
  adapters.goalChargeBound=(_role,goal)=>budget.bound(adapter,goal);
  adapters.listModels=async request=>{
    f.probes.push(request.project);
    return {...structuredClone(f.catalogue),...f.catalogueAt?.(request)};
  };
  adapters.runStep=async call=>{
    const {role,project,chargeLimit}=call;
    f.opened.push({role:role.id,model:role.model,access:role.access,project,chargeLimit});
    const actual={sessionId:'fixture-session',model:'intended',effort:'medium',...(metered?{paid:true}:{}),
      ...f.session?.(call)};
    call.onUpdate({model:actual.model,effort:actual.effort});
    if(!f.omitCheck) call.beforePrompt(actual);
    f.sent.push(role.id);
    return {...(call.schema?.properties?.approved?review():proposal()),confirmedModel:actual.model,
      confirmedEffort:actual.effort,...(metered?{confirmedCost:{amount:0.11,currency:'USD'}}:{}),...f.response};
  };
  adapters.runStep.reportsSubmission=true;
  f.launch=async()=>{
    if(metered) {
      const goal={...config(),allowMetered:true,maxCost:0.3,costCurrency:'USD'};
      const {version,ticket}=f.engine.previewGoal(f.workflow,goal).billing;
      f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,costApproval:version,costTicket:ticket});
    } else await f.start();
    return f.settle();
  };
  return f;
}

async function notDelivered(f,run) {
  assert.equal(run.goal.state,'paused',run.error);
  assert.equal(f.report().canAdopt,false);
  assert.equal(run.goal.adoptedAt,undefined);
  assert.equal(run.deliveryChecks?.length || 0,0);
  assert.equal(await f.read(),f.initial);
  if(run.goal.directory) assert.equal(await fs.readFile(path.join(run.goal.directory,file.path),'utf8'),f.initial);
}

for(const defaults of [false,true]) test('direct goals keep the local '+(defaults?'CLI default':'chosen model')+
    ' and check read scope against the draft',async t=>{
  const f=await direct(t,{defaults});
  const team=f.store.projectTeam(f.project);
  f.catalogueAt=({project})=>({workspace:project,access:['read']});
  f.session=({project})=>({limits:{access:['read'],workspaces:[project]}});
  const run=await f.launch();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(f.report().canAdopt,true);
  assert.deepEqual(f.sent,['developer','manager']);
  assert.deepEqual(f.probes,[run.goal.directory,run.goal.directory]);
  assert.ok(f.opened.every(call=>call.project===run.goal.directory && call.project!==f.project && call.access==='read'));
  assert.ok(run.steps.every(step=>step.confirmedModel==='intended'));
  assert.deepEqual(f.store.projectTeam(f.project),team);
  assert.equal(await f.read(),f.initial);
});

for(const reason of ['paid','paid effort','wrong workspace','missing model','missing catalogue','external']) {
  test('direct goals never open the tool when the selected model is blocked · '+reason,async t=>{
    const f=await direct(t,{external:reason==='external'});
    const reader=f.catalogue.models[0];
    if(reason==='paid') reader.paid=true;
    if(reason==='paid effort') reader.effortLimits={medium:{requiresPayment:true}};
    if(reason==='wrong workspace') f.catalogue.workspace=f.project;
    if(reason==='missing model') f.catalogue.models.shift();
    if(reason==='missing catalogue') delete f.engine.adapters.listModels;
    const run=await f.launch();
    assert.deepEqual(f.opened,[]);
    assert.deepEqual(f.sent,[]);
    if(reason==='external') assert.deepEqual(f.probes,[]);
    assert.ok(!run.goal.actions.some(action=>action.dispatchedAt || action.costBound!=null));
    await notDelivered(f,run);
  });
}

for(const reason of ['access','unavailable','workspace','other folder','quota','nested paid','wrong model','wrong effort']) {
  test('direct goal validates the last session update before submitting · '+reason,async t=>{
    const f=await direct(t);
    f.session=()=>({
      access:{limits:{access:['write']}},unavailable:{limits:{available:false}},
      workspace:{limits:{workspaceAvailable:false}},'other folder':{limits:{workspaces:[f.project]}},
      quota:{limits:{quotaExhausted:true}},'nested paid':{limits:{paid:true}},
      'wrong model':{model:'other'},'wrong effort':{effort:'high'},
    })[reason];
    const run=await f.launch();
    assert.equal(f.opened.length,1);
    assert.deepEqual(f.sent,[]);
    assert.equal(run.goal.spent,0);
    await notDelivered(f,run);
  });
}

for(const reason of ['absent check','wrong model','wrong effort']) {
  test('a disputed direct goal receipt keeps the actual charge and cannot apply edits · '+reason,async t=>{
    const f=await direct(t);
    const cost={amount:0.08,currency:'USD'};
    f.omitCheck=reason==='absent check';
    f.response={confirmedCost:cost,...(reason==='wrong model'?{confirmedModel:'other'}:{}),
      ...(reason==='wrong effort'?{confirmedEffort:'high'}:{})};
    const run=await f.launch();
    assert.deepEqual(f.sent,['developer']);
    assert.equal(run.goal.actions.length,1);
    assert.ok(run.goal.actions[0].dispatchedAt);
    assert.deepEqual(run.goal.actions[0].actualCost,cost);
    assert.deepEqual(run.steps[0].confirmedCost,cost);
    assert.doesNotMatch(run.error,/未发送|未派发|未提交/);
    await notDelivered(f,run);
    await f.reopen();
    assert.deepEqual(f.run().goal.actions[0].actualCost,cost);
    assert.deepEqual(f.sent,['developer']);
  });
}

test('a directly approved hard limit still charges each selected role once and preserves the actual bill',async t=>{
  const f=await direct(t,{metered:true});
  const run=await f.launch();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(f.sent,['developer','manager']);
  assert.equal(run.goal.spent,0.3);
  assert.equal(f.report().canAdopt,true);
  assert.deepEqual(f.opened.map(call=>call.chargeLimit.id),run.goal.actions.map(action=>action.id));
  assert.ok(f.opened.every(call=>call.chargeLimit.maximum===0.15 && call.chargeLimit.currency==='USD'));
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.22}]);
  assert.equal(await f.read(),f.initial);
});

for(const mode of ['exhausted','unknown','late decrease','session','sufficient']) {
  test('direct Codex goals check current quota in the draft and preserve the original project floor · '+mode,async t=>{
    const f=await direct(t);
    const floor=['exhausted','unknown'].includes(mode)?0:60;
    if(floor) f.store.saveProjectTeam(f.project,{...f.store.projectTeam(f.project),
      antigravityQuotaFallback:{provider:'codex',model:'other',effort:'',codexReservePercent:floor}});
    f.engine.adapters.readCodexRateLimits=async()=>assert.fail('只能通过本机模拟额度入口读取');
    f.engine.readAutomationQuota=async(_signal,reserve,_binary,project)=>{
      f.quota.push({reserve,project});
      if(mode==='unknown') return {status:'unknown'};
      const remainingPercent=mode==='exhausted'?0:mode==='late decrease' && f.quota.length>1?59:80;
      return {status:'ready',aboveReserve:remainingPercent>reserve,windows:[{remainingPercent}]};
    };
    if(mode==='session') f.session=()=>({limits:{remainingPercent:60}});
    const run=await f.launch();
    assert.ok(f.quota.length>0);
    assert.ok(f.quota.every(read=>read.reserve===floor && read.project===run.goal.directory));
    if(mode==='unknown' || mode==='sufficient') {
      assert.equal(run.goal.state,'passed',run.error);
      assert.deepEqual(f.sent,['developer','manager']);
      assert.equal(f.report().canAdopt,true);
    } else {
      assert.equal(f.opened.length,mode==='session'?1:0);
      assert.deepEqual(f.sent,[]);
      await notDelivered(f,run);
    }
  });
}

test('the final quota read cannot mark an unavailable tool as dispatched before it opens',async t=>{
  const f=await direct(t);
  f.store.saveProjectTeam(f.project,{...f.store.projectTeam(f.project),
    antigravityQuotaFallback:{provider:'codex',model:'other',effort:'',codexReservePercent:60}});
  f.engine.adapters.readCodexRateLimits=async()=>assert.fail('只能使用本地额度记录');
  f.engine.readAutomationQuota=async(_signal,reserve)=>{
    f.quota.push(reserve);
    if(f.quota.length===2) f.engine.tools[0].available=false;
    return {status:'ready',aboveReserve:true,windows:[{remainingPercent:75}]};
  };
  const run=await f.launch();
  assert.deepEqual(f.quota,[60,60]);
  assert.deepEqual(f.opened,[]);
  assert.deepEqual(f.sent,[]);
  assert.equal(run.goal.actions.length,1);
  assert.equal(run.goal.actions[0].dispatchedAt,undefined);
  assert.equal(run.goal.actions[0].costBound,undefined);
  assert.equal(run.goal.remaining,run.goal.config.maxActions-1);
  await notDelivered(f,run);
});
