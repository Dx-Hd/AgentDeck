'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {normalizeAcceptance,captureDeliveryBaseline,verifyDelivery}=require('../core/delivery-check.cjs');

const hash=value=>createHash('sha256').update(value).digest('hex');
async function workspace(t,runStep) {
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-remedy-test-'));
  const project=path.join(dir,'project'),db=path.join(dir,'workspace.sqlite');
  await fs.mkdir(project);
  const f={dir,project,db,engine:null,store:null};
  f.open=async(next=runStep)=>{
    f.store=new Store(db);f.engine=new Engine(f.store,{runStep:next});
    await f.engine.setProject(project);
    await f.engine.recoverDeliveries();
  };
  f.close=async()=>{if(f.engine){await f.engine.stop();f.store.close();f.engine=null;}};
  t.after(async()=>{await f.close();await fs.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:40});});
  if(runStep) await f.open();
  return f;
}
function persisted(f) {
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {return db.prepare('SELECT body FROM threads').all().map(row=>JSON.parse(row.body));}
  finally {db.close();}
}
async function settle(f,ids) {
  for(let i=0;i<300;i++) {
    const run=f.engine.snapshot().threads.find(t=>t.id===ids.threadId)?.runs.find(r=>r.id===ids.runId);
    if(run && !['queued','running'].includes(run.state) && !f.engine.active.has(ids.runId)) return run;
    await delay(12);
  }
  throw new Error('Test run did not settle');
}
const direct='@开发工程师 核对并交付项目内回执，禁止二次委派。';
const criteria={path:'receipt.txt',freshness:'changed'};
const {normalizeCriteria,assessCriteria}=require('../core/delivery-criteria.cjs');
const {ProjectVerification}=require('../core/project-verification.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const checklist=(...items)=>({version:1,items:items.map(item=>({text:item.id,required:true,...item}))});
const fileItem={id:'receipt',kind:'file',...criteria,contains:'good'};
const testItem={id:'suite',kind:'test',scriptId:'node:test'};
const pageItem={id:'page',kind:'browser',url:'http://127.0.0.1:8123/',steps:[
  {action:'click',selector:'#search'},{action:'assertText',selector:'#status',value:'空结果'}]};

test('checklist only accepts explicit scoped checks and manager suggestions quote user text',async context=>{
  for(const items of [[fileItem,fileItem],[{...fileItem,path:'../escape'}],[{...testItem,scriptId:'npm:test && echo'}],
    [{...pageItem,steps:pageItem.steps.slice(0,1)}],[{...pageItem,url:'https://example.org'}],[{...fileItem,required:false}]])
    assert.throws(()=>normalizeCriteria(checklist(...items)));
  const fixture=await workspace(context,async({role,schema})=>{
    assert.equal(role.access,'read');
    assert.ok(schema.properties.items);
    return {text:JSON.stringify({items:['验收空结果','额外授权','验收空结果']})};
  });
  assert.deepEqual(await fixture.engine.suggestCriteria({text:'请验收空结果。'}),['验收空结果']);
  assert.equal(fixture.store.threads.size,0);
});

test('checklist remediates only failed evidence, serializes confirmations and survives restart',async context=>{
  const calls=[];
  const fixture=await workspace(context,async({role,prompt,project})=>{
    calls.push(role.access);
    if(calls.length===1) {
      await fs.utimes(path.join(project,criteria.path),new Date(0),new Date(0));
      return {text:'original'};
    }
    assert.match(prompt,/仅返工这一项/);
    await fs.writeFile(path.join(project,criteria.path),'good');
    return {text:'fixed'};
  });
  await fs.writeFile(path.join(fixture.project,criteria.path),'old');
  const {engine}=fixture;
  const acceptance=checklist(fileItem,{id:'answer',kind:'reply',replyContains:'original'},{id:'human',kind:'manual'});
  const ids=await engine.send({text:direct,acceptance});
  const before=await settle(fixture,ids);
  const first=before.deliveryChecks[0];
  assert.deepEqual(first.items.map(item=>item.state),['failed','passed','unverified']);
  assert.equal(first.items[0].freshness,'unchanged');
  assert.deepEqual(before.deliveryActions.targets.map(target=>target.itemId),['receipt']);
  const repair={...ids,stepId:before.steps[0].id,expectedCheckAt:first.checkedAt,itemId:'receipt'};
  await assert.rejects(engine.remediateDelivery({...repair,itemId:'human'}),/失败项/);
  fixture.store.setRoleEnabled('developer',false);
  await assert.rejects(engine.remediateDelivery(repair),/原职位/);
  fixture.store.setRoleEnabled('developer',true);
  const pending=engine.remediateDelivery(repair);
  await assert.rejects(engine.remediateDelivery(repair),/忙/);
  await pending;
  const fixed=await settle(fixture,ids);
  assert.equal(fixed.deliveryChecks.length,2,fixed.error);
  assert.deepEqual(fixed.deliveryChecks[1].items.map(item=>item.state),['passed','passed','unverified']);
  assert.equal(fixed.deliveryActions.canRemediate,false);
  const {thread,run}=engine.resolve(ids);
  const foreign=await assessCriteria(thread,{...run,id:'other-run'});
  assert.equal(foreign.items[0].state,'unverified');
  const altered=structuredClone(run);
  altered.deliveryBaseline.items[0].sha256=hash('unrelated');
  assert.equal((await assessCriteria(thread,altered)).items[0].state,'unverified');
  await assert.rejects(engine.recheckDelivery(repair),/更新/);
  const confirmation={...ids,expectedCheckAt:fixed.deliveryChecks[1].checkedAt,manual:{itemId:'human',state:'passed',note:'已对照原文'}};
  await fs.writeFile(path.join(fixture.project,'other.txt'),'changed');
  await assert.rejects(engine.recheckDelivery(confirmation),/变化/);
  const current=await engine.recheckDelivery({...ids,expectedCheckAt:confirmation.expectedCheckAt});
  const confirmed=await engine.recheckDelivery({...confirmation,expectedCheckAt:current.checkedAt});
  assert.equal(confirmed.state,'passed');
  assert.deepEqual(calls,['write','write']);
  await fixture.close();await fixture.open();
  const restored=await settle(fixture,ids);
  assert.equal(restored.state,'completed',restored.error);
  assert.deepEqual(restored.acceptance.items.map(item=>item.id),['receipt','answer','human']);
  assert.equal(restored.deliveryChecks.at(-1).items[2].manualNote,'已对照原文');
});

test('checklist ties real test and browser evidence to run, exact steps, attempt and workspace',async context=>{
  const fixture=await workspace(context,async()=>({text:'ok'}));
  const {engine,project,dir}=fixture;
  const filename=path.join(project,'demo.test.cjs');
  await fs.writeFile(filename,'require("node:test")("check",()=>{});');
  const ids=await engine.send({text:direct,acceptance:checklist(testItem,pageItem)});
  await settle(fixture,ids);
  const {thread,run}=engine.resolve(ids);
  const browser={close(){},async run(record){
    return {state:'passed',url:record.url,results:record.steps.map(({action,selector})=>({
      action,selector,state:'passed',startedAt:Date.now(),finishedAt:Date.now()}))};
  }};
  const service=new ProjectVerification({engine,commands:new ProjectCommands(),browser,dataDir:dir});
  context.after(()=>service.close());
  const latest=()=>run.deliveryChecks.at(-1);
  const verify=itemId=>service.verifyCriteria({...ids,itemId,expectedCheckAt:latest().checkedAt});
  const recheck=()=>engine.recheckDelivery({...ids,expectedCheckAt:latest().checkedAt});
  const result=await verify('suite');
  assert.equal(result.exitCode,0,result.error);
  assert.deepEqual(latest().items.map(item=>item.state),['passed','unverified']);
  const page=await verify('page');
  assert.equal(latest().state,'passed',JSON.stringify(latest().items));
  assert.deepEqual(latest().items.map(item=>item.verificationId),[result.id,page.id]);
  for(const mutate of [copy=>copy.id='foreign',copy=>copy.steps[0].attempt=9,copy=>copy.verifications[1].results.pop(),
    copy=>copy.acceptance.items[1].steps[1].value='different',copy=>copy.verifications[0].exitCode=1]) {
    const copy=structuredClone(run);
    mutate(copy);
    assert.equal((await assessCriteria(thread,copy)).state,'unverified');
  }
  await fs.writeFile(filename,'throw new Error("fail");');
  await assert.rejects(verify('suite'),/变化/);
  assert.equal((await recheck()).state,'unverified');
  await verify('suite');
  assert.deepEqual(latest().items.map(item=>item.state),['failed','unverified']);
  await fs.writeFile(filename,'require("node:fs").writeFileSync("during.txt","changed");');
  await recheck();await verify('suite');
  assert.equal(latest().state,'unverified');
  await service.close();
  await assert.rejects(verify('page'),/关闭/);
  assert.equal(run.deliveryCheckPending,false);
});

test('a configured required test satisfies the matching checklist item once and survives reload',async context=>{
  const fixture=await workspace(context,async()=>({text:'ok'}));
  const {engine,project,store,dir}=fixture;
  await fs.writeFile(path.join(project,'demo.test.cjs'),'require("node:test")("check",()=>{});');
  store.saveProjectTeam(project,{roleIds:store.roles.map(role=>role.id),requiredTest:'node:test'});
  const service=new ProjectVerification({engine,commands:new ProjectCommands(),browser:{close(){}},dataDir:dir});
  engine.requiredValidation=(...args)=>service.runRequired(...args);
  const ids=await engine.send({text:direct,acceptance:checklist(testItem)});
  const run=await settle(fixture,ids);
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.verifications.length,1);
  assert.equal(run.verifications[0].required,true);
  assert.equal(run.deliveryChecks[0].items[0].verificationId,run.verifications[0].id);
  await service.close();await fixture.close();await fixture.open();
  const check=await fixture.engine.recheckDelivery({...ids,expectedCheckAt:run.deliveryChecks[0].checkedAt});
  assert.equal(check.state,'passed');
});

