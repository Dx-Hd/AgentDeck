'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {HistorySearchIndex}=require('../core/history-search-index.cjs');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');

function makeThread(id,project,overrides={}) {
  const stamp=overrides.updatedAt ?? Date.now();
  return {
    id,
    title:'任务 '+id,
    project,
    createdAt:stamp-1000,
    updatedAt:stamp,
    runs:[{
      id:'run-'+id,
      prompt:'需求 '+id+' TOKEN_'+id,
      state:'completed',
      createdAt:stamp-1000,
      error:'',
      steps:[{id:'step-'+id,roleId:'developer',roleName:'开发工程师',state:'completed',output:'完成 '+id}],
    }],
    ...overrides,
  };
}

function makeFixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-thread-archive-'));
  const dbPath=path.join(root,'workspace.sqlite');
  const project=path.join(root,'proj');
  fs.mkdirSync(project,{recursive:true});
  const store=new Store(dbPath);
  const events=[];
  let feed;
  const engine=new Engine(store,{listModels:async()=>({models:[]}),runStep:async()=>({text:'ok'})},(threadId)=>{
    if(feed) {
      const frame=feed.change(threadId);
      if(frame) events.push(frame);
    }
  });
  feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({rules:[]})});
  t.after(async()=>{
    await engine.stop();
    store.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  return {root,dbPath,project,store,engine,feed,events};
}

test('team thread archive preserves cold-history caching, original updatedAt, and blocks active runs',async t=>{
  const {dbPath,project,store,engine}=makeFixture(t);
  const done=makeThread('done1',project,{updatedAt:1000});
  const active=makeThread('active1',project,{updatedAt:2000,runs:[{
    id:'run-active',prompt:'进行中',state:'running',createdAt:1900,error:'',
    steps:[{id:'s1',roleId:'developer',roleName:'开发工程师',state:'running',output:''}],
  }]});
  store.save(done);
  store.save(active);

  assert.throws(()=>engine.archiveThread('active1',true),/进行中/);

  const archived=engine.archiveThread('done1',true);
  assert.ok(archived.archivedAt>0);
  assert.equal(archived.updatedAt,1000);
  assert.equal(store.threads.get('done1').archivedAt,archived.archivedAt);

  // Flush thread_heads_v1 and reopen Store to confirm cold history stays cold
  store.headers.flush(true);
  const reopened=new Store(dbPath);
  try {
    assert.equal(reopened.threads.cold.has('done1'),true);
    assert.equal(reopened.threads.cold.get('done1').archivedAt,archived.archivedAt);
  } finally {
    reopened.close();
  }

  const restored=engine.archiveThread('done1',false);
  assert.equal(restored.archivedAt,undefined);
  assert.equal(restored.updatedAt,1000);
});

test('team thread delete enforces guards, cleans sqlite/triggers, and emits removedThreadId',t=>{
  const {dbPath,project,store,engine,events}=makeFixture(t);
  const okThread=makeThread('del-ok',project,{updatedAt:1000});
  const running=makeThread('del-run',project,{updatedAt:1100,runs:[{
    id:'r-run',prompt:'run',state:'queued',createdAt:1000,error:'',steps:[],
  }]});
  const visual=makeThread('del-vis',project,{updatedAt:1200,visualEdits:[{id:'v1',state:'ready',files:['a.js']}]});
  const parallel=makeThread('del-par',project,{updatedAt:1300,runs:[{
    id:'r-par',prompt:'par',state:'completed',createdAt:1000,error:'',steps:[],
    parallel:{state:'ready',prepared:true,branches:[],choices:{},checks:[]},
  }]});
  for(const item of [okThread,running,visual,parallel]) store.save(item);
  store.headers.flush(true);

  assert.throws(()=>engine.deleteThread('del-run'),/进行中/);
  assert.throws(()=>engine.deleteThread('del-vis'),/视觉试改/);
  assert.throws(()=>engine.deleteThread('del-par'),/并行分支/);

  // Relay lock blocks delete
  const realProject=fs.realpathSync(project);
  const relayRow={id:'relay-del-1',root:realProject,phase:'outbound'};
  store.db.prepare('INSERT INTO task_relay(id,root,phase,body) VALUES (?,?,?,?)')
    .run(relayRow.id,relayRow.root,relayRow.phase,JSON.stringify(relayRow));
  assert.throws(()=>engine.deleteThread('del-ok'),/只读|交接|锁定/);
  store.db.prepare('DELETE FROM task_relay WHERE id=?').run(relayRow.id);

  const index=new HistorySearchIndex({database:dbPath});
  try {
    assert.equal(index.query({query:'TOKEN_del-ok'}).total,1);
    const result=engine.deleteThread('del-ok');
    assert.deepEqual(result,{ok:true,threadId:'del-ok'});
    assert.equal(store.threads.has('del-ok'),false);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM threads WHERE id=?').get('del-ok').n,0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM thread_heads_v1 WHERE id=?').get('del-ok').n,0);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM history_search_revisions WHERE id=?').get('del-ok').n,0);
    assert.equal(events.some(frame=>frame.removedThreadId==='del-ok'),true);
    assert.equal(index.query({query:'TOKEN_del-ok'}).total,0);
  } finally {
    index.close();
  }
});

test('HistorySearchIndex includes archived threads by default, filters on demand, and migrates legacy cache',t=>{
  const {dbPath,project,store,engine}=makeFixture(t);
  const arch=makeThread('arch-t',project,{updatedAt:1000});
  const live=makeThread('live-t',project,{updatedAt:2000});
  store.save(arch);
  store.save(live);
  engine.archiveThread('arch-t',true);

  // Create a legacy cache file lacking the archived column
  const cacheFile=fs.realpathSync(dbPath)+'.history-search-v2.sqlite';
  const legacy=new DatabaseSync(cacheFile);
  legacy.exec('PRAGMA application_id=0x41444853;'+
    'CREATE TABLE indexed_threads(id TEXT PRIMARY KEY, revision TEXT NOT NULL, title TEXT NOT NULL, project TEXT NOT NULL, project_key TEXT NOT NULL, updated INTEGER NOT NULL);'+
    'CREATE INDEX by_project ON indexed_threads(project_key,updated DESC,id);'+
    'CREATE TABLE entries(id INTEGER PRIMARY KEY, thread_id TEXT NOT NULL, ordinal INTEGER NOT NULL, field TEXT NOT NULL, location TEXT NOT NULL, body TEXT NOT NULL, folded TEXT);'+
    'CREATE UNIQUE INDEX by_thread ON entries(thread_id,ordinal); CREATE INDEX by_field ON entries(field,thread_id);');
  legacy.close();

  const index=new HistorySearchIndex({database:dbPath});
  try {
    assert.equal(index.persistent,true);
    const allHits=index.query({query:'TOKEN_'});
    assert.equal(allHits.total,2);
    const archHit=allHits.results.find(item=>item.threadId==='arch-t');
    const liveHit=allHits.results.find(item=>item.threadId==='live-t');
    assert.equal(archHit.archived,true);
    assert.equal('archived' in liveHit,false);

    const activeOnly=index.query({query:'TOKEN_',includeArchived:false});
    assert.equal(activeOnly.total,1);
    assert.equal(activeOnly.results[0].threadId,'live-t');
  } finally {
    index.close();
  }
});
