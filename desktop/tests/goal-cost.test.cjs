'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {mkdirSync,renameSync,writeFileSync}=require('node:fs');
const path=require('node:path');
const {workspace,config,until,acceptance,file,manual,proposal,review}=require('./fixtures/long-goal.cjs');
const {createProviders}=require('../core/providers.cjs');
const {Automations}=require('../core/automations.cjs');
const {prepareGoal}=require('../core/goal-execution.cjs');
const {goalMarkdown}=require('../core/workflow-goal.cjs');
const budget=require('../core/goal-cost.cjs');

const limited={maxCost:0.3,allowMetered:true,costCurrency:'USD'};
const cap={version:1,enforcement:'hard',maxPerRequest:0.15,currency:'USD'};

// The fixture is a local native Node subprocess. All amounts are synthetic,
// sent only through the isolated adapter protocol, never a model endpoint.
async function fixture(t) {
  const f=await workspace(t);
  const executable=path.join(f.root,'bounded.cjs'),settings=path.join(f.root,'scenario.json');
  await fs.writeFile(executable,[
    "const fs=require('node:fs'),path=require('node:path');",
    "const {protocol,method,params}=JSON.parse(fs.readFileSync(0,'utf8'));",
    "const scenario=JSON.parse(fs.readFileSync(path.join(__dirname,'scenario.json'),'utf8'));",
    "let result;",
    "if(method==='describe') result={id:'offline-bounded',defaultModel:'isolated',access:['read','write'],",
    "  models:[{id:'isolated',paid:true}],costControl:scenario.cap};",
    "else if(method==='reserveCharge'){",
    "  const {chargeLimit,requestHash}=params;",
    "  if('prompt' in params || 'project' in params || 'sessionId' in params || !/^[a-f0-9]{64}$/.test(requestHash)) throw Error('unsafe preflight');",
    "  result={...chargeLimit,scope:'request',enforcement:'hard',requestHash,expiresAt:Date.now()+30000,...scenario.grant};",
    "  fs.writeFileSync(path.join(__dirname,chargeLimit.id+'.reserve'),JSON.stringify(result),{flag:'wx'});",
    "}",
    "else if(method==='run') {",
    "  const charge=params.chargeLimit;",
    "  if(!charge || params.access!=='read') throw new Error('missing cap');",
    "  const history=path.join(__dirname,'executed.jsonl');",
    "  const prior=scenario.replay && fs.existsSync(history) && JSON.parse(fs.readFileSync(history,'utf8').split('\\n')[0]);",
    "  fs.appendFileSync(history,JSON.stringify({charge,id:params.role.id})+'\\n');",
    "  if(charge.version===2){",
    "    const {grant,...original}=params;",
    "    const stored=JSON.parse(fs.readFileSync(path.join(__dirname,charge.id+'.reserve')));",
    "    const hash=require('node:crypto').createHash('sha256').update(JSON.stringify(original)).digest('hex');",
    "    if(!grant || grant.requestHash!==hash || hash!==stored.requestHash || grant.expiresAt!==stored.expiresAt || Date.now()>=stored.expiresAt) throw Error('unreserved');",
    "  }",
    "  if(scenario.fail) throw new Error('fixture disconnect');",
    "  const answer=params.outputSchema?.properties?.edits?{summary:'完成',edits:[{path:'title.txt',content:'完成'}]}:{approved:true,detail:'已对照回执'};",
    "  result={access:'read',text:JSON.stringify(answer),model:params.model,chargeId:scenario.wrongId?'other':charge.id};",
    "  if(!scenario.noPrice) result.confirmedCost={amount:scenario.amount ?? 0.12,currency:scenario.currency || 'USD'};",
    "  if(prior) result.chargeId=prior.charge.id;",
    "  if(scenario.managerCost && params.role.id==='manager') result.confirmedCost=scenario.managerCost;",
    "  if(params.grant) Object.assign(result,{settlement:'confirmed',requestHash:params.grant.requestHash},scenario.response);",
    "} else throw new Error('unexpected method');",
    "const json=JSON.stringify({protocol,ok:true,result});",
    "console.log(method==='run' && scenario.literal ? json.replace('\\\"amount\\\":0.12','\\\"amount\\\":'+scenario.literal) : json);",
  ].join('\n'),{flag:'wx'});
  f.scenario=data=>fs.writeFile(settings,JSON.stringify({cap,...data}));
  f.executed=async()=>{
    const text=await fs.readFile(path.join(f.root,'executed.jsonl'),'utf8').catch(error=>{if(error.code!=='ENOENT') throw error;return '';});
    return text.split('\n').filter(Boolean).map(line=>JSON.parse(line));
  };
  await f.scenario({});
  const adapters=f.engine.adapters=createProviders(f.store,{probeBuiltins:async()=>[]});
  f.def={schemaVersion:1,protocol:'agentdeck-cli-v1',id:'offline-bounded',name:'隔离计费试验',
    executable:process.execPath,args:[executable],access:['read','write']};
  await adapters.installProvider(f.def);
  for(const id of ['manager','developer']) f.store.updateRole({id,provider:f.def.id,model:'isolated'});
  f.preview=goal=>{
    const {version,ticket}=f.engine.previewGoal(f.workflow,goal).billing;
    return {costApproval:version,costTicket:ticket};
  };
  f.start=async patch=>{
    const goal={...config(),...patch};
    f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,...f.preview(goal)});
    return f.ids;
  };
  return f;
}