test('hash comparison distinguishes absent, newly created, rewritten with identical bytes, changed and unmeasurable files',async t=>{
  const {project,dir}=await workspace(t);
  assert.deepEqual(normalizeAcceptance({path:'a',freshness:'any'}),{path:'a',contains:''});
  assert.throws(()=>normalizeAcceptance({replyContains:'v',freshness:'changed'}),/路径/);
  assert.throws(()=>normalizeAcceptance({path:'a',freshness:false}),/无效/);
  const spec={path:'nested/proof.bin',freshness:'changed'},file=path.join(project,'nested','proof.bin');
  const absent=await captureDeliveryBaseline(project,spec);
  assert.equal(absent.state,'missing');
  const missing=await verifyDelivery(project,spec,'',absent);
  assert.deepEqual([missing.state,missing.freshness,missing.failureKinds],['failed','missing',['file']]);
  await fs.mkdir(path.dirname(file));
  const big=Buffer.alloc(4*1024*1024+3,47);
  await fs.writeFile(file,big);
  assert.equal((await verifyDelivery(project,{path:spec.path})).sha256,''); // 0.9 existence-only quick path
  assert.equal((await verifyDelivery(project,{path:spec.path,contains:'/'})).fileState,'failed');
  const created=await verifyDelivery(project,spec,'',absent);
  assert.deepEqual([created.state,created.freshness,created.sha256],['passed','created',hash(big)]);
  const old=await captureDeliveryBaseline(project,spec);
  await fs.unlink(file);await fs.writeFile(file,big);await fs.utimes(file,new Date(0),new Date(0));
  assert.equal((await verifyDelivery(project,spec,'',old)).freshness,'unchanged');
  big[big.length-1]=48;await fs.writeFile(file,big);
  const changed=await verifyDelivery(project,spec,'',old);
  assert.deepEqual([changed.state,changed.freshness,changed.sha256],['passed','changed',hash(big)]);
  assert.equal((await verifyDelivery(project,spec,'',null)).freshness,'unknown');
  const outside=path.join(dir,'outside');await fs.mkdir(outside);
  await fs.symlink(outside,path.join(project,'linked'),'junction');
  const invalid=await captureDeliveryBaseline(project,{path:'linked/missing',freshness:'changed'});
  assert.equal(invalid.state,'unreadable');
});

