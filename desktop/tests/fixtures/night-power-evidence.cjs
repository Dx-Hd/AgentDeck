'use strict';

// Independent of Electron, the live power API, and the computer's current
// local time. The window and parent both use the immutable start instant.
const assert=require('node:assert/strict');
const minute=60000,hour=60*minute,day=24*hour;
const positive=value=>Number.isSafeInteger(value) && value>0;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha=/^[a-f0-9]{64}$/;

function schedule(start,mode) {
  assert.ok(positive(start) && start<=8640000000000000-day);
  assert.ok(mode==='quick' || mode==='overnight');
  const quick=mode==='quick',midnight=Math.floor((start+8*hour)/day)*day-8*hour;
  if(!quick) assert.ok(start>=midnight+18*hour+55*minute && start<=midnight+23*hour+35*minute,
    '接电跨夜观测须在北京时间 18:55 至 23:35 启动。');
  const until=quick?Math.ceil((start+40000)/minute)*minute:midnight+day+7*hour+20*minute;
  const intervalMs=quick?until-5000-start:10*minute;
  const due=[];
  if(quick) due.push(until-5000);
  else for(let at=start+intervalMs;at<until-minute;at+=intervalMs) due.push(at);
  return {mode,start,until,deadline:until+2*minute,intervalMs,due};
}

function phases(plan) {
  return ['initial','manual-on','manual-off','tray-on','tray-off','active',...plan.due.map(()=>'sample'),'deadline'];
}

function standard(runtime) {
  assert.equal(runtime?.entry,'resident');
  assert.equal(runtime.activation,'standard');
  assert.equal(runtime.relayTrial,null);
  const {longGoals,handoff,mobile,eventSync}=runtime.features;
  assert.deepEqual([longGoals,handoff,mobile,eventSync],[true,false,false,false],
    '接电观测仅允许使用已开启长期目标的标准工作台。');
}

function handlesAt(row,previous,count,active) {
  const handles=row.handles,prior=previous?.handles || [];
  assert.ok(Array.isArray(handles) && handles.length===count,'原生保持运行请求次数错误。');
  assert.equal(new Set(handles.map(handle=>handle.id)).size,count);
  for(const [index,handle] of handles.entries()) {
    const running=index===count-1 && active;
    assert.ok(Number.isSafeInteger(handle.id) && handle.id>=0);
    assert.equal(handle.type,'prevent-app-suspension');
    assert.equal(handle.started,running);
    assert.ok(positive(handle.startedAt) && handle.startedAt<=row.at);
    const old=prior[index];
    if(!old) assert.ok(handle.startedAt>=previous.at && running);
    else if(old.started && !running) {
      assert.ok(positive(handle.stoppedAt) && handle.stoppedAt>=previous.at && handle.stoppedAt<=row.at);
      assert.deepEqual(handle,{...old,started:false,stoppedAt:handle.stoppedAt});
    } else assert.deepEqual(handle,old,'已观察的原生请求发生变化。');
    if(running) assert.equal(handle.stoppedAt,null);
  }
}

