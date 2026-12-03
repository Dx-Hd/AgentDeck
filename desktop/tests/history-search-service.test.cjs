'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path'),os=require('node:os'),fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {HistorySearch}=require('../core/history-search.cjs');

function resources(t) {
  const temp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'ad-search-test-'));
  const database=path.join(root,'workspace.sqlite');
  const session={root,database};
  t.after(async()=>{
    await session.search?.close();session.store?.close();
    const actual=fs.realpathSync(root);
    assert.equal(path.dirname(actual),temp);assert.equal(actual,root);assert.match(path.basename(actual),/^ad-search-test-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true,maxRetries:4,retryDelay:75});
  });
  return session;
}

test('migration tracks old writers atomically across rollback, replacing a row and cold reopen',t=>{
  const f=resources(t),old=new DatabaseSync(f.database);
  try {
    old.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,body TEXT NOT NULL)');
    const thread={id:'old',title:'旧版任务',project:f.root,updatedAt:12345,runs:[]};
    const json=JSON.stringify(thread);
    old.prepare('INSERT INTO threads VALUES(?,?)').run(thread.id,json);
    f.store=new Store(f.database);
    const version=()=>old.prepare('SELECT revision FROM history_search_revisions WHERE id=?').get(thread.id)?.revision;
    const original=version();assert.match(original,/^[a-f0-9]{32}$/);
    assert.equal(old.prepare('SELECT body FROM threads WHERE id=?').get(thread.id).body,json);
    const edit=old.prepare('UPDATE threads SET body=? WHERE id=?');
    old.exec('BEGIN');edit.run(JSON.stringify({...thread,title:'尚未提交'}),thread.id);
    assert.notEqual(version(),original);old.exec('ROLLBACK');assert.equal(version(),original);
    edit.run(JSON.stringify({...thread,title:'旧版本更新'}),thread.id);
    const changed=version();assert.notEqual(changed,original);
    old.prepare('DELETE FROM threads WHERE id=?').run(thread.id);assert.equal(version(),undefined);
    old.prepare('INSERT INTO threads VALUES(?,?)').run(thread.id,json);
    const inserted=version();assert.notEqual(inserted,changed);assert.notEqual(inserted,original);
    f.store.close();f.store=new Store(f.database);
    assert.equal(version(),inserted);assert.equal(f.store.threads.get(thread.id).title,'旧版任务');
  } finally {old.close();}
});

test('revision triggers and settings writes keep unrelated thread summaries cached',t=>{
  const f=resources(t),store=f.store=new Store(f.database),engine=new Engine(store,{});
  const old={id:'archived',project:f.root,title:'老任务',updatedAt:1,runs:[]};
  const active={id:'active',project:f.root,title:'进行中',updatedAt:2,runs:[]};
  store.save(old);engine.save(active);assert.equal(engine.threadIndex().length,2);
  Object.defineProperty(old,'runs',{get(){throw new Error('快速刷新访问了无关历史。');},configurable:true});
  try {
    store.set('unrelated','changed');engine.save(active);
    assert.deepEqual(engine.threadIndex().map(t=>t.id),['active','archived']);
  } finally {Object.defineProperty(old,'runs',{value:[],configurable:true,writable:true});}
  store.threads.delete(old.id);store.threads.set('other',{...old,id:'other'});
  assert.deepEqual(engine.threadIndex().map(t=>t.id),['active','other']);
});

test('typing supersedes queued window requests while independent reads, worker restarts and blank searches stay usable',async t=>{
  const f=resources(t);f.store=new Store(f.database);
  f.store.save({id:'catalog',title:'北岸与南岸联合交货',project:f.root,updatedAt:1,runs:[]});
  const service=f.search=new HistorySearch({database:f.database});
  assert.equal((await service.query({query:'  '})).total,0);assert.equal(service.worker,null);
  await assert.rejects(service.query({query:'x',kind:'hidden-settings'}),/搜索范围/);
  await assert.rejects(service.query({query:'x'.repeat(257)}),/256/);
  const first=service.query({query:'北岸'},{latest:true});
  const independent=service.query({query:'南岸',kind:'title'});
  const final=service.query({query:'联合交货'},{latest:true});
  const [outdated,separate,recent]=await Promise.all([first,independent,final]);
  assert.equal(outdated.superseded,true);assert.equal(separate.results[0].threadId,'catalog');
  assert.equal(recent.total,1);assert.equal(recent.results[0].field,'title');
  await Promise.all([service.close(),service.close()]);
  await assert.rejects(service.query({query:'北岸'}),/关闭/);
  const restarted=f.search=new HistorySearch({database:f.database});
  const interrupted=restarted.query({query:'北岸'});
  const rejection=assert.rejects(interrupted,/历史搜索已结束/);
  await restarted.worker.terminate();await rejection;
  assert.equal((await restarted.query({query:'联合交货'})).total,1);
});
