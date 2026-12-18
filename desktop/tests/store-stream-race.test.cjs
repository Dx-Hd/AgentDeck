'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {Worker,isMainThread,workerData,parentPort}=require('node:worker_threads');
const {once}=require('node:events');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {ThreadHeaders}=require('../core/thread-storage.cjs');
const {fixtureThread}=require('./bench-history.cjs');

const late='启动核对期间已保存 🧭\u0000e\u0301',final=late+' · 原窗口继续收到的输出';
const hash=value=>createHash('sha256').update(value).digest('hex');

function signal(gate,state) {
  Atomics.store(gate,0,state);
  Atomics.notify(gate,0);
}

function waitFor(gate,state) {
  for(;;) {
    const observed=Atomics.load(gate,0);
    if(observed===state) return;
    assert.equal(observed,state-1,'unexpected writer state');
    assert.notEqual(Atomics.wait(gate,0,observed,15000),'timed-out','waiting for the other SQLite connection');
  }
}

// The worker owns the live Store. Use real full and streaming writes, never
// inject a patch or a revision via SQL, and stop without a final body save.
function writer({file,gate,timing}) {
  const store=new Store(file);
  const thread=fixtureThread(3),run=thread.runs.at(-1),[step,next]=run.steps;
  thread.runs[0].steps[0].output+='x'.repeat(256*1024);
  run.state='running';
  step.state='running';
  step.output='原始正文';
  next.state='queued';
  store.save(thread);
  const append=(phase,output)=>{
    thread.updatedAt++;
    thread.sessionContexts={local:{contextUsage:{used:phase,capacity:200}}};
    step.output=output;
    store.save(thread,[{runId:run.id,stepId:step.id}]);
  };
  let earlier;
  if(timing==='new id') {
    const sibling=fixtureThread(4),last=sibling.runs.at(-1);
    earlier=sibling.id;
    sibling.runs[0].steps[0].output+='y'.repeat(256*1024);
    last.state='running';
    last.steps[0].state='running';
    store.save(sibling);
    last.steps[0].output='可正常恢复的较早进度';
    store.save(sibling,[{runId:last.id,stepId:last.steps[0].id}]);
  } else if(timing==='new text') append(0,'已有的较早进度');
  else if(timing==='new revision') append(1,late);
  parentPort.postMessage({id:thread.id,earlier});
  for(const [phase,output] of [[1,late],[3,final]]) {
    waitFor(gate,phase);
    if(timing==='new revision' && phase===1) store.save(thread,[{runId:run.id,stepId:step.id}]);
    else append(phase,output);
    signal(gate,phase+1);
  }
  // Keep the database open until the simulated interruption.
  parentPort.on('message',()=>store.close());
}

