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

test('per-model and per-effort results are retained across probes and reopenings without overwriting earlier combinations',async()=>{
  let saved,mode='pass';
  const checker=new ConnectionChecks({findBinary:()=>'/official/agy',runStep:async call=>{
    if(mode==='quota') throw new Error('429 RESOURCE_EXHAUSTED');
    if(mode==='region') throw new Error('User location is not supported');
    return reply(call,{model:call.role.model,effort:call.role.effort});
  }},{overrides:()=>({antigravity:'/official/agy'}),persist:value=>saved=value});

  const geminiLow=await checker.check({provider:'antigravity',model:'gemini-pro',effort:'low'});
  assert.equal(geminiLow.status,'passed');
  mode='quota';
  const claudeLow=await checker.check({provider:'antigravity',model:'claude-sonnet',effort:'low'});
  assert.equal(claudeLow.status,'failed');
  assert.equal(claudeLow.kind,'quota');
  mode='region';
  const geminiHigh=await checker.check({provider:'antigravity',model:'gemini-pro',effort:'high'});
  assert.equal(geminiHigh.status,'failed');
  assert.equal(geminiHigh.kind,'region');

  const reopened=new ConnectionChecks({findBinary:()=>'/official/agy'},{initial:saved});
  const snap=reopened.snapshot().antigravity;
  assert.equal(snap.requestedModel,'gemini-pro');
  assert.equal(snap.requestedEffort,'high');
  assert.equal(snap.status,'failed');
  assert.equal(snap.history.length,3);
  assert.equal(snap.history.find(item=>item.requestedModel==='gemini-pro' && item.requestedEffort==='low').status,'passed');
  assert.equal(snap.history.find(item=>item.requestedModel==='claude-sonnet' && item.requestedEffort==='low').kind,'quota');
  assert.equal(snap.history.find(item=>item.requestedModel==='gemini-pro' && item.requestedEffort==='high').kind,'region');

  // Re-testing only updates the selected model+effort combination.
  mode='pass';
  await checker.check({provider:'antigravity',model:'claude-sonnet',effort:'low'});
  const updated=checker.snapshot().antigravity;
  assert.equal(updated.history.find(item=>item.requestedModel==='claude-sonnet' && item.requestedEffort==='low').status,'passed');
  assert.equal(updated.history.find(item=>item.requestedModel==='gemini-pro' && item.requestedEffort==='low').status,'passed');
  assert.equal(updated.history.find(item=>item.requestedModel==='gemini-pro' && item.requestedEffort==='high').status,'failed');
});

test('legacy single-record format becomes the first history entry and cancelling a second model keeps the first',async()=>{
  const legacy={antigravity:{provider:'antigravity',requestedModel:'gemini-pro',requestedEffort:'medium',model:'gemini-pro',effort:'medium',
    binary:'/official/agy',status:'passed',startedAt:100,finishedAt:200,durationMs:100,title:'模型回复正常',hint:'已通过'}};
  let started=false,saved;
  const checker=new ConnectionChecks({findBinary:()=>'/official/agy',runStep:()=>{started=true;return new Promise(()=>{});}},
    {initial:legacy,overrides:()=>({antigravity:'/official/agy'}),persist:value=>saved=value});
  assert.equal(checker.snapshot().antigravity.history.length,1);
  assert.equal(checker.snapshot().antigravity.history[0].requestedModel,'gemini-pro');

  const second=checker.check({provider:'antigravity',model:'claude-sonnet',effort:'low'});
  await until(()=>started);
  await checker.cancel('antigravity');
  await second;
  assert.equal(saved.antigravity.status,'cancelled');
  assert.equal(saved.antigravity.history.length,2);
  assert.equal(saved.antigravity.history.find(item=>item.requestedModel==='gemini-pro' && item.requestedEffort==='medium').status,'passed');
  assert.equal(saved.antigravity.history.find(item=>item.requestedModel==='claude-sonnet' && item.requestedEffort==='low').status,'cancelled');
});

