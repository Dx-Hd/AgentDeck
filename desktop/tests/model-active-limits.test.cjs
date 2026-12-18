'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const transport=require('../core/rpc.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {catalogue,selectedLimits}=require('../core/acp-models.cjs');
const {mergeModelLimits,effortLimits}=require('../core/model-limits.cjs');
const {preview,captureGroups,choose}=require('../core/model-routing.cjs');

const idle={request:()=>assert.fail('读取已知档位不应发出请求')};
const model={id:'alpha',efforts:['low','high'],defaultEffort:'low'};
const configs=(levels=[],models=[{value:'alpha'}])=>[
  {id:'model',currentValue:'alpha',options:models},
  {id:'thought_level',currentValue:'high',options:levels},
];

async function fixture(t,provider='codex') {
  const parent=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(parent,'ad-model-guard-'));
  const project=path.join(root,'work');
  fs.mkdirSync(project);
  const store=new Store(path.join(root,'isolated.sqlite'));
  const f={root,project,store,submitted:[],catalog:{provider,defaultModel:'alpha',defaultEffort:'low',models:[{...model}]}};
  const adapters={
    async listModels(){return f.catalog;},
    async runStep(call) {
      const actual={...call.role,...f.actual};
      call.beforePrompt(actual);
      f.submitted.push(actual);
      return {text:'已核对。',confirmedModel:actual.model};
    },
  };
  const engine=f.engine=new Engine(store,adapters);
  engine.tools=[{id:provider,available:true,access:['read','write']}];
  await engine.setProject(project);
  t.after(async()=>{
    await engine.stop();
    store.close();
    assert.equal(fs.realpathSync.native(root),root);
    assert.equal(path.dirname(root),parent);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  f.set=(effort='',options={})=>store.saveProjectTeam(project,{
    roleIds:['developer'],profiles:{developer:{provider,model:'alpha',effort}},
    modelGroups:{developer:{enabled:true,maxRetries:1,allowCrossProvider:false,allowPaid:false,autoFailover:false,
      candidates:[{provider,model:'beta',effort:''}],...options}},
  });
  f.preview=()=>preview(engine,{project,roleId:'developer',taskType:'只读任务'});
  f.send=async source=>{
    const text='@开发工程师 只读核对本地结果，禁止二次委派。';
    const ids=source?await engine.dispatchAutomation({project,text,source,roleId:'developer'}):await engine.send({text});
    const {run}=engine.resolve(ids);
    const deadline=Date.now()+4000;
    while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
      assert.ok(Date.now()<deadline,'等待模拟模型核对超时');
      await delay(5);
    }
    return run;
  };
  f.set();
  return f;
}

test('暂停规则后手动运行与定时触发按原授权区分，手动仍受计费和自动重试限制',async t=>{
  const f=await fixture(t);
  const source={kind:'automation',name:'只读测试',id:'rule',trigger:'manual',occurrence:'man-1'};
  let paused=true;
  f.engine.isAutomationPaused=()=>paused;
  assert.equal((await f.send(source)).state,'completed');
  assert.equal((await f.send({...source,trigger:'schedule',occurrence:'schedule-1'})).state,'failed');
  f.actual={requiresPayment:true};
  assert.equal((await f.send({...source,occurrence:'man-2'})).state,'failed');
  assert.equal(f.submitted.length,1);
  f.set('',{autoFailover:true});
  paused=false;
  let attempts=0,requests=0;
  f.engine.adapters.runStep=async call=>{
    if(++attempts===2) paused=true;
    call.beforePrompt(call.role);
    requests++;
    throw Error('network timeout');
  };
  const run=await f.send({...source,occurrence:'man-3',recoveryPolicy:{maxRetries:1}});
  assert.equal(run.state,'failed');
  assert.equal(run.recovery.used,1);
  assert.equal(attempts,2);
  assert.equal(requests,1);
  assert.match(run.steps[0].modelDecision.blocked,/授权已变化/);
});

test('暂停的调度目标仅在用户明确恢复后允许再次选择模型，仍不能自动容灾或使用付费档',async t=>{
  const f=await fixture(t);
  const roles=f.store.rolesForRun(undefined,f.project);
  const step={role:roles.find(role=>role.id==='developer'),roleId:'developer',access:'read',kind:'work'};
  const run={roles,steps:[step],goal:{directory:f.project},
    source:{kind:'automation',id:'paused-goal',trigger:'schedule'}};
  f.engine.isAutomationPaused=()=>true;
  captureGroups(f.store,f.store.projectTeam(f.project),run,undefined,f.engine,f.project);
  const select=options=>choose(f.engine,{project:f.project},run,step,f.project,new AbortController().signal,options);
  assert.equal((await select()).selected,null);
  run.goal.resumedByUserAt=Date.now();
  assert.equal((await select()).selected.model,'alpha');
  assert.equal((await select({retry:'network'})).selected,null);
  f.catalog.models[0].billing='paid';
  assert.equal((await select()).skipped[0].reason,'paid');
  assert.deepEqual(f.submitted,[]);
});