test('normal send durably saves the baseline before CLI execution and appends exactly one correction without leaking acceptance literals',async t=>{
  const calls=[];
  const fileProof='PROOF-fresh-48a',replyProof='REPLY-1aa7';
  const f=await workspace(t,async({role,prompt,project})=>{
    const disk=persisted(f)[0].runs[0];calls.push(role.access);
    assert.equal(disk.deliveryBaseline.sha256,hash('untouched'));
    assert.ok(!prompt.includes(fileProof) && !prompt.includes(replyProof));
    if(calls.length===1) return {text:'原始交付。'};
    const [fileText,reply]=JSON.parse(await fs.readFile(path.join(project,'order.json'),'utf8'));
    await fs.writeFile(path.join(project,'receipt.txt'),fileText);
    return {text:reply};
  });
  await fs.writeFile(path.join(f.project,'order.json'),JSON.stringify([fileProof,replyProof]));
  await fs.writeFile(path.join(f.project,'receipt.txt'),'untouched');
  const ids=await f.engine.send({text:direct,acceptance:{...criteria,contains:fileProof,replyContains:replyProof}});
  const failed=await settle(f,ids),first=failed.deliveryChecks[0];
  assert.equal(failed.source,undefined);assert.equal(failed.acceptance.freshness,'changed');
  assert.deepEqual(first.failureKinds,['file','reply']);assert.equal(first.freshness,'unchanged');
  assert.equal(failed.deliveryActions.canRemediate,true);
  assert.equal(failed.deliveryActions.targets.length,1);
  assert.deepEqual(failed.deliveryActions.targets[0].recommendedScopes,['file','reply']);
  const correction=f.engine.remediateDelivery({...ids,expectedCheckAt:first.checkedAt});
  assert.equal(correction.stepIds.length,1);
  assert.throws(()=>f.engine.remediateDelivery({...ids,expectedCheckAt:first.checkedAt}),/补交/);
  const ok=await settle(f,ids);
  assert.deepEqual(calls,['write','write']);
  assert.equal(ok.state,'completed',ok.error);
  assert.deepEqual(ok.steps[0],failed.steps[0]);
  assert.deepEqual(ok.deliveryChecks[0],first);
  assert.deepEqual(ok.steps[1].deliveryRemediation,{stepId:ok.steps[0].id,checkAt:first.checkedAt,scopes:['file','reply']});
  assert.equal(ok.deliveryChecks[1].freshness,'changed');assert.equal(ok.deliveryChecks[1].sha256,hash(fileProof));
  assert.equal(ok.deliveryChecks[1].replySHA256,hash(replyProof));
  assert.equal(ok.deliveryChecks[1].replyStepId,ok.steps[1].id);
  const again=await f.engine.recheckDelivery(ids);
  assert.ok(again.checkedAt>ok.deliveryChecks[1].checkedAt);assert.equal(again.state,'passed');assert.equal(calls.length,2);
});