test('history is capped at 24 entries and invalidated by adapter revision mismatch or invalidate()',async()=>{
  let revision='rev-1';
  const checker=new ConnectionChecks({hasProvider:id=>id==='custom',providerRevision:()=>revision,findBinary:()=>'/custom/cli',
    runStep:async call=>reply(call,{model:call.role.model,effort:call.role.effort})});
  for(let i=0;i<26;i++) {
    await checker.check({provider:'custom',model:'model-'+i,effort:''});
  }
  const snap=checker.snapshot().custom;
  assert.equal(snap.history.length,24);
  assert.equal(snap.history[0].requestedModel,'model-25');
  assert.equal(snap.history.some(item=>item.requestedModel==='model-0'),false);
  assert.equal(snap.history.some(item=>item.requestedModel==='model-1'),false);

  revision='rev-2';
  assert.equal(checker.snapshot().custom,undefined);
  revision='rev-1';
  await checker.invalidate('custom');
  assert.equal(checker.snapshot().custom,undefined);
});

test('in-place overwrite and same-name replacement invalidate cached connection receipts immediately and across reopenings',async t=>{
  const os=require('node:os'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-identity-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50}));
  const cliPath=path.join(root,'agy.exe');
  await fs.writeFile(cliPath,'cli-v1');

  let saved,mode='v1';
  const adapters={
    findBinary:()=>cliPath,
    runStep:async call=>{
      if(mode==='v2-fail') throw new Error('429 RESOURCE_EXHAUSTED');
      return reply(call,{model:mode==='v3-pass'?'v3-model':call.role.model});
    },
  };
  const checker=new ConnectionChecks(adapters,{overrides:()=>({antigravity:cliPath}),persist:value=>saved=value});
  const first=await checker.check(choice);
  assert.equal(first.status,'passed');
  assert.ok(first.cliIdentity?.path);
  assert.ok(first.cliIdentity?.signature);
  assert.equal(checker.snapshot().antigravity.status,'passed');

  // 1. In-place overwrite at the exact same path.
  await fs.writeFile(cliPath,'cli-v2-in-place-overwrite');
  mode='v2-fail';
  assert.equal(checker.snapshot().antigravity,undefined);
  assert.equal(new ConnectionChecks(adapters,{initial:saved,overrides:()=>({antigravity:cliPath})}).snapshot().antigravity,undefined);

  const second=await checker.check(choice);
  assert.equal(second.status,'failed');
  assert.equal(second.kind,'quota');
  assert.equal(checker.snapshot().antigravity.status,'failed');
  assert.notEqual(second.cliIdentity.signature,first.cliIdentity.signature);

  // 2. Same-name replacement via atomic rename at the same path.
  const staged=path.join(root,'agy.exe.next');
  await fs.writeFile(staged,'cli-v3-replaced');
  await fs.rename(staged,cliPath);
  mode='v3-pass';
  assert.equal(checker.snapshot().antigravity,undefined);
  assert.equal(new ConnectionChecks(adapters,{initial:saved,overrides:()=>({antigravity:cliPath})}).snapshot().antigravity,undefined);

  const third=await checker.check(choice);
  assert.equal(third.status,'passed');
  assert.equal(third.model,'v3-model');
  assert.equal(checker.snapshot().antigravity.status,'passed');
});

test('updating the CLI while a connection check is running prevents publishing the old receipt as current',async t=>{
  const os=require('node:os'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-inflight-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50}));
  const cliPath=path.join(root,'agy.exe');
  await fs.writeFile(cliPath,'cli-v1');

  let releaseOldReply,started=false,saved;
  const adapters={
    findBinary:()=>cliPath,
    runStep:call=>{
      if(!started) {
        started=true;
        return new Promise(resolve=>{releaseOldReply=()=>resolve(reply(call));});
      }
      return Promise.resolve(reply(call,{model:'new-cli-model'}));
    },
  };
  const checker=new ConnectionChecks(adapters,{overrides:()=>({antigravity:cliPath}),persist:value=>saved=value});
  const running=checker.check(choice);
  await until(()=>releaseOldReply);

  // Replace the CLI binary while the old probe is still in flight.
  await fs.writeFile(cliPath,'cli-v2-while-running');
  // Keep exposing the real checking state and stop entry while active; only stale history is filtered.
  const midFlight=checker.snapshot().antigravity;
  assert.equal(midFlight?.status,'checking');
  assert.deepEqual(midFlight?.history,[]);
  releaseOldReply();

  const result=await running;
  assert.equal(result.status,'interrupted');
  assert.equal(checker.snapshot().antigravity,undefined);
  assert.equal(saved?.antigravity,undefined);
  assert.equal(checker.active.size,0);

  // Cancelling an active probe after CLI update also keeps checking until cancelled, then cleans up.
  let secondStarted=false;
  adapters.runStep=()=>{secondStarted=true;return new Promise(()=>{});};
  const secondRun=checker.check(choice);
  await until(()=>secondStarted);
  await fs.writeFile(cliPath,'cli-v3-before-cancel');
  assert.equal(checker.snapshot().antigravity?.status,'checking');
  await checker.cancel('antigravity');
  await secondRun;
  assert.equal(checker.snapshot().antigravity,undefined);
  assert.equal(checker.active.size,0);

  // A subsequent probe binds to the updated CLI and succeeds.
  adapters.runStep=call=>Promise.resolve(reply(call,{model:'new-cli-model'}));
  const retest=await checker.check(choice);
  assert.equal(retest.status,'passed');
  assert.equal(retest.model,'new-cli-model');
  assert.equal(checker.snapshot().antigravity.status,'passed');
});

