'use strict';

const {EventEmitter}=require('node:events');
const assert=require('node:assert/strict');
const {powerLifecycle}=require('../../core/power-lifecycle.cjs');
const {EventInbox}=require('../../core/event-inbox.cjs');
const {Store}=require('../../core/store.cjs');

// Observe only the *first complete* lock and sleep cycles. Never change power
// settings, inspect other applications, create a device session or call GitHub.
function observe(monitor,report,finish,onStartup) {
  const store=new Store(':memory:');
  const inbox=new EventInbox({store},{trial:true,publicFetch:()=>assert.fail('no project configured')});
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM event_policy_v1').get().n,0);
  const cycles={};
  let stopped=0,woken=0;
  const lifecycle=powerLifecycle({monitor,inbox,stopSharing:()=>stopped++,wakeScheduler:()=>woken++});
  lifecycle.start();
  const status=()=>{
    assert.equal(!!inbox.suspended,!inbox.watch.running);
    if(inbox.suspended) {
      assert.throws(()=>lifecycle.guard(),/解锁/);
      return false;
    }
    lifecycle.guard()();
    return true;
  };
  let armed;
  function arm() {
    assert.equal(inbox.operations.size,0);
    const controller=new AbortController();
    inbox.operations.set(controller,{key:'fixture',finished:Promise.resolve()});
    armed={guard:lifecycle.guard(),controller};
  }
  const initial=status();
  if(initial) arm();
  if(onStartup) onStartup({suspended:!initial,stopped,watching:inbox.watch.running});
  let lastStop=stopped,lastWake=woken,old;
  let unlockSeen=false;
  const pending=new Map(),endings=new Set();
  const handlers=new Map();
  const events={'lock-screen':'lock','unlock-screen':'lock',suspend:'sleep',resume:'sleep'};
  function handle(name) {
    const active=status(),kind=events[name];
    if(name==='unlock-screen') unlockSeen=true;
    const interrupted=name==='lock-screen' || name==='suspend';
    if(interrupted) {
      assert.equal(active,false);
      assert.equal(stopped,lastStop+1);
      if(armed) {
        assert.equal(armed.controller.signal.aborted,true);
        old=armed.guard;
        inbox.operations.delete(armed.controller);
        armed=null;
      }
      if(old && !cycles[kind]) {
        pending.set(kind,{suspended:true,revoked:true,operationAborted:true});
        endings.delete(kind);
      }
    } else if(pending.has(kind)) endings.add(kind);
    if(name==='resume') assert.equal(woken,lastWake+1);
    if(old) assert.throws(old,/解锁/);
    if(active) {
      if(onStartup && !initial && unlockSeen) {
        onStartup({suspended:false,watching:inbox.watch.running,unlocked:true});
        onStartup=null;
      }
      for(const type of endings) {
        cycles[type]={...pending.get(type),pollingResumed:true,previousGuardRejected:true,
          ...(type==='sleep'?{schedulerNotified:true}:{})};
        pending.delete(type);
        report(type,cycles[type]);
      }
      endings.clear();
      if(!armed) arm();
    }
    lastStop=stopped;lastWake=woken;
    if(cycles.lock && cycles.sleep) finish();
  }
  for(const event of Object.keys(events)) {
    const hook=()=>{try {handle(event);} catch(error) {finish(error);}};
    handlers.set(event,hook);
    monitor.on(event,hook);
  }
  return async()=>{
    for(const [event,hook] of handlers) monitor.removeListener(event,hook);
    lifecycle.close();
    assert.equal(status(),false);
    if(armed) {
      assert.throws(armed.guard,/解锁/);
      assert.equal(armed.controller.signal.aborted,true);
    }
    await inbox.close();
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    store.close();
  };
}

function simulation() {
  const monitor=new EventEmitter();
  monitor.getSystemIdleState=()=>'active';
  return monitor;
}

module.exports={observe,simulation};
