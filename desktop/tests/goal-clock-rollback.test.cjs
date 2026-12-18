'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const {setImmediate:turn}=require('node:timers/promises');
const {workspace,acceptance,file,manual,proposal,review}=require('./fixtures/long-goal.cjs');
const {endsAt}=require('../core/goal-plan.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');

// Only the test process wall clock changes. No snapshot editing or real
// deadline wait. The original project and the provider are both fixtures.
const proofGoal={durationMinutes:1,acceptance:acceptance(file,manual)};
const confirm=f=>f.change('confirm',{manual:{itemId:manual.id,state:'passed',note:'本机已核对标题'}});
const stored=f=>f.store.readArchivedThread(f.ids.threadId).runs[0];

async function idle(f) {
  const stop=performance.now()+10000;
  while(f.engine.active.size || f.engine.pending.length) {
    assert.ok(performance.now()<stop,'隔离目标未按时收尾');
    await turn();
  }
}

async function untouched(f,prior,calls) {
  assert.deepEqual(stored(f),prior);
  assert.deepEqual(f.calls,calls);
  assert.equal(await f.read(),f.initial);
  assert.equal(f.engine.active.size,0);
  assert.equal(f.engine.pending.length,0);
}

for(const reopen of [false,true]) for(const ready of [false,true])
  test('an observed expiry survives wall-clock rollback · '+(ready?'resume':'manual proof')+' · '+(reopen?'reopen':'same engine'),async t=>{
    const f=await workspace(t);
    await f.start(proofGoal);
    await f.settle();
    if(ready) await confirm(f);
    const first=f.report(),prior=stored(f);
    assert.equal(first.canConfirm,!ready);
    assert.equal(first.canResumeNow,ready);
    assert.equal(first.endsAt,prior.createdAt+60000);
    const back=prior.createdAt+20000;
    assert.ok(prior.goal.lastObserved<back);
    t.mock.timers.enable({apis:['Date'],now:first.endsAt});
    const expired=f.report();
    assert.ok(!expired.canConfirm && !expired.canResume && !expired.canResumeNow);
    assert.deepEqual(stored(f),prior);
    t.mock.timers.setTime(back);
    if(reopen) await f.reopen();
    const current=f.report();
    const accepted=await (ready?f.change('resume'):confirm(f)).then(()=>true,()=>false);
    await idle(f);
    await untouched(f,prior,['write']);
    assert.equal(accepted,false);
    assert.ok(!current.canConfirm && !current.canResume && !current.canResumeNow && !current.canAdopt);
    await f.change('cancel');
    assert.equal(f.report().state,'cancelled');
    assert.deepEqual(f.calls,['write']);
  });

for(const [manualProof,offset] of [[false,10000],[true,10000],[false,400]])
  test('restart '+offset+' ms before creation cannot append '+(manualProof?'manual evidence':'a resume action'),async t=>{
    const f=await workspace(t);
    if(manualProof) {
      await f.start(proofGoal);
      await f.settle();
    } else {
      f.engine.setProjectBusy(f,true);
      try {
        await f.start({durationMinutes:1});
        await turn();
        await f.change('pause');
      } finally {f.engine.setProjectBusy(f,false);}
    }
    const prior=stored(f);
    assert.ok(manualProof?f.report().canConfirm:f.report().canResumeNow);
    t.mock.timers.enable({apis:['Date'],now:prior.createdAt-offset});
    await f.reopen();
    const current=f.report();
    const accepted=await (manualProof?confirm(f):f.change('resume')).then(()=>true,()=>false);
    await idle(f);
    await untouched(f,prior,manualProof?['write']:[]);
    assert.equal(accepted,false);
    assert.ok(!current.canConfirm && !current.canResume && !current.canResumeNow);
  });

