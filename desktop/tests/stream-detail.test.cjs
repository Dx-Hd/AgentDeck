'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');

const project='D:\\受控项目',shared=JSON.stringify(['','codex','common']);
function step(id,extra={}) {
  return {id,state:'running',roleId:id,provider:'codex',role:{provider:'codex',model:'requested',effort:'high'},
    access:'read',model:'actual',effort:'medium',attempt:1,detail:'连接中',sessionId:'common',files:[],output:'正文🙂',diff:'+已有\n',...extra};
}
function workspace() {
  const history=step('archived',{state:'completed',output:'历史长答复'.repeat(12000)});
  const live={id:'now',state:'running',steps:[step('one'),step('two')]};
  const thread={id:'selected',project,title:'长对话',createdAt:1,updatedAt:2,
    runs:[{id:'history',state:'completed',steps:[history]},
      {id:'draft',proposalId:'draft',state:'completed',steps:[step('draft-reader',{state:'completed'})]},
      {id:'vendor',state:'completed',steps:[step('other-vendor',{state:'completed',provider:'antigravity'})]},live],
    sessionContexts:{[shared]:{contextUsage:{used:5,capacity:100},canCompact:false}}};
  const other={id:'background',project:'D:\\另一项目',title:'后台',createdAt:1,updatedAt:2,runs:[]};
  const store={threads:new Map([[thread.id,thread],[other.id,other]]),roles:[],settings:new Map()};
  const engine=new Engine(store,{}),feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({})});
  return {history,live,thread,other,store,engine,feed};
}
// Independent consumer of the documented wire format. Compare all rendered
// values to the original full projection after every operation.
function apply(client,reply) {
  if(!reply.patch) return {cursor:reply.cursor,thread:structuredClone(reply.thread)};
  const p=reply.patch;
  assert.equal(p.threadId,client.thread.id);assert.equal(p.baseCursor,client.cursor);
  const mutate=(target,change)=>{
    for(const key of change.unset || []) delete target[key];
    Object.assign(target,structuredClone(change.set || {}));
    for(const [key,add] of Object.entries(change.append || {})) {
      assert.equal(target[key].length,add.from);
      target[key]+=add.text;
    }
  };
  for(const change of p.steps) {
    const item=client.thread.runs.find(q=>q.id===change.runId).steps.find(s=>s.id===change.stepId);
    assert.equal(item.attempt || 1,change.attempt);mutate(item,change);
  }
  for(const group of p.contexts || []) for(const run of client.thread.runs) {
    if((run.proposalId || '')!==group.proposalId) continue;
    for(const s of run.steps) if(s.provider===group.provider && s.sessionId===group.sessionId) mutate(s,group);
  }
  client.thread.updatedAt=p.updatedAt;
  return {...client,cursor:reply.cursor};
}
const wire=(live,s)=>({runId:live.id,stepId:s.id});

test('the selected step appends only its UTF16 suffix and replaces rewritten output or diff, without reading archived content',()=>{
  const {history,live,thread,engine,feed}=workspace(),first=live.steps[0];
  let client=apply(null,feed.selectedDetail({threadId:thread.id}));
  const old=Object.getOwnPropertyDescriptor(history,'output');
  Object.defineProperty(history,'output',{configurable:true,get(){throw new Error('archived output read during a stream');}});
  first.output+='增';first.diff+='追加🙂';first.detail='实际连接';first.model='new-model';first.effort='low';first.files.push('额外.js');
  thread.updatedAt++;
  const event=feed.change(thread.id,undefined,[wire(live,first)]);
  assert.deepEqual(Object.keys(event).sort(),['revision','thread']);
  const delta=feed.selectedDetail({threadId:thread.id,cursor:client.cursor});
  assert.deepEqual(delta.patch.steps[0],{runId:'now',stepId:'one',attempt:1,
    append:{output:{from:'正文🙂'.length,text:'增'},diff:{from:'+已有\n'.length,text:'追加🙂'}},
    set:{detail:'实际连接',model:'new-model',effort:'low',files:['额外.js']}});
  assert.ok(Buffer.byteLength(JSON.stringify(delta))<1200);
  client=apply(client,delta);
  Object.defineProperty(history,'output',old);
  assert.deepEqual(client.thread,engine.threadDetail(thread.id));
  first.output='工具重写了整行';first.diff='';thread.updatedAt++;
  feed.change(thread.id,undefined,[wire(live,first)]);
  const rewrite=feed.selectedDetail({threadId:thread.id,cursor:client.cursor});
  assert.deepEqual(rewrite.patch.steps[0].set,{output:'工具重写了整行',diff:''});
  assert.equal(rewrite.patch.steps[0].append,undefined);
  assert.deepEqual(apply(client,rewrite).thread,engine.threadDetail(thread.id));
});