test('目录、工作区、计费和额度限制取交集，后来的同名选项不能清除前项的限制',()=>{
  const a='D:\\Demo\\A',b='D:\\Demo\\B';
  const merged=mergeModelLimits({access:['write','read'],remainingPercent:45,workspaces:[a,b]},
    {billing:'PAID',limits:{access:['read'],remainingPercent:9,workspaces:[a.toLowerCase()]}},
    {paid:false,remainingPercent:99,workspaces:[b,a]});
  assert.deepEqual(merged,{access:['read'],remainingPercent:9,workspaces:[a],paid:true});
  assert.deepEqual(mergeModelLimits({access:['read']},{access:['write']}),{access:[]});
  assert.equal(mergeModelLimits({workspace:a},{workspace:b}).workspaceAvailable,false);
  assert.equal(mergeModelLimits({workspace:a},{workspaces:[b]}).workspaceAvailable,false);
  assert.equal(mergeModelLimits({limits:{quotaRemaining:0}},{quotaRemaining:1}).quotaExhausted,true);
  assert.equal(mergeModelLimits({limits:{access:'read'}}).access.length,0);
  assert.equal(effortLimits({efforts:['high'],effortLimits:{high:null}},'high').available,false);
});

test('ACP 旧目录、会话、嵌套分组、重复模型与付费变体全部保留约束',async()=>{
  const legacy={sessionId:'s',requiresPayment:true,models:{currentModelId:'alpha',availableModels:[{modelId:'alpha'}]}};
  assert.equal((await catalogue(idle,legacy)).paid,true);
  for(const input of [
    [{value:'alpha',paid:true},{value:'alpha'}],
    [{options:[{value:'alpha'}],limits:{requiresPayment:true}}],
    [{billing:'paid',options:[{options:[{value:'alpha'}]}]}],
  ]) {
    const session={sessionId:'s',configOptions:configs([],input)};
    const catalog=await catalogue(idle,session);
    assert.equal(catalog.models.length,1);
    assert.equal(catalog.models[0].paid,true);
    assert.equal(selectedLimits(session,'alpha','high').paid,true);
  }
  const variants={sessionId:'s',configOptions:configs([{value:'low'},{value:'high'}]),
    models:{currentModelId:'alpha-high',availableModels:[{modelId:'alpha-high',billing:'paid'}]}};
  const catalog=await catalogue(idle,variants);
  assert.equal(catalog.models[0].effortLimits.high.paid,true);
  assert.equal(selectedLimits(variants,'alpha','high').paid,true);
  assert.equal(selectedLimits(variants,'alpha','low').paid,undefined);
});

test('目录中的付费默认档位在预览和派发时均被过滤，明确选择免费档可正常只读运行',async t=>{
  const f=await fixture(t,'antigravity');
  const session={sessionId:'s',configOptions:configs([{value:'low'},{value:'high',limits:{requiresPayment:true}}])};
  f.catalog=await catalogue(idle,session);
  assert.equal((await f.preview()).skipped[0].reason,'paid');
  assert.equal((await f.send()).state,'failed');
  assert.deepEqual(f.submitted,[]);
  f.set('low');
  assert.equal((await f.preview()).selected.effort,'low');
  assert.equal((await f.send()).state,'completed');
  assert.deepEqual(f.submitted.map(row=>[row.effort,row.access]),[['low','read']]);
  f.set('high',{allowPaid:true});
  assert.equal((await f.preview()).selected.effort,'high');
  assert.equal((await f.send()).state,'completed');
  assert.equal(f.submitted.length,2);
});