function scheduling(f,t) {
  const manager=f.scheduler=new Automations({store:f.store,resolveWorkflow:async()=>structuredClone(f.workflow),
    approveCost:(workflow,goal)=>prepareGoal(f.engine,workflow,goal)?.billing?.version,
    consumeCost:(version,ticket)=>f.engine.consumeCost(version,ticket),
    dispatch:input=>f.engine.dispatchWorkflow(input)});
  f.engine.automationCostGrant=(source,version)=>manager.rules.some(rule=>rule.id===source.id && rule.costApproval===version &&
    rule.costClaim===source.occurrence && rule.goal?.allowMetered);
  f.engine.pauseGoalRule=id=>manager.toggle(id,false);
  f.engine.isAutomationPaused=id=>!manager.get(id).enabled;
  f.rule={enabled:true,name:'本次隔离试验',project:f.project,workflow:{id:f.workflow.id,values:{}},goal:{...config(),...limited},
    schedule:{type:'manual'}};
  if(f.engine.adapters.meteredGoals) Object.assign(f.rule,f.preview(f.rule.goal));
  t.after(async()=>{await manager.stop();});
  return manager;
}

test('the hard price contract never rounds up an overrun or accepts an estimate',()=>{
  assert.deepEqual(budget.control(cap),cap);
  assert.equal(budget.total([0.1,0.2]),0.3);
  for(const patch of [{enforcement:'estimate'},{currency:'usd'},{maxPerRequest:0.0000001},{maxPerRequest:-1},
    {maxPerRequest:Infinity},{version:2},{taxExcluded:true}]) assert.throws(()=>budget.control({...cap,...patch}),/上限/);
  assert.ok(Number.isNaN(budget.bound({costControl:cap},{...limited,version:2,costCurrency:'CNY'})));
});

const microCap={version:2,enforcement:'hard',scope:'request',currency:'USD',maxPerRequest:0.00000351};
const microGoal={...limited,maxCost:0.00000702,maxRequestCost:0.00000351};
async function tiny(t,patch={}) {
  const f=await fixture(t);
  await f.scenario({cap:microCap,amount:0.0000035,managerCost:{currency:'USD',amount:1e-8},...patch});
  await f.engine.adapters.installProvider(f.def);
  return f;
}

test('eight decimal request receipts and exact reservations survive restart without changing v1',async t=>{
  const f=await tiny(t);
  await f.start(microGoal);
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.goal.spent,0.00000702);
  assert.deepEqual((await f.executed()).map(({charge})=>[charge.version,charge.maximum]),[[2,0.00000351],[2,0.00000351]]);
  assert.deepEqual(run.goal.actions.map(row=>row.actualCost.amount),[0.0000035,1e-8]);
  assert.ok(f.report().canAdopt);
  await f.reopen();
  f.engine.adapters=createProviders(f.store,{probeBuiltins:async()=>[]});
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.00000351}]);
  assert.equal(f.report().canAdopt,true);
  assert.match(goalMarkdown(f.thread(),f.run()),/单次费用上限 0\.00000351 USD/);
  assert.equal(await f.read(),f.initial);
});