async function plannedFailure(t,replyWasValid) {
  const calls=[];
  let correcting=false;
  const f=await workspace(t,async({role,project,schema,prompt})=>{
    const plan=schema?.properties?.tasks;
    calls.push([role.id,role.access,Boolean(plan)]);
    if(plan) return {text:JSON.stringify({reply:'安排文案和实施。',tasks:[
      {key:'copy',role:'designer',goal:'核对文案',after:[]},
      {key:'write',role:'developer',goal:'整理回执',after:['copy']},
    ]})};
    if(correcting) {
      assert.ok(prompt.includes('这是同一轮任务的交付补交'));
      if(role.access==='write') {await fs.writeFile(path.join(project,'receipt.txt'),'updated');return {text:'写入步骤的回执'};}
      return {text:'此为真实验收编号 R-51'};
    }
    if(role.id==='manager') return {text:replyWasValid?'已完成 R-51':'组织了工作，但遗漏了回执'};
    return {text:role.id==='designer'?'初次设计交付':'初次实施交付'};
  });
  await fs.writeFile(path.join(f.project,'receipt.txt'),'old');
  const ids=await f.engine.send({text:'@交互设计师 核对文案，@开发工程师 整理收据。',acceptance:{...criteria,replyContains:'R-51'}});
  const failed=await settle(f,ids);
  assert.equal(failed.state,'failed',failed.error);
  assert.equal(failed.steps.length,4);
  correcting=true;
  return {f,calls,ids,failed};
}

