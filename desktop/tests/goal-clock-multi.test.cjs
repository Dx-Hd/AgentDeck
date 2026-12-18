'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const {setTimeout:delay,setImmediate:turn}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {endsAt,timeState}=require('../core/goal-clock.cjs');
const {workspace,acceptance,file,manual}=require('./fixtures/long-goal.cjs');

const proof={durationMinutes:1,acceptance:acceptance(file,manual)};
const check={itemId:manual.id,state:'passed',note:'已在临时项目核对标题'};
const read=(owner,ids)=>owner.store.readArchivedThread(ids.threadId).runs.find(row=>row.id===ids.runId);
const submit=(owner,ids,prior,action)=>owner.engine.changeGoal({...ids,version:prior.goal.version,action,
  ...(action==='confirm'?{manual:check}:{})});
const configure=db=>{
  db.exec('PRAGMA busy_timeout=60');
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
};

async function stations(t,action='confirm',{second=false,peer=true}={}) {
  const a=await workspace();
  let b;
  t.after(async()=>{
    try {
      if(b) {
        await b.engine.stop();
        b.store.close();
      }
    } finally {await a.cleanup();}
  });
  configure(a.store.db);
  const first=await a.start(proof);
  await a.settle();
  if(action==='resume') await a.change('confirm',{manual:check});
  let other;
  if(second) {
    other=await a.start({...proof,durationMinutes:2});
    await a.settle();
  }
  if(peer) {
    const store=new Store(a.db);
    b={store,engine:new Engine(store,a.engine.adapters,()=>{},new ProposalWorkspaces(a.root,store.relayLock))};
    configure(store.db);
    b.engine.goalTrial=true;
    assert.equal(b.engine.project,a.project);
  }
  const prior=read(a,first);
  const report=(owner,ids=first)=>owner.engine.goalOverview({project:a.project}).find(row=>row.runId===ids.runId);
  for(const owner of b?[a,b]:[a]) {
    const row=report(owner);
    assert.ok(action==='confirm'?row.canConfirm:row.canResumeNow,row.next);
  }
  assert.ok(prior.goal.lastObserved<prior.createdAt+20000);
  return {a,b,first,prior,other,report};
}

// A third process holds a real SQLite writer reservation only until A has
// observed the deadline. It never starts the workbench or any model.
async function withWriter(filename,threadId,observe) {
  const child=spawn(process.execPath,['-e',String.raw`
    const assert=require('node:assert/strict'),path=require('node:path'),os=require('node:os'),fs=require('node:fs');
    const {DatabaseSync}=require('node:sqlite');
    const file=fs.realpathSync.native(process.argv[1]),root=path.dirname(file);
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-long-goal-[\w-]{6}$/);
    assert.equal(path.basename(file),'workspace.sqlite');
    const db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=60; BEGIN IMMEDIATE');
    assert.equal(db.prepare('SELECT id FROM threads WHERE id=?').get(process.argv[2]).id,process.argv[2]);
    process.once('message',message=>{
      assert.equal(message,'release');
      db.exec('COMMIT');
      db.close();
      process.disconnect();
    });
    process.send('locked');
  `,filename,threadId],{stdio:['ignore','ignore','pipe','ipc'],windowsHide:true,timeout:15000});
  let errors='';
  child.stderr.setEncoding('utf8').on('data',chunk=>{errors+=chunk;});
  const exit=once(child,'close');
  try {
    const [message]=await Promise.race([once(child,'message'),exit]);
    assert.equal(message,'locked',errors);
    observe();
  } finally {
    if(child.connected) child.send('release');
    const [status]=await exit;
    assert.equal(status,0,errors);
  }
}

for(const mode of ['savepoint','peer-writer','child-writer']) {
  const action=mode==='peer-writer'?'resume':'confirm';
  test('B cannot '+action+' after A observes expiry without a durable write · '+mode,async t=>{
    const {a,b,first,prior,report}=await stations(t,action);
    t.mock.timers.enable({apis:['Date'],now:endsAt(prior)});
    const observe=()=>{
      const current=report(a);
      assert.ok(!current.canConfirm && !current.canResume && !current.canResumeNow);
    };
    if(mode==='child-writer') await withWriter(a.db,first.threadId,observe);
    else if(mode==='savepoint') {
      a.store.db.exec('SAVEPOINT read_report');
      try {observe();}
      finally {a.store.db.exec('ROLLBACK TO read_report; RELEASE read_report');}
    } else {
      b.store.db.exec('BEGIN IMMEDIATE');
      try {observe();}
      finally {b.store.db.exec('COMMIT');}
    }
    t.mock.timers.setTime(prior.createdAt+20000);
    // No second read, user action or close on A before B tries to proceed.
    await assert.rejects(submit(b,first,prior,action),/截止|时间|时钟|期限|到期/);
    assert.equal(a.store.db.isOpen,true);
    const blocked=report(b);
    assert.ok(!blocked.canConfirm && !blocked.canResumeNow && !blocked.canResume);
    assert.deepEqual(read(b,first),prior);
    assert.deepEqual(a.calls,['write']);
    assert.equal(b.engine.pending.length,0);
    assert.equal(b.engine.active.size,0);
    assert.equal(await a.read(),a.initial);
  });
}

