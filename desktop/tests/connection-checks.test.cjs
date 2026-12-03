'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {setTimeout:delay}=require('node:timers/promises');
const {ConnectionChecks}=require('../core/connection-checks.cjs');
const {providerFailure}=require('../core/provider-errors.cjs');

function reply(call,extra={}) {return {text:call.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]+/)[0],model:'selected-model',effort:'low',...extra};}
const choice={provider:'antigravity',model:'selected-model',effort:'low'};
async function until(predicate) {for(let n=0;n<200&&!predicate();n++)await delay(5);assert.ok(predicate(),'operation did not start');}

test('a real model receipt is required, the probe uses an empty temporary project, and results survive reopening',async()=>{
  let project,saved;
  const checker=new ConnectionChecks({findBinary:()=>'/official/agy',runStep:async call=>{
    project=call.project;assert.deepEqual(await fs.readdir(project),[]);assert.equal(call.role.access,'read');
    assert.equal(call.sessionId,undefined);assert.equal(call.role.model,'selected-model');assert.equal(call.role.effort,'low');
    assert.equal(call.overrides.antigravity,'/official/agy');return reply(call);
  }},{overrides:()=>({antigravity:'/official/agy'}),persist:value=>saved=value});
  const result=await checker.check(choice);
  assert.equal(result.status,'passed');assert.equal(result.model,'selected-model');assert.equal(result.binary,'/official/agy');
  assert.ok(result.finishedAt>=result.startedAt);await assert.rejects(fs.stat(project),{code:'ENOENT'});
  assert.equal(new ConnectionChecks({}, {initial:saved}).snapshot().antigravity.status,'passed');
  assert.equal(JSON.stringify(saved).includes('AGENTDECK_CONNECTION_OK_'),false);
});

test('CLI availability or a warning reply can never count as a successful model connection',async()=>{
  const checker=new ConnectionChecks({runStep:async()=>({text:'CLI ready, logged in',model:'selected-model'})});
  assert.equal((await checker.check(choice)).status,'failed');
  checker.adapters.runStep=async()=>({text:'⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.'});
  const result=await checker.check(choice);assert.equal(result.status,'failed');assert.equal(result.kind,'region');
  assert.match(result.hint,/实际使用的网络出口/);
});

test('cancellation discards late replies, permits a new check, and cleans each probe directory',async()=>{
  let pending,firstProject;
  const checker=new ConnectionChecks({runStep:call=>{firstProject=call.project;return new Promise(resolve=>{pending=()=>resolve(reply(call));});}});
  const first=checker.check(choice);await until(()=>pending);
  await assert.rejects(checker.check(choice),/正在实测/);
  await checker.cancel('antigravity');assert.equal((await first).status,'cancelled');
  await assert.rejects(fs.stat(firstProject),{code:'ENOENT'});
  checker.adapters.runStep=async call=>reply(call,{model:'second-model'});
  await checker.check({...choice,model:'second-model'});pending();await delay(10);
  assert.equal(checker.snapshot().antigravity.model,'second-model');assert.equal(checker.snapshot().antigravity.status,'passed');
});

test('a hung provider times out without claiming successful authentication or model access',async()=>{
  let project;
  const checker=new ConnectionChecks({runStep:call=>{project=call.project;return new Promise(()=>{});}},{timeout:80});
  const result=await checker.check(choice);assert.equal(result.status,'failed');assert.equal(result.kind,'network');
  assert.ok(result.durationMs>=70);assert.equal(checker.active.size,0);await assert.rejects(fs.stat(project),{code:'ENOENT'});
});

test('providers run independently and changing a CLI cancels and removes its prior result',async()=>{
  let firstStarted=false,signal;
  const checker=new ConnectionChecks({runStep:call=>{
    if(call.role.provider==='antigravity'){firstStarted=true;signal=call.signal;return new Promise(()=>{});}
    return Promise.resolve(reply(call));
  }});
  const first=checker.check(choice);await until(()=>firstStarted);
  assert.equal((await checker.check({...choice,provider:'codex'})).status,'passed');
  await checker.invalidate('antigravity');await first;assert.equal(signal.aborted,true);
  assert.equal(checker.snapshot().antigravity,undefined);assert.equal(checker.snapshot().codex.status,'passed');
});

