'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {antigravityQuotaFailure}=require('../core/antigravity-provider.cjs');
const {modelLimits}=require('../core/model-limits.cjs');
const {assessCriteria}=require('../core/delivery-criteria.cjs');
const {reviewBlock,evidenceRefs}=require('../core/model-strategy-evidence.cjs');
const {reviewWriteVersion}=require('../core/project-verification.cjs');
const routing=require('../core/model-routing.cjs');

const read='@开发工程师 只读检查当前项目。禁止二次委派。';
const edit='@开发工程师 请修改 app.js，禁止二次委派。';
const review='@开发工程师 @审查员 请修改 app.js。审查员保持只读。';
const choice=(model,provider='codex')=>({provider,model,effort:''});
const primary=choice('alpha');
const group=patch=>({enabled:true,maxRetries:2,allowCrossProvider:false,allowPaid:false,
  candidates:[choice('beta'),choice('gamma')],...patch});

async function setup(t) {
  const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'ad-strategy-'));
  const root=await fs.realpath(scratch),project=path.join(root,'a','shop'),other=path.join(root,'b','shop');
  for(const dir of [project,other]) await fs.mkdir(dir,{recursive:true});
  const file=path.join(root,'workspace.sqlite');
  const f={root,project,other,sent:[],probes:[],identity:'v1',catalogs:{
    codex:['alpha','beta','gamma'].map(id=>({id})),antigravity:[{id:'alpha'},{id:'spare'}],
  }};
  async function open() {
    f.store=new Store(file);
    const adapters={
      findBinary:()=>process.execPath,
      cliIdentity:()=>({binary:process.execPath,identity:{path:process.execPath,signature:f.identity}}),
      async probeTools(){return ['codex','antigravity'].map(id=>({id,available:true,access:['read','write']}));},
      async listModels(request) {
        f.probes.push(request.provider);
        await f.probe?.(request);
        const models=f.catalogs[request.provider];
        return {provider:request.provider,models,defaultModel:models[0]?.id};
      },
      async runStep(call) {
        await f.opening?.(call);
        call.beforePrompt?.(call.role);
        f.sent.push(call);
        const response=await f.respond?.(call);
        if(response) return response;
        return {text:call.schema?.properties.verdict?JSON.stringify({verdict:'pass',summary:'只读复核通过',checks:[]}):'已完成',
          confirmedModel:call.role.model || 'alpha'};
      },
    };
    f.engine=new Engine(f.store,adapters);
    await f.engine.setProject(project);
    await f.engine.refreshTools();
  }
  async function close(){await f.engine.stop();f.store.close();}
  t.after(async()=>{await close();await fs.rm(scratch,{recursive:true,force:true,maxRetries:3});});
  await open();
  f.reopen=async()=>{await close();await open();};
  f.set=(patch={},role='developer',profile=primary,extra={})=>f.store.saveProjectTeam(project,{
    roleIds:['developer','reviewer'],profiles:{[role]:profile},modelGroups:{[role]:group(patch)},...extra,
  });
  f.set();
  f.preview=(extra={})=>routing.preview(f.engine,{project,roleId:'developer',taskType:'普通任务',...extra});
  f.settle=async ids=>{
    const {run}=f.engine.resolve(ids);
    const until=Date.now()+6000;
    while(['queued','running'].includes(run.state) || f.engine.active.has(run.id)) {
      assert.ok(Date.now()<until,'等待模型调度完成');
      await delay(5);
    }
    return run;
  };
  f.send=async(text=edit,options={})=>f.settle(await f.engine.send({text,...options}));
  return f;
}

test('a replacement project at an identical path cannot inherit a model group, including after reopen',async t=>{
  const f=await setup(t);
  f.catalogs.codex[0].paid=true;
  const original=f.set({allowPaid:true,allowCrossProvider:true,strategy:'speed'});
  assert.equal((await f.send()).state,'completed');
  assert.equal(f.sent[0].role.model,'alpha');
  const count=f.probes.length;
  await fs.rename(f.project,f.project+'-original');
  await fs.mkdir(f.project);
  for(const reopen of [false,true]) {
    if(reopen) await f.reopen();
    await assert.rejects(f.preview(),/目录.*重新核对/);
    await assert.rejects(f.engine.send({text:edit}),/目录.*重新核对/);
    await assert.rejects(f.engine.suggestCriteria({project:f.project,text:'请核对结果'}),/目录.*重新核对/);
    assert.equal(f.probes.length,count);
    assert.equal(f.sent.length,1);
    assert.deepEqual(f.store.projectTeam(f.project),original);
    assert.throws(()=>f.store.saveProjectTeam(f.project,original),/重新核对/);
  }
  const first=f.store.projectModelScope(f.project);
  assert.equal(first.needsReview,true);
  assert.throws(()=>f.store.saveProjectTeam(f.project,original,first),/重新核对/);
  await fs.rename(f.project,f.project+'-next');
  await fs.mkdir(f.project);
  assert.throws(()=>f.store.saveProjectTeam(f.project,original,{...first,confirmed:true}),/变化/);
  const latest=f.store.projectModelScope(f.project);
  assert.notEqual(first.version,latest.version);
  assert.deepEqual(f.store.saveProjectTeam(f.project,original,{...latest,confirmed:true}),original);
  await f.reopen();
  assert.equal(f.store.projectModelScope(f.project).needsReview,false);
  assert.equal((await f.send()).state,'completed');
  assert.equal(f.sent.length,2);
});