test('legacy records without cliIdentity are not treated as valid when a real CLI file exists',async t=>{
  const os=require('node:os'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-legacy-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50}));
  const cliPath=path.join(root,'agy.exe');
  await fs.writeFile(cliPath,'cli-real');

  const legacyWithoutIdentity={antigravity:{provider:'antigravity',requestedModel:'selected-model',requestedEffort:'low',
    model:'selected-model',effort:'low',binary:cliPath,status:'passed',startedAt:100,finishedAt:200,durationMs:100,
    title:'模型回复正常',hint:'已通过'}};
  const checker=new ConnectionChecks({findBinary:()=>cliPath},{initial:legacyWithoutIdentity,overrides:()=>({antigravity:cliPath})});
  assert.equal(checker.snapshot().antigravity,undefined);
});

test('external adapter script updates invalidate connection checks while missing adapter paths keep prior fallback behavior',async t=>{
  const os=require('node:os'),path=require('node:path');
  const {Store}=require('../core/store.cjs');
  const {createProviders}=require('../core/providers.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-ext-'));
  const store=new Store(path.join(root,'state.sqlite'));
  t.after(async()=>{store.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50});});

  const script=path.join(root,'adapter.cjs');
  const code=[
    "'use strict';const fs=require('node:fs');",
    "const req=JSON.parse(fs.readFileSync(0,'utf8'));",
    "const send=result=>process.stdout.write(JSON.stringify({protocol:'agentdeck-cli-v1',ok:true,result}));",
    "if(req.method==='describe') send({id:'ext-cli',access:['read'],models:[{id:'m1',efforts:['low'],defaultEffort:'low'}],defaultModel:'m1'});",
    "else {const m=req.params.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]+/)[0];send({access:'read',model:'m1',effort:'low',text:m});}",
  ].join('\n');
  await fs.writeFile(script,code);

  const providers=createProviders(store,{probeBuiltins:async()=>[]});
  await providers.installProvider({schemaVersion:1,protocol:'agentdeck-cli-v1',id:'ext-cli',name:'Ext CLI',
    executable:process.execPath,args:[script],access:['read']});

  const checker=new ConnectionChecks(providers);
  const first=await checker.check({provider:'ext-cli',model:'m1',effort:'low'});
  assert.equal(first.status,'passed');
  assert.ok(first.cliIdentity?.files?.[0]?.signature);
  assert.equal(checker.snapshot()['ext-cli'].status,'passed');

  // Updating the adapter script without changing executable (node.exe) invalidates the receipt.
  await fs.appendFile(script,'\n// updated adapter script\n');
  assert.equal(checker.snapshot()['ext-cli'],undefined);

  // Missing actual file for a third-party adapter preserves prior available behavior.
  const missingChecker=new ConnectionChecks({
    hasProvider:id=>id==='missing-ext',
    providerRevision:()=>'rev-1',
    cliIdentity:()=>({binary:'/nonexistent/ext-cli',identity:null}),
    runStep:async call=>reply(call,{model:call.role.model,effort:call.role.effort}),
  });
  const missingRes=await missingChecker.check({provider:'missing-ext',model:'m1',effort:'low'});
  assert.equal(missingRes.status,'passed');
  assert.equal(missingChecker.snapshot()['missing-ext'].status,'passed');
});