test('提交前重新检查计费、权限、目录与可用额度，授权付费也不能越过其他边界',async t=>{
  const f=await fixture(t);
  const wrong=path.join(f.root,'other');
  for(const patch of [{paid:true},{requiresPayment:true},{billing:'paid'},{limits:{requiresPayment:true}},
    {quotaExhausted:true},{quotaRemaining:0},{workspaceAvailable:false},{available:false},{connected:false},
    {limits:{workspaces:[wrong]}},{limits:{access:['write']}},{access:'write'},{limits:{access:'read'}}]) {
    f.actual=patch;
    assert.equal((await f.preview()).selected.model,'alpha');
    const run=await f.send();
    assert.equal(run.state,'failed',JSON.stringify(patch));
    assert.match(run.steps[0].modelDecision.blocked,/授权已变化/);
    assert.equal(run.steps[0].modelDecision.submittedAt,undefined);
    assert.equal(JSON.stringify(run.steps[0].modelDecision).includes(wrong),false);
  }
  assert.equal(f.submitted.length,0);
  f.set('',{allowPaid:true});
  f.actual={billing:'paid',limits:{access:['write']}};
  assert.equal((await f.send()).state,'failed');
  assert.equal(f.submitted.length,0);
  f.actual={billing:'paid',limits:{access:['read'],workspace:f.project}};
  assert.equal((await f.send()).state,'completed');
  assert.equal(f.submitted.length,1);
});

test('实际档位偏离免费默认值时复核该档付费权限，缺少实际档位不能假定为免费',async t=>{
  const f=await fixture(t);
  f.catalog.models[0].effortLimits={high:{paid:true}};
  assert.equal((await f.preview()).selected.model,'alpha');
  for(const effort of ['high','']) {
    f.actual={effort};
    assert.equal((await f.send()).state,'failed');
  }
  assert.equal(f.submitted.length,0);
  f.actual={effort:'low'};
  assert.equal((await f.send()).state,'completed');
  assert.equal(f.submitted.length,1);
});

test('Codex 保留线同时约束目录、具体档位及发送前的实际限制',async t=>{
  const f=await fixture(t);
  f.engine.adapters.readCodexRateLimits=async()=>assert.fail('仅使用本机模拟额度');
  f.engine.readAutomationQuota=async()=>({status:'ready',aboveReserve:true,windows:[{remainingPercent:80}]});
  f.set('low',{codexReservePercent:20});
  f.catalog.remainingPercent=20;
  assert.equal((await f.preview()).skipped[0].reason,'quota');
  delete f.catalog.remainingPercent;
  f.catalog.models[0].effortLimits={low:{remainingPercent:15}};
  assert.equal((await f.preview()).skipped[0].reason,'quota');
  f.catalog.models[0].effortLimits={low:{remainingPercent:40}};
  assert.equal((await f.preview()).selected.model,'alpha');
  f.actual={limits:{remainingPercent:20}};
  assert.equal((await f.send()).state,'failed');
  assert.deepEqual(f.submitted,[]);
});

test('真实 ACP 适配器收到同会话最新付费限制时在 session/prompt 前拒绝，忽略其他会话限制',async t=>{
  const f=await fixture(t,'antigravity');
  f.set('high');
  t.mock.method(os,'homedir',()=>f.root);
  let paid=true,submitted=0;
  const rpc=t.mock.method(transport,'openRpc',handlers=>({
    async close(){},
    async request(method,params,_timeout,_timeoutError,onResponse) {
      if(method==='initialize') return {protocolVersion:1,agentCapabilities:{}};
      if(method==='session/new') {
        onResponse?.();
        return {sessionId:'selected',configOptions:configs([{value:'high'}]),
          modes:{availableModes:[{id:'plan'},{id:'default'}],currentModeId:'default'}};
      }
      if(method==='session/set_mode') {
        handlers.onNotify('session/update',{sessionId:paid?'selected':'other',
          update:{sessionUpdate:'config_option_update',configOptions:configs([{value:'high',billing:'paid'}])}});
        return {};
      }
      if(method==='session/prompt') {
        submitted++;
        handlers.onNotify('session/update',{sessionId:'selected',update:{sessionUpdate:'agent_message_chunk',
          content:{type:'text',text:'模拟 ACP 回复'}}});
        return {stopReason:'end_turn'};
      }
      assert.fail('意外的模拟 ACP 操作 '+method);
    },
  }));
  const file=require.resolve('../core/antigravity-provider.cjs'),prior=require.cache[file];
  delete require.cache[file];
  const {runAntigravity}=require(file);
  if(prior) require.cache[file]=prior;else delete require.cache[file];
  rpc.mock.restore();
  f.engine.adapters.runStep=call=>runAntigravity({...call,binary:'mock-only'});
  const blocked=await f.send();
  assert.equal(blocked.state,'failed');
  assert.match(blocked.steps[0].error,/付费/);
  assert.equal(submitted,0);
  paid=false;
  assert.equal((await f.send()).state,'completed');
  assert.equal(submitted,1);
});
