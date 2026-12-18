'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {NightPower}=require('../core/night-power.cjs');

const start=Date.UTC(2026,10,2,14),day=86400000;

function fixture(t,{battery=false}={}) {
  // Mock timers advance monotonically. Move the independent wall clock
  // without moving the timer queue or changing the operating system clock.
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start});
  const monitor=new EventEmitter(),changes=[],starts=[],stops=[],held=new Set();
  const other=()=>{};
  monitor.on('suspend',other);
  const state={battery,offset:0,release:'ok',activate:true};
  monitor.isOnBatteryPower=()=>{
    if(state.battery==='unavailable') throw Error('power status unavailable');
    return state.battery;
  };
  const blocker={
    start(type) {
      const id=starts.length;
      starts.push(type);
      if(state.activate) held.add(id);
      return id;
    },
    stop(id) {
      stops.push(id);
      if(state.release==='throw') throw Error('system refused');
      if(state.release==='ok') held.delete(id);
    },
    isStarted:id=>held.has(id),
  };
  const now=()=>Date.now()+state.offset;
  const power=new NightPower({monitor,blocker,onChange:value=>changes.push({...value}),
    now,tick:()=>Date.now()-start});
  const current=()=>power.snapshot();
  const change=(action,until)=>{
    const {version}=current();
    const next=power.change({action,version,...(until===undefined?{}:{until})});
    assert.notEqual(next.version,version);
    assert.deepEqual(current(),next);
    assert.deepEqual(changes.at(-1),next);
    return next;
  };
  t.after(()=>{
    state.release='ok';
    power.close();
    assert.deepEqual(monitor.eventNames(),['suspend']);
    assert.deepEqual(monitor.listeners('suspend'),[other]);
    assert.equal(held.size,0);
  });
  return {power,state,monitor,blocker,current,now,changes,held,starts,stops,
    begin:(duration=600000)=>change('start',now()+duration),stop:()=>change('stop'),
    advance:ms=>t.mock.timers.tick(ms)};
}

test('保持运行默认关闭，按当前版本明确开启一次，句柄 0 可正确解除',t=>{
  const f=fixture(t),initial=f.current();
  assert.ok(typeof initial.version==='string' && initial.version);
  assert.deepEqual(initial,{active:false,version:initial.version,until:null,reason:'off',onBattery:false});
  assert.deepEqual([f.starts,f.stops,f.changes],[[],[],[]]);
  const started=f.begin(day);
  assert.equal(started.active,true);
  assert.equal(started.until,start+day);
  assert.ok(f.held.has(0));
  assert.deepEqual(f.starts,['prevent-app-suspension']);
  assert.throws(()=>f.power.change({action:'stop',version:initial.version}));
  assert.throws(()=>f.power.change({action:'stop',version:started.version,until:started.until}));
  assert.throws(()=>f.power.change({action:'start',version:initial.version,until:start+day}));
  assert.throws(()=>f.begin(day));
  assert.throws(()=>f.begin(1));
  assert.deepEqual(f.current(),started);
  const stopped=f.stop();
  assert.deepEqual([stopped.active,stopped.until,stopped.reason],[false,null,'manual']);
  assert.deepEqual(f.stops,[0]);
  assert.throws(()=>f.stop());
  assert.throws(()=>f.power.change({action:'start',version:started.version,until:start+day}));
  assert.equal(f.changes.length,2);
});

test('非未来时间、超过 24 小时、非安全整数或附带其他权限不能申请系统保持运行',t=>{
  const f=fixture(t),initial=f.current();
  const request={action:'start',version:initial.version,until:start+5000};
  for(const until of [start-1,start,start+day+1,start+0.5,Infinity,NaN,Number.MAX_SAFE_INTEGER+1,String(start+1),null,undefined])
    assert.throws(()=>f.power.change({...request,until}));
  for(const input of [undefined,{}, {...request,version:''},{...request,action:'renew'},
    {...request,type:'prevent-display-sleep'},{...request,autoResume:true}])
    assert.throws(()=>f.power.change(input));
  assert.deepEqual(f.current(),initial);
  assert.deepEqual([f.changes,f.starts,f.stops],[[],[],[]]);
});

test('正在运行时不延长，手动停止后旧期限及旧版本不能影响下一次',t=>{
  const f=fixture(t),first=f.begin(2000);
  f.advance(1000);
  assert.throws(()=>f.begin(5000));
  assert.equal(f.current().until,first.until);
  f.stop();
  const second=f.begin(5000);
  assert.throws(()=>f.power.change({action:'stop',version:first.version}));
  f.advance(1000);
  assert.deepEqual(f.current(),second);
  assert.deepEqual([...f.held],[1]);
  f.advance(4000);
  assert.deepEqual(f.stops,[0,1]);
  assert.equal(f.changes.at(-1).reason,'deadline');
});

