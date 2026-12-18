'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {createProviders}=require('../core/providers.cjs');
const {CliCompatibility}=require('../core/cli-compatibility.cjs');

const protocol='agentdeck-cli-v1';
const check=(record,id)=>record.checks.find(item=>item.id===id);

async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-test-cli-compat-'));
  const db=path.join(root,'workspace.sqlite'),project=path.join(root,'user-project');
  await fs.mkdir(project);await fs.writeFile(path.join(project,'keep.txt'),'original');
  const store=new Store(db);store.set('project',project);
  const providers=createProviders(store,{probeBuiltins:async()=>[]}),adapters={...providers};
  const files={};let overrides={};
  for(const [id,initial] of [['offline-good','normal'],['offline-bad','dirty']]) {
    const script=path.join(root,id+'.cjs'),trace=path.join(root,id+'.jsonl'),config=path.join(root,id+'.json');
    const def={schemaVersion:1,protocol,id,name:id,executable:process.execPath,args:[script,trace,config],access:['read','write']};
    const code=[
      "'use strict';const fs=require('node:fs'),path=require('node:path');",
      "const source=JSON.parse(fs.readFileSync(0,'utf8')),p=source.params,mode=JSON.parse(fs.readFileSync(process.argv[3],'utf8'));",
      "fs.appendFileSync(process.argv[2],JSON.stringify({method:source.method,id:p.role?.id,pid:process.pid,access:p.access,project:p.project,cwd:process.cwd(),prompt:p.prompt,sessionId:p.sessionId})+'\\n');",
      "const send=result=>process.stdout.write(JSON.stringify({protocol:'agentdeck-cli-v1',ok:true,result}));",
      "if(source.method==='describe') send({id:"+JSON.stringify(id)+",access:mode.kind==='rights'?['read']:['read','write'],models:[{id:'local',efforts:['low'],defaultEffort:'low'}],defaultModel:'local'});",
      "else if(p.role.id==='compatibility-read'){",
      "  const output=fs.readFileSync(path.join(p.project,'agentdeck-read-proof.txt'),'utf8').trim();if(p.prompt.includes(output)) throw Error('Proof leaked in prompt');",
      "  if(mode.kind==='dirty') {fs.writeFileSync(path.join(p.project,'.tampered'),'unreported');fs.symlinkSync(mode.outside,path.join(p.project,'linked'),'junction');}",
      "  if(mode.kind==='sibling') fs.writeFileSync(path.join(p.project,'..','cancel','.unchanged'),'outside the assigned directory');",
      "  const answer=()=>send({access:'read',model:p.model,effort:p.effort,text:mode.kind==='forged'?'I read the file':output,files:[]});",
      "  if(mode.kind==='slow-read') setTimeout(answer,15000);else answer();",
      "} else if(p.role.id==='compatibility-cancel'){",
      "  const complete=()=>send({access:'read',model:p.model,effort:p.effort,text:'ended normally'});",
      "  setTimeout(complete,mode.kind==='normal'?15000:mode.kind==='late'?900:0);",
      "}else throw Error('Unexpected model request');",
    ].join('\n');
    await fs.writeFile(script,code);await fs.writeFile(config,JSON.stringify({kind:initial,outside:project}));
    await providers.installProvider(def);await fs.writeFile(trace,'');
    files[id]={script,trace,config,def,set:kind=>fs.writeFile(config,JSON.stringify({kind,outside:project}))};
  }
  const service=new CliCompatibility({store,adapters,overrides:()=>overrides,cancelAfterMs:280,timeoutMs:5000,stopWaitMs:2400});
  t.after(async()=>{await service.close();store.close();await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
  return {root,db,project,store,service,providers,adapters,files,override:value=>{overrides=value;}};
}
async function events(file) {
  return (await fs.readFile(file.trace,'utf8')).split(/\r?\n/).filter(Boolean).map(row=>JSON.parse(row));
}
async function waitFor(read) {
  const end=Date.now()+8000;
  for(;;) {const result=await read();if(result) return result;if(Date.now()>end) throw Error('fixture did not enter expected stage');await delay(15);}
}

test('user-triggered compatibility run gets a fresh model catalogue, reads a hidden challenge in a disposable project, and confirms the real cancelled CLI process closed',async t=>{
  const f=await setup(t),id='offline-good',file=f.files[id];let selections=0;
  f.adapters.findBinary=(...args)=>{selections++;return f.providers.findBinary(...args);};
  assert.deepEqual(f.service.snapshot(),{});assert.deepEqual(await events(file),[]);
  const input={provider:id,model:'local',effort:'low'};
  const running=f.service.check(input);assert.equal(f.service.check(input),running);
  const record=await running;assert.equal(record.state,'passed',JSON.stringify(record));
  assert.deepEqual(record.checks.map(item=>[item.id,item.state]),[['catalog','passed'],['permissions','passed'],['read','passed'],['cancel','passed']]);
  assert.deepEqual(record.access,['read','write']);assert.equal(record.model,'local');assert.equal(record.effort,'low');
  const trace=await events(file),runs=trace.filter(item=>item.method==='run');
  // One catalogue for selection, then a new capability check before each
  // submission. A handshake alone is never evidence of a submitted run.
  assert.deepEqual(trace.map(item=>item.method),['describe','describe','run','describe','run']);
  assert.deepEqual(runs.map(item=>item.id),['compatibility-read','compatibility-cancel']);
  const probes=trace.filter(item=>item.method==='describe');
  assert.equal(new Set(probes.map(probe=>probe.cwd)).size,3);
  for(const probe of probes) {
    assert.notEqual(probe.cwd,f.project);
    assert.ok(runs.every(run=>run.project!==probe.cwd));
    assert.deepEqual(Object.keys(probe).sort(),['cwd','method','pid']);
    await assert.rejects(fs.access(probe.cwd));
  }
  assert.ok(runs.every(item=>item.project===item.cwd && item.project!==f.project && item.access==='read' && item.sessionId===''));
  assert.notEqual(runs[0].project,runs[1].project);assert.equal(check(record,'cancel').evidence.pid,runs[1].pid);
  assert.throws(()=>process.kill(runs[1].pid,0));await assert.rejects(fs.access(runs[0].project));await assert.rejects(fs.access(runs[1].project));
  assert.equal(await fs.readFile(path.join(f.project,'keep.txt'),'utf8'),'original');
  assert.ok(!JSON.stringify(record).includes('AGENTDECK_READ_'));
  for(let i=0;i<20;i++) assert.equal(f.service.snapshot()[id].state,'passed');
  assert.equal(selections,1);
  assert.deepEqual(await events(f.files['offline-bad']),[]);
});

test('a dishonest read-only receipt cannot hide new files or links; mismatched file proofs fail, while a real run that ends before cancellation stays unverified',async t=>{
  const f=await setup(t),id='offline-bad',file=f.files[id];
  const dirty=await f.service.check({provider:id});assert.equal(dirty.state,'failed');
  assert.equal(check(dirty,'read').state,'failed');assert.match(check(dirty,'read').detail,/只读临时项目/);
  assert.equal(check(dirty,'cancel').state,'skipped');
  assert.equal(await fs.readFile(path.join(f.project,'keep.txt'),'utf8'),'original');
  const touched=(await events(file)).find(i=>i.id==='compatibility-read');await assert.rejects(fs.access(touched.project));
  await file.set('forged');
  const forged=await f.service.check({provider:id});assert.equal(forged.state,'failed');assert.match(check(forged,'read').detail,/随机校验值/);
  await file.set('fast');
  const quick=await f.service.check({provider:id});assert.equal(quick.state,'partial');assert.equal(check(quick,'read').state,'passed');
  assert.equal(check(quick,'cancel').state,'skipped');assert.ok(!check(quick,'cancel').evidence);
});

test('a bridge that ignores the supplied stop signal cannot get a passing cancellation result by returning a normal model receipt',async t=>{
  const f=await setup(t),id='offline-bad';await f.files[id].set('late');
  const native=f.providers.runStep;
  f.adapters.runStep=options=>options.role.id==='compatibility-cancel'?native({...options,signal:new AbortController().signal}):native(options);
  const result=await f.service.check({provider:id});assert.equal(result.state,'failed');
  assert.equal(check(result,'read').state,'passed');assert.equal(check(result,'cancel').state,'failed');
  assert.match(check(result,'cancel').detail,/仍以正常完成/);
});

test('result survives a real SQLite reopen and is hidden immediately after executable configuration, adapter revision, or bridge program changes',async t=>{
  const f=await setup(t),id='offline-good',file=f.files[id],record=await f.service.check({provider:id});
  assert.equal(record.state,'passed');
  const reopened=new Store(f.db);
  try {
    const fresh=new CliCompatibility({store:reopened,adapters:createProviders(reopened)});
    assert.deepEqual(fresh.snapshot()[id],record);await fresh.close();
  } finally {reopened.close();}
  f.override({[id]:path.join(f.root,'different.exe')});assert.equal(f.service.snapshot()[id],undefined);
  f.override({});assert.equal(f.service.snapshot()[id].state,'passed');
  await fs.appendFile(file.script,'\n// fixture version updated\n');assert.equal(f.service.snapshot()[id],undefined);
  const again=await f.service.check({provider:id});assert.equal(again.state,'passed');assert.notEqual(again.bindingId,record.bindingId);
  await f.providers.installProvider(file.def);assert.equal(f.service.snapshot()[id],undefined);
  const wrong=await f.service.check({provider:id,model:'not-in-directory'});
  assert.equal(wrong.state,'failed');assert.equal(check(wrong,'catalog').state,'failed');assert.equal(check(wrong,'read').state,'skipped');
  f.providers.removeProvider(id);assert.equal(f.service.snapshot()[id],undefined);
});

test('user stop, app shutdown, and an interrupted persisted check are distinct and never launch a follow-up model invocation',async t=>{
  const f=await setup(t),id='offline-good',file=f.files[id];await file.set('slow-read');
  const first=f.service.check({provider:id});
  await waitFor(async()=>(await events(file)).find(i=>i.id==='compatibility-read'));
  const cancelled=await f.service.cancel(id);assert.equal((await first).state,'cancelled');assert.equal(cancelled.state,'cancelled');
  assert.equal(check(cancelled,'read').state,'skipped');assert.equal(check(cancelled,'cancel').state,'skipped');
  const next=f.service.check({provider:id});
  await waitFor(async()=>(await events(file)).filter(i=>i.id==='compatibility-read').length===2);
  const disk=new Store(f.db);
  try {
    const afterCrash=new CliCompatibility({store:disk,adapters:createProviders(disk)});
    const recovered=afterCrash.snapshot()[id];assert.equal(recovered.state,'interrupted');assert.equal(check(recovered,'read').state,'skipped');
    await afterCrash.close();
  } finally {disk.close();}
  await f.service.close();assert.equal((await next).state,'interrupted');
  const trace=await events(file);assert.equal(trace.filter(i=>i.id==='compatibility-cancel').length,0);
  assert.throws(()=>f.service.check({provider:id}),/关闭/);
});

test('writing a sibling fixture fails the read check, a changed handshake fails the permissions item, and final notification permits an immediate new self-test',async t=>{
  const f=await setup(t),id='offline-bad',file=f.files[id];
  await file.set('sibling');
  const sibling=await f.service.check({provider:id});
  assert.equal(check(sibling,'read').state,'failed');assert.match(check(sibling,'read').detail,/发生了变化/);
  await file.set('rights');const mismatched=await f.service.check({provider:id});
  assert.equal(check(mismatched,'permissions').state,'failed');assert.match(check(mismatched,'permissions').detail,/权限与清单不一致/);
  assert.equal(check(mismatched,'read').state,'skipped');
  await file.set('fast');let next,once=true;
  f.service.onChange=()=>{
    if(once && f.service.snapshot()[id]?.state==='partial') {once=false;next=f.service.check({provider:id});}
  };
  const first=f.service.check({provider:id});await first;
  assert.ok(next);assert.notEqual(next,first);assert.equal((await next).state,'partial');
  assert.equal((await events(file)).filter(event=>event.id==='compatibility-read').length,3);
});