test('legacy group grants require review before first use and saving or removing one is atomic',async t=>{
  const f=await setup(t);
  const team=f.set({allowPaid:true});
  const key='projectModelDirectoriesV1';
  f.store.db.prepare('DELETE FROM settings WHERE key=?').run(key);
  await f.reopen();
  assert.deepEqual(f.store.projectTeam(f.project),team);
  await assert.rejects(f.preview(),/重新核对/);
  const scope=f.store.projectModelScope(f.project);
  assert.equal(scope.needsReview,true);
  assert.throws(()=>f.store.saveProjectTeam(f.project,team,{confirmed:true}),/变化|重新核对/);
  const changed=structuredClone(team);
  changed.modelGroups.developer.allowPaid=false;
  f.store.db.exec("CREATE TEMP TRIGGER fail_team BEFORE INSERT ON settings WHEN NEW.key='projectModelDirectoriesV1' BEGIN SELECT RAISE(ABORT, 'binding-write-failed'); END");
  assert.throws(()=>f.store.saveProjectTeam(f.project,changed,{...scope,confirmed:true}),/binding-write-failed/);
  assert.deepEqual(f.store.projectTeam(f.project),team);
  await f.reopen();
  assert.deepEqual(f.store.projectTeam(f.project),team);
  assert.equal(f.store.projectModelScope(f.project).needsReview,true);
  f.store.saveProjectTeam(f.project,changed,{...scope,confirmed:true});
  const other=new Store(path.join(f.root,'workspace.sqlite'));
  try {
    const stale=other.projectModelScope(f.project);
    f.store.saveProjectTeam(f.project,null);
    assert.throws(()=>other.saveProjectTeam(f.project,team,stale),/另一工作台/);
    assert.deepEqual(f.store.settings.get(key),{});
  } finally {other.close();}
  await f.reopen();
  assert.equal(f.store.projectTeam(f.project),null);
  assert.equal(f.store.projectModelScope(f.project).needsReview,false);
});

test('preview discards stale permissions before and during asynchronous model and quota reads',async t=>{
  for(const source of ['other client','same client']) {
    const phases=source==='other client'?['before','catalogue','quota']:['catalogue','quota'];
    for(const phase of phases) await t.test(source+' / '+phase,async t=>{
      const f=await setup(t);
      f.catalogs.codex[0].paid=true;
      const team=f.set({allowPaid:true,allowCrossProvider:true,strategy:'speed',codexReservePercent:20,
        candidates:[choice('spare','antigravity')]});
      const editor=source==='other client'?new Store(path.join(f.root,'workspace.sqlite')):f.store;
      let revoked=false,reads=0;
      const revoke=()=>{
        assert.equal(revoked,false);
        const developer={...team.modelGroups.developer,allowPaid:false,allowCrossProvider:false};
        editor.saveProjectTeam(f.project,{...team,modelGroups:{developer}});
        revoked=true;
      };
      f.engine.adapters.readCodexRateLimits=async()=>assert.fail('仅使用模拟额度');
      f.engine.readAutomationQuota=async()=>{
        reads++;
        if(!revoked && phase==='quota') revoke();
        return {status:'ready',aboveReserve:true,windows:[{remainingPercent:80}]};
      };
      f.probe=()=>{if(!revoked && phase==='catalogue') revoke();};
      try {
        if(phase==='before') revoke();
        await assert.rejects(f.preview(),/另一工作台|授权.*变化/);
        assert.ok(revoked);
        assert.deepEqual(f.probes,phase==='before'?[]:['codex']);
        assert.equal(reads,phase==='quota'?1:0);
        assert.equal(f.engine.catalogRequests.size,0);
        assert.equal(f.store.threads.size,0);
        assert.deepEqual(f.sent,[]);
        if(editor===f.store) {
          const next=await f.preview();
          assert.equal(next.selected,null);
          assert.equal(next.skipped[0].reason,'paid');
        }
      } finally {if(editor!==f.store) editor.close();}
    });
  }
});

test('a superseded preview cannot consume quota reads or return a late selection',{timeout:5000},async t=>{
  const f=await setup(t),opened=Promise.withResolvers(),release=Promise.withResolvers();
  let reads=0;
  f.engine.adapters.readCodexRateLimits=async()=>assert.fail('仅使用模拟额度');
  f.engine.readAutomationQuota=async()=>{
    reads++;
    return {status:'ready',aboveReserve:true,windows:[{remainingPercent:80}]};
  };
  f.probe=async({signal})=>{
    f.probe=null;
    opened.resolve(signal);
    await release.promise;
  };
  const stale=assert.rejects(f.preview(),{name:'AbortError'});
  const signal=await opened.promise;
  try {
    const current=await f.preview({override:choice('beta')});
    assert.equal(current.selected.model,'beta');
    assert.ok(signal.aborted);
  } finally {release.resolve();await stale;}
  assert.equal(reads,1);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.engine.catalogRequests.size,0);
});

test('a grant revoked while reading history invalidates the final recommendation',async t=>{
  const f=await setup(t);
  observations(f);
  f.catalogs.codex[0].paid=true;
  const team=f.set({strategy:'quality',allowPaid:true});
  assert.equal((await f.preview()).recommendation.selected.model,'alpha');
  const other=new Store(path.join(f.root,'workspace.sqlite'));
  try {
    const records=f.store.projectExperience;
    const matches=records.matchesThread.bind(records);
    let changed=false;
    records.matchesThread=(scope,id)=>{
      if(!changed) {
        const developer={...team.modelGroups.developer,allowPaid:false};
        other.saveProjectTeam(f.project,{...team,modelGroups:{developer}});
        changed=true;
      }
      return matches(scope,id);
    };
    await assert.rejects(f.preview(),/另一工作台/);
    assert.ok(changed);
    assert.deepEqual(f.sent,[]);
    assert.equal(f.engine.catalogRequests.size,0);
  } finally {other.close();}
});

// All figures are isolated fixture observations. Each history entry has an
// intentionally misleading requested model and whole-run duration and cost.
function history(f,actual,ms,amount,passed,{currency='USD',project=f.project,roleId='developer',access='write',
    provider='codex',mutate=()=>{}}={}) {
  const id='history-'+f.store.threads.size,startedAt=1000,finishedAt=startedAt+ms;
  const step={id:'work',roleId,access,kind:'work',attempt:1,state:'completed',startedAt,finishedAt,
    provider,model:'never-use-requested',confirmedModel:actual,confirmedCost:{currency,amount}};
  const run={id:'run-'+id,state:passed?'completed':'failed',startedAt,finishedAt:90000,steps:[step],
    confirmedCost:{amount:300,currency:'USD'},acceptance:{replyContains:'已完成'},
    deliveryChecks:[{replyStepId:step.id,state:passed?'passed':'failed',checkedAt:finishedAt+1}]};
  mutate(run,step);
  f.store.save({id,project,runs:[run],createdAt:startedAt,updatedAt:90000});
}