test('shutdown stops probes and reopening an unfinished check reports interruption',async()=>{
  let started=false;
  const checker=new ConnectionChecks({runStep:()=>{started=true;return new Promise(()=>{});}});
  const running=checker.check(choice);await until(()=>started);await checker.stop();await running;
  await assert.rejects(checker.check(choice),/正在关闭/);assert.equal(checker.snapshot().antigravity.status,'cancelled');
  const restored=new ConnectionChecks({}, {initial:{antigravity:{status:'checking',startedAt:1}}});
  assert.equal(restored.snapshot().antigravity.status,'interrupted');assert.equal(restored.active.size,0);
});

test('invalid selections fail before invoking the CLI',async()=>{
  let calls=0;const checker=new ConnectionChecks({runStep:async()=>{calls++;}});
  await assert.rejects(checker.check({...choice,provider:'unknown'}),/执行工具/);
  await assert.rejects(checker.check({...choice,model:'bad\nmodel'}),/模型名称/);
  await assert.rejects(checker.check({...choice,effort:'very high'}),/思考强度/);
  assert.equal(calls,0);assert.deepEqual(checker.snapshot(),{});
});

test('the UI never receives a retryable state while the old operation remains active',async()=>{
  let checker;
  checker=new ConnectionChecks({runStep:async call=>reply(call)},{change:()=>{
    if(checker.snapshot().antigravity?.status!=='checking') assert.equal(checker.active.has('antigravity'),false);
  }});
  await checker.check(choice);
  checker.adapters.runStep=async()=>{throw new Error('network error');};
  await checker.check(choice);
});

test('Codex default effort follows resolved CLI configuration rather than the model recommendation',async()=>{
  const {effortDefaults}=await import('../ui/model-defaults.mjs');
  const entry={provider:'codex',defaultModel:'configured',defaultEffort:'max',models:[
    {id:'configured',efforts:['low','max'],defaultEffort:'low'},
    {id:'selected',efforts:['low','max'],defaultEffort:'low'},
    {id:'limited',efforts:['low'],defaultEffort:'low'},
  ]};
  assert.equal(effortDefaults(entry,'selected').defaultEffort,'max');
  assert.equal(effortDefaults(entry,'').defaultEffort,'max');
  assert.equal(effortDefaults(entry,'limited').defaultEffort,'');
  assert.equal(effortDefaults({...entry,provider:'antigravity'},'selected').defaultEffort,'low');
});

test('failure advice distinguishes region, login, quota, model and transport without guessing account country',()=>{
  for(const [message,kind] of [['Detected location: CN','region'],['401 UNAUTHENTICATED','login'],['429 RESOURCE_EXHAUSTED','quota'],['Unknown model selected','model'],['connect ECONNRESET','network'],['找不到 Antigravity CLI','cli']]) {
    assert.equal(providerFailure(new Error(message)).kind,kind);
  }
  assert.equal(providerFailure('验收未通过：间距过小').kind,'other');
  assert.equal(providerFailure('Antigravity 已结束，但未返回文本答复。').kind,'empty');
  assert.equal(providerFailure('Antigravity 要求完成账号验证（Verification Required）。').kind,'verification');
  assert.equal(providerFailure('User location is not supported').hint.includes('账号属于中国'),false);
});

test('connection model discovery works without a selected project and cleans its isolated directory',async()=>{
  const os=require('node:os'),path=require('node:path');
  const {Store}=require('../core/store.cjs'),{Engine}=require('../core/engine.cjs');
  const data=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-catalog-test-'));const store=new Store(path.join(data,'state.sqlite'));
  let temporary,calls=0;const engine=new Engine(store,{listModels:async({project})=>{calls++;temporary=project;assert.notEqual(project,data);assert.deepEqual(await fs.readdir(project),[]);return {models:[{id:'example'}]};}});
  try {
    const [first,second]=await Promise.all([engine.listModels('codex',undefined,true),engine.listModels('codex',undefined,true)]);
    assert.deepEqual(first,second);assert.equal(calls,1);assert.equal(engine.project,'');await assert.rejects(fs.stat(temporary),{code:'ENOENT'});
  } finally {await engine.stop();store.close();await fs.rm(data,{recursive:true,force:true});}
});