test('a per-request fence blocks larger offers and cannot be raised using a prior approval',async t=>{
  const f=await tiny(t);
  for(const maxRequestCost of [0,0.00000350,0.000003511,0.00000703,-1,null,'0.00000351'])
    assert.throws(()=>f.preview({...config(),...microGoal,maxRequestCost}),/单次费用上限/);
  const goal={...config(),...microGoal};
  const before=f.preview(goal);
  await assert.rejects(f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,
    goal:{...goal,maxRequestCost:0.00000352},...before}));
  assert.deepEqual(await f.executed(),[]);
  await f.start({...microGoal,maxCost:0.00000701});
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.spent,0.00000351);
  assert.equal((await f.executed()).length,1);
});

test('monthly limits, quotes, expired or mismatched grants never receive a run request',async t=>{
  for(const patch of [{scope:'month'},{enforcement:'estimate'},{scope:undefined},{maxPerRequest:1e-9}])
    assert.throws(()=>budget.control({...microCap,...patch}));
  const f=await tiny(t);
  for(const grant of [{scope:'monthly'},{id:'wrong'},{requestHash:'old'},{expiresAt:1},{maximum:0.00000352},{currency:'EUR'}]) {
    await f.scenario({cap:microCap,grant});
    await f.start(microGoal);
    const run=await f.settle();
    assert.equal(run.goal.state,'paused');
    assert.equal(f.report().canAdopt,false);
    assert.equal(run.goal.spent,0.00000351);
    assert.deepEqual(await f.executed(),[]);
  }
});

test('estimates, foreign request digests and unrepresentable receipts remain unverified',async t=>{
  const f=await tiny(t);
  let count=0;
  for(const change of [{response:{settlement:'estimated'}},{response:{requestHash:'wrong'}},
    {response:{confirmedCost:{amount:0.0000035,currency:'USD',estimated:true}}},
    {literal:'1e-400'},{literal:'0.0000035000000000000001'},{literal:'0.000003501'}]) {
    await f.scenario({cap:microCap,...change});
    await f.start(microGoal);
    const run=await f.settle();
    assert.equal(run.goal.state,'paused');
    assert.deepEqual(f.report().reportedCosts,[]);
    assert.equal(f.report().canAdopt,false);
    assert.equal((await f.executed()).length,++count);
  }
});

test('a registered offline CLI enforces a pre-debited ceiling across a write proposal and an independent review',async t=>{
  const f=await fixture(t);
  const prepared=prepareGoal(f.engine,f.workflow,{...config(),...limited});
  assert.equal(prepared.billing.participants.length,2);
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  const history=await f.executed();
  assert.deepEqual(history.map(row=>row.id),['developer','manager']);
  assert.deepEqual(history.map(row=>row.charge.id),run.goal.actions.map(action=>action.id));
  assert.equal(new Set(history.map(row=>row.charge.id)).size,2);
  for(const {charge} of history) assert.deepEqual(charge,{version:1,id:charge.id,maximum:0.15,currency:'USD'});
  assert.equal(run.goal.spent,0.3);
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.24}]);
  assert.match(goalMarkdown(f.thread(),run),/0.24 USD/);
  assert.equal(await f.read(),'待办');
  assert.ok(f.report().canAdopt);
});

test('no actual provider request can run before valid cap, assignment, currency and payment consent are known',async t=>{
  const f=await fixture(t);
  for(const patch of [{allowMetered:false},{allowMetered:undefined},{costCurrency:'EUR'},{costCurrency:''},{maxCost:0.02}])
    await assert.rejects(f.start({...limited,...patch}));
  f.store.updateRole({id:'manager',provider:'codex',model:'unknown'});
  await assert.rejects(f.start(limited),/硬上限/);
  assert.deepEqual(await f.executed(),[]);
});

test('a changed offer is rejected before run, unverifiable charges stop before a second dispatch',async t=>{
  for(const mode of ['increased','missing','foreign','over','currency','connection']) await t.test(mode,async t=>{
    const f=await fixture(t);
    const changes={increased:{cap:{...cap,maxPerRequest:0.16}},missing:{noPrice:true},foreign:{wrongId:true},
      over:{amount:3},currency:{currency:'EUR'},connection:{fail:true}};
    await f.scenario(changes[mode]);
    await f.start(limited);
    const run=await f.settle();
    assert.equal(run.goal.state,'paused',run.error);
    assert.equal((await f.executed()).length,mode==='increased'?0:1);
    assert.equal(run.goal.actions.length,1);
    assert.equal(f.report().canAdopt,false);
    assert.equal(f.report().canResume,false);
    assert.equal(await f.read(),'待办');
    if(mode==='over') assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:3}]);
    if(mode==='foreign') assert.deepEqual(f.report().reportedCosts,[]);
  });
});