test('repeated snapshot() calls do not trigger synchronous package discovery when saved MSIX Codex path is missing',async t=>{
  const os=require('node:os'),path=require('node:path');
  const childProcess=require('node:child_process');
  const {Store}=require('../core/store.cjs');
  const providersModulePath=require.resolve('../core/providers.cjs');
  const originalExecFileSync=childProcess.execFileSync;
  const originalProvidersCache=require.cache[providersModulePath];
  let packageQueries=0;
  childProcess.execFileSync=(file,args,...rest)=>{
    if(Array.isArray(args) && args.some(arg=>String(arg).includes('Get-AppxPackage'))) {
      packageQueries++;
      return '[]';
    }
    return originalExecFileSync(file,args,...rest);
  };
  delete require.cache[providersModulePath];
  const {createProviders}=require('../core/providers.cjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-msix-'));
  const store=new Store(path.join(root,'state.sqlite'));
  t.after(async()=>{
    childProcess.execFileSync=originalExecFileSync;
    if(originalProvidersCache) require.cache[providersModulePath]=originalProvidersCache;
    else delete require.cache[providersModulePath];
    store.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50});
  });

  const missingMsixPath='C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0\\app\\resources\\codex.exe';
  const providers=createProviders(store,{probeBuiltins:async()=>[]});
  const initial={codex:{provider:'codex',requestedModel:'gpt-5',requestedEffort:'low',model:'gpt-5',effort:'low',
    binary:missingMsixPath,status:'passed',startedAt:100,finishedAt:200,durationMs:100,title:'模型回复正常',hint:'已通过'}};
  const checker=new ConnectionChecks(providers,{initial,overrides:()=>({codex:missingMsixPath})});
  for(let i=0;i<5;i++) {
    assert.equal(checker.snapshot().codex?.status,'passed');
  }
  assert.equal(packageQueries,0);

  // Empty binary / empty override records must also avoid calling adapter discovery during snapshot().
  let emptyTargetDiscoveries=0;
  const emptyTargetChecker=new ConnectionChecks({
    cliIdentity:()=>{emptyTargetDiscoveries++;return {binary:'',identity:null};},
  },{
    initial:{codex:{provider:'codex',requestedModel:'gpt-5',requestedEffort:'low',model:'gpt-5',effort:'low',
      binary:'',status:'failed',startedAt:100,finishedAt:200,durationMs:100,title:'未找到 CLI',hint:'请配置 CLI'}},
    overrides:()=>({}),
  });
  for(let i=0;i<5;i++) {
    assert.equal(emptyTargetChecker.snapshot().codex?.status,'failed');
  }
  assert.equal(emptyTargetDiscoveries,0);
});

test('recovered CLI path remains visible during checking, after completion, and across reopenings even when stale override does not exist',async t=>{
  const os=require('node:os'),path=require('node:path');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-conn-recovered-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3,retryDelay:50}));
  const staleOverride=path.join(root,'WindowsApps','OpenAI.Codex_1.0.0.0_x64__2p2nqsd0c76g0','app','resources','codex.exe');
  const recoveredCli=path.join(root,'WindowsApps','OpenAI.Codex_2.0.0.0_x64__2p2nqsd0c76g0','app','resources','codex.exe');
  const otherCli=path.join(root,'other','codex.exe');
  await fs.mkdir(path.dirname(recoveredCli),{recursive:true});
  await fs.mkdir(path.dirname(otherCli),{recursive:true});
  await fs.writeFile(recoveredCli,'codex-recovered-v2');
  await fs.writeFile(otherCli,'codex-other');

  let currentOverride=staleOverride,releaseReply,saved;
  const adapters={
    findBinary:(_id,override)=>override===otherCli?otherCli:recoveredCli,
    runStep:call=>new Promise(resolve=>{releaseReply=()=>resolve(reply(call,{model:'gpt-5',effort:'low'}));}),
  };
  const checker=new ConnectionChecks(adapters,{overrides:()=>({codex:currentOverride}),persist:value=>saved=value});
  const running=checker.check({provider:'codex',model:'gpt-5',effort:'low'});
  await until(()=>releaseReply);

  // While checking, snapshot exposes checking state even though staleOverride does not exist.
  assert.equal(checker.snapshot().codex?.status,'checking');
  releaseReply();

  const result=await running;
  assert.equal(result.status,'passed');
  assert.equal(result.binary,recoveredCli);
  assert.equal(checker.snapshot().codex?.status,'passed');
  assert.equal(saved.codex?.status,'passed');

  // Reopening with the same stale override keeps the recovered receipt visible.
  const reopened=new ConnectionChecks(adapters,{initial:saved,overrides:()=>({codex:staleOverride})});
  assert.equal(reopened.snapshot().codex?.status,'passed');
  assert.equal(reopened.snapshot().codex?.binary,recoveredCli);

  // Switching override to another available CLI invalidates the existing receipt.
  currentOverride=otherCli;
  assert.equal(checker.snapshot().codex,undefined);

  // Restoring stale override and overwriting the recovered file in place invalidates the receipt.
  currentOverride=staleOverride;
  assert.equal(checker.snapshot().codex?.status,'passed');
  await fs.writeFile(recoveredCli,'codex-recovered-v2-overwritten');
  assert.equal(checker.snapshot().codex,undefined);
  assert.equal(new ConnectionChecks(adapters,{initial:saved,overrides:()=>({codex:staleOverride})}).snapshot().codex,undefined);
});

