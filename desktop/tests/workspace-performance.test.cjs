'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {capture,differences,trackChanges}=require('../core/workspace.cjs');
const {savedReviewWorkspaceKey}=require('../core/saved-review-files.cjs');
const {Store}=require('../core/store.cjs');
const {HistoryProjection}=require('../core/history-projection.cjs');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

async function fixture(t) {
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'ad-perf-'));
  t.after(async()=>{
    const actual=await fs.realpath(root);
    assert.equal(actual,root);
    assert.equal(path.dirname(root),parent);
    await fs.rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const project=path.join(root,'project');
  await fs.mkdir(project);
  return {root,project};
}

for(const scenario of ['checked','saved','cancel','edit','criteria','writer']) test('合并验证读取 · '+scenario,async t=>{
  const {root,project}=await fixture(t);
  const {verify}=require('./fixtures/project-verification-scan.cjs');
  const output=path.join(project,'delivery.txt');
  await fs.writeFile(output,'done');
  await fs.writeFile(path.join(project,'proof.test.cjs'),
    "require('node:test')('delivery',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('delivery.txt','utf8'),'done'));");
  const expected=await savedReviewWorkspaceKey(project);
  const controller=new AbortController();
  let reads=0,tracked;
  const opendir=fs.opendir;
  t.mock.method(fs,'opendir',async(dir,...args)=>{
    // The fourth enumeration rechecks membership after the real test.
    if(dir===project && ++reads===4) {
      if(scenario==='cancel') controller.abort();
      if(scenario==='edit') await fs.appendFile(output,'later');
      if(scenario==='criteria') tracked.item.text='改成另一个要求';
      if(scenario==='writer') tracked.write.attempt++;
    }
    return opendir(dir,...args);
  });
  const {record,workspace,valid}=await verify(root,project,name=>require('../core/'+name+'.cjs'),
    {saved:scenario==='saved',signal:controller.signal,note:value=>tracked=value});
  assert.equal(reads,4,'前后各独立核对文件，双重用途不再重复扫描');
  if(['checked','saved'].includes(scenario)) {
    assert.equal(workspace,expected);
    assert.equal(valid,true);
    assert.match(record.criteriaBinding,/^[a-f0-9]{64}$/);
  } else {
    assert.equal(record.criteriaBinding,undefined);
    assert.equal(valid,false);
    if(scenario!=='criteria') assert.equal(workspace,undefined);
  }
});

test('old workspace proofs remain valid across empty, binary, Unicode and multi-chunk files',async t=>{
  const {project}=await fixture(t);
  const files=new Map([['空.txt',''],['raw.bin',Buffer.alloc(2*65536+29,0xff)],['换行.txt','甲\r\n乙\n']]);
  await fs.mkdir(path.join(project,'src'));
  await fs.mkdir(path.join(project,'node_modules'));
  await fs.writeFile(path.join(project,'node_modules','ignored.js'),'ignored');
  for(let i=0;i<19;i++) files.set('src/'+i+'.js','const i='+i+';');
  for(const [file,contents] of files) await fs.writeFile(path.join(project,file),contents);

  // Use the on-disk proof format from already archived reviews.
  const digest=createHash('sha256');
  for(const file of [...files.keys()].sort()) {
    const s=await fs.stat(path.join(project,file),{bigint:true});
    const version=[s.dev,s.ino,s.mode,s.size,s.mtimeNs,s.ctimeNs].join('/');
    digest.update(JSON.stringify([file,version,hash(files.get(file))]));
  }
  const expected=digest.digest('hex');
  assert.equal(await savedReviewWorkspaceKey(project),expected);
  await fs.appendFile(path.join(project,'src','18.js'),' extra');
  const updated=await savedReviewWorkspaceKey(project);
  assert.match(updated,/^[a-f0-9]{64}$/);
  assert.notEqual(updated,expected);
});

test('a later file edit or a different directory membership invalidates an in-progress proof',async t=>{
  const {project}=await fixture(t);
  const file=path.join(project,'proof.txt');
  await fs.writeFile(file,'v1');
  const open=fs.opendir;
  let rounds=0;
  t.mock.method(fs,'opendir',async (folder,...rest)=>{
    if(folder===project) {
      if(++rounds===2) await fs.appendFile(file,' edited');
      if(rounds===4) await fs.writeFile(path.join(project,'extra.txt'),'new');
    }
    return open(folder,...rest);
  });
  assert.equal(await savedReviewWorkspaceKey(project),null);
  assert.equal(await savedReviewWorkspaceKey(project),null);
  assert.match(await savedReviewWorkspaceKey(project),/^[a-f0-9]{64}$/);
});

test('cancelled reads drain handles before returning and cannot certify even an empty project',async t=>{
  const {project}=await fixture(t);
  assert.equal(await savedReviewWorkspaceKey(project,AbortSignal.abort()),null);
  for(let i=0;i<12;i++) await fs.writeFile(path.join(project,i+'.js'),'data');
  const controller=new AbortController();
  const open=fs.open,opened=[];
  t.mock.method(fs,'open',async (...args)=>{
    const handle=await open(...args);
    opened.push(handle);
    controller.abort();
    return handle;
  });
  assert.equal(await savedReviewWorkspaceKey(project,controller.signal),null);
  assert.ok(opened.length);
  assert.ok(opened.every(handle=>handle.fd===-1));
});

test('linked directories stay out of change snapshots and invalidate a complete workspace proof',async t=>{
  const {root,project}=await fixture(t);
  const outside=path.join(root,'other');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside,'private.js'),'unrelated');
  await fs.symlink(outside,path.join(project,'link'),process.platform==='win32'?'junction':'dir');
  assert.equal(await savedReviewWorkspaceKey(project),null);
  const result=await capture(project);
  assert.equal(result.files.size,0);
});