test('one metered automation authority is consumed once, including concurrent clicks, scheduler ticks and restart',async t=>{
  const f=await fixture(t);
  const service=scheduling(f,t);
  const rule=await service.save(f.rule);
  const operation=service.run(rule.id);
  await assert.rejects(service.run(rule.id),/结束|授权/);
  f.ids=await operation;
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(run.source.costApproval,rule.costApproval);
  assert.equal(service.get(rule.id).costClaim,run.source.occurrence);
  assert.equal(service.get(rule.id).nextAt,null);
  assert.equal(service.get(rule.id).enabled,false);
  await assert.rejects(service.run(rule.id),/授权/);
  await assert.rejects(service.toggle(rule.id,true),/授权/);
  await assert.rejects(service.save({...f.rule,id:rule.id}),/授权/);
  await service.tick();
  await service.stop();
  await f.reopen();
  const again=scheduling(f,t);
  await again.tick();
  await assert.rejects(again.run(rule.id),/授权/);
  assert.equal((await f.executed()).length,2);
});

test('a rule does not inherit a new adapter registration after authorization',async t=>{
  const f=await fixture(t);
  const service=scheduling(f,t);
  const rule=await service.save(f.rule);
  await f.engine.adapters.installProvider(f.def);
  await assert.rejects(service.run(rule.id),/授权|执行配置/);
  await until(()=>!service.get(rule.id).pending,'计费记录已收尾');
  await assert.rejects(service.run(rule.id),/授权/);
  assert.equal((await f.executed()).length,0);
});

test('old or absent preview approvals cannot authorize new rates, matching direct and scheduled callers',async t=>{
  const f=await fixture(t);
  const service=scheduling(f,t);
  const input={project:f.project,workflow:f.workflow,goal:f.rule.goal};
  await assert.rejects(f.engine.dispatchWorkflow(input),/预览/);
  await assert.rejects(service.save({...f.rule,costApproval:undefined}),/预览/);
  const original=f.rule.costApproval;
  await f.engine.adapters.installProvider(f.def);
  await assert.rejects(f.engine.dispatchWorkflow({...input,costApproval:original}),/预览/);
  await assert.rejects(service.save(f.rule),/预览/);
  assert.deepEqual(await f.executed(),[]);
  assert.equal(service.rules.length,0);
  assert.equal(f.store.threads.size,0);
});

function replaceProject(f) {
  const previous=path.join(f.root,'previous');
  assert.equal(f.project,path.join(f.root,'fixture'));
  renameSync(f.project,previous);
  mkdirSync(f.project);
  writeFileSync(f.filePath,'新项目',{flag:'wx'});
}

test('a paid goal preview belongs to the physical project that was reviewed',async t=>{
  for(const mode of ['direct','save automation','run automation']) await t.test(mode,async t=>{
    const f=await fixture(t),service=scheduling(f,t);
    const {costApproval,costTicket,goal}=f.rule;
    const rule=mode==='run automation'?await service.save(f.rule):null;
    replaceProject(f);
    const launch=mode==='direct'?f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,costApproval,costTicket}):
      rule?service.run(rule.id):service.save(f.rule);
    await assert.rejects(launch,/目录|授权|预览/);
    assert.equal(f.store.threads.size,0);
    assert.equal(service.rules.length,rule?1:0);
    assert.deepEqual(await f.executed(),[]);
    assert.equal(await f.read(),'新项目');
    const fresh=f.preview(goal);
    assert.notEqual(fresh.costApproval,costApproval);
    await assert.rejects(f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,
      costApproval:fresh.costApproval,costTicket}),/预览|过期|使用/);
    f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,...fresh});
    const run=await f.settle();
    assert.equal(run.goal.state,'passed',run.error);
    assert.equal(run.goal.spent,0.3);
    assert.equal((await f.executed()).length,2);
    assert.equal(await f.read(),'新项目');
  });
});

test('a scheduled occurrence cannot spend a saved one-time approval on another checkout',async t=>{
  const f=await fixture(t),service=scheduling(f,t);
  const rule=await service.save({...f.rule,schedule:{type:'interval',minutes:1}});
  replaceProject(f);
  service.now=()=>rule.nextAt;
  await service.tick();
  await service.tick();
  const recorded=service.get(rule.id);
  assert.equal(recorded.pending,null);
  assert.equal(recorded.history.length,1);
  const [entry]=recorded.history;
  assert.equal(entry.state,'failed');
  assert.match(entry.error,/目录|授权/);
  assert.equal(entry.occurrence,'schedule:'+rule.nextAt);
  assert.equal(recorded.costClaim,entry.occurrence);
  assert.equal(recorded.nextAt,null);
  assert.ok(!entry.threadId && !entry.runId);
  assert.equal(f.store.threads.size,0);
  assert.deepEqual(await f.executed(),[]);
  assert.equal(await f.read(),'新项目');
});