for(const shift of [0,-day]) test('到达实际运行时限自动关闭 · '+(shift?'系统时间回拨':'正常计时'),t=>{
  const f=fixture(t),active=f.begin(1250);
  f.state.offset=shift;
  f.advance(1249);
  assert.deepEqual(f.current(),active);
  f.advance(1);
  const ended=f.current();
  assert.notEqual(ended.version,active.version);
  assert.deepEqual([ended.active,ended.until,ended.reason],[false,null,'deadline']);
  assert.deepEqual(f.changes.at(-1),ended);
  assert.deepEqual(f.stops,[0]);
  f.state.offset=0;
  f.advance(60000);
  assert.deepEqual(f.current(),ended);
});

test('系统时间前跳越过截止时间，未耗尽原运行时长也会停止，回拨不得恢复',t=>{
  const f=fixture(t),active=f.begin(day);
  f.state.offset=day;
  f.advance(60000);
  assert.equal(f.current().reason,'deadline');
  assert.equal(f.held.size,0);
  f.state.offset=0;
  assert.ok(f.now()<active.until);
  f.monitor.emit('resume');
  assert.equal(f.current().active,false);
  assert.equal(f.starts.length,1);
});

for(const battery of [true,'unavailable']) test('仅接通电源可启用 · '+(battery===true?'使用电池':'电源状态未知'),t=>{
  const f=fixture(t,{battery});
  assert.equal(f.current().onBattery,true);
  assert.throws(()=>f.begin());
  assert.deepEqual(f.starts,[]);
  f.state.battery=false;
  f.monitor.emit('on-ac');
  assert.equal(f.current().onBattery,false);
  assert.equal(f.current().active,false);
  const active=f.begin();
  f.state.battery=true;
  f.monitor.emit('on-battery');
  const stopped=f.current();
  assert.deepEqual([stopped.active,stopped.onBattery,stopped.reason,stopped.until],[false,true,'battery',null]);
  assert.deepEqual(f.changes.at(-1),stopped);
  assert.deepEqual(f.stops,[0]);
  f.state.battery=false;
  f.monitor.emit('on-ac');
  f.monitor.emit('resume');
  assert.equal(f.current().active,false);
  assert.throws(()=>f.power.change({action:'start',version:active.version,until:active.until}));
  assert.equal(f.starts.length,1);
  assert.equal(f.begin().active,true);
});

test('电池通知延迟，启动前和运行中都按实际电源情况重新核对',t=>{
  const f=fixture(t);
  f.state.battery=true;
  assert.throws(()=>f.begin());
  assert.deepEqual(f.starts,[]);
  f.state.battery=false;
  f.monitor.emit('on-ac');
  f.begin();
  f.state.battery=true;
  f.advance(60000);
  assert.equal(f.current().reason,'battery');
  assert.deepEqual(f.stops,[0]);
});

test('锁屏和解锁不更改授权，用户主动休眠后恢复和解锁均不重启',t=>{
  const f=fixture(t),active=f.begin();
  f.monitor.emit('lock-screen');
  f.advance(60000);
  f.monitor.emit('unlock-screen');
  assert.deepEqual(f.current(),active);
  assert.deepEqual(f.stops,[]);
  f.monitor.emit('lock-screen');
  f.monitor.emit('suspend');
  const stopped=f.current();
  assert.deepEqual([stopped.active,stopped.reason,stopped.until],[false,'suspend',null]);
  assert.deepEqual(f.changes.at(-1),stopped);
  for(const event of ['suspend','resume','unlock-screen','on-ac','resume']) f.monitor.emit(event);
  f.advance(600000);
  assert.deepEqual(f.current(),stopped);
  assert.deepEqual(f.stops,[0]);
  assert.deepEqual(f.starts,['prevent-app-suspension']);
});

test('未取得真实系统句柄不能报告成功，运行中失去句柄仅报告失效',t=>{
  const f=fixture(t);
  f.state.activate=false;
  assert.throws(()=>f.begin());
  assert.ok(!f.current().active && !f.held.size);
  f.state.activate=true;
  f.begin();
  f.held.clear();
  f.advance(60000);
  assert.deepEqual([f.current().active,f.current().reason,f.current().until],[false,'lost',null]);
  assert.deepEqual(f.changes.at(-1),f.current());
  f.advance(60000);
  assert.equal(f.starts.length,2);
});

