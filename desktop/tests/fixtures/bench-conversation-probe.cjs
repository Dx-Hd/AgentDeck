'use strict';

const assert=require('node:assert/strict');
const {chunks,update,finish,digest}=require('./bench-conversation-data.cjs');
const now=()=>process.hrtime.bigint();
const ms=(a,b)=>Number(b-a)/1e6;

// Observe the real main-process feed in place. Never query selectedDetail
// on the renderer’s behalf, advance its cursor or fabricate a UI event.
class ConversationProbe {
  constructor(feed) {
    this.feed=feed;
    this.packets=[];
    this.full=[];
    this.cursors=new Set();
    const selected=feed.selectedDetail.bind(feed),change=feed.change.bind(feed);
    feed.selectedDetail=request=>{
      const reply=selected(request);
      this.read(request,reply);
      return reply;
    };
    feed.change=(...args)=>{
      const result=change(...args);
      if(this.pending && result.thread?.id===this.active.thread.id) {
        assert.equal(this.pending.sent,undefined,'同一步出现重复广播');
        this.pending.revision=result.revision;
        this.pending.sent=now();
      }
      return result;
    };
  }
  read(request,reply) {
    assert.ok(reply.cursor && !this.cursors.has(reply.cursor),'复用了过期的详情游标');
    this.cursors.add(reply.cursor);
    if(!this.pending) {
      assert.equal(reply.thread?.id,request.threadId);
      assert.ok(!reply.patch);
      this.full.push(request.threadId);
    } else {
      const {thread,run,step}=this.active;
      const item=this.pending,patch=reply.patch;
      assert.ok(!item.packet && patch && !reply.thread,'流式读取未提供唯一增量');
      assert.equal(request.threadId,thread.id);
      assert.equal(reply.revision,item.revision);
      assert.equal(request.cursor,this.cursor);
      assert.equal(patch.baseCursor,this.cursor);
      assert.equal(patch.threadId,thread.id);
      assert.equal(patch.steps.length,1);
      const [delta]=patch.steps;
      assert.deepEqual([delta.runId,delta.stepId,delta.attempt],[run.id,step.id,step.attempt]);
      for(const key of ['output','diff']) {
        if(item.index===4) {
          assert.equal(delta.set?.[key],step[key]);
          assert.equal(delta.append?.[key],undefined);
        } else {
          assert.deepEqual(delta.append?.[key],{from:item.before[key].length,text:step[key].slice(item.before[key].length)});
          assert.equal(delta.set?.[key],undefined);
        }
      }
      item.packet=reply;
    }
    this.cursor=reply.cursor;
  }
  start(index) {
    assert.equal(this.pending,undefined);
    assert.equal(index,this.packets.length);
    const {thread,run,step}=this.active;
    assert.equal(this.feed.selection?.thread.id,thread.id,'当前页面未选中长对话');
    assert.equal(this.feed.selection.cursor,this.cursor);
    this.pending={index,before:{output:step.output,diff:step.diff},started:now()};
    update(step,index);
    this.feed.engine.stream(thread,run,step);
  }
  observed(end=now()) {
    const item=this.pending;
    assert.ok(item?.packet && item.sent>=item.started && end>item.sent,'未观察到本步增量');
    const {thread,run}=this.active;
    const row=this.feed.engine.store.db.prepare('SELECT patch FROM thread_stream_v1 WHERE id=?').get(thread.id);
    assert.ok(row,'当前流式回合未写入临时库');
    const saved=JSON.parse(row.patch);
    assert.equal(saved.count,96);
    assert.equal(digest(saved.run),digest(run));
    const wire=JSON.stringify(item.packet);
    assert.ok(!wire.includes(thread.runs[0].steps[0].id),'补丁夹带旧轮次');
    this.packets.push({index:item.index,mode:item.index===4?'replace':'append',bytes:Buffer.byteLength(wire),
      queueAndSaveMs:ms(item.started,item.sent),broadcastToVisibleMs:ms(item.sent,end),totalMs:ms(item.started,end)});
    this.pending=undefined;
  }
  finish() {
    assert.equal(this.packets.length,chunks.length);
    assert.equal(this.pending,undefined);
    const {thread,run}=this.active;
    finish(run);
    this.feed.engine.save(thread);
    assert.equal(this.feed.engine.store.db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
  }
}

module.exports={ConversationProbe};
