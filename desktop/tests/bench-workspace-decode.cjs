'use strict';

// Read-only. Run both implementations against one unchanged project tree.
const path=require('node:path');
const {realpathSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const assert=require('node:assert/strict');

async function measure(source,root) {
  const {capture,differences,trackChanges}=require(path.join(source,'desktop/core/workspace.cjs'));
  const memory=()=>{
    global.gc();
    const {heapUsed,arrayBuffers}=process.memoryUsage();
    return heapUsed+arrayBuffers;
  };
  const initial=memory();
  const start=performance.now(),cpu=process.cpuUsage();
  const before=await capture(root,{deferDecode:true});
  const after=await capture(root,{deferDecode:true,previous:before});
  const diff=differences(before,after);
  const tracked=trackChanges([],before,after);
  const elapsedMs=performance.now()-start;
  const {user,system}=process.cpuUsage(cpu);
  const retainedBytes=memory()-initial;
  const peakKiB=process.resourceUsage().maxRSS;
  assert.deepEqual(before.hashes,after.hashes);
  assert.deepEqual(before.omitted,after.omitted);
  assert.deepEqual(before.complete,after.complete);
  assert.deepEqual(diff.files,[]);
  assert.deepEqual(tracked,[]);
  const digest=createHash('sha256').update(JSON.stringify([[...before.hashes],[...before.omitted],before.complete])).digest('hex');
  let bytes=0,reused=0;
  for(const [file,data] of before.files) {
    bytes+=Buffer.byteLength(data);
    if(Buffer.isBuffer(data) && data===after.files.get(file)) reused++;
  }
  return {digest,files:before.files.size,complete:before.complete,omitted:before.omitted.size,bytes,reused,
    elapsedMs,cpuMs:(user+system)/1000,retainedBytes,peakKiB};
}

function compare(baseline,project) {
  assert.ok(baseline,'node desktop/tests/bench-workspace-decode.cjs <baseline-source> [project]');
  const roots=[realpathSync(baseline),path.resolve(__dirname,'../..')];
  const root=realpathSync(project || process.cwd()),samples=[[],[]];
  let digest;
  for(let i=0;i<5;i++) for(const index of i%2?[1,0]:[0,1]) {
    const row=JSON.parse(execFileSync(process.execPath,['--expose-gc',__filename,'--sample',roots[index],root],
      {windowsHide:true,encoding:'utf8'}));
    digest??=row.digest;
    assert.equal(row.digest,digest,'scanned project changed during benchmark');
    samples[index].push(row);
  }
  const summary=samples.map(group=>Object.fromEntries(['elapsedMs','cpuMs','retainedBytes','peakKiB','reused']
    .map(key=>[key,group.map(row=>row[key]).sort((a,b)=>a-b)[2]])));
  return {summary,samples};
}

if(require.main===module) {
  if(process.argv[2]==='--sample') measure(...process.argv.slice(3)).then(row=>console.log(JSON.stringify(row)));
  else console.log(JSON.stringify(compare(...process.argv.slice(2)),null,2));
}
