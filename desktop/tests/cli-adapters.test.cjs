'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {createProviders,exportProviderExample,bundledProviderManifest,bundledProviderSelection}=require('../core/providers.cjs');
const bridge=require('../core/cli-bridge.cjs');
const examples=path.join(__dirname,'../cli-examples');

async function fixture(t) {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-cli-test-'));
  const project=path.join(folder,'模拟项目 & 工作区');
  await fs.mkdir(project);
  const db=path.join(folder,'workspace.sqlite');
  const store=new Store(db);
  // Vendor CLI login and networks are outside the local adapter contract.
  const registry=store=>createProviders(store,{probeBuiltins:async()=>[]});
  const adapters=registry(store),engine=new Engine(store,adapters);
  await engine.setProject(project);
  let open=true;
  const close=async()=>{if(open){open=false;await engine.stop();store.close();}};
  t.after(async()=>{await close();await fs.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
  return {folder,project,db,store,adapters,engine,registry,close};
}

async function finished(engine,threadId) {
  for(let i=0;i<300;i++) {
    const run=engine.snapshot().threads.find(th=>th.id===threadId)?.runs.at(-1);
    if(run && !['queued','running'].includes(run.state) && !engine.active.has(run.id)) return run;
    await delay(15);
  }
  throw new Error('fixture run did not finish');
}

test('the exported offline CLI can be imported, probed, assigned, run, reopened and retired with historical records',async t=>{
  const {folder,db,store,adapters,engine,registry,close}=await fixture(t);
  const file=await exportProviderExample(folder,examples);
  assert.notEqual(await exportProviderExample(folder,examples),file);
  const def=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(adapters.previewProvider(def).replacing,false);
  assert.equal(await adapters.installProvider(def),'local-demo');
  assert.ok(adapters.hasProvider(def.id));
  assert.equal(adapters.previewProvider(def).replacing,true);
  const tools=await engine.refreshTools();
  assert.deepEqual(tools.map(t=>[t.id,t.available,t.canLogin,t.external]),[['local-demo',true,false,true]]);
  assert.equal((await engine.listModels(def.id)).defaultModel,'local-echo');
  assert.equal((await engine.connections.check({provider:def.id,model:'local-echo'})).status,'passed');
  const role=store.createRole({name:'回显员',prompt:'核对接口回执。',access:'read',provider:def.id,model:'local-echo'});
  assert.throws(()=>store.updateRole({...role,access:'write'}),/权限/);
  assert.throws(()=>adapters.removeProvider(def.id),/回显员/);
  const {threadId}=await engine.send({text:'@回显员 只读核对接口，禁止二次委派。'});
  const run=await finished(engine,threadId);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.steps[0].model,'local-echo');
  assert.match(run.steps[0].output,/本地回显示例已接收「回显员」/);
  assert.equal(run.steps[0].canCompact,false);
  await close();
  const reopened=new Store(db),next=registry(reopened);
  try {
    assert.equal(next.hasProvider(def.id),true);
    assert.equal(reopened.findRole(role.id).provider,def.id);
    reopened.updateRole({...reopened.findRole(role.id),provider:'codex'});
    next.removeProvider(def.id);
    assert.equal(next.hasProvider(def.id),false);
    assert.equal(reopened.threads.get(threadId).runs[0].steps[0].provider,def.id);
  } finally {reopened.close();}
});

test('manifest validation and a failed replacement handshake preserve the previous registration',async t=>{
  const {folder,store,adapters}=await fixture(t);
  const file=await exportProviderExample(folder,examples);
  const def=JSON.parse(await fs.readFile(file,'utf8'));
  assert.throws(()=>adapters.previewProvider({...def,id:'codex'}),/标识/);
  assert.throws(()=>adapters.previewProvider({...def,executable:'adapter.cjs'}),/绝对路径/);
  assert.throws(()=>adapters.previewProvider({...def,executable:path.join(folder,'missing.exe')}),/不存在/);
  assert.throws(()=>adapters.previewProvider({...def,args:'--stdio'}),/参数/);
  assert.throws(()=>adapters.previewProvider({...def,access:['write']}),/read/);
  assert.throws(()=>adapters.previewProvider({...def,script:'console.log'}),/字段/);
  await adapters.installProvider(def);
  const before=structuredClone(store.settings.get('cliAdaptersV1'));
  await assert.rejects(adapters.installProvider({...def,access:['read','write']}),/权限/);
  assert.deepEqual(store.settings.get('cliAdaptersV1'),before);
  await assert.rejects(adapters.runStep({role:{name:'律',provider:def.id,access:'write'},project:folder,prompt:'x'}),/未声明/);
});

test('bundled adapters validate the selected file and recover the launcher after the portable app moves',
  {skip:process.platform!=='win32'},async t=>{
    const {folder,store,adapters}=await fixture(t);
    const binary=path.join(folder,'claude.exe'),shortcut=path.join(folder,'Muse 网页.lnk');
    await Promise.all([fs.writeFile(binary,''),fs.writeFile(shortcut,'')]);
    const claude=bundledProviderManifest('claude-code',binary);
    const muse=bundledProviderManifest('muse-web',shortcut);
    assert.deepEqual(bundledProviderSelection('claude-code').filters[0].extensions,['exe']);
    assert.deepEqual(bundledProviderSelection('muse-web').filters[0].extensions,['lnk']);
    assert.deepEqual(adapters.previewProvider(claude).access,['read','write']);
    assert.deepEqual(adapters.previewProvider(muse).access,['read']);
    assert.throws(()=>bundledProviderManifest('claude-code',process.execPath),/claude\.exe/);
    assert.throws(()=>bundledProviderManifest('muse-web',binary),/快捷方式/);
    assert.throws(()=>bundledProviderSelection('toString'),/接入的适配器/);
    assert.equal(adapters.hasProvider(claude.id),false);

    const oldExe=path.join(folder,'旧版','AgentDeck.exe'),oldScript=path.join(folder,'旧版','adapter.cjs');
    const saved={...claude,bundled:true,executable:oldExe,args:[oldScript,claude.args[1]],revision:'previous'};
    store.set('cliAdaptersV1',[saved,{...muse,executable:oldExe}]);
    assert.equal(adapters.findBinary(claude.id),bridge.executablePath(process.execPath));
    assert.equal(adapters.findBinary(muse.id),null);
    assert.equal(adapters.providerRevision(claude.id),'previous');
    await assert.rejects(adapters.installProvider({...claude,args:[oldScript,path.join(folder,'missing.exe')]},{bundled:true}),/找不到/);
    assert.deepEqual(store.settings.get('cliAdaptersV1')[0],saved);
  });

test('the normal engine retries a failed custom CLI turn with a different model and checks actual permissions',async t=>{
  const {folder,project,engine,adapters,store}=await fixture(t);
  const script=path.join(folder,'third bridge.cjs');
  const trace=path.join(folder,'calls.jsonl');
  const literal='literal param & more';
  const driver=[
    "const fs=require('node:fs'), p=require('node:path');",
    "const [trace,literal]=process.argv.slice(2), message=JSON.parse(fs.readFileSync(0,'utf8'));",
    "if(literal!=='literal param & more') process.exit(7);",
    "const v=message.params; fs.appendFileSync(trace,JSON.stringify({method:message.method,cwd:process.cwd(),access:v.access,model:v.model})+'\\n');",
    "let result;",
    "if(message.method==='describe') result={id:'third-fixture',access:['read','write'],models:[{id:'wrong'},{id:'right',efforts:['low']}],defaultModel:'right'};",
    "else if(v.model==='wrong') result={text:'permission mismatch',access:'write',model:'wrong'};",
    "else { if(v.access==='write') fs.writeFileSync(p.join(v.project,'receipt.txt'),'verified by fixture');",
    "result={text:'received by third fixture',access:v.access,model:'right',effort:v.effort,files:v.access==='write'?['receipt.txt']:[]}; }",
    "process.stdout.write(JSON.stringify({protocol:message.protocol,ok:true,result}));",
  ].join('\n');
  await fs.writeFile(script,driver);
  const def={schemaVersion:1,id:'third-fixture',name:'独立测试 CLI',protocol:'agentdeck-cli-v1',executable:process.execPath,args:[script,trace,literal],access:['read','write']};
  await adapters.installProvider(def);
  const {threadId,runId}=await engine.send({text:'@审查员 只读核对，禁止二次委派。',
    modelOverrides:{reviewer:{provider:def.id,model:'wrong'}}});
  const failed=await finished(engine,threadId);
  assert.equal(failed.state,'failed');assert.match(failed.steps[0].error,/未确认.*权限/);
  engine.retry({threadId,runId,stepId:failed.steps[0].id,expectedAttempt:1,
    modelOverride:{provider:def.id,model:'right',effort:'low'}});
  const ok=await finished(engine,threadId);
  assert.equal(ok.state,'completed',ok.error);
  assert.equal(ok.steps[0].attempt,2);assert.equal(ok.steps[0].attemptHistory[0].provider,def.id);
  assert.equal(store.findRole('reviewer').provider,'codex');
  const writer=await engine.send({text:'@开发工程师 写入回执，禁止二次委派。',modelOverrides:{developer:{provider:def.id,model:'right',effort:'low'}}});
  const written=await finished(engine,writer.threadId);
  assert.equal(written.state,'completed',written.error);
  assert.ok(written.steps[0].files.includes('receipt.txt'));
  assert.equal(await fs.readFile(path.join(project,'receipt.txt'),'utf8'),'verified by fixture');
  const calls=(await fs.readFile(trace,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
  assert.ok(calls.filter(x=>x.method==='describe').every(x=>x.cwd!==project));
  assert.deepEqual(calls.filter(x=>x.method==='run').map(x=>[x.cwd,x.access,x.model]),[
    [project,'read','wrong'],[project,'read','right'],[project,'write','right']]);
});

test('reinstalling the same provider and executable invalidates models and old connection receipts across restarts',async t=>{
  const {folder,engine,adapters,store,db,registry,close}=await fixture(t);
  const script=path.join(folder,'changing.cjs');
  await fs.writeFile(script,[
    "const fs=require('node:fs'), m=JSON.parse(fs.readFileSync(0,'utf8')), model=process.argv[2];",
    "const result=m.method==='describe'?{id:'new-models',access:['read'],defaultModel:model,models:[{id:model}]}:",
    "{access:'read',model,text:m.params.prompt.match(/AGENTDECK_CONNECTION_OK_[a-f0-9]{32}/)[0]};",
    "process.stdout.write(JSON.stringify({protocol:m.protocol,ok:true,result}));",
  ].join('\n'));
  const def={schemaVersion:1,protocol:bridge.protocol,id:'new-models',name:'更新测试',executable:process.execPath,args:[script,'one'],access:['read']};
  await adapters.installProvider(def);
  assert.equal((await engine.listModels(def.id)).defaultModel,'one');
  await engine.connections.check({provider:def.id,model:'one'});
  assert.equal(store.settings.get('connectionChecks')[def.id].status,'passed');
  await adapters.installProvider({...def,args:[script,'two']});
  // The process can exit after the registration commit and before asynchronous UI refresh/invalidation.
  assert.equal((await engine.listModels(def.id)).defaultModel,'two');
  await close();
  const reopened=new Store(db);
  const fresh=new Engine(reopened,registry(reopened));
  try {assert.equal(fresh.connections.snapshot()[def.id],undefined);}
  finally {await fresh.stop();reopened.close();}
});

test('bridge failures and cancellation terminate the native process without accepting partial output',async t=>{
  const {folder,project}=await fixture(t);
  const script=path.join(folder,'paused.cjs'),started=path.join(folder,'started');
  await fs.writeFile(script,"const fs=require('node:fs');fs.readFileSync(0,'utf8');fs.writeFileSync(process.argv[2],'1');setInterval(()=>{},1000);");
  const def=bridge.manifest({schemaVersion:1,protocol:bridge.protocol,id:'sleep-fixture',name:'等待测试',executable:process.execPath,args:[script,started],access:['read']});
  const controller=new AbortController();
  const run=bridge.run(def,{role:{id:'r',name:'读者',access:'read'},project,prompt:'wait',signal:controller.signal});
  const stop=assert.rejects(run,{name:'AbortError'});
  for(let i=0;i<100;i++){try{await fs.access(started);break;}catch{await delay(15);}}
  await fs.access(started);
  controller.abort();
  await stop;
});