function check(plan,rows,{runtime,display,complete=false}={}) {
  assert.deepEqual(plan,schedule(plan.start,plan.mode));
  standard(runtime);
  assert.ok(Number.isSafeInteger(display));
  const expected=phases(plan),quick=plan.mode==='quick';
  assert.ok(Array.isArray(rows) && rows.length<=expected.length);
  if(complete) assert.equal(rows.length,expected.length,'缺少实际到点或中间观测。');
  const versions=new Set(),first=rows[0];
  let minDrift=0,maxDrift=0,samples=0;
  for(const [i,row] of rows.entries()) {
    const prior=rows[i-1],phase=expected[i];
    assert.equal(row.phase,phase);
    assert.deepEqual(row.runtime,runtime);
    assert.ok(positive(row.pid) && positive(row.rendererPid) && row.pid!==row.rendererPid);
    assert.equal(row.pid,first.pid);
    assert.equal(row.rendererPid,first.rendererPid);
    assert.equal(row.display,display);
    assert.equal(row.focused,false);
    assert.equal(row.visible,!['tray-off','sample','deadline'].includes(phase));
    assert.deepEqual([row.threads,row.rules,row.calls,row.integrity],[0,0,0,'ok']);
    assert.ok(positive(row.at) && row.at>=(prior?.at ?? plan.start) && row.at<=plan.deadline);
    assert.ok(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs>=(prior?.elapsedMs ?? 0));
    const drift=(row.at-first.at)-(row.elapsedMs-first.elapsedMs);
    minDrift=Math.min(minDrift,drift);
    maxDrift=Math.max(maxDrift,drift);
    assert.ok(maxDrift-minDrift<=(quick?1000:minute),'观测期间墙钟与进程时钟偏差过大。');
    const active=['manual-on','tray-on','active','sample'].includes(phase);
    const reason=active?'running':phase==='initial'?'off':phase==='deadline'?'deadline':'manual';
    assert.deepEqual([row.state.active,row.state.until,row.state.reason,row.state.onBattery],
      [active,active?plan.until:null,reason,false]);
    assert.match(row.state.version,uuid);
    if(phase==='sample') {
      assert.equal(row.state.version,prior.state.version);
      const due=plan.due[samples++];
      assert.ok(row.at>=due && row.at<=due+(quick?3000:minute) && row.elapsedMs>prior.elapsedMs,
        '错过观测时间，不能补发样本。');
    } else {
      assert.ok(!versions.has(row.state.version),'状态版本不能重复使用。');
      versions.add(row.state.version);
    }
    if(phase==='active') assert.match(row.image,sha);
    if(i<=5) assert.ok(row.at<plan.due[0],'首个观测时间前未完成实窗操作。');
    handlesAt(row,prior,Math.min(3,Math.ceil(i/2)),active);
    if(phase==='deadline') {
      const stopped=row.handles[2].stoppedAt;
      assert.ok(stopped>=plan.until && stopped<=plan.until+minute && row.elapsedMs>prior.elapsedMs,
        '原生请求未在设定时间正常解除。');
      if(!quick) assert.ok(stopped-rows[5].at>=6*hour && row.elapsedMs-rows[5].elapsedMs>=6*hour);
    } else assert.ok(row.at<plan.until);
  }
  const current=rows.at(-1),hold=current?.handles[2];
  return {observed:rows.length,planned:expected.length,samples,last:current?.phase ?? 'open',
    pid:first?.pid ?? null,rendererPid:first?.rendererPid ?? null,image:rows[5]?.image ?? null,
    startedAt:hold?.startedAt ?? null,stoppedAt:hold?.stoppedAt ?? null,maxDriftMs:maxDrift-minDrift,
    elapsedMs:rows[5]?current.elapsedMs-rows[5].elapsedMs:null};
}

function checkExit(exit,previous,rows,latest) {
  assert.equal(rows.at(-1)?.phase,'deadline');
  assert.deepEqual(exit,{phase:'power',previous,pid:rows[0].pid,at:exit.at,databaseClosed:true});
  assert.ok(positive(exit.at) && exit.at>=rows.at(-1).at && exit.at<=latest);
}

function checkClosed(body,plan,summary,previous,shutdown,now) {
  assert.equal(summary.last,'deadline');
  assert.match(previous,sha);
  assert.match(shutdown,sha);
  assert.deepEqual(body,{previous,shutdown,pid:summary.pid,at:body.at,elapsedMs:body.elapsedMs,
    exitCode:0,integrity:'ok',foreignKeys:0,threads:0,streams:0,rules:0,calls:0,projectUnchanged:true,image:summary.image});
  assert.ok(positive(body.at) && body.at>=plan.until && body.at<=plan.deadline && body.at<=now);
  assert.ok(positive(body.elapsedMs) && body.elapsedMs>=summary.elapsedMs &&
    Math.abs(body.at-plan.start-body.elapsedMs)<(plan.mode==='quick'?1000:minute));
}

module.exports={schedule,phases,standard,check,checkExit,checkClosed};