function observations(f) {
  for(let n=0;n<3;n++) {
    history(f,'alpha',100+n,8,true);
    history(f,'beta',120+n,2,n===0);
    history(f,'gamma',60+n,4,n<2);
    history(f,'gamma',1,0,true,{project:f.other});
    history(f,'gamma',1,0,true,{roleId:'reviewer'});
    history(f,'gamma',1,0,true,{access:'read'});
    history(f,'gamma',1,0,true,{provider:'antigravity'});
    history(f,undefined,1,0,true,{mutate:(_,step)=>{step.model='gamma';}});
  }
}

test('empty legacy acceptance cannot add a first pass or qualify an unsupported quality recommendation',async t=>{
  const f=await setup(t);
  f.set({strategy:'quality'});
  for(const invalid of [{},{path:'  '},{replyContains:''}]) {
    history(f,'beta',30,1,true,{mutate:run=>{run.acceptance=invalid;}});
    history(f,'alpha',50,1,false);
  }
  const {recommendation}=await f.preview();
  assert.equal(recommendation.rows.find(row=>row.model==='beta').known,0);
  assert.equal(recommendation.selected,null);
});

test('strategy previews and actual dispatch agree on comparable confirmed histories without calling a model in preview',async t=>{
  for(const [strategy,model] of Object.entries({fixed:'alpha',economy:'beta',speed:'gamma',quality:'alpha',balanced:'gamma'})) {
    await t.test(strategy,async t=>{
      const f=await setup(t);
      f.set({strategy});
      observations(f);
      const revision=f.store.threads.revision;
      const preview=await f.preview();
      assert.equal(preview.selected.model,model);
      assert.equal(f.sent.length,0);
      assert.equal(f.store.threads.revision,revision);
      assert.equal(preview.strategy,strategy);
      if(strategy!=='fixed') {
        const {rows}=preview.recommendation;
        assert.deepEqual(rows.map(row=>[row.model,row.samples,row.known,row.passed,row.medianMs,row.medianCost]),
          [['alpha',3,3,3,101,8],['beta',3,3,1,121,2],['gamma',3,3,2,61,4]]);
        assert.ok(rows.every(row=>row.currency==='USD'));
        assert.equal(preview.recommendation.selected.model,model);
      }
      const run=await f.send();
      assert.equal(run.state,'completed',run.error);
      assert.equal(run.steps[0].confirmedModel,model);
      assert.deepEqual(run.steps[0].modelDecision.selected,preview.selected);
      assert.equal(run.steps[0].modelDecision.reason,preview.reason);
      assert.deepEqual(f.sent.map(call=>[call.role.model,call.role.access]),[[model,'write']]);
      assert.equal(f.store.projectTeam(f.project).profiles.developer.model,'alpha');
      const actual=await f.send(edit,{modelOverrides:{developer:choice('beta')}});
      assert.equal(actual.steps[0].modelDecision.selected.origin,'round');
      assert.equal(actual.steps[0].confirmedModel,'beta');
      assert.match(actual.steps[0].modelDecision.reason,/明确指定/);
    });
  }
});

function balancedHistory(f,model,ms,amount,passed,currency='USD') {
  for(let i=0;i<3;i++) history(f,model,ms,amount,passed ?? true,{currency,mutate:(run,step)=>{
    if(amount==null) delete step.confirmedCost;
    if(passed==null) {delete run.acceptance;delete run.deliveryChecks;}
  }});
}

test('balanced ranking keeps comparable candidates when another model introduces a different metric pair',async t=>{
  const f=await setup(t);
  balancedHistory(f,'alpha',150,null,false);
  balancedHistory(f,'beta',50,5,true);
  balancedHistory(f,'gamma',10,1,null);
  f.set({strategy:'balanced',candidates:[choice('beta')]});
  assert.equal((await f.preview()).recommendation.selected.model,'beta');
  f.set({strategy:'balanced'});
  const preview=await f.preview(),{recommendation}=preview;
  // Both pairs cover two candidates. Speed and cost would favour gamma,
  // but quality and speed come first regardless of the resulting winner.
  assert.equal(recommendation.selected?.model,'beta');
  assert.equal(recommendation.rows[0].medianCost,null);
  assert.equal(recommendation.rows[2].known,0);
  assert.match(recommendation.reason,/比较 2 个候选的首验通过率、耗时中位数，/);
  assert.match(recommendation.reason,/alpha[^。]*费用/);
  assert.match(recommendation.reason,/gamma[^。]*首验[^。]*未参与/);
  const run=await f.send();
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].confirmedModel,'beta');
  assert.deepEqual(run.steps[0].modelDecision.recommendation,preview.recommendation);
  assert.deepEqual(f.sent.map(call=>call.role.model),['beta']);
});

test('balanced ranking prefers more common metrics, then the largest group for the same metric count',async t=>{
  const f=await setup(t);
  f.catalogs.codex.push({id:'delta'});
  f.set({strategy:'balanced',candidates:[choice('beta'),choice('gamma'),choice('delta')]});
  balancedHistory(f,'alpha',1,null,true);
  balancedHistory(f,'beta',30,2,true);
  balancedHistory(f,'gamma',10,4,null);
  balancedHistory(f,'delta',5,1,null);
  const pair=(await f.preview()).recommendation;
  assert.equal(pair.selected?.model,'delta');
  assert.match(pair.reason,/比较 3 个候选的耗时中位数、费用中位数，/);
  assert.match(pair.reason,/alpha[^。]*费用[^。]*未参与/);
  balancedHistory(f,'gamma',10,4,false);
  const triple=(await f.preview()).recommendation;
  assert.equal(triple.selected?.model,'beta');
  assert.match(triple.reason,/比较 2 个候选的首验通过率、耗时中位数、费用中位数，/);
});

