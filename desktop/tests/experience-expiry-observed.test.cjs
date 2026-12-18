'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {captureExperience,bindExperience}=require('../core/experience-context.cjs');

const topic='搜索空结果',healthyTopic='请求异常';
const prompt='分别检查搜索空结果和请求异常提示。';
const ref=({id,scope,version})=>({id,scope,expectedVersion:version});
const versions=items=>Object.fromEntries(items.map(({id,scope,version})=>[id,[scope,version]]));

function plan(store,thread) {
  const run={id:'consumer-run',prompt,roles:[{id:'developer'}],steps:[]};
  captureExperience(store,thread.project,run,thread.id);
  return run;
}

function bind(store,thread,run) {
  return bindExperience(store,thread,run,{roleId:'developer',attempt:1});
}

function sent(store,thread,run=plan(store,thread)) {
  const pending=bind(store,thread,run);
  pending.assertCurrent();
  assert.deepEqual(versions(pending.refs),versions(pending.entries));
  return versions(pending.entries);
}

function fixture(t,expiry) {
  const start=Date.now(),deadline=start+60000;
  let now=start;
  t.mock.method(Date,'now',()=>now);
  const parent=fs.realpathSync(os.tmpdir());
  const root=fs.mkdtempSync(path.join(parent,'ad-exp-observed-'));
  const project=path.join(root,'source'),other=path.join(root,'consumer');
  const file=path.join(root,'workspace.sqlite'),connections=new Set();
  function open() {
    const store=new Store(file);
    connections.add(store);
    return store;
  }
  function close(store) {store.close();connections.delete(store);}
  t.after(()=>{
    for(const store of connections) close(store);
    assert.equal(fs.realpathSync(root),root);
    assert.equal(path.dirname(root),parent);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  for(const dir of [project,other]) fs.mkdirSync(dir);
  const first=open(),source={threadId:'source-thread',runId:'source-round'};
  first.set('project',project);
  first.set('selectedProjectsV1',[project,other]);
  first.save({id:source.threadId,project,title:'本地项目',createdAt:1,updatedAt:2,
    runs:[{id:source.runId,prompt,state:'completed',steps:[{id:'work',kind:'work',access:'write',
      roleId:'developer',roleName:'开发工程师',state:'completed',output:'已完成两种情况的复核。'}]}]});
  function change(store,input) {
    return store.projectExperience.change({project,details:true,confirmed:true,relatedOnly:false,...input}).items;
  }
  function confirm(store,name,expiresAt,prior) {
    const sourceRevision=store.projectExperience.info({project,...source}).source.revision;
    return change(store,{action:'confirm',...source,sourceRevision,roleId:'',topic:name,expiresAt,
      body:prior?'按最新要求核对提示及操作。':'核对相应的提示及操作。',...prior && ref(prior)})
      .find(item=>item.scope==='project' && item.topic===name);
  }
  function publish(item,expiresAt) {
    return change(first,{action:'promote',targetScope:'global',...ref(item),globalConfirmed:true,
      topic:item.topic,body:'核对提示内容，并记录复验结论。',expiresAt})
      .find(row=>row.scope==='global' && row.topic===item.topic);
  }
  const local=confirm(first,topic,expiry==='source'?deadline:null);
  const shared=publish(local,expiry==='global'?deadline:null);
  const healthyLocal=confirm(first,healthyTopic,start+120000);
  const healthy=publish(healthyLocal,start+120000);
  const thread={id:'consumer-thread',project:other,title:'待执行任务',createdAt:3,updatedAt:4,runs:[]};
  thread.runs.push(plan(first,thread));
  first.save(thread);
  assert.deepEqual(sent(first,thread,thread.runs[0]),versions([shared,healthy]));
  const visible=store=>versions(store.projectExperience.info({project:other,details:true}).items);
  return {first,open,close,project,thread,local,shared,healthyLocal,healthy,change,confirm,visible,deadline,source,
    justBeforeExpiry(){now=deadline-1;},expire(){now=deadline;},rollback(){now=start+20000;}};
}

for(const expiry of ['source','global']) {
  test('an observed '+expiry+' expiry still blocks queued and new requests on a second open connection after rollback',t=>{
    const f=fixture(t,expiry),second=f.open();
    const thread=second.threads.get(f.thread.id),old=thread.runs[0];
    const pending=bind(second,thread,old);
    assert.deepEqual(versions(pending.entries),versions([f.shared,f.healthy]));
    f.expire();
    const valid=versions([f.healthy]);
    assert.deepEqual(sent(f.first,f.thread,f.thread.runs[0]),valid);
    f.rollback();
    const local=expiry==='source'?[f.healthyLocal]:[f.local,f.healthyLocal];
    assert.deepEqual({queued:sent(second,thread,old),fresh:sent(second,thread),visible:f.visible(second),
      local:versions(second.projectExperience.confirmedFor(f.project,'developer',{prompt}))},
    {queued:valid,fresh:valid,visible:valid,local:versions(local)});
    assert.throws(()=>pending.assertCurrent(),/经验已变化/);
  });

  test('management sees '+expiry+' expiry before restart and only an explicitly renewed version enters a new plan',t=>{
    const f=fixture(t,expiry);
    f.expire();
    const valid=versions([f.healthy]);
    assert.deepEqual(f.visible(f.first),valid);
    f.close(f.first);
    f.rollback();
    const reopened=f.open(),thread=reopened.threads.get(f.thread.id),old=thread.runs[0];
    const before={visible:f.visible(reopened),queued:sent(reopened,thread,old),fresh:sent(reopened,thread)};
    const update={action:'editGlobal',...ref(f.shared),topic,body:'复查提示和用户可执行的后续操作。',
      globalConfirmed:true,expiresAt:null,reactivate:true};
    if(expiry==='source') {
      const renewed=f.confirm(reopened,topic,null,f.local);
      assert.equal(renewed.version,f.local.version+1);
      assert.deepEqual(f.visible(reopened),valid);
      Object.assign(update,{action:'reconfirmGlobal',targetScope:'global',...ref(renewed),
        globalId:f.shared.id,expectedGlobalVersion:f.shared.version,expectedOriginVersion:f.local.version});
    }
    const next=f.change(reopened,update).find(item=>item.id===f.shared.id);
    assert.equal(next.version,f.shared.version+1);
    assert.deepEqual(sent(reopened,thread,old),valid);
    assert.deepEqual(sent(reopened,thread),versions([next,f.healthy]));
    assert.deepEqual(before,{visible:valid,queued:valid,fresh:valid});
  });
}

test('rolling the clock back after the public version expires cannot turn a pending edit into implicit reactivation',t=>{
  const f=fixture(t,'global');
  const edit={action:'editGlobal',...ref(f.shared),topic,body:'分别检查提示并记录结果。',globalConfirmed:true,expiresAt:null};
  f.expire();
  assert.deepEqual(sent(f.first,f.thread),versions([f.healthy]));
  f.rollback();
  assert.throws(()=>f.change(f.first,edit),/重新启用/);
  assert.deepEqual(f.visible(f.first),versions([f.healthy]));
});

for(const ownership of ['another writer','rolled back savepoint','rejected edit']) {
  test('a time-limited permission stays expired across '+ownership+' without changing the note',t=>{
    const f=fixture(t,'global'),other=f.open();
    const stored=store=>store.db.prepare('SELECT * FROM global_experience_v1 WHERE id=?').get(f.shared.id);
    const before=stored(other);
    const edit={action:'editGlobal',...ref(f.shared),topic,body:'核对实际处理结果。',globalConfirmed:true,expiresAt:null};
    f.first.db.exec('PRAGMA busy_timeout=25');
    if(ownership==='another writer') other.db.exec('BEGIN IMMEDIATE');
    if(ownership==='rolled back savepoint') f.first.db.exec('SAVEPOINT report');
    f.expire();
    try {
      if(ownership==='rejected edit') assert.throws(()=>f.change(f.first,edit),/重新启用/);
      else assert.deepEqual(f.visible(f.first),versions([f.healthy]));
    } finally {
      if(ownership==='another writer') other.db.exec('ROLLBACK');
      if(ownership==='rolled back savepoint') f.first.db.exec('ROLLBACK TO report; RELEASE report');
    }
    f.rollback();
    // No second read or shutdown on the observing connection.
    assert.deepEqual(f.visible(other),versions([f.healthy]));
    assert.deepEqual(stored(other),before);
    const view=other.projectExperience.info({project:f.project,details:true}).items.find(item=>item.id===f.shared.id);
    assert.equal(view.expired,true);
    assert.equal(view.expiresAt,f.deadline);
    assert.equal(view.version,f.shared.version);
    assert.deepEqual(view.conflicts,[]);
    assert.throws(()=>f.change(other,edit),/重新启用/);
    f.close(f.first);f.close(other);
    const reopened=f.open();
    assert.deepEqual(f.visible(reopened),versions([f.healthy]));
    assert.deepEqual(stored(reopened),before);
    assert.equal(reopened.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
}

for(const scope of ['task','role']) test('expired '+scope+' entry cannot shadow a valid topic after a clock rollback',t=>{
  const f=fixture(t,'global'),records=f.first.projectExperience;
  const sourceRevision=records.info({project:f.project,...f.source}).source.revision;
  const {threadId}=f.source;
  const item=f.change(f.first,{action:'confirm',...f.source,sourceRevision,scope,roleId:scope==='task'?'':'developer',
    topic,body:'检查当前场景的异常反馈。',expiresAt:f.deadline}).find(entry=>entry.scope===scope);
  const selected=()=>records.confirmedFor(f.project,'developer',{prompt,threadId}).find(row=>row.topic===topic);
  assert.equal(selected().id,item.id);
  f.expire();
  assert.equal(selected().id,f.local.id);
  f.rollback();
  assert.equal(selected().id,f.local.id);
  const details=records.info({project:f.project,details:true});
  assert.equal(details.items.find(row=>row.id===item.id).expired,true);
  assert.ok(!details.items.some(row=>row.conflicts.includes(item.id)));
  assert.throws(()=>f.change(f.first,{action:'promote',...ref(item),targetScope:'project',
    topic:'另一主题',body:'这是一份旧申请。',expiresAt:null}),/更新|过期/);
});

// Let the real query load a still-valid row. Only advance the clock between
// that read and the decision, regardless of how often either reads the time.
function expireAfterRead(t,f,method) {
  const records=f.first.projectExperience,read=records[method];
  f.justBeforeExpiry();
  t.mock.method(records,method,function(...args) {
    const value=read.apply(this,args);
    f.expire();
    return value;
  },{times:1});
}

for(const expiry of ['source','global']) test('a selected '+expiry+' can expire while checking a later topic',t=>{
  const f=fixture(t,expiry),second=f.open(),records=f.first.projectExperience;
  const pending=bind(f.first,f.thread,f.thread.runs[0]);
  // Force the time-limited topic first without depending on random IDs.
  const globals=records.globals;
  t.mock.method(records,'globals',function() {
    return globals.call(this).map(row=>row.id===f.shared.id?{...row,confirmedAt:f.deadline-2}:row);
  });
  const sourceChecker=records.sourceChecker,seen=[];
  t.mock.method(records,'sourceChecker',function(...args) {
    const check=sourceChecker.apply(this,args);
    return (row,...rest)=>{
      seen.push(row.id);
      if(row.id===f.healthy.id) f.expire();
      return check(row,...rest);
    };
  });
  f.justBeforeExpiry();
  assert.throws(()=>pending.assertCurrent(),/经验已变化/);
  assert.deepEqual(seen.slice(0,2),[f.shared.id,f.healthy.id]);
  f.rollback();
  const thread=second.threads.get(f.thread.id);
  assert.deepEqual(sent(second,thread),versions([f.healthy]));
});

test('expiry between loading the global rows and checking a pending dispatch survives a clock rollback',t=>{
  const f=fixture(t,'global'),second=f.open();
  const pending=bind(f.first,f.thread,f.thread.runs[0]);
  assert.deepEqual(versions(pending.refs),versions([f.shared,f.healthy]));
  expireAfterRead(t,f,'globals');
  assert.throws(()=>pending.assertCurrent(),/经验已变化/);
  f.rollback();
  const thread=second.threads.get(f.thread.id);
  assert.deepEqual(sent(second,thread,thread.runs[0]),versions([f.healthy]));
  assert.deepEqual(sent(second,thread),versions([f.healthy]));
});

test('expiry between loading the global version and rejecting an edit survives both rollbacks',t=>{
  const f=fixture(t,'global'),second=f.open();
  const request={action:'editGlobal',...ref(f.shared),topic,body:'核对提示及异常情况。',globalConfirmed:true,expiresAt:null};
  expireAfterRead(t,f,'ownGlobal');
  assert.throws(()=>f.change(f.first,request),/重新启用/);
  f.rollback();
  assert.throws(()=>f.change(second,request),/重新启用/);
  assert.deepEqual(f.visible(second),versions([f.healthy]));
  const updated=f.change(second,{...request,reactivate:true}).find(item=>item.id===f.shared.id);
  assert.equal(updated.version,f.shared.version+1);
  assert.deepEqual(f.visible(second),versions([updated,f.healthy]));
});