if(!isMainThread) {
  try {writer(workerData);}
  catch(error) {signal(workerData.gate,-1);throw error;}
} else for(const encoding of ['UTF-8','UTF-16le','UTF-16be']) for(const timing of ['sidebar','new id','new text','new revision']) {
  test('a late stream blocks startup without taking the live writer’s progress · '+encoding+' · '+timing,async t=>{
    const temp=fs.realpathSync.native(os.tmpdir());
    const root=fs.mkdtempSync(path.join(temp,'ad-stream-race-')),file=path.join(root,'profile.sqlite');
    const gate=new Int32Array(new SharedArrayBuffer(4)),handles=[];
    let worker;
    t.after(async()=>{
      await worker?.terminate();
      for(const store of handles.reverse()) if(store.db.isOpen) store.close();
      assert.equal(fs.realpathSync.native(root),root);
      assert.equal(path.dirname(root),temp);
      assert.match(path.basename(root),/^ad-stream-race-[\w-]{6}$/);
      fs.rmSync(root,{recursive:true,maxRetries:4});
    });
    const db=new DatabaseSync(file);
    try {db.exec("PRAGMA encoding='"+encoding+"';CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL)");}
    finally {db.close();}
    const open=()=>{const store=new Store(file);handles.push(store);return store;};
    // Exercise both the empty and the populated summary index.
    if(encoding!=='UTF-8') {
      const seed=open();
      seed.save(fixtureThread(6));
      seed.close();
    }
    const observer=open();
    assert.equal(observer.db.prepare('PRAGMA encoding').get().encoding,encoding);
    assert.equal(observer.db.prepare('SELECT count(*) AS n FROM thread_heads_v1').get().n,encoding==='UTF-8'?0:1);
    worker=new Worker(__filename,{workerData:{file,gate,timing}});
    const [{id,earlier}]=await once(worker,'message');
    const stale=observer.readArchivedThread(id);
    const snapshot=observer.db.prepare(`SELECT t.body,s.patch,s.stamp,r.revision,h.revision AS head
      FROM threads t JOIN history_search_revisions r ON t.id=r.id
      LEFT JOIN thread_stream_v1 s ON s.id=t.id LEFT JOIN thread_heads_v1 h ON h.id=t.id WHERE t.id=?`);
    const prior=snapshot.get(id),sibling=earlier && snapshot.get(earlier);
    assert.equal(prior.patch!==null,timing==='new text' || timing==='new revision');
    if(earlier) assert.ok(sibling.patch);
    let published;
    const commit=()=>{
      signal(gate,1);
      waitFor(gate,2);
      published=snapshot.get(id);
    };
    // With a pending stream, publish just before obtaining the recovery
    // write lock. With none, publish after that pass and before the scan.
    const rows=ThreadHeaders.prototype.rows,exec=DatabaseSync.prototype.exec;
    const hook=timing==='sidebar'?t.mock.method(ThreadHeaders.prototype,'rows',function() {
      commit();
      return rows.call(this);
    }):t.mock.method(DatabaseSync.prototype,'exec',function(...args) {
      if(!published && /^BEGIN IMMEDIATE\b/i.test(args[0])) commit();
      return exec.apply(this,args);
    });
    let refused;
    try {open();} catch(error) {refused=error;} finally {hook.mock.restore();}
    assert.ok(published?.patch);
    assert.equal(published.stamp,hash(published.patch));
    assert.equal(JSON.parse(published.patch).run.steps[0].output,late);
    assert.notEqual(published.revision,prior.revision);
    if(timing==='new revision') {
      assert.equal(published.patch,prior.patch);
      assert.equal(published.stamp,prior.stamp);
    } else assert.notEqual(published.stamp,prior.stamp);
    assert.equal(refused?.code,'STALE_THREAD','the second opener must stop when a new live stream appears');
    assert.deepEqual(snapshot.get(id),published);
    if(earlier) assert.deepEqual(snapshot.get(earlier),sibling);
    assert.equal(observer.readArchivedThread(id).runs.at(-1).state,'running');
    assert.throws(()=>observer.save(stale),{code:'STALE_THREAD'});
    assert.deepEqual(snapshot.get(id),published);
    signal(gate,3);
    waitFor(gate,4);
    const last=snapshot.get(id);
    assert.notEqual(last.revision,published.revision);
    assert.equal(last.stamp,hash(last.patch));
    assert.equal(JSON.parse(last.patch).run.steps[0].output,final);
    await worker.terminate();
    worker=null;
    const recovered=open(),restored=recovered.readArchivedThread(id);
    const run=restored.runs.at(-1);
    assert.equal(run.state,'interrupted');
    assert.equal(run.steps[0].state,'interrupted');
    assert.equal(run.steps[0].output,final);
    assert.equal(restored.sessionContexts.local.contextUsage.used,3);
    const folded=snapshot.get(id);
    assert.equal(folded.patch,null);
    assert.equal(folded.head,null);
    assert.notEqual(folded.revision,last.revision);
    assert.equal(recovered.journal.known.get(id),folded.revision);
    if(earlier) {
      const previous=recovered.readArchivedThread(earlier).runs.at(-1);
      assert.equal(previous.state,'interrupted');
      assert.equal(previous.steps[0].output,'可正常恢复的较早进度');
      assert.equal(snapshot.get(earlier).patch,null);
    }
    recovered.close();
    assert.deepEqual(open().readArchivedThread(id),restored);
    assert.deepEqual(snapshot.get(id),folded);
    assert.equal(observer.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
}