test('replacing a directory while preparing the offer prevents issuing the ticket',async t=>{
  const f=await fixture(t);
  const prior=f.engine.adapters.goalChargeBound;
  let changed=false;
  f.engine.adapters.goalChargeBound=(profile,config)=>{
    if(!changed) {replaceProject(f);changed=true;}
    return prior(profile,config);
  };
  assert.throws(()=>f.preview({...config(),...limited}),/计费授权.*目录/);
  assert.ok(changed);
  assert.equal(f.engine.costTickets.size,0);
  assert.equal(f.store.threads.size,0);
  assert.deepEqual(await f.executed(),[]);
});

test('moving the project after reservation stops submission without freeing the confirmed bound',async t=>{
  const f=await fixture(t);
  const runStep=f.engine.adapters.runStep;
  let previous;
  f.engine.adapters.runStep=Object.assign(async call=>{
    const record=f.store.readArchivedThread(f.ids.threadId).runs[0];
    assert.equal(record.goal.spent,0.15);
    previous=record.goal.actions[0];
    assert.ok(previous.dispatchedAt && previous.costBound===0.15);
    replaceProject(f);
    return runStep(call);
  },runStep);
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused',run.error);
  assert.equal(run.goal.actions[0].id,previous.id);
  assert.equal(run.goal.spent,0.15);
  assert.equal(run.goal.actions[0].costBound,0.15);
  assert.equal(run.goal.actions[0].dispatchedAt,previous.dispatchedAt);
  assert.equal(f.report().canResume,false);
  assert.equal(f.report().canAdopt,false);
  assert.deepEqual(await f.executed(),[]);
  assert.equal(await f.read(),'新项目');
});

test('a directory change during charge preflight cannot create a reservation or issue a request',async t=>{
  const f=await fixture(t);
  const prior=f.engine.adapters.goalChargeBound;
  let changed=false;
  f.engine.adapters.goalChargeBound=(profile,config)=>{
    const bound=prior(profile,config);
    if(config.billing && !changed) {
      changed=true;
      replaceProject(f);
    }
    return bound;
  };
  await f.start(limited);
  const run=await f.settle();
  assert.ok(changed);
  assert.equal(run.goal.state,'paused',run.error);
  assert.equal(run.goal.spent,0);
  assert.ok(run.goal.actions.every(item=>item.costBound==null && !item.dispatchedAt));
  assert.equal(f.report().canAdopt,false);
  assert.deepEqual(await f.executed(),[]);
  assert.equal(await f.read(),'新项目');
});

test('a legacy offer can show its settled receipts but cannot authorize another request',async t=>{
  const f=await fixture(t);
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  const historic=structuredClone(run.goal);
  delete historic.config.billing.directory;
  assert.throws(()=>budget.authorization(f.engine,historic,run.steps[0],historic.actions[0],f.project),/目录|授权/);
  assert.deepEqual(budget.reportedCosts(historic),[{amount:0.24,currency:'USD'}]);
  assert.equal(historic.spent,0.3);
  assert.equal((await f.executed()).length,2);
});

test('registered paid calls cannot bypass their hard ceiling through non-metered goals or a later no-pay policy',async t=>{
  const f=await fixture(t);
  f.ids=await f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal:config()});
  const first=await f.settle();
  assert.equal(first.goal.state,'paused');
  assert.match(first.error,/费用硬上限/);
  f.engine.setProjectBusy(f,true);
  await f.start(limited);
  await f.store.saveProjectTeam(f.project,{roleIds:['manager','developer'],modelGroups:{
    developer:{enabled:true,maxRetries:1,allowPaid:false,allowCrossProvider:false,
      candidates:[{provider:f.def.id,model:'isolated',effort:''}]}}});
  f.engine.setProjectBusy(f,false);
  f.engine.pump();
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.equal(f.report().canAdopt,false);
  assert.deepEqual(await f.executed(),[]);
});