test('file-only remediation goes to the existing writer; the verified final answer, manager plan and design step are preserved',async t=>{
  const {f,calls,ids,failed}=await plannedFailure(t,true);
  const last=failed.deliveryChecks.at(-1);
  assert.deepEqual(last.failureKinds,['file']);
  assert.deepEqual(failed.deliveryActions.targets.map(t=>t.roleId),['developer']);
  assert.throws(()=>f.engine.remediateDelivery({...ids,stepId:failed.steps.find(s=>s.roleId==='designer').id,expectedCheckAt:last.checkedAt}),/职位/);
  f.engine.remediateDelivery({...ids,expectedCheckAt:last.checkedAt});
  const ok=await settle(f,ids);
  assert.equal(ok.state,'completed',ok.error);
  assert.deepEqual(calls.slice(4),[['developer','write',false]]);
  assert.deepEqual(ok.steps.slice(0,4),failed.steps);
  assert.equal(ok.deliveryChecks.at(-1).replySHA256,last.replySHA256);
  assert.equal(ok.deliveryChecks.at(-1).replyStepId,last.replyStepId);
});

test('file and reply failures select the original writer and responder, while a manual choice may fix only one scope',async t=>{
  const {f,calls,ids,failed}=await plannedFailure(t,false);
  const first=failed.deliveryChecks[0];
  const selected=failed.deliveryActions.targets.find(item=>item.roleId==='designer');
  assert.deepEqual(selected.scopes,['reply']);assert.equal(selected.recommended,false);
  assert.deepEqual(failed.deliveryActions.targets.filter(t=>t.recommended).map(t=>t.roleId).sort(),['developer','manager']);
  f.engine.remediateDelivery({...ids,stepId:selected.stepId,expectedCheckAt:first.checkedAt});
  const partial=await settle(f,ids);
  assert.deepEqual(partial.deliveryChecks.at(-1).failureKinds,['file']);
  assert.deepEqual(calls[4],['designer','read',false]);
  assert.throws(()=>f.engine.remediateDelivery({...ids,expectedCheckAt:first.checkedAt}),/已更新/);
  f.engine.remediateDelivery({...ids,expectedCheckAt:partial.deliveryChecks.at(-1).checkedAt});
  const ok=await settle(f,ids);
  assert.equal(ok.state,'completed',ok.error);
  assert.deepEqual(calls.slice(4),[['designer','read',false],['developer','write',false]]);
  assert.equal(ok.deliveryChecks.at(-1).replyStepId,ok.steps[4].id);
});

test('an unreadable starting file prevents the first CLI call; fixing it permits an ordinary step retry to establish a real baseline',async t=>{
  let calls=0;
  const f=await workspace(t,async({project})=>{
    calls++;await fs.writeFile(path.join(project,'receipt.txt'),'by CLI');return {text:'done'};
  });
  const file=path.join(f.project,'receipt.txt');
  await fs.mkdir(file); // deterministic unreadable-as-file also under administrator accounts
  const ids=await f.engine.send({text:direct,acceptance:criteria});
  const failed=await settle(f,ids);assert.equal(failed.state,'failed');assert.equal(calls,0);
  assert.equal(failed.deliveryBaseline.state,'unreadable');
  await fs.rmdir(file);
  f.engine.retry({...ids,stepId:failed.steps[0].id,expectedAttempt:1});
  const ok=await settle(f,ids);
  assert.equal(ok.state,'completed',ok.error);assert.equal(calls,1);
  assert.equal(ok.deliveryBaseline.state,'missing');assert.equal(ok.deliveryChecks[0].freshness,'created');
});