for(const both of [false,true])
  test('expiry is shared across SQLite connections and scoped to one run · '+(both?'both observed':'one observed'),async t=>{
    const f=await workspace(t);
    const first=await f.start(proofGoal);
    await f.settle();
    const second=await f.start({...proofGoal,durationMinutes:2});
    await f.settle();
    const db=new Store(f.db);
    const peer=new Engine(db,f.engine.adapters,()=>{},new ProposalWorkspaces(f.root,db.relayLock));
    peer.goalTrial=true;
    const report=(engine,ids)=>engine.goalOverview({project:f.project}).find(item=>item.runId===ids.runId);
    const read=ids=>db.readArchivedThread(ids.threadId).runs.find(run=>run.id===ids.runId);
    const submit=ids=>peer.changeGoal({...ids,version:read(ids).goal.version,action:'confirm',
      manual:{itemId:manual.id,state:'passed',note:'第二窗口核对'}});
    try {
      await peer.setProject(f.project);
      const prior=read(first),other=read(second),deadline=endsAt(prior);
      assert.ok(other.createdAt<deadline && endsAt(other)>deadline+1000);
      // The peer has already loaded the old, resumable record.
      assert.ok(report(peer,first).canConfirm);
      t.mock.timers.enable({apis:['Date'],now:deadline});
      assert.equal(report(f.engine,first).canConfirm,false);
      assert.equal(report(f.engine,second).canConfirm,true);
      if(both) assert.equal(report(peer,first).canConfirm,false);
      t.mock.timers.setTime(prior.createdAt+20000);
      const returned=report(peer,first);
      const accepted=await submit(first).then(()=>true,()=>false);
      assert.equal(accepted,false);
      assert.ok(!returned.canConfirm && !returned.canResumeNow);
      assert.deepEqual(read(first),prior);
      assert.deepEqual(read(second),other);
      await peer.changeGoal({...first,version:prior.goal.version,action:'cancel'});
      assert.equal(report(peer,first).state,'cancelled');
      assert.deepEqual(read(first).deliveryChecks,prior.deliveryChecks);
      // Back on a forward clock, the independent later deadline is intact.
      t.mock.timers.setTime(deadline+1000);
      assert.equal(report(peer,second).canConfirm,true);
      await submit(second);
      t.mock.timers.tick(10);
      assert.equal(report(peer,second).canResumeNow,true);
      assert.deepEqual(read(second).goal.actions,other.goal.actions);
      assert.deepEqual(f.calls,['write','write']);
      assert.equal(await f.read(),f.initial);
    } finally {
      await peer.stop();
      db.close();
    }
  });

for(const timer of [false,true])
  test('a queued goal observed past its limit cannot run after rollback · '+(timer?'timer processed':'before timer callback'),async t=>{
    const f=await workspace(t);
    f.engine.setProjectBusy(f,true);
    t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
    try {
      await f.start({durationMinutes:1});
      await turn();
      const prior=stored(f);
      assert.equal(prior.state,'queued');
      if(timer) t.mock.timers.tick(60000);
      else t.mock.timers.setTime(endsAt(prior)+1);
      const observation=f.report();
      assert.ok(Date.now()>=observation.endsAt);
      t.mock.timers.setTime(prior.createdAt+20000);
      f.engine.setProjectBusy(f,false);
      f.engine.pump();
      await idle(f);
      const current=stored(f);
      assert.deepEqual(f.calls,[]);
      assert.equal(current.startedAt,undefined);
      assert.equal(current.goal.directory,undefined);
      assert.equal(current.goal.remaining,prior.goal.remaining);
      assert.deepEqual(current.goal.actions,prior.goal.actions);
      assert.deepEqual(current.deliveryChecks,prior.deliveryChecks);
      assert.equal(f.report().canResumeNow,false);
      await assert.rejects(f.change('resume'));
      assert.equal(await f.read(),f.initial);
    } finally {
      t.mock.timers.reset();
      f.engine.setProjectBusy(f,false);
    }
  });