for(const mode of ['direct','scheduled','mixed']) test('one preview cannot authorize concurrent '+mode+' launches',async t=>{
  const f=await fixture(t);
  const service=scheduling(f,t);
  const {costTicket,costApproval,goal}=f.rule;
  const direct=()=>f.engine.dispatchWorkflow({project:f.project,workflow:f.workflow,goal,costApproval,costTicket});
  const create=()=>service.save(f.rule);
  const results=await Promise.allSettled([mode==='scheduled'?create():direct(),mode==='direct'?direct():create()]);
  const done=results.filter(row=>row.status==='fulfilled');
  assert.equal(done.length,1);
  assert.match(results.find(row=>row.status==='rejected').reason.message,/过期|已使用/);
  assert.equal(service.rules.length+f.store.threads.size,1);
  if(service.rules.length) {
    assert.equal(JSON.stringify(service.rules).includes(costTicket),false);
    f.ids=await service.run(service.rules[0].id);
  } else f.ids=done[0].value;
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.ok(!JSON.stringify(run).includes(costTicket));
  await assert.rejects(direct(),/过期|已使用/);
  assert.equal((await f.executed()).length,2);
});

test('a zero ceiling cannot turn into a paid call through an unmetered path',async t=>{
  const f=await fixture(t);
  await f.scenario({cap:{...cap,maxPerRequest:0},amount:0.01});
  await f.engine.adapters.installProvider(f.def);
  await assert.rejects(f.engine.adapters.runStep({project:f.project,role:f.store.findRole('developer'),prompt:'仅检查。'}),/硬上限/);
  assert.equal((await f.executed()).length,0);
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.actions.length,1);
  assert.equal((await f.executed())[0].charge.maximum,0);
  assert.equal(f.report().canAdopt,false);
});

test('three exact decimal charges match the reservation, review report, Markdown and reopened ledger',async t=>{
  const f=await fixture(t);
  await f.scenario({cap:{...cap,maxPerRequest:0.1},amount:0.1});
  await f.engine.adapters.installProvider(f.def);
  await f.start({...limited,decompose:true});
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual((await f.executed()).map(item=>item.charge.maximum),[0.1,0.1,0.1]);
  assert.equal(run.goal.spent,0.3);
  const first=f.report(),markdown=goalMarkdown(f.thread(),run);
  await f.reopen();
  const again=f.report();
  assert.equal(again.spent,0.3);
  assert.deepEqual(again.reportedCosts,first.reportedCosts);
  assert.deepEqual(first.reportedCosts,[{amount:0.3,currency:'USD'}]);
  assert.match(markdown,/0\.3 USD/);
  assert.doesNotMatch(markdown,/0\.3000000/);
  assert.equal(goalMarkdown(f.thread(),f.run()),markdown);
  assert.equal((await f.executed()).length,3);
});

test('a settlement below the protocol precision is unknown, not an actual charge in reports or model history',async t=>{
  const f=await fixture(t);
  await f.scenario({amount:0.0000001});
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.spent,0.15);
  assert.equal((await f.executed()).length,1);
  assert.equal(f.report().canResume,false);
  assert.deepEqual(f.report().reportedCosts,[]);
  assert.equal(run.goal.actions[0].actualCost,undefined);
  assert.equal(run.steps[0].confirmedCost,undefined);
  assert.doesNotMatch(goalMarkdown(f.thread(),run),/1e-7|0\.0000001/);
});

for(const scenario of ['replay','currency']) test('a second '+scenario+' receipt never releases the original reservation or permits adoption',async t=>{
  const f=await fixture(t);
  await f.scenario(scenario==='replay'?{replay:true}:{managerCost:{amount:0.000001,currency:'EUR'}});
  await f.start(limited);
  const run=await f.settle();
  assert.equal(run.goal.state,'paused');
  const requests=await f.executed();
  assert.equal(requests.length,2);
  assert.notEqual(requests[0].charge.id,requests[1].charge.id);
  assert.equal(run.goal.spent,0.3);
  const expected=[{currency:'USD',amount:0.12}];
  if(scenario==='currency') expected.push({currency:'EUR',amount:0.000001});
  assert.deepEqual(f.report().reportedCosts,expected);
  await f.reopen();
  const report=f.report();
  assert.deepEqual(report.reportedCosts,expected);
  assert.equal(report.spent,0.3);
  assert.equal(report.canResume,false);
  assert.equal(report.canAdopt,false);
  assert.equal((await f.executed()).length,2);
  assert.equal(await f.read(),'待办');
});

