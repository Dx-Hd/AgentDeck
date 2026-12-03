'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {normalizeAcceptance,verifyDelivery}=require('../core/delivery-check.cjs');
const {ManifestIntake,writeManifest}=require('../core/manifest-intake.cjs');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');

async function workspace(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-delivery-test-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return root;
}

test('file receipts use actual disk bytes, respect project boundaries and never silently search truncated text',async t=>{
  const root=await workspace(t),project=path.join(root,'project');
  await fs.mkdir(project);await fs.mkdir(path.join(root,'other'));
  await fs.writeFile(path.join(root,'other','outside.txt'),'marker');
  await fs.symlink(path.join(root,'other'),path.join(project,'linked'),'junction');
  assert.throws(()=>normalizeAcceptance({path:'../receipt.txt'}));
  assert.throws(()=>normalizeAcceptance({path:'C:\\receipt.txt'}));
  const check=(file,text='')=>verifyDelivery(project,{path:file,contains:text});
  assert.equal((await check('linked/outside.txt','marker')).state,'failed');
  const missing=await check('readme.txt');assert.equal(missing.state,'failed');
  await fs.writeFile(path.join(project,'readme.txt'),'交付完成');
  const present=await check('readme.txt','交付');
  assert.equal(present.sha256,createHash('sha256').update('交付完成').digest('hex'));
  assert.equal(present.state,'passed');assert.equal((await check('readme.txt','其他')).state,'failed');
  await fs.writeFile(path.join(project,'photo.bin'),Buffer.alloc(4*1024*1024+1,65));
  assert.equal((await check('photo.bin')).state,'passed');
  assert.equal((await check('photo.bin','A')).state,'failed');
});

test('an occurrence dispatches once to the bound project; file failure and recheck update the same task without rerunning the provider',async t=>{
  const root=await workspace(t),target=path.join(root,'target'),other=path.join(root,'active-project');
  await fs.mkdir(target);await fs.mkdir(other);
  const store=new Store(path.join(root,'state.sqlite'));
  let calls=0;
  const engine=new Engine(store,{probeTools:async()=>[],runStep:async input=>{
    calls++;assert.equal(input.project,target);return {text:'已处理',sessionId:'delivery-test',model:'test'};
  }});
  try {
    await engine.setProject(other);
    const request={project:target,text:'检查报告后直接回复，不要委派。',roleId:'designer',source:{kind:'automation',id:'night',name:'核对报告',occurrence:'clock-1',acceptance:{path:'report.txt',contains:'完成'}}};
    const [a,b]=await Promise.all([engine.dispatchAutomation(request),engine.dispatchAutomation(request)]);
    assert.deepEqual(a,b);
    const {run}=engine.resolve(a);
    const until=Date.now()+6500;
    while((!run.deliveryChecks?.length || engine.active.size) && Date.now()<until) await delay(15);
    assert.equal(run.state,'failed');assert.equal(run.steps[0].state,'completed');
    assert.equal(run.deliveryChecks[0].state,'failed');
    await fs.writeFile(path.join(target,'report.txt'),'完成');
    assert.equal((await engine.recheckDelivery(a)).state,'passed');
    assert.equal(run.state,'completed');assert.deepEqual(run.deliveryChecks.map(check=>check.state),['failed','passed']);
    assert.equal(calls,1);assert.equal(engine.project,other);assert.equal(store.threads.size,1);
    await fs.unlink(path.join(target,'report.txt'));
    delete run.deliveryChecks;store.save(engine.resolve(a).thread); // older interrupted snapshot with completed steps
    await engine.recoverDeliveries();assert.equal(run.state,'failed');
  } finally {await engine.stop();store.close();}
});

test('a plan-only reply cannot pass an independently configured output requirement even when the expected file already exists',async t=>{
  const project=await workspace(t);
  await fs.writeFile(path.join(project,'receipt.txt'),'ORDER-19');
  const spec={path:'receipt.txt',contains:'ORDER-19',replyContains:'AUDIT-472'};
  const plan=await verifyDelivery(project,spec,'我会读取文件并给出复核结果。');
  assert.equal(plan.state,'failed');assert.equal(plan.replyMatched,false);assert.equal(plan.sha256.length,64);
  const delivery=await verifyDelivery(project,spec,'核对通过，复核凭据 AUDIT-472。');
  assert.equal(delivery.state,'passed');assert.equal(delivery.replyMatched,true);
  assert.equal(plan.sha256,delivery.sha256);assert.notEqual(plan.replySHA256,delivery.replySHA256);
  assert.equal((await verifyDelivery(project,{replyContains:'AUDIT-472'},'AUDIT-472')).state,'passed');
  assert.throws(()=>normalizeAcceptance({path:'',contains:'orphan'}));
});

test('installation consumes the exact reviewed manifest once and cannot cross between workflow and executable extensions',async t=>{
  const folder=await workspace(t),file=path.join(folder,'extension.json'),intake=new ManifestIntake();
  await fs.writeFile(file,'\uFEFF{"id":"reviewed"}');
  const {token}=await intake.preview('plugin',file,value=>value);
  await fs.writeFile(file,'{"id":"changed"}');
  assert.throws(()=>intake.take('provider',token));
  assert.equal(intake.take('plugin',token).id,'reviewed');
  assert.throws(()=>intake.take('plugin',token));
  await fs.writeFile(file,Buffer.alloc(256*1024+1));
  await assert.rejects(intake.preview('plugin',file,value=>value),/256 KB/);
});

test('export readers only observe a complete JSON document while an existing example is being replaced',async t=>{
  const folder=await workspace(t),file=path.join(folder,'example.json');
  await writeManifest(file,{version:'one'});
  const replacing=writeManifest(file,{version:'two',body:'内容'.repeat(100000)});
  const reads=Array.from({length:12},async()=>JSON.parse(await fs.readFile(file,'utf8')).version);
  const [observed]=await Promise.all([Promise.all(reads),replacing]);
  assert.ok(observed.every(version=>['one','two'].includes(version)));
  assert.equal(JSON.parse(await fs.readFile(file,'utf8')).version,'two');
  assert.deepEqual(await fs.readdir(folder),['example.json']);
});