test('balanced rank ties use only known quotas of participating models, then user order',async t=>{
  const f=await setup(t);
  f.set({strategy:'balanced'});
  balancedHistory(f,'alpha',150,null,true);
  balancedHistory(f,'beta',20,5,false);
  balancedHistory(f,'gamma',1,1,null);
  f.catalogs.codex[0].remainingPercent=25;
  f.catalogs.codex[1].remainingPercent=70;
  const tied=await f.preview();
  assert.equal(tied.recommendation.selected?.model,'beta');
  assert.match(tied.recommendation.reason,/剩余额度/);
  f.catalogs.codex[0].remainingPercent=70;
  assert.equal((await f.preview()).recommendation.selected?.model,'alpha');
  delete f.catalogs.codex[0].remainingPercent;
  assert.equal((await f.preview()).recommendation.selected?.model,'alpha');
});

test('balanced ranking cannot recruit a paid model to complete two otherwise disjoint pairs',async t=>{
  const f=await setup(t);
  f.set({strategy:'balanced',allowPaid:false});
  f.catalogs.codex[2].paid=true;
  balancedHistory(f,'alpha',50,null,true);
  balancedHistory(f,'beta',20,5,null);
  balancedHistory(f,'gamma',1,1,true);
  const preview=await f.preview(),{recommendation}=preview;
  assert.equal(preview.skipped.find(item=>item.model==='gamma').reason,'paid');
  assert.deepEqual(recommendation.rows.map(row=>row.model),['alpha','beta']);
  assert.equal(recommendation.selected,null);
  assert.match(recommendation.reason,/样本不足/);
  assert.match(recommendation.reason,/两项/);
  assert.match(recommendation.reason,/alpha[^。]*费用/);
  assert.match(recommendation.reason,/beta[^。]*首验/);
  assert.doesNotMatch(recommendation.reason,/gamma/);
  assert.equal(preview.selected.model,'alpha');
  const run=await f.send();
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(f.sent.map(call=>call.role.model),['alpha']);
});

test('balanced ranking leaves cost out across currencies even when two candidates share a currency',async t=>{
  const f=await setup(t);
  balancedHistory(f,'alpha',90,1,false,'CNY');
  balancedHistory(f,'beta',30,5,true);
  balancedHistory(f,'gamma',1,1,null);
  f.set({strategy:'balanced'});
  const {recommendation}=await f.preview();
  assert.equal(recommendation.selected.model,'beta');
  assert.match(recommendation.reason,/币种不一致，未比较费用/);
  assert.match(recommendation.reason,/比较 2 个候选的首验通过率、耗时中位数，/);
  f.set({strategy:'economy'});
  const cost=await f.preview();
  assert.equal(cost.recommendation.selected,null);
  assert.match(cost.recommendation.reason,/币种不一致/);
  assert.equal(cost.selected.model,'alpha');
});

test('low sample counts, mixed currencies, missing evidence and multiple contributors cannot manufacture a model ranking',async t=>{
  const f=await setup(t);
  f.set({strategy:'quality'});
  for(let i=0;i<3;i++) {
    history(f,'alpha',50,8,false);
    history(f,'beta',2,0.05,true,{currency:i===0?'CNY':'USD',mutate:run=>{
      run.steps.push({...run.steps[0],id:'extra',roleId:'designer',confirmedModel:'gamma'});
    }});
    history(f,'gamma',1,0,true,{mutate:(run,step)=>{
      delete step.finishedAt;delete step.confirmedCost;
      run.deliveryChecks=[];run.deliveryCheckPending=true;
    }});
  }
  history(f,'beta',30,2,true,{mutate:(_,step)=>{step.attempt=2;step.attemptHistory=[{
    attempt:1,state:'failed',confirmedModel:'gamma',provider:'codex',
  }];}});
  const preview=await f.preview();
  assert.equal(preview.selected.model,'alpha');
  assert.equal(preview.recommendation.selected,null);
  assert.match(preview.recommendation.reason,/样本不足/);
  const [alpha,beta,gamma]=preview.recommendation.rows;
  assert.equal(alpha.known,3);
  assert.equal(alpha.passed,0);
  assert.equal(beta.known,0);
  assert.equal(beta.mixedCurrencies,true);
  assert.equal(beta.medianCost,null);
  assert.equal(gamma.medianCost,null);
  assert.equal(gamma.medianMs,null);
  assert.equal(gamma.unverified,4);
  f.set({strategy:'economy'});
  assert.match((await f.preview()).recommendation.reason,/币种不一致/);
  f.set({strategy:'speed'});
  const uncertain=await f.preview({taskType:'只读任务'});
  assert.ok(uncertain.recommendation.rows.every(row=>row.samples===0));
  assert.equal(uncertain.selected.model,'alpha');
});

test('strategy settings are optional, project-local and validated before a durable settings update',async t=>{
  const f=await setup(t);
  const initial=f.store.projectTeam(f.project);
  assert.deepEqual(initial.modelGroups.developer,group());
  const saved=f.set({strategy:'speed',independentReview:true,autoFailover:false,codexReservePercent:33.25});
  for(const patch of [{strategy:'constructor'},{strategy:'unknown'},{autoFailover:1},{independentReview:'false'},
      {codexReservePercent:-1},{codexReservePercent:101},{codexReservePercent:'10'},{codexReservePercent:NaN}])
    assert.throws(()=>f.set(patch));
  await f.reopen();
  assert.deepEqual(f.store.projectTeam(f.project),saved);
  assert.equal(f.store.projectTeam(f.other),null);
  await assert.rejects(f.preview({project:f.other}),/选择/);
  await assert.rejects(f.preview({roleId:'not-a-role'}),/职位/);
  await assert.rejects(f.preview({allowPaid:true}),/请选择/);
  await assert.rejects(f.preview({override:{...primary,access:'write'}}),/请选择/);
  assert.deepEqual(f.probes,[]);
  f.set({enabled:false});
  await assert.rejects(f.preview(),/启用/);
});