test('a duplicate archived charge cannot increase the reported total or authorize adoption',async t=>{
  const f=await fixture(t);
  await f.start(limited);
  await f.settle();
  const original=f.report();
  assert.equal(original.canAdopt,true);
  const checkpoint=f.store.readArchivedThread(f.ids.threadId),goal=checkpoint.runs[0].goal;
  goal.actions.push(structuredClone(goal.actions[0]));
  goal.remaining--;
  await f.reopen(checkpoint);
  const after=f.report();
  assert.equal(after.canAdopt,false);
  assert.deepEqual(after.reportedCosts,original.reportedCosts);
  assert.equal(after.spent,original.spent);
  assert.equal(after.costReview,true);
  assert.match(goalMarkdown(f.thread(),f.thread().runs[0]),/预扣记录待核对/);
  const conflict=f.store.readArchivedThread(f.ids.threadId);
  conflict.runs[0].goal.actions.at(-1).actualCost.amount=0.02;
  await f.reopen(conflict);
  assert.equal(f.report().canAdopt,false);
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.12}]);
  assert.equal((await f.executed()).length,2);
});

test('a completed goal loses adoption authority when archived charges no longer match the approved attempts',async t=>{
  const f=await fixture(t);
  await f.start(limited);
  await f.settle();
  const pristine=f.store.readArchivedThread(f.ids.threadId);
  await f.reopen(pristine);
  assert.equal(f.report().canAdopt,true);
  const allowed=[];
  const mutations={
    'missing settlement':run=>{delete run.goal.actions[0].actualCost;},
    'different currency':run=>{run.goal.actions[0].actualCost.currency='EUR';},
    'different step receipt':run=>{run.steps[0].confirmedCost.amount=0.11;},
    'unreadable charge':run=>{run.goal.actions[0]=null;},
    'different confirmed model':run=>{run.steps[0].confirmedModel='different';},
    'wrong charge id':run=>{run.goal.actions[0].id='a'.repeat(64);},
    'duplicate attempt':run=>{run.goal.actions[1].stepId=run.goal.actions[0].stepId;},
    'removed paid action':run=>{
      run.goal.actions.shift();run.goal.spent=0.15;run.goal.remaining++;
    },
    'over cap':run=>{run.goal.actions[0].actualCost.amount=run.steps[0].confirmedCost.amount=0.16;},
  };
  for(const [label,mutate] of Object.entries(mutations)) {
    const snapshot=structuredClone(pristine);
    mutate(snapshot.runs[0]);
    await f.reopen(snapshot);
    if(f.report().canAdopt) allowed.push(label);
  }
  // Also exercise the privileged action, without trusting the report's UI controls.
  const adopted=await f.change('adopt').then(()=>true,()=>false);
  assert.deepEqual({allowed,adopted,content:await f.read()},{allowed:[],adopted:false,content:f.initial});
  assert.equal((await f.executed()).length,2);
});

test('a disputed metered receipt cannot become a quoted price on the team board or an economy recommendation',async t=>{
  const {EfficiencyIndex,taskType}=require('../core/efficiency.cjs');
  const {recommend}=require('../core/model-strategy-history.cjs');
  const f=await fixture(t);
  await f.start(limited);
  await f.settle();
  const pristine=f.store.readArchivedThread(f.ids.threadId);
  const original=pristine.runs[0],writer=original.steps[0];
  const choice={provider:writer.provider,model:writer.confirmedModel};
  function prices() {
    const index=new EfficiencyIndex(f.store);
    const group=groupBy=>index.query({groupBy,project:f.project}).rows.map(row=>row.cost);
    const [history]=recommend(f.store,f.project,writer,taskType(original),[{choice}],'economy').rows;
    return {project:group('project'),type:group('type'),model:group('model'),role:group('role'),
      amount:history.medianCost,count:history.costSamples};
  }
  const trusted={project:[0.24],type:[0.24],model:[0.24],role:[0.12,0.12],amount:0.12,count:1};
  assert.deepEqual(prices(),trusted);
  for(const mutate of [
    run=>{run.steps[0].confirmedCost.amount=0.01;},
    run=>{run.goal.actions[0].actualCost.amount=0.14;},
    run=>{run.goal.spent=0;},
    run=>{run.goal.actions[0]=null;},
  ]) {
    const snapshot=structuredClone(pristine);
    mutate(snapshot.runs[0]);
    await f.reopen(snapshot);
    assert.equal(f.report().costReview,true);
    assert.deepEqual(prices(),{project:[null],type:[null],model:[null],role:[null,null],amount:null,count:0});
  }
  await f.reopen(pristine);
  assert.deepEqual(prices(),trusted);
  assert.equal((await f.executed()).length,2);
});