test('capture preserves ordered text and exact bytes, skips credentials and does not infer deletes on read failure',async t=>{
  const {project}=await fixture(t);
  const names=Array.from({length:11},(_,i)=>String(i).padStart(2,'0')+'.js');
  const contents='甲\r\n乙\n'.repeat(60);
  for(const file of names) await fs.writeFile(path.join(project,file),contents);
  await fs.writeFile(path.join(project,'image.js'),Buffer.from([65,0,66]));
  await fs.writeFile(path.join(project,'large.js'),Buffer.alloc(150*1024+1,65));
  await fs.writeFile(path.join(project,'credentials.json'),'do not read');
  const before=await capture(project);
  assert.equal(before.complete,true);
  assert.deepEqual(before.omitted,new Set(['image.js','large.js']));
  assert.equal(before.files.size,names.length);
  const open=fs.open;
  let denied=false;
  t.mock.method(fs,'open',async (file,...rest)=>{
    if(file===path.join(project,names[0]) && denied) throw new Error('暂不可读');
    const handle=await open(file,...rest);
    // Some real filesystem providers return short reads before EOF.
    if(file===path.join(project,names[1])) {
      const read=handle.read.bind(handle);
      handle.read=(data,offset,count,position)=>read(data,offset,Math.min(17,count),position);
    }
    return handle;
  });
  const again=await capture(project);
  assert.deepEqual([...again.files],[...before.files]);
  assert.equal(again.files.get(names[1]),contents);
  assert.equal(again.hashes.get(names[1]),hash(contents));
  denied=true;
  await fs.appendFile(path.join(project,names[2]),'delta');
  const after=await capture(project);
  assert.equal(after.complete,false);
  assert.equal(after.files.has(names[0]),false);
  assert.deepEqual(differences(before,after).files,[names[2]]);
  assert.deepEqual(trackChanges([],before,after),[{file:names[2],before:hash(contents),after:hash(contents+'delta')}]);
  assert.equal(await savedReviewWorkspaceKey(project),null);
});

test('batching does not admit extra files past the existing 7 MiB text capture cutoff',async t=>{
  const {project}=await fixture(t);
  const body=Buffer.alloc(150*1024,65);
  for(let i=0;i<51;i++) await fs.writeFile(path.join(project,'file-'+i+'.js'),body);
  const entries=await fs.readdir(project,{withFileTypes:true});
  const snapshot=await capture(project);
  assert.equal(snapshot.complete,false);
  assert.deepEqual([...snapshot.files.keys()],entries.slice(0,48).map(entry=>entry.name));
});

test('board pagination rechecks project scope, corrections in the same millisecond and row replacement',async t=>{
  let store;
  t.after(()=>store?.close());
  const {root,project}=await fixture(t);
  store=new Store(path.join(root,'archive.sqlite'));
  const history=new HistoryProjection(store);
  const feed=new WorkspaceFeed({engine:{store,threadSummary:id=>history.summary(id)}});
  const other=path.join(root,'other');
  function entry(id,project,state) {
    return {id,project,updatedAt:42,runs:[{id:'run-'+id,state:'completed',steps:[{id:'step',roleId:'owner',state:'completed'}],
      deliveryChecks:[{state}]}]};
  }
  const a=entry('first',project,'failed'),b=entry('second',other,'passed');
  store.save(a);
  store.save(b);
  const first=feed.efficiencyReport({limit:1});
  const next=feed.efficiencyReport({offset:1,limit:1});
  assert.equal(first.samples,2);
  assert.notEqual(first.rows[0].id,next.rows[0].id);
  const scoped=()=>feed.efficiencyReport({project});
  assert.equal(scoped().rows[0].passed,0);
  scoped().rows[0].passed=900;
  assert.equal(scoped().rows[0].passed,0);
  assert.equal(feed.teamActivity().total,1);
  a.runs[0].deliveryChecks[0].state='passed';
  store.save(a);
  feed.change(a.id);
  assert.equal(scoped().rows[0].passed,1);
  assert.equal(feed.teamActivity().total,0);
  // Recovery/import paths can write a row directly, without an engine event.
  a.runs[0].deliveryChecks[0].state='failed';
  store.save(a);
  assert.equal(scoped().rows[0].passed,0);
  assert.equal(feed.teamActivity().total,1);
  store.save(entry(a.id,project,'passed'));
  assert.equal(scoped().rows[0].passed,1);
  assert.equal(feed.teamActivity().total,0);
  store.save(entry(a.id,project,'failed'));
  assert.equal(scoped().rows[0].passed,0);
  assert.equal(feed.teamActivity().total,1);
  store.set('removedProjectsV1',[project]);
  assert.equal(scoped().samples,0);
  assert.equal(feed.efficiencyReport().samples,1);
  assert.equal(feed.teamActivity().total,0);
});
