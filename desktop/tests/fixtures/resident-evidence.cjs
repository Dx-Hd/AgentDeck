'use strict';

// No current clock, filesystem or Electron dependency. The parent verifies
// the run's source, signature, closing time and database independently.
const assert=require('node:assert/strict');
const minute=60000,hour=60*minute,day=24*hour;
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function schedule(start,mode) {
  assert.ok(Number.isSafeInteger(start) && start>0 && start<=8640000000000000-day,'无效的观测时间。');
  if(mode==='quick') return {mode,start,first:start,intervalMs:4000,count:7,deadline:start+minute};
  assert.equal(mode,'overnight');
  const midnight=Math.floor((start+8*hour)/day)*day-8*hour;
  assert.ok(start>=midnight+18*hour+55*minute && start<=midnight+23*hour+35*minute,
    '跨夜常驻观测须在北京时间 18:55 至 23:35 启动。');
  const first=start+minute,intervalMs=10*minute,end=midnight+day+6*hour+50*minute;
  return {mode,start,first,intervalMs,count:Math.floor((end-first)/intervalMs)+1,deadline:end+4*minute};
}

function check(plan,rows,{complete=false,display}={}) {
  assert.ok(plan && typeof plan==='object');
  assert.deepEqual(plan,schedule(plan.start,plan.mode));
  assert.equal(typeof complete,'boolean');
  assert.ok(Number.isSafeInteger(display),'缺少指定的屏幕编号。');
  assert.ok(Array.isArray(rows) && rows.length<=plan.count);
  if(complete) assert.equal(rows.length,plan.count,'常驻观测未取得全部样本。');
  const quick=plan.mode==='quick',first=rows[0],last=rows.at(-1),ids=new Set();
  let minDrift=0,maxDrift=0;
  for(const [i,row] of rows.entries()) {
    const label='常驻样本 '+i;
    assert.ok(row && !Array.isArray(row) && typeof row==='object',label);
    assert.equal(row.index,i,label+' 编号或顺序不符。');
    for(const key of ['at','finishedAt','elapsedMs','pid','rendererPid','processes','workingSetKiB','heapBytes','handles','listeners']) {
      const minimum=key==='handles' || key==='elapsedMs'?0:1;
      assert.ok(Number.isSafeInteger(row[key]) && row[key]>=minimum,label+' 缺少有效的 '+key);
    }
    const due=(quick && i?first.at:plan.first)+i*plan.intervalMs;
    const allowance=quick?(i?3000:20000):90000;
    assert.ok(row.at>=due && row.at<=due+allowance,label+' 未在计划窗口内发出。');
    assert.ok(row.finishedAt>=row.at && row.finishedAt<=plan.deadline,label+' 结束时间无效。');
    if(i) {
      assert.ok(rows[i-1].finishedAt<=row.at,label+' 与上一轮重叠。');
      assert.ok(row.elapsedMs>rows[i-1].elapsedMs,label+' 进程计时未前进。');
    }
    // Compare every pair, including an intermediate jump that has reversed
    // by the final sample. performance.now() uses the child's own epoch.
    const drift=(row.at-first.at)-(row.elapsedMs-first.elapsedMs);
    minDrift=Math.min(minDrift,drift);
    maxDrift=Math.max(maxDrift,drift);
    assert.ok(maxDrift-minDrift<=(quick?1000:minute),label+' 墙钟与进程时钟不符。');
    assert.equal(row.pid,first.pid,label+' 主进程已更换。');
    assert.equal(row.rendererPid,first.rendererPid,label+' 页面进程已更换。');
    assert.ok(row.pid!==row.rendererPid && row.processes>=2,label+' 缺少独立的页面进程。');
    assert.equal(row.display,display,label+' 窗口不在指定屏幕。');
    assert.equal(row.windows,1);
    assert.equal(row.visible,false);
    assert.equal(row.focused,false);
    assert.equal(row.listeners,first.listeners,label+' 监听函数数量发生变化。');
    assert.equal(row.integrity,'ok');
    assert.equal(row.provider,'simulated');
    assert.equal(row.state,'completed');
    assert.equal(row.access,'read');
    assert.equal(row.threads,i+1,label+' 任务数量不符。');
    assert.equal(row.calls,i+1,label+' 派发数量不符。');
    for(const key of ['threadId','runId','stepId']) {
      const id=row[key];
      assert.match(id,uuid,label+' '+key+' 无效。');
      assert.ok(!ids.has(id.toLowerCase()),label+' 复用了已有编号。');
      ids.add(id.toLowerCase());
    }
  }
  const wallMs=last?last.at-first.at:null,elapsedMs=last?last.elapsedMs-first.elapsedMs:null;
  if(complete && !quick) assert.ok(wallMs>=6*hour && elapsedMs>=6*hour,'未覆盖至少六小时的实际运行。');
  const stats=key=>first?{first:first[key],last:last[key],peak:Math.max(...rows.map(row=>row[key]))}:null;
  return {mode:plan.mode,status:!complete?'open':quick?'quick-only':'overnight-observed',complete,
    overnightVerified:complete && !quick,samples:rows.length,display,pid:first?.pid ?? null,rendererPid:first?.rendererPid ?? null,
    wallMs,elapsedMs,maxDriftMs:first?maxDrift-minDrift:null,processes:stats('processes'),workingSetKiB:stats('workingSetKiB'),
    heapBytes:stats('heapBytes'),handles:stats('handles'),listeners:first?.listeners ?? null};
}

module.exports={schedule,check};
