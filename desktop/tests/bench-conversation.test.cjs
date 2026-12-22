'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');
const {applyDetailPatch}=require('../ui/stream-detail.mjs');
const {ConversationProbe}=require('./fixtures/bench-conversation-probe.cjs');
const {corpus,activate,chunks,draft,plan,digest,projection,verifyDatabase}=require('./fixtures/bench-conversation-data.cjs');
const {parse,verifyActions,expectedReports}=require('./bench-electron-conversation.cjs');

test('长对话测量 · 准备和短测分离，缺输入、乱序和单帧不能通过',()=>{
  const args=[__dirname,__dirname,'3263914300'];
  assert.deepEqual([parse(args).quick,parse(args).prepare,parse(args).display],[false,false,3263914300]);
  assert.equal(parse(['--prepare',...args]).prepare,true);
  assert.equal(parse(['--quick-only',...args]).quick,true);
  for(const bad of [['--prepare','--quick-only',...args],['--prepare',...args.slice(0,2)],[...args,'1'],['--live',...args]])
    assert.throws(()=>parse(bad));
  assert.throws(()=>verifyActions([],[],false),/顺序/);
  assert.throws(()=>verifyActions([{action:'expand'},{action:'first'}],[],true),/顺序/);
  assert.throws(()=>verifyActions([{action:'first',frames:1,elapsedMs:1,maxGapMs:1},{action:'expand'}],[],true));
});

test('长对话测量 · 全部 96 轮、重开保留未发送的草稿及完整正文',()=>{
  const p=plan(),live=expectedReports(p,false),reopen=expectedReports(p,true);
  assert.equal(live.first,live.returned);
  assert.equal(live.stream,live.finished);
  assert.equal(new Set([live.first,live.typed,live.short,live.stream,live.expanded]).size,5);
  assert.equal(reopen.reopened,live.finished);
  assert.equal(reopen.reopenedExpanded,live.expanded);
  const {long,run}=corpus();
  long.runs.push(run);
  assert.equal(digest(projection(long)),live.first);
  assert.equal(digest(projection(long,draft)),live.typed);
  long.runs[0].steps[1].output+='改动归档中的审查内容';
  assert.notEqual(digest(projection(long)),live.first);
  assert.ok(p.sequence.at(-1).endsWith('END-096'));
});

test('长对话测量 · 临时库和真实引擎逐步增量、旧游标拒绝、完成和重开一致，旧差异损坏不可漏报',
  {timeout:20000},async()=>{
  const temp=fs.realpathSync.native(os.tmpdir());
  const dir=fs.mkdtempSync(path.join(temp,'ad-test-conversation-')),file=path.join(dir,'workspace.sqlite');
  let store,engine,feed,cursor,pending;
  try {
    const {long,short}=corpus(),p=plan();
    store=new Store(file);
    store.set('project',long.project);
    store.save(short);store.save(long);store.close();
    assert.equal(verifyDatabase(file,false).rounds,95);
    store=new Store(file);
    engine=new Engine(store,{runStep:()=>assert.fail('测量不得启动执行器')},(...args)=>{
      feed.change(...args);
      if(args[2]) {
        try {pending.resolve(structuredClone(feed.selectedDetail({threadId:long.id,cursor})));}
        catch(error) {pending.reject(error);}
      }
    });
    feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({rules:[]})});
    const probe=new ConversationProbe(feed);
    probe.active=activate(engine);
    const read=id=>structuredClone(feed.selectedDetail({threadId:id}));
    assert.equal(read(long.id).thread.runs.length,96);
    assert.equal(digest(projection(read(short.id).thread)),p.short);
    const detail=read(long.id);
    cursor=detail.cursor;
    let thread=detail.thread;
    assert.equal(digest(projection(thread)),p.first);
    for(let index=0;index<chunks.length;index++) {
      pending=Promise.withResolvers();
      probe.start(index);
      const packet=await pending.promise;
      probe.observed();
      assert.equal(applyDetailPatch(thread,'stale',packet),null);
      const next=applyDetailPatch(thread,cursor,packet);
      assert.ok(next);
      assert.equal(next.runs[0],thread.runs[0]);
      assert.equal(next.runs.at(-1).steps[0].output,p.sequence[index]);
      cursor=packet.cursor;
      assert.equal(applyDetailPatch(next,cursor,packet),null);
      thread=next;
    }
    assert.equal(digest(projection(thread,draft)),p.folded);
    probe.finish();
    const saved=read(long.id).thread;
    assert.equal(digest(projection(saved,draft,true)),p.expanded);
    assert.equal(saved.runs.at(-1).state,'completed');
    assert.equal(probe.packets.filter(item=>item.mode==='replace').length,1);
    await engine.stop();engine=null;store.close();
    const result=verifyDatabase(file,true);
    assert.equal(result.rounds,96);
    assert.equal(result.steps,191);
    store=new Store(file);
    // Drafts are restored by the renderer, separately from the SQLite thread.
    assert.equal(digest(projection(store.threads.get(long.id),draft,true)),p.reopenedExpanded);
    store.close();
    assert.deepEqual(verifyDatabase(file,true),result);
    const db=new DatabaseSync(file);
    try {
      const row=JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(long.id).body);
      row.runs[0].steps[0].diff+=' · 意外改动';
      assert.equal(digest(projection(row,draft)),p.reopened);
      db.prepare('UPDATE threads SET body=? WHERE id=?').run(JSON.stringify(row),long.id);
    } finally {db.close();}
    assert.throws(()=>verifyDatabase(file,true),/正文、步骤、差异或状态不符/);
  } finally {
    await engine?.stop();
    if(store?.db.isOpen) store.close();
    assert.equal(fs.realpathSync.native(dir),dir);
    assert.equal(path.dirname(dir),temp);
    assert.match(path.basename(dir),/^ad-test-conversation-[\w-]{6}$/);
    fs.rmSync(dir,{recursive:true,maxRetries:5});
  }
});