test('shared context follows live and past steps, including a rebind between events, and stays scoped to its provider and proposal',()=>{
  const {live,thread,engine,feed}=workspace(),[a,b]=live.steps;
  let client=apply(null,feed.selectedDetail({threadId:thread.id}));
  function update(...steps) {
    thread.updatedAt++;feed.change(thread.id,undefined,steps.map(s=>wire(live,s)));
    const response=feed.selectedDetail({threadId:thread.id,cursor:client.cursor});
    assert.ok(response.patch);client=apply(client,response);
    assert.deepEqual(client.thread,engine.threadDetail(thread.id));
    return response.patch;
  }
  thread.sessionContexts[shared].contextUsage={used:19,capacity:100};
  thread.sessionContexts[shared].canCompact=true;
  assert.deepEqual(update(a).contexts[0],{proposalId:'',provider:'codex',sessionId:'common',set:{contextUsage:{used:19,capacity:100},canCompact:true}});
  // b saw the shared update through the previous group. Its next session
  // happens to report exactly the value b had before that group update.
  b.sessionId='separate';
  thread.sessionContexts[JSON.stringify(['','codex','separate'])]={contextUsage:{used:5,capacity:100},canCompact:false};
  update(b);
  // The provider reports the old session then rotates again before its timer.
  thread.sessionContexts[shared].contextUsage={used:25,capacity:100};
  a.sessionId='fresh';
  const rotated=update(a);
  assert.ok(rotated.steps.find(s=>s.stepId==='one').unset.includes('contextUsage'));
  assert.equal(client.thread.runs[0].steps[0].contextUsage.used,25);
  assert.equal(client.thread.runs[1].steps[0].contextUsage,undefined);
  assert.equal(client.thread.runs[2].steps[0].contextUsage,undefined);
});

test('full responses re-establish the cursor after selection, restart, stale replies, changes of eligibility, attempts or ordinary state',()=>{
  const {live,thread,other,engine,feed}=workspace();
  const read=cursor=>feed.selectedDetail({threadId:thread.id,cursor});
  let received=read();
  feed.change(other.id,undefined,[{runId:'unused',stepId:'unused'}]);
  assert.ok(read(received.cursor).patch);
  received=read(received.cursor);assert.ok(received.thread);
  const selected=feed.selectedDetail({threadId:other.id,cursor:received.cursor});assert.equal(selected.thread.id,other.id);
  received=read(selected.cursor);assert.equal(received.thread.id,thread.id);
  feed.change(other.id,'d:/受控项目/');received=read(received.cursor);assert.ok(received.thread);
  feed.change(thread.id);received=read(received.cursor);assert.ok(received.thread);
  feed.globalChange({roles:[]});received=read(received.cursor);assert.ok(received.thread);
  live.steps[0].attempt++;
  feed.change(thread.id,undefined,[wire(live,live.steps[0])]);received=read(received.cursor);assert.ok(received.thread);
  live.steps[0].state='failed';
  feed.change(thread.id,undefined,[wire(live,live.steps[1])]);received=read(received.cursor);assert.ok(received.thread);
  feed.change(thread.id,undefined,[{runId:'unknown',stepId:'unknown'}]);received=read(received.cursor);assert.ok(received.thread);
  const restored=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({})});
  assert.ok(restored.selectedDetail({threadId:thread.id,cursor:received.cursor}).thread);
  assert.equal(restored.selectedDetail({threadId:'removed',cursor:received.cursor}).thread,null);
  assert.deepEqual(feed.detail({threadId:thread.id}),{revision:feed.revision,thread:engine.threadDetail(thread.id)});
  delete other.project;
  const older=feed.selectedDetail({threadId:other.id});
  assert.doesNotThrow(()=>feed.change(thread.id,project));
  assert.ok(feed.selectedDetail({threadId:other.id,cursor:older.cursor}).patch);
});

