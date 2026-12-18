'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {schedule,check}=require('./fixtures/resident-evidence.cjs');

// Synthetic in-memory rows exercise only the validator. These tests never
// start an app, wait for the clock, sign a log or write a device receipt.
const display=3263914300,closed={display,complete:true};
const at=value=>Date.parse(value+'+08:00');
const start=at('2026-12-31T19:09:00');
const id=n=>'00000000-0000-4000-8000-'+n.toString(16).padStart(12,'0');
function samples(plan,delay=0) {
  return Array.from({length:plan.count},(_,index)=>{
    const at=plan.first+delay+index*plan.intervalMs;
    return {index,at,elapsedMs:2700+index*plan.intervalMs,finishedAt:at+100,
      pid:111,rendererPid:222,display,visible:false,focused:false,windows:1,
      threadId:id(3*index+1),runId:id(3*index+2),stepId:id(3*index+3),
      threads:index+1,calls:index+1,integrity:'ok',state:'completed',access:'read',provider:'simulated',
      processes:4,workingSetKiB:400000+index,heapBytes:5000000+index,handles:0,listeners:5};
  });
}

test('Beijing scheduling preserves the original second and millisecond across year, month and leap day',()=>{
  assert.deepEqual(schedule(start,'quick'),{mode:'quick',start,first:start,intervalMs:4000,count:7,deadline:start+60000});
  const plan=schedule(start,'overnight');
  assert.deepEqual(plan,{mode:'overnight',start,first:at('2026-12-31T19:10:00'),intervalMs:600000,count:71,
    deadline:at('2027-01-01T06:54:00')});
  for(const [input,last,count] of [
    ['2028-02-28T18:55:00','2028-02-29T06:46:00',72],
    ['2028-02-29T23:35:00','2028-03-01T06:46:00',44],
    ['2026-12-31T19:09:00','2027-01-01T06:50:00',71],
    ['2026-12-31T19:09:00.001','2027-01-01T06:40:00.001',70],
  ]) {
    const row=schedule(at(input),'overnight');
    assert.equal(row.count,count);
    assert.equal(row.first+row.intervalMs*(count-1),at(last));
  }
  for(const stamp of ['2028-02-28T18:54:59.999','2028-02-28T23:35:00.001','2028-02-28T00:01:00'])
    assert.throws(()=>schedule(at(stamp),'overnight'));
  for(const stamp of [0,NaN,Infinity,start+0.5,Number.MAX_SAFE_INTEGER]) assert.throws(()=>schedule(stamp,'quick'));
  assert.throws(()=>schedule(start,'manual'));
});

test('a full list remains open until the parent closes it, and a quick check never counts as overnight',()=>{
  for(const mode of ['overnight','quick']) {
    const plan=schedule(start,mode),rows=samples(plan);
    const empty=check(plan,[],{display});
    assert.equal(empty.status,'open');
    assert.deepEqual([empty.workingSetKiB,empty.heapBytes,empty.handles],[null,null,null]);
    for(const list of [rows.slice(0,1),rows.slice(0,-1),rows]) {
      const partial=check(plan,list,{display});
      assert.equal(partial.status,'open');
      assert.equal(partial.complete,false);
      assert.equal(partial.overnightVerified,false);
    }
    const result=check(plan,rows,closed);
    assert.equal(result.status,mode==='quick'?'quick-only':'overnight-observed');
    assert.equal(result.overnightVerified,mode==='overnight');
    assert.equal(result.samples,plan.count);
    assert.equal(result.wallMs,(plan.count-1)*plan.intervalMs);
    assert.equal(result.elapsedMs,result.wallMs);
    assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
    assert.throws(()=>check(plan,rows.slice(0,-1),closed));
    assert.throws(()=>check(plan,[...rows,rows.at(-1)],{display}));
    assert.throws(()=>check(plan,rows,{display,complete:'true'}));
    assert.throws(()=>check(plan,rows,{complete:true}));
    for(const change of [{count:1},{intervalMs:1},{deadline:plan.deadline+1},{first:plan.first-1}])
      assert.throws(()=>check({...plan,...change},rows.slice(0,1),closed));
  }
  assert.throws(()=>check(schedule(start,'overnight'),samples(schedule(start,'quick')),closed));
});