test('authorization, access, workspace, paid catalogs and budgets filter the set before ranking',async t=>{
  const f=await setup(t);
  observations(f);
  f.set({strategy:'speed',candidates:[choice('beta'),choice('gamma'),choice('spare','antigravity')]});
  f.catalogs.codex[1].paid=true;
  f.catalogs.codex[2].access=['read'];
  let preview=await f.preview();
  assert.equal(preview.selected.model,'alpha');
  assert.deepEqual(preview.recommendation.rows.map(row=>row.model),['alpha']);
  assert.deepEqual(preview.skipped.slice(0,3).map(row=>row.reason),['paid','access','provider']);
  assert.deepEqual(f.probes,['codex']);
  Object.assign(f.catalogs.codex[2],{access:['read','write'],...modelLimits({workspaces:[f.other]})});
  preview=await f.preview();
  assert.equal(preview.skipped.find(item=>item.model==='gamma').reason,'workspace');
  assert.equal(modelLimits({workspace:{}}).workspaceAvailable,false);
  assert.equal(modelLimits({remainingPercent:0}).quotaExhausted,true);
  delete f.catalogs.codex[2].workspaces;
  const roles=f.store.rolesForRun(undefined,f.project);
  const step={roleId:'developer',role:roles.find(role=>role.id==='developer'),kind:'work',access:'read',goalWriter:true};
  const run={roles,steps:[step],goal:{directory:f.project,spent:2,config:{maxCost:3}}};
  routing.captureGroups(f.store,f.store.projectTeam(f.project),run,undefined,f.engine,f.project);
  f.engine.adapters.goalChargeBound=role=>role.model==='alpha'?2:0.25;
  const permitted=await routing.choose(f.engine,{project:f.project},run,step,f.project,new AbortController().signal);
  assert.equal(permitted.selected.model,'gamma');
  assert.equal(permitted.skipped[0].reason,'budget');
  assert.equal(run.goal.spent,2);
  assert.deepEqual(f.sent,[]);
});

test('confirmed author aliases cannot review their own work across tools',async t=>{
  const f=await setup(t);
  f.set({independentReview:true,allowCrossProvider:true,
    candidates:[choice('alpha','antigravity'),choice('beta')]},'reviewer');
  f.respond=call=>call.role.id==='developer'?{text:'开发完成',confirmedModel:' ＡLPHA '}:undefined;
  const run=await f.send(review,{quickDevelopReview:true});
  assert.equal(run.state,'completed',run.error);
  const checked=run.steps.find(step=>step.roleId==='reviewer');
  assert.deepEqual(checked.modelDecision.skipped.map(item=>item.reason),['same-author','same-author']);
  assert.equal(f.sent[1].role.model,'beta');
});

test('a local exhausted model stays excluded across spelling variants without blocking another model',async t=>{
  const f=await setup(t);
  f.set({candidates:[choice('spare','antigravity')]},'developer',choice('alpha','antigravity'));
  f.engine.antigravityQuotaStatus=()=>({status:'limited',record:{model:' ＡLPHA '}});
  const preview=await f.preview();
  assert.equal(preview.selected.model,'spare');
  assert.equal(preview.skipped[0].reason,'quota');
  const run=await f.send();
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(f.sent.map(call=>call.role.model),['spare']);
});

test('new quota exclusion after selection blocks the actual prompt even for a compatibility spelling',async t=>{
  const f=await setup(t);
  f.set({candidates:[choice('spare','antigravity')]},'developer',choice('alpha','antigravity'));
  f.opening=()=>{f.engine.antigravityQuotaStatus=()=>({status:'limited',record:{model:'Ａlpha'}});};
  const run=await f.send();
  assert.equal(run.state,'failed');
  assert.deepEqual(f.sent,[]);
  assert.match(run.error,/未发送任务。额度耗尽/);
});

test('independent review uses a fresh session, rejects the author across tools and stops on unknown or rerouted identities',async t=>{
  for(const mode of ['ok','only-author','unconfirmed-author','unconfirmed-review','rerouted']) await t.test(mode,async t=>{
    const f=await setup(t);
    const candidates=[choice('alpha','antigravity')];
    if(mode!=='only-author') candidates.push(choice('beta'));
    f.set({independentReview:true,allowCrossProvider:true,candidates},'reviewer');
    f.respond=call=>{
      if(call.role.id==='developer') return {text:'开发完成',confirmedModel:mode==='unconfirmed-author'?null:'alpha'};
      if(call.role.id==='reviewer') return {text:JSON.stringify({verdict:'pass',summary:'已核对',checks:[]}),
        confirmedModel:mode==='unconfirmed-review'?null:mode==='rerouted'?'alpha':'beta'};
    };
    const run=await f.send(review,{quickDevelopReview:true});
    const checked=run.steps.find(step=>step.roleId==='reviewer');
    assert.equal(checked.access,'read');
    assert.equal(checked.modelDecision.independentReview,true);
    assert.equal(checked.modelDecision.skipped[0].reason,mode==='unconfirmed-author'?'unknown-author':'same-author');
    if(mode==='ok') {
      assert.equal(run.state,'completed',run.error);
      assert.equal(checked.modelDecision.selected.model,'beta');
      assert.equal(checked.modelDecision.skipped[1].reason,'same-author');
      assert.equal(f.sent[1].sessionId,undefined);
      assert.equal(checked.verdict,'pass');
    } else {
      assert.equal(run.state,'failed');
      assert.equal(checked.verdict,undefined);
      assert.equal(f.sent.length,['only-author','unconfirmed-author'].includes(mode)?1:2);
      assert.match(run.error,/独立|不符/);
      assert.equal(checked.attempt,1);
    }
  });
});

