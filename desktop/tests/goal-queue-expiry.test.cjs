'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {workspace,proposal,review,until}=require('./fixtures/long-goal.cjs');
const {setImmediate:turn}=require('node:timers/promises');

const source={kind:'automation',id:'queued-goal',name:'队列时限',trigger:'schedule',occurrence:'schedule:1'};
const liveRun=(f,ids)=>f.engine.resolve(ids).run;

function expired(run) {
  assert.equal(run.state,'interrupted');
  assert.equal(run.goal.state,'paused');
  assert.equal(run.goal.resumable,false);
  assert.match(run.error,/截止/);
  assert.equal(run.waitingForProject,undefined);
  assert.equal(run.startedAt,undefined);
  assert.equal(run.goal.directory,undefined);
  assert.equal(run.goal.remaining,run.goal.config.maxActions);
  assert.deepEqual(run.goal.actions,[]);
  assert.equal(run.verifications?.length || 0,0);
  assert.equal(run.goal.interventions?.length || 0,0);
}

test('a waiting scheduled goal expires at its own duration without waking the occupied project or reading quota',async t=>{
  const f=await workspace(t),paused=[];
  let reads=0;
  f.engine.pauseGoalRule=id=>paused.push(id);
  f.engine.readAutomationQuota=async()=>{reads++;throw Error('不应读取额度');};
  f.engine.setProjectBusy(f,true);
  t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
  try {
    await f.start({durationMinutes:1},{...source,codexReservePercent:30});
    await turn();
    assert.equal(f.run().waitingForProject,true);
    t.mock.timers.tick(59999);
    assert.equal(f.run().state,'queued');
    t.mock.timers.tick(1);
    expired(f.run());
    assert.equal(f.engine.pending.length,0);
    assert.equal(f.engine.hasActiveWork(),false);
    assert.ok(f.engine.busyProjects.has(f.project.toLowerCase()));
    assert.deepEqual(paused,[source.id]);
    assert.deepEqual(f.calls,[]);
    assert.equal(reads,0);
    assert.equal(f.report().canResume,false);
    assert.equal(f.engine.goalQueueTimer,null);
  } finally {
    t.mock.timers.reset();
    f.engine.setProjectBusy(f,false);
  }
  await f.reopen();
  expired(f.run());
  assert.deepEqual(f.calls,[]);
  assert.equal(await f.read(),f.initial);
});

test('queue deadlines preserve a running owner, expire tied jobs together and leave a later job dispatchable',async t=>{
  const f=await workspace(t);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.handler=async kind=>{
    if(kind==='write') {entered.resolve();await release.promise;return proposal();}
    return review();
  };
  const owner=await f.start();
  await entered.promise;
  const at=Date.now();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:at});
  let later;
  try {
    later=await f.start({deadline:at+300000});
    const first=await f.start({deadline:at+2000});
    const second=await f.start({deadline:at+2000});
    await turn();
    t.mock.timers.tick(2000);
    expired(liveRun(f,first));
    expired(liveRun(f,second));
    assert.equal(liveRun(f,owner).state,'running');
    assert.deepEqual([...f.engine.active.keys()],[owner.runId]);
    assert.deepEqual(f.engine.pending.map(item=>item.run.id),[later.runId]);
    assert.equal(liveRun(f,later).state,'queued');
    assert.deepEqual(f.calls,['write']);
    assert.ok(f.engine.goalQueueTimer);
    f.ids=later;
  } finally {
    t.mock.timers.reset();
    release.resolve();
  }
  const finished=await f.settle();
  assert.equal(finished.goal.state,'passed',finished.error);
  assert.equal(liveRun(f,owner).goal.state,'passed');
  assert.equal(f.engine.goalQueueTimer,null);
  assert.deepEqual(f.calls,['write','review','write','review']);
  assert.equal(await f.read(),f.initial);
});

test('pausing, cancelling and closing release the waiting timer without a second terminal transition',async t=>{
  for(const operation of ['pause','cancel','close']) await t.test(operation,async t=>{
    const f=await workspace(t);
    f.engine.setProjectBusy(f,true);
    const at=Date.now();
    t.mock.timers.enable({apis:['Date','setTimeout'],now:at});
    try {
      await f.start({deadline:at+4000});
      await turn();
      assert.ok(f.engine.goalQueueTimer);
      if(operation==='close') f.engine.beginClose();
      else await f.change(operation);
      const run=f.run(),version=run.goal.version;
      assert.equal(run.goal.state,operation==='cancel'?'cancelled':'paused');
      assert.equal(f.engine.goalQueueTimer,null);
      assert.equal(f.engine.pending.length,0);
      t.mock.timers.tick(8000);
      assert.equal(run.goal.version,version);
      assert.deepEqual(f.calls,[]);
    } finally {
      t.mock.timers.reset();
      f.engine.setProjectBusy(f,false);
    }
  });
});

test('a queued deadline wins a simultaneous release even before its timer callback runs',async t=>{
  const f=await workspace(t);
  f.engine.setProjectBusy(f,true);
  const at=Date.now();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:at});
  try {
    await f.start({deadline:at+2000});
    await turn();
    t.mock.timers.setTime(at+2001);
    f.engine.setProjectBusy(f,false);
    f.engine.pump();
    await turn();
    expired(f.run());
    assert.equal(f.engine.active.size,0);
    assert.equal(f.engine.pending.length,0);
    assert.equal(f.engine.goalQueueTimer,null);
    assert.deepEqual(f.calls,[]);
  } finally {
    t.mock.timers.reset();
    f.engine.setProjectBusy(f,false);
  }
});

test('the actual deadline timer leaves ordinary queued work untouched until its project is available',async t=>{
  const f=await workspace(t);
  f.engine.setProjectBusy(f,true);
  const ordinary=await f.engine.send({text:'@审查员 请只读说明。禁止二次委派。'});
  const deadline=Date.now()+1300;
  await f.start({deadline});
  assert.equal(f.engine.goalQueueTimer.hasRef(),false);
  await until(()=>f.run().goal.state==='paused','排队目标实际截止',8000);
  expired(f.run());
  assert.ok(f.run().finishedAt>=deadline);
  assert.equal(liveRun(f,ordinary).state,'queued');
  assert.deepEqual(f.engine.pending.map(item=>item.run.id),[ordinary.runId]);
  assert.equal(f.engine.goalQueueTimer,null);
  assert.deepEqual(f.calls,[]);
  f.engine.cancel(ordinary);
  f.engine.setProjectBusy(f,false);
  assert.equal(f.engine.hasActiveWork(),false);
});

test('a failed deadline write does not abort the next expiry or leak its timer',async t=>{
  const f=await workspace(t),at=Date.now();
  f.engine.setProjectBusy(f,true);
  t.mock.timers.enable({apis:['Date','setTimeout'],now:at});
  try {
    const failed=await f.start({deadline:at+2000});
    const next=await f.start({deadline:at+2000});
    await turn();
    const save=f.store.save.bind(f.store);
    t.mock.method(f.store,'save',(thread,...args)=>{
      if(thread.id===failed.threadId) throw new Error('模拟写入失败');
      return save(thread,...args);
    });
    t.mock.timers.tick(2000);
    assert.ok(f.engine.storageErrors.has(failed.threadId));
    expired(liveRun(f,next));
    assert.equal(f.engine.goalQueueTimer,null);
    assert.equal(f.engine.pending.length,0);
    assert.deepEqual(f.calls,[]);
  } finally {
    t.mock.timers.reset();
    f.engine.setProjectBusy(f,false);
  }
});