for(const mode of ['same','preloaded-peer','reopen'])
  test('a report read at +59 s cannot give a one-minute goal 40 s after rollback · '+mode,async t=>{
    const {a,b,first,prior,report}=await stations(t,'confirm',{peer:mode==='preloaded-peer'});
    t.mock.timers.enable({apis:['Date'],now:prior.createdAt+59000});
    assert.equal(report(a).canConfirm,true);
    if(mode==='reopen') await a.close();
    t.mock.timers.setTime(prior.createdAt+20000);
    if(mode==='reopen') {await a.open();configure(a.store.db);}
    const owner=b || a;
    const current=report(owner);
    const left=timeState(owner.engine.resolve(first).run).left;
    assert.ok(left<=1000,'remaining '+Math.ceil(left)+' ms after observing only one second left');
    assert.ok(!current.canConfirm && !current.canResumeNow);
    await assert.rejects(submit(owner,first,prior,'confirm'),/截止|时间|时钟|期限|到期/);
    assert.deepEqual(read(owner,first),prior);
    assert.deepEqual(a.calls,['write']);
  });

test('an occupied queue cannot reclaim the final second when the wall clock regresses before release',async t=>{
  const f=await workspace(t);
  f.engine.setProjectBusy(f,true);
  try {
    await f.start({durationMinutes:1});
    await turn();
    const prior=read(f,f.ids);
    assert.equal(prior.goal.state,'queued');
    t.mock.timers.enable({apis:['Date'],now:endsAt(prior)-1000});
    assert.equal(f.report().state,'queued');
    t.mock.timers.setTime(prior.createdAt+20000);
    await delay(1100);
    f.engine.setProjectBusy(f,false);
    f.engine.pump();
    await turn();
    assert.equal(f.run().goal.state,'paused');
    assert.equal(f.run().startedAt,undefined);
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.run().goal.actions,[]);
    assert.equal(f.run().goal.remaining,prior.goal.remaining);
    assert.equal(await f.read(),f.initial);
  } finally {
    t.mock.timers.reset();
    f.engine.setProjectBusy(f,false);
  }
});

test('forward time preserves a near-deadline decision and the independent later goal',async t=>{
  const {a,b,first,other,prior,report}=await stations(t,'confirm',{second:true});
  const second=read(b,other),limit=endsAt(prior);
  assert.ok(endsAt(second)>limit+1000);
  t.mock.timers.enable({apis:['Date'],now:limit-1000});
  assert.equal(report(a).canConfirm,true);
  t.mock.timers.tick(10);
  await submit(b,first,prior,'confirm');
  assert.equal(report(b).canResumeNow,true);
  t.mock.timers.setTime(limit+1000);
  assert.equal(report(b).canResumeNow,false);
  assert.equal(report(b,other).canConfirm,true);
  await submit(b,other,second,'confirm');
  assert.equal(report(b,other).canResumeNow,true);
  assert.deepEqual(read(b,first).goal.actions,prior.goal.actions);
  assert.deepEqual(read(b,other).goal.actions,second.goal.actions);
  assert.deepEqual(a.calls,['write','write']);
  assert.equal(await a.read(),a.initial);
});

test('a time checkpoint that crosses the deadline cannot return a stale approval or resurrect it on reopen',async t=>{
  const {a,prior,first,report}=await stations(t,'confirm',{peer:false});
  const limit=endsAt(prior),db=a.store.db;
  t.mock.timers.enable({apis:['Date'],now:limit-100});
  // Cross the boundary inside the actual SQLite write. The hook never
  // writes a result or changes an OS clock.
  let crossed=0;
  db.function('reach_fixture_deadline',()=>{
    crossed++;
    t.mock.timers.setTime(limit);
    return 1;
  });
  db.exec('CREATE TEMP TRIGGER time_during_save BEFORE INSERT ON goal_observed_v1 '+
    'BEGIN SELECT reach_fixture_deadline(); END;');
  const last=report(a);
  assert.equal(crossed,1);
  assert.equal(Date.now(),limit);
  assert.equal(last.canConfirm,false);
  assert.match(last.phase,/截止/);
  t.mock.timers.setTime(prior.createdAt+20000);
  await a.reopen();
  assert.match(report(a).phase,/截止/);
  await assert.rejects(submit(a,first,prior,'confirm'),/截止/);
  assert.deepEqual(read(a,first),prior);
  assert.deepEqual(a.calls,['write']);
});