test('selection rechecks quota, adapter revision and grants across asynchronous boundaries and refuses a replaced directory',async t=>{
  for(const mode of ['missing-quota','quota','minimum','adapter','revoke','changed-tool','replace']) await t.test(mode,async t=>{
    const f=await setup(t),floors=[];
    f.set({strategy:'speed',codexReservePercent:33});
    if(mode!=='missing-quota') {
      f.engine.adapters.readCodexRateLimits=async()=>{};
      f.engine.readAutomationQuota=async(_,floor)=>{
        floors.push(floor);
        if(mode==='revoke' && floors.length===2) f.store.setRoleEnabled('developer',false);
        if(mode==='minimum' && floors.length===2) f.set({strategy:'speed',codexReservePercent:60});
        const available=mode==='quota' && floors.length>1?32:80;
        return {status:'ready',aboveReserve:available>floor,windows:[{remainingPercent:available}]};
      };
    }
    if(mode==='adapter') f.probe=()=>{f.identity='v2';};
    if(mode==='changed-tool') f.opening=()=>{f.identity='v2';};
    if(mode==='replace') f.engine.setProjectBusy({project:f.project},true);
    const ids=await f.engine.send({text:read});
    if(mode==='replace') {
      await fs.rmdir(f.project);
      await fs.mkdir(f.project);
      f.engine.setProjectBusy({project:f.project},false);
      f.engine.pump();
    }
    const run=await f.settle(ids);
    assert.equal(run.state,'failed',mode);
    assert.deepEqual(f.sent,[]);
    assert.equal(run.steps[0].attempt,1);
    if(['quota','minimum','revoke'].includes(mode)) assert.deepEqual(floors,[33,33]);
  });
});

test('turning failover off blocks implicit replacement while an explicitly chosen retry remains possible',async t=>{
  const f=await setup(t);
  f.set({autoFailover:false});
  f.respond=()=>{throw new Error('model unavailable');};
  const ids=await f.engine.send({text:read});
  let run=await f.settle(ids);
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].modelDecision.remaining,0);
  assert.equal(f.sent.length,1);
  f.respond=undefined;
  f.engine.retry({...ids,stepId:run.steps[0].id,modelOverride:choice('beta')});
  run=await f.settle(ids);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].confirmedModel,'beta');
  assert.equal(run.steps[0].attemptHistory[0].modelDecision.selected.model,'alpha');
  f.catalogs.codex[0].available=false;
  const unavailable=await f.send(read);
  assert.equal(unavailable.state,'failed');
  assert.equal(f.sent.length,2);
});

test('a model switch carries only real same-run verification references and preserves the original outcome through restart',async t=>{
  const f=await setup(t);
  const receipt={id:'verified-id',kind:'test',scriptId:'node:test',workbenchTest:true,
    state:'passed',exitCode:0,log:'private-raw-log'};
  let ids;
  f.respond=()=>{
    if(f.sent.length!==1) return;
    receipt.startedAt=receipt.finishedAt=Date.now();
    f.engine.resolve(ids).run.verifications=[receipt,{...receipt,id:'foreign',runId:'foreign-run'},
      {...receipt,id:'old-receipt',startedAt:10,finishedAt:20},
      {...receipt,id:'forged',workbenchTest:false},{...receipt,id:'stale',preReview:{}},{...receipt,id:'bad-exit',exitCode:1}];
    throw new Error('model unavailable');
  };
  ids=await f.engine.send({text:read});
  const run=await f.settle(ids);
  assert.equal(run.state,'completed',run.error);
  assert.equal(f.sent.length,2);
  assert.equal(f.sent[1].role.model,'beta');
  assert.match(f.sent[1].prompt,/verified-id/);
  assert.doesNotMatch(f.sent[1].prompt,/private-raw-log|bad-exit|forged|foreign-run|stale|old-receipt/);
  assert.equal(f.sent[1].sessionId,undefined);
  await f.reopen();
  const resumed=f.engine.resolve(ids).run;
  assert.equal(resumed.recovery.used,1);
  assert.equal(resumed.verifications[0].log,'private-raw-log');
  assert.deepEqual(resumed.steps[0].modelDecision.evidenceRefs.map(item=>item.id),['verified-id']);
  assert.equal(resumed.steps[0].attemptHistory[0].state,'failed');
  assert.match(resumed.steps[0].modelDecision.reason,/不可用/);
  assert.equal(f.engine.recoverAutomationRuns(),0);
});

test('only the standalone Antigravity quota receipt can act as a service warning, not a partial reply',async t=>{
  for(const mode of ['quota','partial','denied','write']) await t.test(mode,async t=>{
    const f=await setup(t);
    f.set({allowCrossProvider:true,candidates:[choice('beta')]},'developer',choice('alpha','antigravity'));
    const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h.';
    f.respond=call=>{
      if(f.sent.length>1) return;
      call.onUpdate({text:mode==='partial'?'部分答复':warning});
      throw Object.assign(new Error(antigravityQuotaFailure(warning)),{providerOutput:warning,observedPermissionDenial:mode==='denied'});
    };
    const run=await f.send(mode==='write'?edit:read);
    assert.equal(f.sent.length,mode==='quota'?2:1,run.error);
    assert.equal(run.state,mode==='quota'?'completed':'failed',run.error);
    if(mode==='quota') assert.equal(f.sent[1].role.model,'beta');
  });
});

test('an unsent model reservation is rejected at startup if its permission, budget, identity or previous failure drifted',async t=>{
  const f=await setup(t);
  const save=f.store.save.bind(f.store);
  let snapshot;
  f.store.save=thread=>{
    if(thread.runs.at(-1)?.recovery?.events[0]?.status==='reserved') snapshot ||= structuredClone(thread);
    return save(thread);
  };
  f.respond=call=>{if(call.role.model==='alpha') throw new Error('model unavailable');};
  const original=await f.send(read);
  assert.equal(original.state,'completed',original.error);
  assert.ok(snapshot);
  const ids={threadId:snapshot.id,runId:original.id};
  for(const change of ['identity','budget','reason','permission','partial','destination','access','scope','debit','sent','valid']) {
    const thread=structuredClone(snapshot);
    const run=thread.runs.at(-1),event=run.recovery.events[0],step=run.steps[0],prior=step.attemptHistory[0];
    f.identity=change==='identity'?'v2':'v1';
    if(change==='budget') run.recovery.maxRetries=0;
    if(change==='reason') event.reason='network';
    if(change==='permission') prior.failure.observedPermissionDenial=true;
    if(change==='partial') prior.output='半条回复';
    if(change==='destination') step.role.model='gamma';
    if(change==='access') step.access='write';
    if(change==='scope') event.kind='automation';
    if(change==='debit') run.recovery.used=0;
    if(change==='sent') step.modelDecision.dispatchedAt=Date.now();
    f.store.save(thread);
    await f.reopen();
    f.sent.length=0;
    const count=f.engine.recoverAutomationRuns();
    assert.equal(count,change==='valid'?1:0,change);
    assert.equal(f.engine.recoverAutomationRuns(),0);
    const resumed=await f.settle(ids);
    assert.equal(resumed.state,change==='valid'?'completed':'interrupted',change);
    assert.deepEqual(f.sent.map(call=>call.role.model),change==='valid'?['beta']:[],change);
  }
});