test('a late response cannot edit the draft or launch a review after an observed timeout and rollback',async t=>{
  const f=await workspace(t),entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.handler=async kind=>{
    if(kind==='write') {entered.resolve();await release.promise;return proposal();}
    return review();
  };
  await f.start({durationMinutes:1});
  await entered.promise;
  const prior=stored(f);
  try {
    t.mock.timers.enable({apis:['Date'],now:endsAt(prior)+1});
    const observation=f.report();
    assert.ok(Date.now()>=observation.endsAt);
    t.mock.timers.setTime(prior.createdAt+20000);
  } finally {release.resolve();}
  await idle(f);
  const current=stored(f);
  assert.deepEqual(f.calls,['write']);
  assert.equal(current.goal.remaining,prior.goal.remaining);
  assert.deepEqual(current.goal.actions.map(row=>row.id),prior.goal.actions.map(row=>row.id));
  assert.equal(current.goal.actions[0].appliedAt,undefined);
  assert.deepEqual(current.deliveryChecks,prior.deliveryChecks);
  assert.equal(f.report().canAdopt,false);
  assert.equal(await fs.readFile(path.join(prior.goal.directory,file.path),'utf8'),f.initial);
  assert.equal(await f.read(),f.initial);
});

test('a rolled-back observation is retried on close without rewriting goal history',async t=>{
  const f=await workspace(t);
  await f.start(proofGoal);
  await f.settle();
  const prior=stored(f),db=f.store.db;
  t.mock.timers.enable({apis:['Date'],now:endsAt(prior)});
  db.exec('SAVEPOINT interrupted_read');
  try {
    assert.equal(f.report().canConfirm,false);
  } finally {
    db.exec('ROLLBACK TO interrupted_read; RELEASE interrupted_read');
  }
  t.mock.timers.setTime(prior.createdAt+20000);
  await f.reopen();
  assert.equal(f.report().canConfirm,false);
  await assert.rejects(confirm(f),/截止/);
  await untouched(f,prior,['write']);
});

test('a legacy profile without an expiry table retains proof and reopens an expired goal read-only',async t=>{
  const f=await workspace(t);
  await f.start(proofGoal);
  await f.settle();
  const prior=stored(f);
  await f.close();
  const {DatabaseSync}=require('node:sqlite');
  const legacy=new DatabaseSync(f.db);
  try {
    assert.equal(legacy.prepare('SELECT COUNT(*) AS n FROM goal_expired_v1').get().n,0);
    legacy.exec('DROP TABLE goal_expired_v1');
  } finally {legacy.close();}
  t.mock.timers.enable({apis:['Date'],now:endsAt(prior)});
  await f.reopen();
  assert.equal(f.report().canConfirm,false);
  t.mock.timers.setTime(prior.createdAt+30000);
  await f.reopen();
  await assert.rejects(confirm(f),/截止/);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM goal_expired_v1').get().n,1);
  await untouched(f,prior,['write']);
});

test('an unreadable last observation blocks re-authorization but not inspection or cancellation',async t=>{
  const f=await workspace(t);
  await f.start(proofGoal);
  await f.settle();
  const previous=f.store.readArchivedThread(f.ids.threadId);
  const prior=previous.runs.find(row=>row.id===f.ids.runId);
  prior.goal.lastObserved='invalid';
  await f.reopen(previous);
  const report=f.report();
  assert.ok(!report.canResume && !report.canConfirm);
  await assert.rejects(confirm(f));
  await untouched(f,prior,['write']);
  await f.change('cancel');
  assert.equal(f.report().state,'cancelled');
});

test('ordinary forward time across a restart still permits proof and one review within the original limit',async t=>{
  const f=await workspace(t);
  await f.start(proofGoal);
  await f.settle();
  const prior=stored(f);
  t.mock.timers.enable({apis:['Date'],now:prior.createdAt+20000});
  await f.reopen();
  assert.equal(f.report().canConfirm,true);
  await confirm(f);
  t.mock.timers.tick(10);
  assert.equal(f.report().canResumeNow,true);
  await f.change('resume');
  await idle(f);
  t.mock.timers.tick(10);
  const final=f.report();
  assert.deepEqual(f.calls,['write','review']);
  assert.equal(final.endsAt,endsAt(prior));
  assert.equal(final.state,'passed',final.reason);
  assert.equal(final.canAdopt,true);
  assert.deepEqual(stored(f).deliveryChecks[0],prior.deliveryChecks[0]);
  assert.equal(await f.read(),f.initial);
});