async function waitFor(predicate) {
  const deadline=Date.now()+5000;
  while(!predicate()) {if(Date.now()>deadline) throw new Error('受控执行超时');await delay(10);}
}
test('two real engine provider callbacks share one 220 ms window, persist their data, and final receipts cancel pending streaming notices',async t=>{
  const temp=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(temp,'ad-stream-')),project=path.join(dir,'project');
  fs.mkdirSync(project);
  const store=new Store(path.join(dir,'profile','workspace.sqlite')),calls=[],events=[];
  let feed;
  const engine=new Engine(store,{runStep(options){const result=Promise.withResolvers();calls.push({options,result});return result.promise;}},
    (...args)=>{events.push(args);feed?.change(...args);});
  feed=new WorkspaceFeed({engine,globals:()=>({}),automations:()=>({})});
  t.after(async()=>{
    for(const call of calls) call.result.resolve({text:'测试清理完成'});
    await engine.stop();store.close();
    const actual=fs.realpathSync(dir);assert.equal(actual,dir);assert.equal(path.dirname(actual),temp);assert.match(path.basename(actual),/^ad-stream-[A-Za-z0-9]{6}$/);
    fs.rmSync(actual,{recursive:true,force:true});
  });
  const steps=['manager','designer'].map((roleId,i)=>({id:'slot'+i,roleId,kind:'work',goal:'只读执行此项',access:'read',dependsOn:[]}));
  const ids=await engine.dispatchWorkflow({project,workflow:{id:'workflow',name:'双职位',project,text:'分别读取项目',steps}});
  await waitFor(()=>calls.length===2);
  const {thread,run}=engine.resolve(ids);
  let data=apply(null,feed.selectedDetail({threadId:thread.id}));
  events.length=0;
  calls[0].options.onUpdate({text:'第一段',model:'actual-1',sessionId:'simulated',contextUsage:{used:4,capacity:10}});
  calls[1].options.onUpdate({text:'独立答复',diff:'+line'});
  calls[0].options.onUpdate({text:'第一段进展',files:['确认.md']});
  await waitFor(()=>events.some(args=>args.length===3));
  const streamed=events.filter(args=>args.length===3);
  assert.equal(streamed.length,1);
  assert.deepEqual(streamed[0],[thread.id,undefined,run.steps.map(s=>wire(run,s))]);
  const delta=feed.selectedDetail({threadId:thread.id,cursor:data.cursor});
  assert.equal(delta.patch.steps.length,2);data=apply(data,delta);
  assert.deepEqual(data.thread,engine.threadDetail(thread.id));
  assert.equal(JSON.parse(store.db.prepare('SELECT body FROM threads WHERE id=?').get(thread.id).body).runs[0].steps[0].output,'第一段进展');
  calls[1].options.onUpdate({text:'待完成',diff:''});
  for(const [i,call] of calls.entries()) call.result.resolve({text:'最终答复 '+i});
  await waitFor(()=>run.state==='completed' && !engine.active.size);
  const completed=feed.selectedDetail({threadId:thread.id,cursor:data.cursor});
  assert.ok(completed.thread);assert.equal(completed.thread.runs[0].steps[1].diff,'');
  await delay(260);
  assert.equal(events.filter(args=>args.length===3).length,1);
  assert.equal(engine.timers.size,0);
});