test('startup latency anchors quick samples only; later samples never slide the schedule',()=>{
  const quick=schedule(start,'quick'),rows=samples(quick,20000);
  for(const row of rows.slice(1)) {
    row.at+=3000;
    row.finishedAt+=3000;
    row.elapsedMs+=3000;
  }
  assert.equal(check(quick,rows,closed).wallMs,27000);
  rows[2].at++;
  assert.throws(()=>check(quick,rows,closed));
  assert.throws(()=>check(quick,samples(quick,20001),closed));
  const overnight=schedule(start,'overnight'),night=samples(overnight,90000);
  assert.equal(night.at(-1).at,at('2027-01-01T06:51:30'));
  check(overnight,night,closed);
  night[3].at++;
  assert.throws(()=>check(overnight,night,closed));
  assert.throws(()=>check(overnight,samples(overnight,-1),closed));
});

test('wall time and monotonic time must agree throughout, including a jump reversed before the end',()=>{
  for(const [mode,limit] of [['quick',1000],['overnight',60000]]) {
    const plan=schedule(start,mode),rows=samples(plan);
    rows[2].elapsedMs+=limit;
    assert.equal(check(plan,rows,closed).maxDriftMs,limit);
    rows[3].elapsedMs--;
    assert.throws(()=>check(plan,rows,closed));
    for(const mutate of [
      list=>{list[1].elapsedMs=list[0].elapsedMs;},
      list=>{list.at(-1).elapsedMs-=limit+1;},
      list=>{list[2].at--;},
      list=>{list[1].finishedAt=list[2].at+1;},
      list=>{list[2].finishedAt=list[2].at-1;},
      list=>{list.at(-1).finishedAt=plan.deadline+1;},
      list=>{list.forEach(row=>{row.at+=86400000;row.finishedAt+=86400000;});},
      list=>{list.forEach((row,i)=>{row.elapsedMs=i;});},
    ]) {
      const changed=samples(plan);
      mutate(changed);
      assert.throws(()=>check(plan,changed,closed));
    }
  }
});

test('each read uses a distinct task on one hidden secondary window with no extra dispatch or lost listener',()=>{
  const plan=schedule(start,'quick'),rows=samples(plan);
  for(const changed of [
    {pid:321},{rendererPid:321},{display:display+1},{visible:true},{focused:true},{windows:2},
    {index:1},{threadId:rows[0].threadId},{runId:rows[0].runId},{stepId:rows[0].stepId},
    {stepId:rows[2].threadId},{threadId:'wrong'},{stepId:null},{threads:2},{threads:4},{calls:2},{calls:4},
    {integrity:'failed'},{state:'queued'},{access:'write'},{provider:'live'},{listeners:4},{listeners:6},
    {workingSetKiB:0},{heapBytes:NaN},{handles:-1},{processes:1},{handles:1.5},{listeners:Infinity},
  ]) {
    const altered=structuredClone(rows);
    Object.assign(altered[2],changed);
    assert.throws(()=>check(plan,altered.slice(0,3),{display}),JSON.stringify(changed));
  }
  assert.throws(()=>check(plan,rows.map(row=>({...row,rendererPid:row.pid})),closed));
  assert.throws(()=>check(plan,rows.map(row=>({...row,listeners:0})),closed));
  const replay=structuredClone(rows);
  replay[5].threadId=rows[3].threadId.toUpperCase();
  assert.throws(()=>check(plan,replay,closed));
});

test('resource samples retain observed peaks without assuming an acceptable memory increase',()=>{
  const plan=schedule(start,'quick'),rows=samples(plan);
  rows[1].workingSetKiB=1200000;
  rows[4].heapBytes=90000000;
  rows[6].heapBytes=70000000;
  rows[3].handles=124;
  rows[6].handles=23;
  rows[4].processes=6;
  const result=check(plan,rows,closed);
  assert.deepEqual(result.workingSetKiB,{first:400000,last:400006,peak:1200000});
  assert.deepEqual(result.heapBytes,{first:5000000,last:70000000,peak:90000000});
  assert.deepEqual(result.handles,{first:0,last:23,peak:124});
  assert.deepEqual(result.processes,{first:4,last:4,peak:6});
  assert.equal(result.listeners,5);
});