test('an interrupted correction resumes in the same run and recovery finishes a pending disk check without invoking a CLI',async t=>{
  let calls=0;
  const f=await workspace(t,async()=>{calls++;return {text:'original'};});
  const file=path.join(f.project,'receipt.txt');await fs.writeFile(file,'before');
  const ids=await f.engine.send({text:direct,acceptance:criteria});
  const first=await settle(f,ids);
  f.engine.enqueue=()=>{}; // Crash point between committing the correction and handing it to the dispatcher.
  const correction=f.engine.remediateDelivery({...ids,expectedCheckAt:first.deliveryChecks[0].checkedAt});
  await f.close();
  await f.open(async()=>{calls++;await fs.writeFile(file,'after');return {text:'fixed'};});
  const interrupted=f.engine.snapshot().threads[0].runs[0];
  assert.equal(interrupted.state,'interrupted');assert.equal(interrupted.steps[1].state,'interrupted');
  assert.equal(interrupted.steps[0].state,'completed');
  f.engine.retry({...ids,stepId:correction.stepIds[0],expectedAttempt:1});
  const ok=await settle(f,ids);
  assert.equal(calls,2);assert.equal(ok.state,'completed');assert.equal(ok.deliveryBaseline.sha256,hash('before'));
  // Model the other crash point: all steps were saved, but the latest independent receipt was not.
  const thread=f.store.threads.get(ids.threadId),run=thread.runs[0];
  run.state='running';run.deliveryChecks.pop();run.deliveryCheckPending=true;f.store.save(thread);
  await f.close();await f.open(async()=>{throw new Error('Recovery must never issue a CLI request');});
  const recovered=f.engine.snapshot().threads[0].runs[0];
  assert.equal(recovered.state,'completed');assert.equal(recovered.deliveryChecks.length,2);
  assert.equal(recovered.deliveryChecks[1].sha256,hash('after'));assert.equal(recovered.deliveryChecks[1].freshness,'changed');
  await f.engine.recoverDeliveries();
  assert.equal(f.engine.snapshot().threads[0].runs[0].deliveryChecks.length,2);
});

test('old source-only criteria can be rechecked and do not grant writing to an originally read-only role',async t=>{
  let count=0;
  const f=await workspace(t,async()=>{count++;return {text:'read-only'};});
  const ids=await f.engine.dispatchAutomation({project:f.project,text:'只读检查，禁止二次委派。',roleId:'reviewer',
    source:{kind:'automation',id:'legacy',name:'读回执',occurrence:'one',acceptance:{path:'receipt.txt'}}});
  await settle(f,ids);
  const thread=f.store.threads.get(ids.threadId),run=thread.runs[0];
  delete run.acceptance;delete run.deliveryCheckPending;
  delete run.deliveryChecks[0].failureKinds;delete run.deliveryChecks[0].fileState;
  f.store.save(thread);await f.close();await f.open(async()=>{throw new Error('No model calls on recheck');});
  const legacy=f.engine.snapshot().threads[0].runs[0];
  assert.deepEqual(legacy.acceptance,{path:'receipt.txt',contains:''});
  assert.equal(legacy.deliveryActions.canRecheck,true);assert.equal(legacy.deliveryActions.canRemediate,false);
  assert.throws(()=>f.engine.remediateDelivery(ids),/无法补交/);
  await fs.writeFile(path.join(f.project,'receipt.txt'),'delivered elsewhere');
  assert.equal((await f.engine.recheckDelivery(ids)).state,'passed');assert.equal(count,1);
});
