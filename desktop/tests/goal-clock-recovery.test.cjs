'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {workspace,acceptance,file,manual}=require('./fixtures/long-goal.cjs');
const {endsAt}=require('../core/goal-clock.cjs');
const {Store}=require('../core/store.cjs');

const options={durationMinutes:1,acceptance:acceptance(file,manual)};
const saved=(f,ids)=>f.store.readArchivedThread(ids.threadId).runs.find(row=>row.id===ids.runId);
const detail=(f,ids)=>f.engine.threadDetail(ids.threadId).runs.find(row=>row.id===ids.runId).goal;

async function pause(f) {
  const ids=await f.start(options);
  await f.settle();
  assert.equal(detail(f,ids).canConfirm,true);
  return {ids,prior:saved(f,ids)};
}

// A real second SQLite connection owns the WAL writer. Observe just these
// tasks in order, then simulate losing the final byte of the first log.
function interruptedWrite(f,targets) {
  const writer=new DatabaseSync(f.db);
  f.store.db.exec('PRAGMA busy_timeout=30');
  const files=()=>fs.readdirSync(f.root).filter(name=>/^workspace\.sqlite\.goal-[a-f0-9]{64}\.clock$/.test(name));
  let first;
  try {
    assert.equal(writer.prepare('PRAGMA journal_mode').get().journal_mode,'wal');
    writer.exec('BEGIN IMMEDIATE');
    assert.deepEqual(files(),[]);
    for(const {ids} of targets) {
      detail(f,ids);
      first??=files()[0];
    }
    assert.equal(files().length,targets.length);
    const file=path.join(f.root,first);
    const stat=fs.lstatSync(file);
    assert.ok(stat.isFile() && stat.nlink===1 && fs.realpathSync.native(file)===file);
    assert.match(fs.readFileSync(file,'utf8'),/^\d+\n$/);
    fs.truncateSync(file,stat.size-1);
  } finally {
    if(writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
  }
}

async function blocked(f,{ids,prior}) {
  const row=detail(f,ids);
  assert.ok(!row.canConfirm && !row.canResume && !row.canResumeNow && !row.canAdopt);
  assert.match(row.next,/记录|截止|时间|期限/);
  assert.doesNotMatch(row.next,/请恢复|请先提交|SQLite|SQLITE_BUSY|\.clock/);
  assert.ok(row.todo.length);
  await assert.rejects(f.engine.changeGoal({...ids,version:prior.goal.version,action:'confirm',
    manual:{itemId:manual.id,state:'passed',note:'不能保存此回执'}}));
  await assert.rejects(f.engine.changeGoal({...ids,version:prior.goal.version,action:'resume'}));
  assert.deepEqual(saved(f,ids),prior);
  assert.equal(f.engine.active.size,0);
  assert.equal(f.engine.pending.length,0);
  assert.equal(await f.read(),f.initial);
}

for(const expired of [false,true]) test('truncated '+(expired?'expiry':'elapsed time')+
    ' log blocks work but permits shutdown, reopen, inspection and cancellation',async t=>{
  const f=await workspace(t),target=await pause(f);
  const {ids,prior}=target;
  t.mock.timers.enable({apis:['Date'],now:expired?endsAt(prior):prior.createdAt+25000});
  interruptedWrite(f,[target]);
  await blocked(f,target);
  await assert.doesNotReject(f.close());
  assert.equal(f.store.db.isOpen,false);
  await f.open();
  t.mock.timers.setTime(prior.createdAt+20000);
  await blocked(f,target);
  await assert.doesNotReject(f.reopen());
  await blocked(f,target);
  await f.change('cancel');
  assert.equal(detail(f,ids).state,'cancelled');
  assert.deepEqual(saved(f,ids).deliveryChecks,prior.deliveryChecks);
  assert.deepEqual(saved(f,ids).goal.actions,prior.goal.actions);
  assert.deepEqual(f.calls,['write']);
  await assert.doesNotReject(f.close());
});

test('a torn first log cannot prevent the next pending deadline from being committed during shutdown',async t=>{
  const f=await workspace(t),bad=await pause(f),other=await pause(f);
  t.mock.timers.enable({apis:['Date'],now:endsAt(other.prior)+1});
  interruptedWrite(f,[bad,other]);
  // No second projection of the healthy task before closing. That read
  // could save the observation and hide a failure in the shutdown flush.
  const failure=await f.close().then(()=>null,error=>error);
  assert.equal(f.store.db.isOpen,false);
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {
    const row=db.prepare('SELECT deadline FROM goal_expired_v1 WHERE runId=? AND binding=?')
      .get(other.ids.runId,other.prior.goal.binding);
    assert.equal(row?.deadline,endsAt(other.prior));
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {db.close();}
  assert.ifError(failure);
  t.mock.timers.setTime(bad.prior.createdAt+20000);
  await f.reopen();
  await blocked(f,bad);
  await blocked(f,other);
  assert.deepEqual(f.calls,['write','write']);
  await assert.doesNotReject(f.close());
});

for(const failure of ['none','abort','ignore']) test('reopening simultaneous deadlines survives abrupt exit and rollback · '+failure,async t=>{
  const f=await workspace(t),first=await pause(f),second=await pause(f);
  const later=await f.start({...options,durationMinutes:2});
  await f.settle();
  const original=saved(f,later);
  const end=endsAt(second.prior);
  assert.ok(endsAt(original)>end);
  await f.close();
  const setup=new DatabaseSync(f.db);
  try {
    if(failure!=='none') setup.exec('CREATE TRIGGER fixture_second_cutoff BEFORE INSERT ON goal_expired_v1 '+
      'WHEN (SELECT COUNT(*) FROM goal_expired_v1)=1 BEGIN SELECT '+
      (failure==='abort'?"RAISE(ABORT,'fixture error')":'RAISE(IGNORE)')+'; END;');
  } finally {setup.close();}
  t.mock.timers.enable({apis:['Date'],now:end});
  // Simulate process loss after startup, before the first report or a
  // graceful Store.close can repair the failed persistence attempt.
  const opened=new Store(f.db);
  try {
    assert.equal(opened.db.isTransaction,false);
    const stamps=fs.readdirSync(f.root).filter(name=>name.endsWith('.clock'));
    if(failure==='none') assert.deepEqual(stamps,[]);
    else opened.db.exec('DROP TRIGGER fixture_second_cutoff');
  } finally {opened.db.close();}
  t.mock.timers.setTime(first.prior.createdAt+20000);
  await f.open();
  await blocked(f,first);
  await blocked(f,second);
  assert.equal(detail(f,later).canConfirm,true);
  assert.deepEqual(saved(f,later),original);
  assert.deepEqual(f.calls,['write','write','write']);
  await f.close();
  const db=new DatabaseSync(f.db,{readOnly:true});
  try {
    const records=db.prepare('SELECT runId,binding,deadline FROM goal_expired_v1').all();
    assert.equal(records.length,2);
    for(const {prior} of [first,second]) assert.ok(records.some(row=>
      row.runId===prior.id && row.binding===prior.goal.binding && row.deadline===endsAt(prior)));
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {db.close();}
});
