'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EventReminders}=require('../ui/event-reminders.mjs');
const {projectTeamKey}=require('../core/project-team.cjs');
const first='D:/demo-A/site',second='D:/demo-B/site';
const key=projectTeamKey(second);
const event=(id,changes={})=>({id,project:second,policyVersion:3,count:2,high:1,...changes});
const receive=(q,notice,patch={})=>q.capture({features:{eventSync:true},revision:5,eventNotice:notice,...patch});
const list=(total,version=3,enabled=true)=>({total,policy:{enabled,version}});
const batch=(count,high,version=3)=>({...list(count,version),notice:{count,high},rows:[]});

test('public-only notices survive unrelated frames but require a current public source in the same project',async()=>{
  const q=new EventReminders(),features={eventSync:false,publicEventSync:true};
  const authorized={...batch(2,1),policy:{enabled:true,version:3,publicPull:{url:'https://github.com/demo/sample/pull/1'}}};
  let reads=0;
  const api={eventInbox:query=>{
    assert.deepEqual(query,{project:second,state:'pending',limit:1,noticeId:'public',noticeVersion:3,previousNotices:[]});
    reads++;return authorized;
  }};
  assert.equal(receive(q,event('public'),{features}),true);
  assert.equal(receive(q,null,{features}),false);
  const notice=q.pending.get(key);
  assert.equal(await q.verify(api,first,notice),undefined);
  assert.equal(reads,0);
  assert.deepEqual(await q.verify(api,second,notice),{count:2,high:1});
  assert.equal(reads,1,'同一批的总数和优先数须取自同一次本机读取');
  assert.equal(q.discard(notice),true);
  assert.equal(receive(q,event('public'),{features}),false);
  for(const [id,status] of [['account',batch(2,1)],['paused',{...authorized,policy:{...authorized.policy,enabled:false}}],
    ['stale',{...authorized,policy:{...authorized.policy,version:4}}]]) {
    assert.equal(receive(q,event(id),{features}),true);
    assert.equal(await q.verify({eventInbox:()=>status},second,q.pending.get(key)),undefined);
    assert.equal(q.pending.size,0);
  }
  receive(q,event('pending'),{features});
  assert.equal(receive(q,null,{features:{eventSync:false,publicEventSync:false}}),true);
  assert.equal(q.pending.size,0);
});

test('Project notices survive unrelated frames and merge only unread batches under the same authorization',async()=>{
  const q=new EventReminders();
  const incoming=event('docs',{title:'不应转给其他项目',excerpt:'不得显示的 GitHub 正文'});
  assert.equal(receive(q,incoming),true);
  assert.equal(receive(q,null),false);
  assert.equal(receive(q,event('shop',{project:first})),true);
  assert.equal(receive(q,incoming),false);
  assert.equal(q.pending.size,2);
  const prior=q.pending.get(key);
  assert.deepEqual(prior,{id:'docs',key,revision:5,policyVersion:3,count:2,high:1});
  assert.equal(await q.verify({eventInbox:()=>assert.fail('不应查询另一个项目')},first,prior),undefined);
  receive(q,event('new',{count:1,high:1}));
  assert.equal(q.discard(prior),false);
  const merged=q.pending.get(key);
  assert.equal(merged.count,3);
  assert.equal(merged.high,2);
  const reads=[];
  const result=await q.verify({eventInbox:query=>{reads.push(query);return batch(3,2);}},
    second.toUpperCase()+'/',merged);
  assert.deepEqual(result,{count:3,high:2});
  assert.deepEqual(reads,[{project:second.toUpperCase()+'/',state:'pending',limit:1,
    noticeId:'new',noticeVersion:3,previousNotices:['docs']}]);
  merged.shown=true;
  receive(q,event('after',{count:1,high:0}));
  assert.equal(q.pending.get(key).count,1);
  assert.equal(q.pending.get(key).high,0);
  assert.equal(q.discard(q.pending.get(key)),true);
  assert.equal(receive(q,event('after')),false);
  assert.equal(q.pending.size,1);
});

test('removed and re-added projects, inactive policies and changed physical identities cannot reuse old notifications',async()=>{
  const q=new EventReminders();
  receive(q,event('one'));
  receive(q,null,{removedProjects:[second.toUpperCase()+'/']});
  assert.equal(q.pending.size,0);
  assert.equal(receive(q,event('one')),false);
  for(const [id,data] of [['off',list(4,3,false)],['changed',list(4,4)],['empty',list(0)],['no-policy',{total:1}]]) {
    receive(q,event(id));
    assert.equal(await q.verify({eventInbox:()=>data},second,q.pending.get(key)),undefined);
    assert.equal(q.pending.size,0);
  }
  receive(q,event('high-only',{high:2}));
  assert.equal(await q.verify({eventInbox:query=>list(query.priority?0:9)},second,q.pending.get(key)),undefined);
  assert.equal(q.pending.size,0);
  receive(q,event('more',{policyVersion:8}));
  receive(q,event('outdated',{policyVersion:5}));
  assert.equal(q.pending.get(key).id,'more');
  receive(q,event('updated',{policyVersion:9}));
  assert.equal(q.pending.get(key).count,2);
  receive(q,null,{features:{eventSync:false}});
  assert.equal(q.pending.size,0);
});

test('late reads cannot erase the latest message, and temporarily unavailable local reads keep the pending notification',async()=>{
  const q=new EventReminders();
  receive(q,event('first'));
  const firstNotice=q.pending.get(key);
  const deferred=Promise.withResolvers();
  const reading=q.verify({eventInbox:()=>deferred.promise},second,firstNotice);
  receive(q,event('second',{policyVersion:4}));
  deferred.resolve(list(0));
  assert.equal(await reading,undefined);
  const current=q.pending.get(key);
  assert.equal(current.id,'second');
  const closed=Promise.withResolvers();
  let active=true;
  const previousView=q.verify({eventInbox:()=>closed.promise},second,current,()=>active);
  active=false;
  closed.resolve(list(0));
  assert.equal(await previousView,undefined);
  await assert.rejects(q.verify({eventInbox:async()=>{throw Error('读取失败');}},second,current),/读取失败/);
  assert.equal(q.pending.get(key),current);
  assert.deepEqual(await q.verify({eventInbox:()=>batch(1,1,4)},second,current),{count:1,high:1});
});

test('旧待办总数、异常批次、错误优先级不能代替当前批次的实际数量',async()=>{
  const q=new EventReminders();
  const wrong=[list(5),batch(0,0),batch(3,1),batch(2,0),batch(1,2),batch(1,-1),
    {...batch(1,0),total:5},batch(1.25,1),batch(1,NaN),{...batch(1,1),policy:undefined}];
  for(const [i,response] of wrong.entries()) {
    receive(q,event('batch-'+i));
    assert.equal(await q.verify({eventInbox:()=>response},second,q.pending.get(key)),undefined);
    assert.equal(q.pending.size,0);
  }
});

test('invalid totals, project and policy values do not create reminders',()=>{
  const q=new EventReminders();
  const cases=[{id:''},{project:null},{high:3},{high:-1},{high:NaN},{count:0},{count:'2'},{count:Infinity},
    {policyVersion:null},{policyVersion:-1},{policyVersion:0},{policyVersion:'3'}];
  for(const [i,input] of cases.entries()) assert.equal(receive(q,event('invalid'+i,input)),false);
  assert.equal(q.pending.size,0);
});
