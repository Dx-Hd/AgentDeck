'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {fixture}=require('./bench-verification-checkpoint.cjs');

function setup(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ad-checkpoint-'));
  const f=fixture(root,path.join(__dirname,'../..'));
  t.after(()=>{
    if(f.store.db.isOpen) f.store.close();
    fs.rmSync(root,{recursive:true,maxRetries:3});
  });
  return f;
}

test('each confirmed suite count survives shutdown without a final verification result',async t=>{
  for(const completed of [0,9,18]) {
    const {thread,run,store,verifier,notifications,ready,file,Store,Engine,ProjectVerification}=setup(t);
    const pending=verifier.runPreReviewTest(thread,run);
    const {onReviewStage,onLog}=await Promise.race([ready.promise,pending]);
    onLog('测试日志',4);
    notifications.length=0;
    onReviewStage('windows-ui','start');
    onReviewStage('windows-ui','suites',completed,18,{passed:completed,failed:0});
    onReviewStage('windows-ui','suites',completed,18,{passed:completed,failed:0});
    assert.deepEqual(notifications,[thread.id,thread.id]);
    assert.ok(store.db.prepare('SELECT id FROM thread_stream_v1 WHERE id=?').get(thread.id));
    const saved=structuredClone(run.verifications[0]);
    // No result or application shutdown save. Only committed state can be recovered.
    store.db.close();
    const reopened=new Store(file);
    try {
      const service=new ProjectVerification({engine:new Engine(reopened,{}),dataDir:path.dirname(file)});
      service.recover();
      const restored=reopened.threads.get(thread.id);
      const result=restored.runs.at(-1).verifications[0];
      assert.equal(result.state,'interrupted');
      assert.equal(result.reviewInterruption,'reopened');
      assert.deepEqual(result.reviewStages,saved.reviewStages);
      assert.equal(result.log,'测试日志');
      assert.equal(result.workbenchTest,undefined);
      assert.equal(restored.runs.length,96);
      assert.equal(reopened.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    } finally {reopened.close();}
  }
});

test('review progress includes earlier active verification writes and commits its final result',async t=>{
  const {thread,run,store,verifier,ready,end}=setup(t);
  const prior={id:'prior',state:'running',kind:'test',log:'old'};
  thread.runs[0].verifications=[prior];
  const pending=verifier.runPreReviewTest(thread,run);
  const {onReviewStage}=await Promise.race([ready.promise,pending]);
  prior.log='updated';
  onReviewStage('node','start');
  assert.equal(store.readArchivedThread(thread.id).runs[0].verifications[0].log,'updated');
  assert.equal(store.db.prepare('SELECT id FROM thread_stream_v1').get(),undefined);
  end.resolve({state:'failed',error:'test stopped'});
  await pending;
  assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
});