test('a changed access, provider identity or review mode must stop before sending the selected request',async t=>{
  for(const mode of ['access','provider','review','role']) await t.test(mode,async t=>{
    const f=await setup(t);
    let ids;
    f.opening=call=>{
      const step=f.engine.resolve(ids).run.steps[0];
      if(mode==='access') step.access='write';
      if(mode==='provider') call.role.provider='antigravity';
      if(mode==='review') step.kind='review';
      if(mode==='role') step.role.model='gamma';
    };
    ids=await f.engine.send({text:read});
    const run=await f.settle(ids);
    assert.equal(run.state,'failed',mode);
    assert.equal(f.sent.length,0);
    assert.equal(run.steps[0].attempt,1);
    assert.match(run.error,/变化|不符/);
  });
});

test('group, project, automation and live quota floors combine without losing stricter dispatch settings',async t=>{
  const f=await setup(t),floors=[];
  const configure=reserve=>f.set({codexReservePercent:30},'developer',primary,{
    antigravityQuotaFallback:{...choice('gamma'),codexReservePercent:reserve},
  });
  configure(45);
  let live=55,available=55;
  f.engine.automationCodexReserve=()=>live;
  f.engine.adapters.readCodexRateLimits=async()=>{};
  f.engine.readAutomationQuota=async(_,floor)=>{
    floors.push(floor);
    return {status:'ready',aboveReserve:available>floor,windows:[{remainingPercent:99},{remainingPercent:available}]};
  };
  const dispatch=occurrence=>f.engine.dispatchAutomation({project:f.project,text:read,roleId:'developer',
    source:{kind:'automation',name:'额度保留',id:'scheduled',occurrence,codexReservePercent:40}});
  f.engine.setProjectBusy({project:f.project},true);
  const ids=await dispatch('first');
  live=35;
  configure(20);
  f.engine.setProjectBusy({project:f.project},false);
  f.engine.pump();
  const blocked=await f.settle(ids);
  assert.equal(blocked.state,'failed');
  assert.deepEqual(f.sent,[]);
  assert.equal(floors.shift(),40,'the existing queue guard checks the automation on project release');
  assert.deepEqual(floors,[55]);
  available=70;
  const run=await f.settle(await dispatch('second'));
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual(floors,[55,40,40]);
  assert.equal(run.steps[0].modelDecision.reservePercent,40);
  configure(75);
  const above=await f.settle(await dispatch('third'));
  assert.equal(above.state,'failed');
  assert.deepEqual(floors,[55,40,40,75]);
  assert.equal(f.sent.length,1);
});

test('foreign receipts, pre-delivery checks, mismatched scripts and unrelated replies do not count as first passes',async t=>{
  const f=await setup(t);
  f.set({strategy:'quality'});
  for(const mode of ['foreign','early','script','reply','unconfirmed','misrouted','fresh']) {
    history(f,'alpha',100,5,true,{mutate:(run,step)=>{
      if(mode==='reply') {run.deliveryChecks[0].replyStepId='other';return;}
      if(mode==='unconfirmed') {delete step.finishedAt;return;}
      if(mode==='misrouted') {step.modelDecision={blocked:'身份已变'};return;}
      delete run.deliveryChecks;
      delete run.acceptance;
      run.requiredTest='node:test';
      run.verifications=[{id:'verified',kind:'test',required:true,workbenchTest:true,exitCode:0,state:'passed',
        runId:mode==='foreign'?'external':run.id,startedAt:mode==='early'?100:1101,finishedAt:1103,
        scriptId:mode==='script'?'npm:lint':'node:test'}];
    }});
  }
  const {recommendation}=await f.preview();
  assert.deepEqual(recommendation.rows.slice(0,1).map(row=>[row.samples,row.known,row.passed]),[[6,1,1]]);
  assert.equal(recommendation.selected,null);
});

test('independent checks exclude indirect read-only authors and earlier writers that left files',()=>{
  const source={id:'source',kind:'work',access:'read',state:'completed',confirmedModel:'ALPHA'};
  const next={id:'next',kind:'work',access:'read',state:'completed',dependsOn:['source'],confirmedModel:'beta'};
  const writer={id:'writer',kind:'work',access:'write',state:'failed',attemptHistory:[
    {state:'failed',files:['app.js'],confirmedModel:'gamma'},
  ]};
  const check={id:'check',kind:'review',access:'read',dependsOn:['next']};
  const run={steps:[source,next,writer,check]};
  for(const model of ['alpha','beta','gamma']) assert.equal(reviewBlock(run,check,choice(model,'antigravity')),'same-author');
  assert.equal(reviewBlock(run,check,choice('spare')),'');
  delete source.confirmedModel;
  assert.equal(reviewBlock(run,check,choice('spare')),'unknown-author');
});