test('原生启动失败不报告成功，复核抛错时收回刚申请的句柄',t=>{
  const f=fixture(t);
  const {start,isStarted}=f.blocker;
  f.blocker.start=()=>{throw Error('native start failed');};
  assert.throws(()=>f.begin());
  assert.equal(f.current().active,false);
  assert.deepEqual(f.stops,[]);
  f.blocker.start=start;
  let unavailable=true;
  f.blocker.isStarted=id=>{
    if(unavailable) {unavailable=false;throw Error('cannot check native state');}
    return isStarted(id);
  };
  assert.throws(()=>f.begin());
  assert.equal(f.current().active,false);
  assert.ok(f.changes.every(item=>!item.active));
  assert.deepEqual(f.stops,[0]);
  assert.equal(f.held.size,0);
  assert.equal(f.begin().active,true);
});

test('到期解除遇到短暂故障，重试成功后仍按原截止原因关闭',t=>{
  const f=fixture(t),active=f.begin(2000);
  f.state.release='silent';
  f.advance(2000);
  assert.deepEqual([f.current().active,f.current().reason,f.current().until],[true,'release',active.until]);
  assert.deepEqual(f.changes.at(-1),f.current());
  f.state.release='ok';
  f.advance(10000);
  assert.deepEqual([f.current().active,f.current().reason,f.current().until],[false,'deadline',null]);
  assert.deepEqual(f.changes.at(-1),f.current());
  assert.equal(f.held.size,0);
  assert.equal(f.starts.length,1);
});

for(const refusal of ['throw','silent']) test('解除失败时仍报告正在运行，停止重试后可手动解除 · '+refusal,t=>{
  const f=fixture(t),active=f.begin();
  f.state.release=refusal;
  const failed=f.stop();
  assert.deepEqual([failed.active,failed.reason,failed.until],[true,'release',active.until]);
  assert.ok(f.held.has(0));
  assert.throws(()=>f.begin());
  for(let i=0;i<20;i++) f.advance(1000);
  const attempts=f.stops.length;
  assert.ok(attempts>1);
  for(let i=0;i<20;i++) f.advance(1000);
  assert.equal(f.stops.length,attempts,'不得无限重试');
  assert.ok(f.current().active && f.held.has(0));
  f.state.release='ok';
  assert.equal(f.stop().active,false);
  assert.equal(f.held.size,0);
  assert.ok(f.stops.every(id=>id===0));
  assert.equal(f.starts.length,1);
});

test('关闭只释放本次运行，取消后续回调并保留其他监听者',t=>{
  const f=fixture(t);
  f.begin();
  const calls=f.changes.length;
  f.power.close();
  f.power.close();
  assert.equal(f.held.size,0);
  assert.deepEqual(f.stops,[0]);
  assert.equal(f.current().active,false);
  assert.throws(()=>f.begin());
  for(const event of ['suspend','resume','on-battery','on-ac']) f.monitor.emit(event);
  f.advance(day);
  assert.equal(f.changes.length,calls);
  assert.deepEqual(f.stops,[0]);
});

test('休眠时解除暂时失败，退出仍须收回句柄并取消待重试的回调',t=>{
  const f=fixture(t);
  f.begin();
  f.state.release='throw';
  f.monitor.emit('suspend');
  assert.equal(f.current().reason,'release');
  assert.deepEqual([...f.held],[0]);
  f.state.release='ok';
  f.power.close();
  assert.equal(f.held.size,0);
  const changes=f.changes.length,attempts=f.stops.length;
  f.monitor.emit('resume');
  f.advance(20000);
  assert.equal(f.changes.length,changes);
  assert.equal(f.stops.length,attempts);
  assert.equal(f.starts.length,1);
});

test('窗口聚焦重新核实供电，恢复接电只允许重新申请，不能自动开启',t=>{
  const f=fixture(t,{battery:'unavailable'}),unknown=f.current();
  assert.equal(unknown.onBattery,true);
  f.state.battery=false;
  f.power.refresh();
  const ready=f.current();
  assert.deepEqual([ready.onBattery,ready.active,ready.until],[false,false,null]);
  assert.notEqual(ready.version,unknown.version);
  assert.deepEqual(f.changes.at(-1),ready);
  assert.throws(()=>f.power.change({action:'start',version:unknown.version,until:start+60000}));
  assert.deepEqual(f.starts,[]);
  f.begin();
  f.state.battery=true;
  f.power.refresh();
  assert.deepEqual([f.current().active,f.current().onBattery,f.current().reason],[false,true,'battery']);
  assert.deepEqual(f.stops,[0]);
  f.state.battery=false;
  f.power.refresh();
  assert.deepEqual(f.changes.at(-1),f.current());
  assert.deepEqual([f.current().active,f.current().onBattery,f.starts.length],[false,false,1]);
});

