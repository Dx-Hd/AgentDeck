'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {fixtureThread}=require('./bench-history.cjs');

function profile(t,encoding='UTF-8') {
  const temp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'ad-startup-'));
  const file=path.join(root,'fixture.sqlite'),handles=[];
  t.after(()=>{
    for(const item of handles.reverse()) if((item.db || item).isOpen) item.close();
    assert.equal(fs.realpathSync.native(root),root);
    assert.equal(path.dirname(root),temp);
    assert.match(path.basename(root),/^ad-startup-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,maxRetries:4});
  });
  const open=()=>{const store=new Store(file);handles.push(store);return store;};
  const connect=()=>{const db=new DatabaseSync(file);handles.push(db);return db;};
  const old=connect();
  old.exec(`PRAGMA encoding='${encoding}';
    CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE settings(key TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE project_experience_v1(id TEXT PRIMARY KEY,projectKey TEXT,roleId TEXT,topic TEXT,body TEXT,
      threadId TEXT,runId TEXT,confirmedAt INTEGER,version INTEGER,expiresAt INTEGER,retiredAt INTEGER);
    INSERT INTO project_experience_v1(id,topic,body) VALUES('legacy','示例','原记录');`);
  old.close();
  return {file,open,connect};
}

function interruptedOpen(t,file,reason) {
  const exec=DatabaseSync.prototype.exec;
  let db;
  const observer=t.mock.method(DatabaseSync.prototype,'exec',function(...args) {
    db=this;
    return exec.apply(this,args);
  });
  try {
    assert.throws(()=>new Store(file),reason);
    return db.isOpen;
  } finally {
    observer.mock.restore();
    if(db?.isOpen) db.close();
  }
}

