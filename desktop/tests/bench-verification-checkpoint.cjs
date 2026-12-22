'use strict';

// node desktop/tests/bench-verification-checkpoint.cjs <frozen base> <candidate>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {workload}=require('./bench-stream-history.cjs');

function fixture(root,source) {
  const core=file=>require(path.resolve(source,'desktop/core',file+'.cjs'));
  const {Store}=core('store'),{Engine}=core('engine'),{ProjectVerification}=core('project-verification');
  const {thread,run,step}=workload();
  thread.project=path.join(root,'project');
  fs.mkdirSync(thread.project);
  run.autoReviewTest='npm:test:review';
  step.state='completed';
  run.steps[1].state='queued';
  const file=path.join(root,'workspace.sqlite');
  const store=new Store(file),notifications=[];
  const engine=new Engine(store,{},id=>notifications.push(id));
  const ready=Promise.withResolvers(),end=Promise.withResolvers();
  const commands={runTest(project,id,options){ready.resolve(options);return end.promise;}};
  const verifier=new ProjectVerification({engine,commands,dataDir:root});
  return {thread,run,store,engine,verifier,notifications,ready,end,file,Store,Engine,ProjectVerification};
}

async function measure(source) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'ad-review-'));
  const {thread,run,store,verifier,notifications,ready,end,file}=fixture(root,source);
  try {
    const pending=verifier.runPreReviewTest(thread,run);
    const {onReviewStage,onLog}=await Promise.race([ready.promise,pending.then(()=>{throw Error('missing test');})]);
    store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const timings=[],logical=[],counts={body:0,patch:0};
    const bytes=store.db.prepare('SELECT length(CAST(coalesce(s.patch,t.body) AS BLOB)) n,s.id IS NOT NULL AS patched FROM threads t LEFT JOIN thread_stream_v1 s USING(id) WHERE t.id=?');
    const logs='测试结果 已检查 🚀\n'.repeat(5500);
    const stage=(...args)=>{
      const length=Math.min(65536,3000*(timings.length+1));
      onLog(logs.slice(0,length),length);
      const start=performance.now(),before=notifications.length;
      onReviewStage(...args);
      timings.push(performance.now()-start);
      const row=bytes.get(thread.id);
      logical.push(row.n);
      counts[row.patched?'patch':'body']++;
      assert.ok(notifications.length>before);
    };
    stage('node','start');
    stage('node','end');
    stage('windows-ui','start');
    for(let k=0;k<=18;k++) stage('windows-ui','suites',k,18,{passed:k,failed:0});
    stage('windows-ui','end');
    const walBytes=fs.statSync(file+'-wal').size;
    assert.deepEqual(store.readArchivedThread(thread.id),JSON.parse(JSON.stringify(thread)));
    const changes=notifications.length-2; // exclude begin and first log
    end.resolve({state:'failed',exitCode:1});
    const result=await pending;
    assert.equal(result.reviewStages.stages['windows-ui'].suites.passed,18);
    assert.equal(bytes.get(thread.id).patched,0);
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {counts,logicalBytes:logical.reduce((a,b)=>a+b),walBytes,changes,
      totalMs:timings.reduce((a,b)=>a+b),p95Ms:timings.sort((a,b)=>a-b)[Math.ceil(timings.length*.95)-1]};
  } finally {
    store.close();
    fs.rmSync(root,{recursive:true,maxRetries:3});
  }
}

async function main(base,current) {
  const roots={A:base,B:current};
  assert.ok(base && current);
  for(const pair of ['AB','BA','AB','BA','AB']) for(const label of pair)
    console.log(JSON.stringify({label,...await measure(roots[label])}));
}
if(require.main===module) main(...process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={fixture};