test('restoring a lowered reservation cannot free money for a second paid action',async t=>{
  const f=await fixture(t);
  await f.start({...limited,maxCost:0.15,acceptance:acceptance(file,manual)});
  const run=await f.settle();
  assert.equal(run.goal.stage,'proof');
  assert.equal(run.goal.spent,0.15);
  const checkpoint=f.store.readArchivedThread(f.ids.threadId),goal=checkpoint.runs[0].goal;
  goal.actions[0].costBound=0;
  goal.spent=0;
  await f.reopen(checkpoint);
  f.engine.adapters=createProviders(f.store,{probeBuiltins:async()=>[]});
  const {canConfirm,canResume}=f.report();
  const confirmed=await f.change('confirm',{manual:{itemId:manual.id,state:'passed',note:'在隔离目录核对显示。'}})
    .then(()=>true,()=>false);
  const resumed=await f.change('resume').then(()=>true,()=>false);
  if(resumed) await f.settle();
  const history=await f.executed();
  assert.deepEqual({canConfirm,canResume,confirmed,resumed,requested:history.map(item=>item.charge.maximum)},
    {canConfirm:false,canResume:false,confirmed:false,resumed:false,requested:[0.15]});
  assert.equal(await f.read(),f.initial);
});

test('an intact ledger survives a manual checkpoint, resumes the review once and keeps both original reservations',async t=>{
  const f=await fixture(t);
  await f.start({...limited,acceptance:acceptance(file,manual)});
  const first=await f.settle();
  assert.equal(first.goal.stage,'proof');
  assert.equal(first.goal.spent,0.15);
  const original=structuredClone(first.goal.actions[0]);
  await f.reopen();
  f.engine.adapters=createProviders(f.store,{probeBuiltins:async()=>[]});
  assert.equal(f.report().canConfirm,true);
  await f.change('confirm',{manual:{itemId:manual.id,state:'passed',note:'已核对隔离项目标题。'}});
  await f.change('resume');
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.deepEqual(run.goal.actions[0],original);
  assert.deepEqual((await f.executed()).map(item=>item.charge.id),run.goal.actions.map(item=>item.id));
  assert.equal(run.goal.actions.length,2);
  assert.equal(run.goal.spent,0.3);
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.24}]);
  assert.equal(f.report().canAdopt,true);
  assert.equal(await f.read(),f.initial);
});

for(const fit of [false,true]) test('one micro-unit reservation at an '+(fit?'exact':'exhausted')+' review boundary',async t=>{
  const f=await fixture(t);
  await f.scenario({cap:{...cap,maxPerRequest:0.000001},amount:0,managerCost:{amount:0.000001,currency:'USD'}});
  await f.engine.adapters.installProvider(f.def);
  const maxCost=fit?0.000002:0.000001;
  await f.start({...limited,maxCost});
  const run=await f.settle();
  assert.equal(run.goal.state,fit?'passed':'paused',run.error);
  assert.equal((await f.executed()).length,fit?2:1);
  assert.equal(run.goal.spent,maxCost);
  assert.deepEqual(run.goal.actions[0].actualCost,{amount:0,currency:'USD'});
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:fit?0.000001:0}]);
  assert.equal(f.report().canAdopt,fit);
  assert.equal(f.report().canResume,false);
});

test('a goal without a hard budget still reports independent currencies without claiming charges are unknown',async t=>{
  const f=await workspace(t);
  f.handler=kind=>kind==='review'?{...review(),confirmedCost:{currency:'EUR',amount:0.07}}:
    {...proposal(),confirmedCost:{currency:'USD',amount:0.03}};
  await f.start();
  const run=await f.settle();
  assert.equal(run.goal.state,'passed',run.error);
  assert.equal(f.report().spent,null);
  assert.deepEqual(f.report().reportedCosts,[{currency:'USD',amount:0.03},{currency:'EUR',amount:0.07}]);
  const markdown=goalMarkdown(f.thread(),run);
  assert.match(markdown,/0\.03 USD/);
  assert.match(markdown,/0\.07 EUR/);
  assert.doesNotMatch(markdown,/无可确认金额|暂无可确认费用/);
});