test('failed legacy schema installation rolls back all new heads, relay and experience changes together',t=>{
  const {file,open,connect}=profile(t);
  const legacy=connect();
  const original=fixtureThread(3);
  legacy.prepare('INSERT INTO threads VALUES(?,?)').run(original.id,JSON.stringify(original));
  // Force an index error late in the migration, after adding several columns.
  legacy.exec("CREATE TABLE task_experience_v1(id TEXT PRIMARY KEY); INSERT INTO task_experience_v1 VALUES('keep')");
  legacy.close();
  const leaked=interruptedOpen(t,file,/no such column: threadId/);
  const check=connect();
  assert.deepEqual(check.prepare(`SELECT name FROM sqlite_schema WHERE name IN
    ('thread_heads_v1','task_relay','relay_identity','global_experience_v1')`).all(),[]);
  assert.ok(!check.prepare('PRAGMA table_info(project_experience_v1)').all().some(row=>row.name==='sourceRevision'));
  assert.equal(check.prepare('SELECT id FROM task_experience_v1').get().id,'keep');
  assert.equal(check.prepare('SELECT body FROM threads').get().body,JSON.stringify(original));
  assert.equal(leaked,false);
  check.exec('ALTER TABLE task_experience_v1 RENAME TO preserved_legacy_task');
  const restored=open();
  assert.deepEqual(restored.threads.get(original.id),original);
  assert.equal(check.prepare('SELECT body FROM project_experience_v1').get().body,'原记录');
  assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('reopening an up-to-date profile does not require a writer lock or observe uncommitted settings',t=>{
  const {open}=profile(t);
  const writer=open();
  writer.db.exec('BEGIN IMMEDIATE');
  try {
    writer.db.prepare('INSERT INTO settings VALUES(?,?)').run('project',JSON.stringify('not-yet-saved'));
    const reader=open();
    assert.equal(reader.db.isTransaction,false);
    assert.equal(reader.settings.has('project'),false);
  } finally {writer.db.exec('ROLLBACK');}
});

function stream(store,id,mode='running') {
  const thread=fixtureThread(id);
  thread.runs[0].steps[0].output+='x'.repeat(256*1024);
  const last=thread.runs.at(-1),[worker,review]=last.steps;
  last.state='running';
  worker.state='running';
  review.state='queued';
  store.save(thread);
  thread.updatedAt++;
  thread.sessionContexts={local:{contextUsage:{used:23,capacity:200}}};
  last.waitingForProject=true;
  worker.output+='\n接续证据 🧭\u0000e\u0301';
  if(mode!=='running') worker.state='completed';
  if(mode==='finished') review.state='completed';
  store.save(thread,[{runId:last.id,stepId:worker.id}]);
  const expected=structuredClone(thread),run=expected.runs.at(-1);
  delete run.waitingForProject;
  run.state=mode==='finished'?'completed':'interrupted';
  run.error=mode==='finished'?'':'上次运行中断。可核对已完成的步骤后继续。';
  if(mode==='running') Object.assign(run.steps[0],{state:'interrupted',error:'应用关闭前该步骤尚未取得完成回执。'});
  if(mode==='queued') Object.assign(run.steps[1],{state:'interrupted',error:run.error});
  return {thread,expected};
}

function watchWrites(db) {
  db.exec(`CREATE TABLE startup_writes (id TEXT,state TEXT);
    CREATE TRIGGER observe_recovery AFTER UPDATE OF body ON threads BEGIN
      INSERT INTO startup_writes VALUES(NEW.id,json_extract(NEW.body,'$.runs[#-1].state'));
    END;`);
}

const originalRows=db=>db.prepare(`SELECT t.id,t.body,s.patch,s.stamp,r.revision FROM threads t
  JOIN history_search_revisions r ON t.id=r.id LEFT JOIN thread_stream_v1 s ON s.id=t.id ORDER BY t.id`).all();

for(const [encoding,mode] of [['UTF-8','running'],['UTF-16le','queued'],['UTF-16be','finished']])
  test('startup publishes the exact streamed history in one body update · '+encoding+' '+mode,t=>{
    const {connect,open}=profile(t,encoding);
    const writer=open();
    const {thread,expected}=stream(writer,2,mode);
    const before=originalRows(writer.db);
    assert.ok(before[0].patch);
    assert.deepEqual(writer.readArchivedThread(thread.id),thread);
    watchWrites(writer.db);
    const reader=connect();
    reader.exec('BEGIN');
    assert.deepEqual(originalRows(reader),before);
    const recovered=open();
    assert.deepEqual(originalRows(reader),before,'an existing reader must retain its initial snapshot');
    reader.exec('COMMIT');
    const [row]=originalRows(reader);
    assert.equal(row.body,JSON.stringify(expected));
    assert.equal(row.patch,null);
    assert.notEqual(row.revision,before[0].revision);
    assert.equal(recovered.journal.known.get(thread.id),row.revision);
    assert.deepEqual(recovered.threads.get(thread.id),expected);
    assert.throws(()=>writer.save(thread),{code:'STALE_THREAD'});
    writer.close();
    recovered.close();
    const again=open();
    assert.deepEqual(again.readArchivedThread(thread.id),expected);
    assert.deepEqual(originalRows(reader),[row]);
    assert.deepEqual(reader.prepare('SELECT state FROM startup_writes').all().map(item=>item.state),
      [expected.runs.at(-1).state]);
    assert.equal(reader.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });

test('a mismatched patch rolls back earlier recovered bodies and tokens, then a valid restart folds each once',t=>{
  const {open,file,connect}=profile(t);
  const writer=open();
  const first=stream(writer,2),second=stream(writer,3);
  watchWrites(writer.db);
  const {id}=writer.db.prepare('SELECT id FROM thread_stream_v1').all().at(-1);
  const {stamp}=writer.db.prepare('SELECT stamp FROM thread_stream_v1 WHERE id=?').get(id);
  writer.db.prepare("UPDATE thread_stream_v1 SET stamp='damaged' WHERE id=?").run(id);
  const before=originalRows(writer.db);
  writer.close();
  const leaked=interruptedOpen(t,file,/长对话进度与原轮次不匹配/);
  const check=connect();
  assert.deepEqual(originalRows(check),before);
  assert.equal(check.prepare('SELECT count(*) AS n FROM startup_writes').get().n,0);
  assert.equal(leaked,false);
  check.prepare('UPDATE thread_stream_v1 SET stamp=? WHERE id=?').run(stamp,id);
  const recovered=open();
  for(const {expected} of [first,second]) assert.deepEqual(recovered.readArchivedThread(expected.id),expected);
  assert.equal(check.prepare('SELECT count(*) AS n FROM startup_writes').get().n,2);
  assert.equal(check.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('a matching body and patch under a different table key cannot be recovered into the wrong conversation',t=>{
  const {file,open,connect}=profile(t);
  const writer=open();
  const {thread}=stream(writer,2);
  const [row]=originalRows(writer.db);
  const alias='unrelated-thread';
  writer.db.prepare('INSERT INTO threads VALUES(?,?)').run(alias,row.body);
  writer.db.prepare('UPDATE thread_stream_v1 SET id=? WHERE id=?').run(alias,thread.id);
  const before=originalRows(writer.db);
  writer.close();
  assert.equal(interruptedOpen(t,file,/长对话进度与原对话不匹配/),false);
  assert.deepEqual(originalRows(connect()),before);
});

test('a folded stream retains the reserved entry point, session interruptions and the unresolved handoff lock',t=>{
  const {open}=profile(t);
  const writer=open();
  const {thread}=stream(writer,4);
  const run=thread.runs.at(-1),[first,second]=run.steps;
  first.state='queued';
  second.summarySessionRecovery={state:'running'};
  second.originalReviewContinuation={state:'connecting'};
  run.recovery={events:[{stepId:second.id,attempt:second.attempt,status:'reserved'}]};
  run.relayPause={state:'stopping'};
  thread.sessionContexts.local.compaction={state:'running'};
  writer.save(thread,[{runId:run.id,stepId:second.id}]);
  writer.close();
  const reopened=open();
  const restored=reopened.readArchivedThread(thread.id);
  const last=restored.runs.at(-1);
  assert.deepEqual(last.steps.map(item=>item.state),['queued','interrupted']);
  assert.equal(last.steps[1].error,last.error);
  assert.deepEqual(last.recovery,run.recovery);
  assert.equal(last.steps[1].summarySessionRecovery.state,'interrupted');
  assert.equal(last.steps[1].originalReviewContinuation.state,'interrupted');
  assert.equal(restored.sessionContexts.local.compaction.state,'interrupted');
  assert.equal(restored.sessionContexts.local.contextUsage,undefined);
  assert.equal(reopened.relayLock.unsettled.get(last.id),thread.project);
  assert.throws(()=>reopened.assertProjectAvailable(thread.project),/只读/);
});