test('connection checks preserve confirmed model selection failure reasons and legacy fallback across reopenings',async()=>{
  let saved,mode='catalog-missing';
  const checker=new ConnectionChecks({findBinary:()=>'/official/agy',runStep:async()=>{
    if(mode==='catalog-missing') {
      throw Object.assign(new Error('Antigravity 当前会话未返回可选模型目录，且未确认当前模型，请求的模型 gemini-4-neon 不可用。'),{
        modelSelectionFailure:{category:'session-model-unconfirmed',requestedModel:'gemini-4-neon',confirmedModel:'',catalogReturned:false,catalogCount:0},
      });
    }
    if(mode==='not-in-catalog') {
      throw Object.assign(new Error('Antigravity 当前会话中模型 gemini-4-neon 不可用。'),{
        modelSelectionFailure:{category:'model-not-in-catalog',requestedModel:'gemini-4-neon',confirmedModel:'gemini-4-pro',catalogReturned:true,catalogCount:2},
      });
    }
    if(mode==='effort-unconfirmed') {
      throw Object.assign(new Error('Antigravity 模型 gemini-4-neon 的推理档位目录为空且未确认当前档位，不支持切换为 medium。'),{
        modelSelectionFailure:{category:'effort-unconfirmed',requestedModel:'gemini-4-neon',confirmedModel:'gemini-4-neon',requestedEffort:'medium',confirmedEffort:'',effortCatalogReturned:false,effortCatalogCount:0},
      });
    }
    throw new Error('Unknown model selected');
  }},{overrides:()=>({antigravity:'/official/agy'}),persist:value=>saved=value});

  const missing=await checker.check({provider:'antigravity',model:'gemini-4-neon',effort:'low'});
  assert.equal(missing.status,'failed');assert.equal(missing.kind,'model');
  assert.equal(missing.title,'会话尚未确认模型');assert.equal(missing.modelFailure?.badgeLabel,'目录缺失');
  assert.match(missing.hint,/gemini-4-neon/);assert.match(missing.error,/未返回可选模型目录/);

  mode='not-in-catalog';
  const unsupported=await checker.check({provider:'antigravity',model:'gemini-4-neon',effort:'high'});
  assert.equal(unsupported.status,'failed');assert.equal(unsupported.kind,'model');
  assert.equal(unsupported.title,'所选模型不在当前目录中');assert.equal(unsupported.modelFailure?.badgeLabel,'目录不支持');

  mode='effort-unconfirmed';
  const effort=await checker.check({provider:'antigravity',model:'gemini-4-neon',effort:'medium'});
  assert.equal(effort.status,'failed');assert.equal(effort.kind,'model');
  assert.equal(effort.title,'模型已确认，档位未回报');assert.equal(effort.modelFailure?.badgeLabel,'档位未确认');

  mode='legacy';
  const legacy=await checker.check({provider:'antigravity',model:'legacy-model',effort:''});
  assert.equal(legacy.status,'failed');assert.equal(legacy.kind,'model');
  assert.equal(legacy.title,'当前模型不可用');assert.equal(legacy.modelFailure,undefined);
  assert.equal(legacy.hint,'刷新本机模型目录，选择账号实际可用的模型后再试。');

  const reopened=new ConnectionChecks({findBinary:()=>'/official/agy'},{initial:saved});
  const history=reopened.snapshot().antigravity.history;
  assert.equal(history.find(item=>item.requestedEffort==='low')?.modelFailure?.badgeLabel,'目录缺失');
  assert.equal(history.find(item=>item.requestedEffort==='medium')?.modelFailure?.badgeLabel,'档位未确认');
});