for(const event of ['suspend','resume','lock-screen','unlock-screen']) test('空闲时的旧申请不能越过 '+event,t=>{
  const f=fixture(t);
  const queued={action:'start',version:f.current().version,until:start+60000};
  f.monitor.emit(event);
  assert.notEqual(f.current().version,queued.version);
  assert.deepEqual(f.changes.at(-1),f.current());
  if(event==='suspend') f.monitor.emit('resume');
  if(event==='lock-screen') f.monitor.emit('unlock-screen');
  f.advance(1000);
  assert.throws(()=>f.power.change(queued));
  assert.deepEqual([f.current().active,f.current().until,f.starts],[false,null,[]]);
  assert.equal(f.begin().active,true);
});

test('手动结束后排队的再次申请不能跨越休眠和恢复',t=>{
  const f=fixture(t);
  f.begin();
  const previous=f.stop();
  const queued={action:'start',version:previous.version,until:start+60000};
  f.monitor.emit('suspend');
  f.advance(5000);
  f.monitor.emit('resume');
  assert.throws(()=>f.power.change(queued));
  assert.deepEqual(f.changes.at(-1),f.current());
  assert.equal(f.current().active,false);
  assert.equal(f.starts.length,1);
  assert.deepEqual(f.stops,[0]);
});

test('只收到恢复通知也解除已开启的保持运行，之后不重启旧申请',t=>{
  const f=fixture(t);
  f.begin();
  f.monitor.emit('resume');
  assert.deepEqual([f.current().active,f.current().until,f.held.size],[false,null,0]);
  assert.deepEqual(f.changes.at(-1),f.current());
  f.monitor.emit('unlock-screen');
  f.advance(day);
  assert.deepEqual(f.stops,[0]);
  assert.equal(f.starts.length,1);
});

function failedManualStop(f) {
  const active=f.begin(60000);
  f.state.release='silent';
  f.stop();
  for(let i=0;i<5;i++) f.advance(1000);
  assert.deepEqual([f.current().active,f.current().reason,f.current().until],[true,'release',active.until]);
  assert.ok(f.stops.length>1 && f.stops.length<=4,'首次手动停止后最多再短期重试三次');
  return f.stops.length;
}

for(const shift of [0,-day]) test('提前停止的短期重试用尽仍按原时限解除 · '+(shift?'时钟回拨':'正常计时'),t=>{
  const f=fixture(t),attempts=failedManualStop(f);
  f.state.release='ok';
  f.state.offset=shift;
  f.advance(54999);
  assert.equal(f.stops.length,attempts);
  assert.deepEqual([...f.held],[0]);
  f.advance(1);
  assert.deepEqual([f.current().active,f.current().until,f.held.size],[false,null,0]);
  assert.deepEqual(f.changes.at(-1),f.current());
  assert.equal(f.stops.length,attempts+1);
  assert.ok(f.stops.every(id=>id===0));
  f.advance(day);
  assert.equal(f.stops.length,attempts+1);
  assert.equal(f.starts.length,1);
});

test('提前停止已用尽重试，原句柄自行消失时只读复核，不重复解除',t=>{
  const f=fixture(t),attempts=failedManualStop(f);
  f.held.clear();
  f.advance(40000);
  assert.deepEqual([f.current().active,f.current().until],[false,null]);
  assert.deepEqual(f.changes.at(-1),f.current());
  f.advance(day);
  assert.equal(f.stops.length,attempts);
  assert.equal(f.starts.length,1);
});

test('到达原期限再试仍失败时不得循环解除，保留手动结束入口',t=>{
  const f=fixture(t),attempts=failedManualStop(f);
  f.advance(55000);
  assert.equal(f.stops.length,attempts+1);
  for(let i=0;i<10;i++) f.advance(30000);
  assert.equal(f.stops.length,attempts+1);
  assert.deepEqual([f.current().active,f.current().reason,f.held.size],[true,'release',1]);
  f.state.release='ok';
  assert.equal(f.stop().active,false);
  assert.equal(f.held.size,0);
  assert.equal(f.starts.length,1);
});
