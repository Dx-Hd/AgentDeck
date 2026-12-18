'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {preview}=require('../core/model-routing.cjs');

const text='输出包含工单编号。人工核对空结果。';
const choice=model=>({provider:'codex',model,effort:''});

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-criteria-routing-')));
  const project=path.join(root,'app'),db=path.join(root,'workspace.sqlite');
  await fs.mkdir(project);
  const store=new Store(db);
  const f={project,db,store,submitted:[],quota:[],models:[{id:'alpha'},{id:'beta'}],identity:'v1'};
  const engine=f.engine=new Engine(store,{
    findBinary:()=>process.execPath,
    cliIdentity:()=>({binary:process.execPath,identity:f.identity}),
    async probeTools(){return [{id:'codex',available:true,access:['read','write']}];},
    async listModels({provider,signal}) {
      await f.probe?.(signal);
      return {provider,models:f.models,defaultModel:'alpha'};
    },
    async readCodexRateLimits(){throw new Error('此处只能使用模拟额度');},
    async runStep(call) {
      await f.open?.(call);
      const actual={...call.role,...f.actual};
      call.beforePrompt?.(actual);
      f.submitted.push(call);
      await f.sent?.(call);
      return {text:JSON.stringify({items:['人工核对空结果','额外授权','人工核对空结果','输出包含工单编号']}),
        confirmedModel:f.confirmed || call.role.model};
    },
  });
  t.after(async()=>{
    await engine.stop();
    store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  engine.readAutomationQuota=async(_signal,reserve)=>{
    f.quota.push(reserve);
    const remainingPercent=f.remaining?.(f.quota.length) ?? 80;
    return {status:'ready',aboveReserve:remainingPercent>reserve,windows:[{remainingPercent}]};
  };
  await engine.setProject(project);
  await engine.refreshTools();
  f.configure=(patch={},db=store)=>db.saveProjectTeam(project,{roleIds:['manager'],profiles:{manager:choice('alpha')},
    modelGroups:{manager:{enabled:true,maxRetries:1,autoFailover:false,allowPaid:false,allowCrossProvider:false,
      codexReservePercent:30,candidates:[choice('beta')],...patch}}});
  f.configure();
  f.request=()=>engine.suggestCriteria({text,project});
  f.replace=async()=>{
    await fs.rename(project,path.join(root,'previous'));
    await fs.mkdir(project);
  };
  f.idle=()=>{
    assert.equal(store.threads.size,0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM threads').get().n,0);
    assert.equal(engine.hasActiveWork(),false);
  };
  return f;
}

test('the manager cannot extract criteria with a model denied in the saved read-only preview',async t=>{
  for(const reason of ['paid','quota','access','workspace','connection']) await t.test(reason,async t=>{
    const f=await fixture(t);
    if(reason==='paid') f.models[0].limits={requiresPayment:true};
    if(reason==='quota') f.remaining=()=>10;
    if(reason==='access') f.models[0].access=['write'];
    if(reason==='workspace') f.models[0].workspace=path.dirname(f.project);
    if(reason==='connection') f.models[0].connected=false;
    const decision=await preview(f.engine,{project:f.project,roleId:'manager',taskType:'只读任务'});
    assert.equal(decision.selected,null);
    assert.equal(decision.skipped[0].reason,reason);
    await assert.rejects(f.request());
    assert.equal(f.submitted.length,0);
    f.idle();
  });
});

test('extraction rechecks grants at catalogue, quota and formal request boundaries',async t=>{
  for(const mode of ['catalogue','reserve','missing quota','paid session','wrong identity','write session',
    'program','directory','removed','other client','new policy']) await t.test(mode,async t=>{
    const f=await fixture(t);
    if(mode==='catalogue') f.probe=f.replace;
    if(mode==='reserve') f.remaining=i=>i===1?70:30;
    if(mode==='missing quota') delete f.engine.readAutomationQuota;
    if(mode==='paid session') f.actual={limits:{billing:'paid'}};
    if(mode==='wrong identity') f.actual={model:'other'};
    if(mode==='write session') f.actual={access:'write'};
    if(mode==='program') f.open=()=>{f.identity='v2';};
    if(mode==='directory') f.open=f.replace;
    if(mode==='removed') f.open=()=>f.engine.removeProject(f.project);
    if(mode==='other client') f.open=()=>{
      const other=new Store(f.db);
      try {f.configure({codexReservePercent:95},other);} finally {other.close();}
    };
    if(mode==='new policy') f.open=()=>f.configure({enabled:false});
    await assert.rejects(f.request());
    assert.equal(f.submitted.length,0);
    f.idle();
  });
});

test('extraction only sends one authorized read and returns matching quotes without creating a task',async t=>{
  for(const authorized of [false,true]) await t.test(authorized?'paid grant':'free fallback',async t=>{
    const f=await fixture(t);
    f.store.updateRole({id:'manager',access:'write'});
    f.configure({autoFailover:true,allowPaid:authorized});
    f.models[0].paid=true;
    assert.deepEqual(await f.request(),['人工核对空结果','输出包含工单编号']);
    assert.equal(f.submitted.length,1);
    const [call]=f.submitted;
    assert.equal(call.role.model,authorized?'alpha':'beta');
    assert.equal(call.role.id,'manager');
    assert.equal(call.role.access,'read');
    assert.equal(call.project,f.project);
    assert.equal(call.sessionId,undefined);
    assert.ok(call.prompt.includes(text));
    assert.ok(call.schema.properties.items);
    assert.deepEqual(f.quota,[30,30]);
    f.idle();
  });
});

test('a disabled or absent manager group does not grant paid usage or bypass the read-only boundary',async t=>{
  for(const mode of ['absent','disabled','session','changed','enabled','project reserve','external','missing catalogue']) await t.test(mode,async t=>{
    const f=await fixture(t);
    if(mode==='disabled') f.configure({enabled:false,allowPaid:true});
    else f.store.saveProjectTeam(f.project,null);
    if(['absent','disabled'].includes(mode)) f.models[0].paid=true;
    if(mode==='session') f.actual={paid:true};
    if(mode==='changed') f.open=()=>f.store.updateRole({id:'manager',model:'beta'});
    if(mode==='enabled') f.open=()=>f.configure();
    if(mode==='project reserve') {
      f.store.saveProjectTeam(f.project,{roleIds:['manager'],antigravityQuotaFallback:{...choice('beta'),codexReservePercent:80}});
    }
    if(mode==='external') {
      f.store.set('cliAdaptersV1',[{id:'local-probe',access:['read']}]);
      f.store.updateRole({id:'manager',provider:'local-probe',model:'alpha'});
    }
    if(mode==='missing catalogue') {
      f.engine.adapters.runStep.reportsSubmission=true;
      delete f.engine.adapters.listModels;
    }
    await assert.rejects(f.request());
    assert.equal(f.submitted.length,0);
    f.idle();
  });
});

test('the built-in default manager works without a group and never inherits write or starts a conversation',async t=>{
  const f=await fixture(t);
  f.store.saveProjectTeam(f.project,null);
  f.store.updateRole({id:'manager',access:'write'});
  assert.deepEqual(await f.request(),['人工核对空结果','输出包含工单编号']);
  assert.deepEqual(f.submitted.map(call=>[call.role.model,call.role.access]),[['alpha','read']]);
  f.idle();
});

test('an in-flight extraction is exclusive and its catalogue lookup is cancelled on close',{timeout:5000},async t=>{
  const f=await fixture(t);
  const opened=Promise.withResolvers();
  f.probe=signal=>new Promise((resolve,reject)=>{
    signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
    opened.resolve();
  });
  const pending=f.request();
  await opened.promise;
  try {
    assert.ok(f.engine.hasActiveWork());
    await assert.rejects(f.request(),/项目忙/);
  } finally {
    f.engine.beginClose();
    await assert.rejects(pending);
  }
  assert.deepEqual(f.submitted,[]);
  assert.deepEqual(f.quota,[]);
  f.idle();
});

test('a late criteria response cannot be used after revocation, shutdown or identity drift',async t=>{
  for(const mode of ['removed','directory','closing','model','service']) await t.test(mode,async t=>{
    const f=await fixture(t);
    f.configure({autoFailover:true});
    if(mode==='removed') f.sent=()=>f.engine.removeProject(f.project);
    if(mode==='directory') f.sent=f.replace;
    if(mode==='closing') f.sent=()=>f.engine.beginClose();
    if(mode==='model') f.confirmed='other';
    if(mode==='service') f.sent=()=>{throw new Error('network timeout');};
    await assert.rejects(f.request());
    assert.equal(f.submitted.length,1);
    f.idle();
  });
});