test('file and manual receipt references retain version and outcome without forwarding user notes or raw file content',async t=>{
  const f=await setup(t);
  await fs.writeFile(path.join(f.project,'app.js'),'private-file-body');
  const thread={project:f.project,id:'thread'};
  const run={id:'receipts',startedAt:Date.now(),steps:[],acceptance:{version:1,items:[
    {id:'file-check',kind:'file',path:'app.js',contains:'private-file-body',required:true,text:'核对文件'},
    {id:'manual-check',kind:'manual',required:true,text:'人工确认'},
  ]}};
  const receipt=await assessCriteria(thread,run,{itemId:'manual-check',state:'passed',note:'private-note'});
  assert.equal(receipt.state,'passed');
  run.deliveryChecks=[receipt];
  const step={id:'retry',attempt:2};
  const refs=evidenceRefs(run,step,thread);
  assert.deepEqual(refs.map(ref=>ref.id).sort(),['file-check','manual-check']);
  assert.ok(refs.every(ref=>ref.revision===receipt.revision && ref.state==='passed'));
  step.modelDecision={evidenceRefs:refs};
  assert.doesNotMatch(routing.evidencePrompt(run,step),/private-note|private-file-body/);
  receipt.items[0].workspaceVersion='wrong';
  assert.deepEqual(evidenceRefs(run,step,thread).map(ref=>ref.id),['manual-check']);
  run.deliveryCheckPending=true;
  assert.deepEqual(evidenceRefs(run,step,thread),[]);
});

test('unapproved switching or known billing stops even with a full speed history',async t=>{
  const f=await setup(t);
  observations(f);
  f.set({strategy:'speed',autoFailover:false});
  f.catalogs.codex[0].paid=true;
  const run=await f.send();
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].modelDecision.selected,null);
  assert.equal(run.steps[0].modelDecision.skipped[0].reason,'paid');
  assert.deepEqual(f.sent,[]);
  f.set({strategy:'speed',autoFailover:true});
  f.catalogs.codex.forEach(row=>{row.requiresPayment=true;});
  const none=await f.send();
  assert.equal(none.state,'failed');
  assert.equal(none.steps[0].modelDecision.selected,null);
  assert.deepEqual(f.sent,[]);
});

test('startup recovery and strategy preview leave archived conversations cold and only read matching project samples',async t=>{
  const f=await setup(t);
  f.set({strategy:'speed'});
  for(let n=0;n<3;n++) {
    history(f,'alpha',90,2,true);
    history(f,'beta',60,1,true);
    history(f,'alpha',1,0,true,{project:f.other});
  }
  await f.reopen();
  const {threads}=f.store;
  const readBody=threads.read,readIds=[];
  threads.read=id=>{readIds.push(id);return readBody(id);};
  assert.equal(threads.cold.size,9);
  assert.equal(f.engine.recoverAutomationRuns(),0);
  assert.deepEqual(readIds,[]);
  const decision=await f.preview();
  assert.equal(decision.selected.model,'beta');
  assert.equal(threads.cold.size,9);
  assert.equal(readIds.length,6);
  assert.ok(readIds.every(id=>threads.cold.get(id).project===f.project));
});

test('a verified first checklist can count once, while a wrong path, baseline, workspace or revision cannot rank a model',async t=>{
  const f=await setup(t);
  f.set({strategy:'quality'});
  const spec={version:1,items:[{id:'file',kind:'file',required:true,path:'expected.txt',text:'check file'}]};
  await fs.writeFile(path.join(f.project,'expected.txt'),'original');
  for(const kind of ['path','version','revision','hash','state','freshness','thread','valid']) {
    const step={id:'worker',kind:'work',state:'completed',roleId:'developer',access:'write',provider:'codex',
      confirmedModel:'alpha',startedAt:100,finishedAt:200,output:'checked'};
    const run={id:'file-'+kind,state:'completed',startedAt:100,steps:[step],acceptance:structuredClone(spec)};
    const thread={id:'thread-'+kind,project:f.project,runs:[run],createdAt:100,updatedAt:Date.now()};
    const receipt=await assessCriteria(thread,run);
    assert.equal(receipt.state,'passed');
    run.deliveryChecks=[receipt];
    if(kind==='path') receipt.items[0].path='other.txt';
    if(kind==='version') receipt.items[0].workspaceVersion='0'.repeat(64);
    if(kind==='revision') receipt.revision='a'.repeat(64);
    if(kind==='hash') delete receipt.items[0].sha256;
    if(kind==='state') receipt.items[0].fileState='failed';
    if(kind==='freshness') run.acceptance.items[0].freshness='changed';
    if(kind==='thread') thread.id='other-thread';
    f.store.save(thread);
  }
  for(let n=0;n<3;n++) history(f,'beta',35,1,false);
  const {recommendation}=await f.preview();
  assert.deepEqual(recommendation.rows.map(row=>[row.known,row.passed]),[[1,1],[3,0],[0,0]]);
  assert.equal(recommendation.selected,null);
});

test('evidence transfer rejects duplicate IDs, wrong pre-review versions, foreign projects and impossible browser results',()=>{
  const thread={id:'thread',project:'D:\\work'};
  const step={id:'review',attempt:2,attemptHistory:[{preReviewVerificationId:'pre'}]};
  const run={id:'run',startedAt:100,autoReviewTest:'node:test',steps:[
    {id:'writer',access:'write',attempt:1,state:'completed',startedAt:105,finishedAt:110},
  ]};
  const record={id:'test',kind:'test',scriptId:'node:test',state:'passed',workbenchTest:true,exitCode:0,startedAt:120,finishedAt:160};
  const pre={...record,id:'pre',preReview:{writeVersion:reviewWriteVersion(run),lastWriteAt:110}};
  const browser={id:'browser',kind:'browser',state:'passed',url:'http://127.0.0.1/',finalUrl:'http://127.0.0.1/',
    startedAt:120,finishedAt:150,steps:[{action:'assertText',selector:'p',value:'ok'}],
    results:[{action:'assertText',selector:'p',detail:'ok',state:'passed',startedAt:124,finishedAt:145}]};
  run.verifications=[record,pre,browser];
  assert.deepEqual(evidenceRefs(run,step,thread).map(item=>item.id).sort(),['browser','pre','test']);
  const early=structuredClone(browser),contradiction=structuredClone(browser);
  early.id='early';early.results[0].startedAt=90;
  contradiction.id='contradiction';contradiction.results[0].textMismatch=true;
  run.verifications=[{...record,runId:'wrong'},record,
    {...pre,preReview:{...pre.preReview,writeVersion:'old'}},
    {...record,id:'foreign',project:'D:\\other'},early,contradiction];
  assert.deepEqual(evidenceRefs(run,step,thread),[]);
});
