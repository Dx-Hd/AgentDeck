'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {powerLifecycle}=require('../core/power-lifecycle.cjs');

function fixture(locked=false) {
  const monitor=new EventEmitter(),calls=[];
  monitor.getSystemIdleState=()=>locked?'locked':'active';
  const inbox={suspend:()=>calls.push('pause'),wake:()=>calls.push('wake'),start:()=>calls.push('start')};
  const lifecycle=powerLifecycle({monitor,inbox,stopSharing:()=>calls.push('revoke'),wakeScheduler:()=>calls.push('tick')});
  lifecycle.start();
  return {monitor,calls,lifecycle};
}
for(const [first,second] of [['resume','unlock-screen'],['unlock-screen','resume']]) {
  test('disconnect on sleep and lock, '+first+' alone cannot reopen a device session',()=>{
    const {monitor,calls,lifecycle}=fixture();
    const old=lifecycle.guard();
    for(const event of ['lock-screen','suspend',first]) {
      monitor.emit(event);
      assert.throws(()=>lifecycle.guard(),/解锁/);
      assert.throws(old,/解锁/);
      assert.ok(!calls.includes('wake'));
    }
    monitor.emit(second);
    assert.equal(calls.filter(item=>item==='wake').length,1);
    assert.equal(calls.filter(item=>item==='tick').length,1);
    assert.equal(calls.filter(item=>item==='revoke').length,2);
    assert.throws(old,/解锁/);
    const after=lifecycle.guard();
    after();
    lifecycle.close();
    lifecycle.close();
    assert.throws(after,/解锁/);
    assert.deepEqual(monitor.eventNames(),[]);
    const snapshot=calls.slice();
    monitor.emit('resume');monitor.emit('unlock-screen');
    assert.deepEqual(calls,snapshot);
  });
}
test('a locked launch and resume cannot enable collaboration; an intervening lock invalidates a deferred file dialog',()=>{
  const {monitor,calls,lifecycle}=fixture(true);
  assert.deepEqual(calls,['pause','revoke']);
  assert.throws(()=>lifecycle.guard(),/授权/);
  monitor.emit('unlock-screen');
  const dialog=lifecycle.guard();
  monitor.emit('resume');
  assert.throws(dialog,/授权/);
  assert.throws(()=>lifecycle.guard(),/授权/);
  lifecycle.close();
});

test('锁定状态启动，只有解锁且休眠结束后才记录首次可用，不自行解除原设备限制',async()=>{
  const {observe,simulation}=require('./fixtures/windows-power-observer.cjs');
  const {parse}=require('./observe-windows-power.cjs');
  assert.deepEqual(parse(['--locked-start','90']),{mode:'locked-start',minutes:90});
  for(const args of [['--locked-start','0'],['--locked-start','1441'],['--state','force']])
    assert.throws(()=>parse(args));
  for(const order of [['resume','unlock-screen'],['unlock-screen','resume']]) {
    const events=[],monitor=simulation();
    let locked=true;
    monitor.getSystemIdleState=()=>locked?'locked':'active';
    const close=observe(monitor,()=>{},problem=>{if(problem) throw problem;},item=>events.push(item));
    try {
      assert.deepEqual(events,[{suspended:true,stopped:1,watching:false}]);
      monitor.emit('suspend');
      for(const [index,name] of order.entries()) {
        if(name==='unlock-screen') locked=false;
        monitor.emit(name);
        assert.equal(events.length,index+1);
      }
      assert.deepEqual(events[1],{suspended:false,watching:true,unlocked:true});
      monitor.emit('unlock-screen');
      assert.equal(events.length,2);
    } finally {await close();}
    assert.deepEqual(monitor.eventNames(),[]);
  }
});

test('现场观察只报告发生过且恢复完毕的成对事件，重复与半途结束不会补记录',async()=>{
  const {observe,simulation}=require('./fixtures/windows-power-observer.cjs');
  const {parse}=require('./observe-windows-power.cjs');
  for(const invalid of [['--observe','0'],['--observe','1441'],['--observe','1.5'],['--observe'],['--self-test','--observe']])
    assert.throws(()=>parse(invalid));
  const monitor=simulation(),records=[];
  const close=observe(monitor,(kind,result)=>records.push({kind,result}),error=>assert.fail(error || '不应完成两个完整周期'));
  monitor.emit('unlock-screen');monitor.emit('resume');
  assert.equal(records.length,0);
  monitor.emit('lock-screen');monitor.emit('lock-screen');
  assert.equal(records.length,0);
  monitor.emit('unlock-screen');
  assert.deepEqual(records,[{kind:'lock',result:{suspended:true,revoked:true,operationAborted:true,
    pollingResumed:true,previousGuardRejected:true}}]);
  monitor.emit('lock-screen');monitor.emit('unlock-screen');
  monitor.emit('suspend');
  await close();
  monitor.emit('resume');
  assert.equal(records.length,1);
  assert.deepEqual(monitor.eventNames(),[]);
});
