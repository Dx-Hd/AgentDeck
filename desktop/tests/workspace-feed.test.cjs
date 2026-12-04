'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs');

function fixture() {
  const store={threads:new Map()},calls={detail:[],index:0,globals:0,automation:0};
  for(const id of ['old','current']) store.threads.set(id,{id,title:id,project:'D:/示例',
    runs:[{id:'run-'+id,state:'running',steps:[{roleId:'dev',output:'保存在 '+id+' 里的正文',diff:'仅供详情'}]}]});
  const summary=id=>{const thread=store.threads.get(id);return thread?{id,title:thread.title,project:thread.project,active:thread.runs[0].state==='running'}:null;};
  const engine={store,threadIndex(){calls.index++;return [...store.threads.keys()].map(summary);},threadSummary:summary,
    threadDetail(id){calls.detail.push(id);return store.threads.get(id) || null;}};
  const feed=new WorkspaceFeed({engine,globals(){calls.globals++;return {project:'D:/示例',roles:['dev']};},
    automations(){calls.automation++;return {rules:[{id:'morning'}]};}});
  return {store,calls,feed};
}

test('initial sidebar, individual changes and selected details read only the data needed by the window',()=>{
  const {feed,store,calls}=fixture();
  const initial=feed.state();
  assert.equal(initial.revision,0);assert.equal(initial.threads.length,2);assert.doesNotMatch(JSON.stringify(initial),/正文|仅供详情/);
  const changed=feed.change('current');
  assert.equal(changed.thread.id,'current');assert.equal(changed.refreshProject,'D:/示例');
  assert.doesNotMatch(JSON.stringify(changed),/正文|仅供详情|old/);
  store.threads.get('current').runs[0].steps[0].output+='还在输出';
  const streamed=feed.change('current');
  assert.deepEqual(Object.keys(streamed).sort(),['revision','thread']);
  assert.deepEqual(calls,{detail:[],index:1,globals:1,automation:0});
  const full=feed.detail({threadId:'old'});
  assert.match(JSON.stringify(full),/old 里的正文/);
  assert.equal(full.revision,streamed.revision);assert.deepEqual(calls.detail,['old']);
  assert.equal(feed.detail({threadId:'gone'}).thread,null);
  assert.throws(()=>feed.detail({threadId:0}),/请选择/);
  store.threads.delete('old');assert.equal(feed.change('old').removedThreadId,'old');
  assert.equal(feed.change().globals.project,'D:/示例');
});

test('automation status and recovery events refresh the overview without rebuilding it on each token',()=>{
  const {feed,store,calls}=fixture(),run=store.threads.get('current').runs[0];
  run.source={kind:'automation',id:'morning'};
  assert.equal(feed.change('current').globals.automations.rules[0].id,'morning');
  run.steps[0].output='new token';assert.equal(feed.change('current').globals,undefined);
  run.recovery={used:1,events:[{status:'reserved'}]};
  assert.ok(feed.change('current').globals);
  run.recovery.events[0].status='completed';assert.ok(feed.change('current').globals);
  run.state='completed';assert.equal(feed.change('current').refreshProject,'D:/示例');
  assert.equal(feed.change('current','D:/显式项目').refreshProject,'D:/显式项目');
  assert.deepEqual(calls,{detail:[],index:0,globals:0,automation:4});
  Object.assign(run.steps[0],{id:'reply',state:'completed'});
  assert.ok(feed.change('current').globals);
  const verification={kind:'test',scriptId:'node:test',state:'failed'};
  run.verifications=[verification];
  assert.ok(feed.change('current').globals);
  run.verifications.push({...verification,state:'passed'});
  assert.ok(feed.change('current').globals);
});
