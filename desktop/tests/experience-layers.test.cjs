'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {bindExperience,captureExperience}=require('../core/experience-context.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const topic='搜索空结果',prompt='@开发工程师 请只读核对搜索空结果，禁止二次委派。';
const revised='分别核验搜索结果为空和网络错误两种情况。';
const common='先测试搜索空结果，再核对原来的错误提示。';
const publicText='搜索空结果和请求失败应使用不同的提示。';
const ref=item=>({id:item.id,expectedVersion:item.version,scope:item.scope});
const reference=item=>({id:item.id,version:item.version,scope:item.scope});

function fixture(t,{legacy=false}={}) {
  const parent=fs.realpathSync(os.tmpdir());
  const root=fs.mkdtempSync(path.join(parent,'ad-exp-layers-'));
  const project=path.join(root,'alpha','shop'),other=path.join(root,'beta','shop');
  const file=path.join(root,'workspace.sqlite');
  for(const dir of [project,other]) fs.mkdirSync(dir,{recursive:true});
  if(legacy) {
    const db=new DatabaseSync(file);
    db.exec('CREATE TABLE project_experience_v1 (id TEXT PRIMARY KEY,projectKey TEXT NOT NULL,roleId TEXT NOT NULL,'+
      'topic TEXT NOT NULL,body TEXT NOT NULL,threadId TEXT NOT NULL,runId TEXT NOT NULL,confirmedAt INTEGER NOT NULL,'+
      'version INTEGER NOT NULL,expiresAt INTEGER,retiredAt INTEGER,UNIQUE(projectKey,roleId,topic))');
    db.prepare('INSERT INTO project_experience_v1 VALUES(?,?,?,?,?,?,?,?,?,?,?)')
      .run('old-id',projectTeamKey(project),'',topic,common,'thread-alpha','source-round',Date.now(),1,null,null);
    db.close();
  }
  const source={threadId:'thread-alpha',runId:'source-round'};
  const run={id:source.runId,prompt:'检查商城搜索页面',state:'failed',steps:[
    {id:'writer',roleId:'developer',roleName:'开发工程师',state:'completed',kind:'work',access:'write',output:'本地独有的改动说明'},
    {id:'check',roleId:'reviewer',roleName:'审查员',state:'failed',kind:'review',access:'read',verdict:'fail',attempt:2,
      rawOutput:JSON.stringify({verdict:'fail',summary:'未区分无匹配和异常',checks:['空结果仍然显示错误提示']}),
      attemptHistory:[{attempt:1,verdict:'unverified',state:'failed'}]},
    {id:'fix',state:'completed',kind:'work',roleId:'developer',access:'write',deliveryRemediation:{itemId:'empty'}},
  ],acceptance:{version:1,items:[{id:'empty',text:'无匹配时显示空提示',required:true,kind:'manual'}]},
  deliveryChecks:[{state:'failed',items:[{id:'empty',state:'failed'}]}],
  verifications:[{id:'test',kind:'test',state:'failed',log:'private-log；token=not-public'}]};
  const thread={id:source.threadId,project,runs:[run],createdAt:1,updatedAt:2,title:'私有项目'};
  let store=new Store(file);
  store.set('project',project);
  store.set('selectedProjectsV1',[project,other]);
  store.save(thread);
  const calls=[];
  let engine;
  const fixture={project,other,file,source,run,thread,calls,
    get store(){return store;},get records(){return store.projectExperience;},
    get engine(){
      return engine??=new Engine(store,{runStep:async call=>{
        calls.push(call);
        if(this.runStep) return this.runStep(call);
        call.beforePrompt?.(call.role);
        return {text:'已按要求核对。',sessionId:'session-'+calls.length};
      }});
    },
    async reopen(){
      if(engine) await engine.stop();
      engine=undefined;
      store.close();
      store=new Store(file);
    },
    info(input={}) {return this.records.info({project,details:true,...input});},
    change(input) {return this.records.change({project,details:true,...input});},
    save(patch={}) {
      const metadata=this.info(source).source;
      const input={action:'confirm',confirmed:true,...source,sourceRevision:metadata.revision,topic,body:common,roleId:'',...patch};
      const result=this.change(input);
      return result.items.find(item=>item.topic===input.topic && item.scope===(input.scope || (input.roleId?'role':'project')));
    },
    promote(item,patch={}) {
      const input={action:'promote',targetScope:'global',confirmed:true,globalConfirmed:true,...ref(item),topic,body:publicText,...patch};
      const result=this.change(input);
      return result.items.find(row=>row.scope===input.targetScope && row.topic===input.topic);
    },
    async settle(ids) {
      const {run}=this.engine.resolve(ids);
      const until=Date.now()+5000;
      while(this.engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
        if(Date.now()>=until) throw new Error('等待经验派发结果超时');
        await delay(5);
      }
      return run;
    },
  };
  t.after(async()=>{
    if(engine) await engine.stop();
    store.close();
    assert.equal(fs.realpathSync(root),root);
    assert.equal(path.dirname(root),parent);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:4});
  });
  return fixture;
}

test('task, role, project and global topics resolve in order, scoped to the selected thread and profile',async t=>{
  const f=fixture(t);
  const project=f.save();
  const role=f.save({roleId:'developer',body:'开发职位先确认无匹配分支。'});
  const task=f.save({scope:'task',body:'本次只看无匹配时的文案。'});
  const global=f.promote(project);
  const lookup=(project,roleId,threadId)=>f.records.confirmedFor(project,roleId,{threadId,prompt}).map(reference);
  assert.deepEqual(lookup(f.project,'developer',f.thread.id),[reference(task)]);
  assert.deepEqual(lookup(f.project,'reviewer',f.thread.id),[reference(task)]);
  assert.deepEqual(lookup(f.project,'developer','another'),[reference(role)]);
  assert.deepEqual(lookup(f.project,'reviewer','another'),[reference(project)]);
  assert.deepEqual(lookup(f.other,'developer',f.thread.id),[reference(global)]);
  const items=f.info().items;
  assert.deepEqual(new Set(items.find(item=>item.id===role.id).conflicts),new Set([project.id,task.id,global.id]));
  for(const scope of ['task','role','project','global']) {
    f.change({action:'toggleScope',scope,expectedEnabled:true,enabled:false});
    assert.throws(()=>f.change({action:'toggleScope',scope,expectedEnabled:true,enabled:false}),/开关/);
    const next={task:role,role:project,project:global}[scope];
    assert.deepEqual(lookup(f.project,'developer',f.thread.id),next?[reference(next)]:[]);
    assert.deepEqual(lookup(f.other,'developer','another'),[reference(global)]);
  }
  await f.reopen();
  assert.deepEqual(f.info().scopeEnabled,{task:false,role:false,project:false,global:false});
  assert.deepEqual(lookup(f.project,'developer',f.thread.id),[]);
  assert.deepEqual(f.store.readArchivedThread(f.thread.id),f.thread);
});

test('cross-project reuse needs an explicit second consent and never exposes origin metadata or private content',async t=>{
  const f=fixture(t);
  const item=f.save();
  for(const patch of [{globalConfirmed:false},{globalConfirmed:undefined},{confirmed:false},{expectedVersion:9},{project:f.other},
    {topic:'工作区 C:\\private\\app'}, {body:'参考 src/个人资料.txt'}, {body:'依据 report.md 核对'},
    {body:'用户账号 alice'}, {body:'消息发送到 person@example.com'}, {topic:'GitHub',body:'查看 https://example.org'},
    {body:'密码：保密'}, {body:'Api_key = secret'}, {body:'[DEBUG] raw log'}, {body:'识别 192.168.1.2 的数据'},
    {body:'账号：张三'}, {body:'账号 张三'}, {body:'本轮口令为特别通用'}, {body:'私有项目的规则'},
    {body:'引用 source-round 的记录'}, {body:'本机 shop 规则'}]) assert.throws(()=>f.promote(item,patch));
  assert.throws(()=>f.save({scope:'global'}),/提升/);
  assert.throws(()=>f.save({scope:'unknown'}),/范围/);
  assert.throws(()=>f.save({scope:null}),/范围/);
  assert.throws(()=>f.save({scope:'task',roleId:'developer'}),/范围/);
  assert.deepEqual(f.info({project:f.other}).items,[]);
  const global=f.promote(item);
  assert.notEqual(global.id,item.id);
  assert.throws(()=>f.promote(item),/同主题|提升/);
  const foreign=f.info({project:f.other});
  assert.equal(foreign.items.length,1);
  const [visible]=foreign.items;
  assert.equal(visible.owned,false);
  assert.equal(visible.body,publicText);
  for(const key of ['origin','originId','originVersion','sourceRevision','threadId','runId','roleId','projectKey'])
    assert.equal(Object.hasOwn(visible,key),false,key);
  for(const text of ['alpha','thread-alpha','source-round',common,'private-log',f.thread.title,item.id])
    assert.equal(JSON.stringify(foreign).includes(text),false,text);
  for(const action of ['editGlobal','retire','delete'])
    assert.throws(()=>f.change({action,project:f.other,...ref(global),confirmed:true,globalConfirmed:true,topic,body:revised}),/更新/);
  await f.reopen();
  assert.deepEqual(f.info({project:f.other}).items,[visible]);
  const updated=f.change({action:'editGlobal',...ref(global),confirmed:true,globalConfirmed:true,body:revised,topic})
    .items.find(row=>row.id===global.id);
  assert.equal(updated.version,2);
  assert.equal(f.info({project:f.other}).items[0].body,revised);
  assert.throws(()=>f.change({action:'retire',...ref(global)}),/更新/);
  f.change({action:'retire',...ref(updated)});
  assert.deepEqual(f.info({project:f.other}).items,[]);
  assert.deepEqual(f.records.confirmedFor(f.other,'developer'),[]);
});

test('editing a stopped or expired global version requires separate reactivation consent',async t=>{
  for(const scenario of ['retired','expired after preview']) await t.test(scenario,async t=>{
    const f=fixture(t);
    let now=Date.now();
    t.mock.method(Date,'now',()=>now);
    const original=f.save();
    const live=f.promote(original,{expiresAt:now+60000});
    const read=()=>f.records.confirmedFor(f.other,'developer',{prompt});
    assert.deepEqual(read().map(reference),[reference(live)]);
    const previous=scenario==='retired'?f.change({action:'retire',...ref(live)}).items.find(row=>row.id===live.id):live;
    const preview={action:'editGlobal',...ref(previous),topic,body:revised,expiresAt:null,
      confirmed:true,globalConfirmed:true};
    if(scenario==='expired after preview') now=live.expiresAt;
    assert.deepEqual(read(),[]);
    const before=f.info().items;
    for(const reactivate of [undefined,false,1,'true'])
      assert.throws(()=>f.change({...preview,reactivate}),/重新启用/);
    for(const patch of [{globalConfirmed:false},{confirmed:false},{project:f.other},{expectedVersion:999}])
      assert.throws(()=>f.change({...preview,reactivate:true,...patch}));
    assert.deepEqual(f.info().items,before);
    assert.deepEqual(f.info({project:f.other}).items,[]);
    await f.reopen();
    assert.throws(()=>f.change(preview),/重新启用/);
    const restored=f.change({...preview,reactivate:true}).items.find(row=>row.id===live.id);
    assert.equal(restored.version,previous.version+1);
    assert.equal(restored.retiredAt,null);
    assert.equal(restored.expiresAt,null);
    assert.equal(restored.body,revised);
    assert.deepEqual(read().map(reference),[reference(restored)]);
    assert.throws(()=>f.change({...preview,reactivate:true}),/更新/);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  });
});

function renewal(origin,shared,originVersion,patch={}) {
  return {action:'reconfirmGlobal',targetScope:'global',...ref(origin),globalId:shared.id,
    expectedGlobalVersion:shared.version,expectedOriginVersion:originVersion,
    topic:shared.topic,body:'对搜索空结果和服务异常分别测试，并保留复验依据。',
    confirmed:true,globalConfirmed:true,...patch};
}

test('a revised source needs fresh consent to update its public version, with the original citation and source preserved',async t=>{
  const f=fixture(t);
  const original=f.save({scope:'task'});
  const shared=f.promote(original);
  await f.engine.setProject(f.other);
  const first=await f.engine.send({text:prompt});
  const prior=await f.settle(first);
  assert.equal(prior.state,'completed');
  assert.deepEqual(prior.steps[0].experienceRefs,[reference(shared)]);
  const changed=f.save({...ref(original),body:revised});
  const foreign=()=>f.info({project:f.other}).items;
  assert.deepEqual(foreign(),[]);
  assert.deepEqual(f.records.confirmedFor(f.other,'developer',{prompt}),[]);
  assert.equal(f.info().items.find(row=>row.id===shared.id).sourceAvailable,false);
  assert.throws(()=>f.promote(changed),/同主题|提升/);
  assert.throws(()=>f.change({action:'editGlobal',...ref(shared),topic,body:publicText,
    confirmed:true,globalConfirmed:true}),/来源/);
  const request=renewal(changed,shared,original.version);
  for(const patch of [{globalConfirmed:false},{confirmed:false},{globalConfirmed:undefined},
    {project:f.other},{expectedVersion:original.version},{globalId:original.id},{expectedGlobalVersion:9},
    {expectedOriginVersion:9},{expectedOriginVersion:undefined},{targetScope:'project'},
    {topic:'其他主题'},{body:'引用 private.md 文件'},{body:'私有项目的经验'}])
    assert.throws(()=>f.change({...request,...patch}));
  assert.deepEqual(foreign(),[]);
  const result=f.change(request);
  const updated=result.items.find(item=>item.id===shared.id);
  assert.equal(updated.version,shared.version+1);
  assert.equal(updated.sourceAvailable,true);
  assert.equal(updated.body,request.body);
  assert.equal(result.items.length,2);
  assert.throws(()=>f.change(request),/更新|变化/);
  const source=result.items.find(item=>item.id===original.id);
  assert.equal(source.promoted.originVersion,changed.version);
  assert.equal(source.promoted.version,updated.version);
  assert.equal(source.promoted.id,shared.id);
  assert.deepEqual(source.promoted.history,[{version:shared.version,originVersion:original.version}]);
  await f.reopen();
  assert.deepEqual(f.info().items.find(item=>item.id===original.id).promoted,source.promoted);
  const [visible]=foreign();
  assert.equal(visible.usage.count,1);
  assert.equal(visible.usage.current,0);
  assert.equal(visible.body,request.body);
  assert.deepEqual(f.records.confirmedFor(f.other,'developer',{prompt}).map(reference),[reference(updated)]);
  for(const value of ['promoted','originVersion',original.id,f.source.threadId,common,revised,publicText])
    assert.ok(!JSON.stringify(visible).includes(value),value);
  const second=await f.engine.send({threadId:first.threadId,text:prompt});
  const next=await f.settle(second);
  assert.equal(next.state,'completed');
  assert.deepEqual(next.steps[0].experienceRefs,[reference(updated)]);
  assert.equal(f.calls.at(-1).sessionId,undefined);
  assert.ok(f.calls.at(-1).prompt.includes(request.body));
  assert.ok(!f.calls.at(-1).prompt.includes(publicText));
  assert.equal(foreign()[0].usage.count,2);
  assert.equal(foreign()[0].usage.current,1);
  const history=f.store.readArchivedThread(first.threadId);
  assert.deepEqual(history.runs.find(run=>run.id===first.runId).steps[0].experienceRefs,[reference(shared)]);
  f.change({action:'delete',...ref(changed)});
  assert.deepEqual(foreign(),[]);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM global_experience_sources_v1').get().n,0);
});

test('another client can retire, replace or delete either side without a stale confirmation restoring it',t=>{
  const f=fixture(t);
  const original=f.save();
  const shared=f.promote(original);
  const changed=f.save({...ref(original),body:revised});
  const request=renewal(changed,shared,original.version);
  const second=new Store(f.file);
  const other=input=>second.projectExperience.change({project:f.project,details:true,...input});
  try {
    other({action:'retire',...ref(shared)});
    assert.throws(()=>f.change(request),/更新|变化/);
    const stopped=f.info().items.find(item=>item.id===shared.id);
    const reactivate=renewal(changed,stopped,original.version);
    assert.throws(()=>f.change(reactivate),/重新启用/);
    assert.deepEqual(f.info({project:f.other}).items,[]);
    const activated=f.change({...reactivate,reactivate:true}).items.find(item=>item.id===shared.id);
    assert.equal(activated.retiredAt,null);
    assert.equal(activated.version,stopped.version+1);
    const draft=f.save({...ref(changed),body:'核对不同的搜索分支。'});
    const pending=renewal(draft,activated,changed.version);
    other({action:'retire',...ref(draft)});
    assert.throws(()=>f.change(pending),/更新|变化/);
    const restored=f.save({...ref(draft),expectedVersion:draft.version+1});
    const newer=renewal(restored,activated,changed.version);
    other({action:'delete',...ref(activated)});
    assert.throws(()=>f.change(newer),/更新|变化/);
    assert.throws(()=>f.promote(original),/更新/);
    assert.deepEqual(f.info({project:f.other}).items,[]);
    const replacement=f.promote(restored);
    assert.notEqual(replacement.id,shared.id);
    assert.throws(()=>f.change(newer),/更新|变化/);
    const newest=f.save({...ref(restored),body:revised});
    const final=renewal(newest,replacement,restored.version);
    other({action:'delete',...ref(newest)});
    assert.throws(()=>f.change(final),/更新|变化/);
    assert.deepEqual(f.info({project:f.other}).items,[]);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {second.close();}
});

test('expiry and stale role grants block republishing across workspaces',t=>{
  const f=fixture(t);
  const clock=Date.now();
  t.mock.method(Date,'now',()=>clock);
  const original=f.save({roleId:'developer'});
  const shared=f.promote(original,{expiresAt:clock+1000});
  const changed=f.save({...ref(original),roleId:'developer',body:revised});
  const request=renewal(changed,shared,original.version,{expiresAt:clock+2000});
  Date.now.mock.mockImplementation(()=>clock+1000);
  assert.throws(()=>f.change(request),/重新启用/);
  const second=new Store(f.file);
  try {second.setRoleEnabled('developer',false);} finally {second.close();}
  assert.throws(()=>f.change({...request,reactivate:true}),/权限|职位/);
  assert.deepEqual(f.info({project:f.other}).items,[]);
});

test('unbound legacy notes remain readable without being presented as active conflicts or injected',async t=>{
  const f=fixture(t,{legacy:true});
  const saved=()=>f.store.db.prepare("SELECT * FROM project_experience_v1 WHERE id='old-id'").get();
  const previous=saved();
  assert.equal(previous.sourceRevision,null);
  assert.equal(previous.directoryIdentity,null);
  const role=f.save({roleId:'reviewer',body:revised});
  const before=f.info().items;
  const legacy=before.find(item=>item.id==='old-id');
  assert.equal(legacy.body,common);
  assert.equal(legacy.sourceAvailable,true);
  assert.equal(legacy.needsConfirmation,true);
  assert.deepEqual(legacy.conflicts,[]);
  assert.deepEqual(before.find(item=>item.id===role.id).conflicts,[]);
  const run=await f.settle(await f.engine.send({text:prompt}));
  assert.equal(run.state,'completed');
  assert.equal(run.steps[0].experienceRefs,undefined);
  assert.ok(!f.calls.at(-1).prompt.includes(common));
  await f.reopen();
  assert.deepEqual(saved(),previous);
  assert.equal(f.info().items.find(item=>item.id===legacy.id).body,common);
  const updated=f.save({...ref(legacy)});
  const active=f.info().items;
  assert.equal(updated.needsConfirmation,undefined);
  assert.deepEqual(active.find(row=>row.id===role.id).conflicts,[legacy.id]);
  assert.deepEqual(active.find(row=>row.id===legacy.id).conflicts,[role.id]);
  const next=await f.settle(await f.engine.send({text:prompt}));
  assert.deepEqual(next.steps[0].experienceRefs,[reference(updated)]);
  assert.ok(f.calls.at(-1).prompt.includes(common));
  f.change({action:'toggleScope',scope:'project',enabled:false,expectedEnabled:true});
  assert.ok(f.info().items.every(item=>!item.conflicts.length));
});

test('legacy tables migrate in place and support explicit task to project promotion without changing the source record',async t=>{
  const f=fixture(t,{legacy:true});
  const old=f.records.list(f.project)[0];
  assert.equal(old.id,'old-id');
  assert.equal(f.info().items[0].needsConfirmation,true);
  assert.equal(f.records.confirmedFor(f.project,'developer')[0].body,common);
  assert.throws(()=>f.promote(old),/来源/);
  const bound=f.save({...ref(old),body:revised});
  assert.equal(bound.version,2);
  assert.equal(bound.needsConfirmation,undefined);
  const task=f.save({scope:'task',topic:'补测',body:'复验错误提示。'});
  const project=f.promote(task,{targetScope:'project',topic:'补测',body:'重新检查错误提示。'});
  assert.notEqual(project.id,task.id);
  assert.deepEqual(f.info().items.find(row=>row.id===task.id).body,task.body);
  assert.throws(()=>f.promote(task,{targetScope:'project',topic:' 补 测 '}),/同主题/);
  assert.throws(()=>f.promote(project,{targetScope:'task'}),/更大/);
  await f.reopen();
  assert.equal(f.info().items.length,3);
  assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual(f.store.readArchivedThread(f.thread.id),f.thread);
  f.records.extended=false;
  assert.equal(f.info().scopeEnabled,undefined);
  assert.equal(f.info().items.length,2);
  assert.throws(()=>f.save({scope:'task',topic:'未开放'}),/范围/);
  assert.throws(()=>f.promote(project),/操作/);
});

test('replacing a directory at the same path invalidates previews, local references and every derived global reference',async t=>{
  const f=fixture(t);
  const original=f.save();
  const task=f.save({scope:'task',body:revised});
  const shared=f.promote(task);
  const before=f.info(f.source).source.revision;
  const consume=()=>f.records.confirmedFor(f.other,'developer',{prompt}).map(reference);
  assert.deepEqual(consume(),[reference(shared)]);
  const root=fs.realpathSync(path.dirname(f.file));
  assert.equal(fs.realpathSync(f.project),path.join(root,'alpha','shop'));
  const prior=path.join(root,'alpha','archived-shop');
  assert.equal(fs.existsSync(prior),false);
  fs.renameSync(f.project,prior);
  fs.mkdirSync(f.project);
  assert.deepEqual(consume(),[]);
  assert.deepEqual(f.records.confirmedFor(f.project,'developer',{prompt,threadId:f.thread.id}),[]);
  assert.deepEqual(f.records.confirmedFor(f.project,'developer',{prompt}),[]);
  const current=f.info(f.source);
  assert.notEqual(current.source.revision,before);
  assert.ok(current.items.every(item=>!item.sourceAvailable));
  for(const privateBody of [common,revised]) assert.ok(!JSON.stringify(current).includes(privateBody));
  assert.throws(()=>f.save({topic:'失效预览',sourceRevision:before}),/来源/);
  assert.throws(()=>f.save({...ref(original),body:'不能更新旧项目。'}),/更新/);
  assert.throws(()=>f.promote(original),/来源/);
  await f.reopen();
  assert.deepEqual(consume(),[]);
  assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('generic read and write suggestions summarize the permission of a completed task without copying its output',async t=>{
  const f=fixture(t);
  const ids=await f.engine.send({threadId:f.thread.id,text:prompt});
  const round=await f.settle(ids);
  const read=f.info(ids).candidates;
  assert.equal(read[0].kind,'read-task');
  assert.equal(read[0].stepId,round.steps[0].id);
  assert.doesNotMatch(JSON.stringify(read),/已按要求核对/);
  assert.equal(f.info().items.length,0);
  const run={id:'completed-write',state:'completed',steps:[{id:'step-w',kind:'work',state:'completed',
    roleId:'developer',access:'write',output:'不应出现在候选的正文'}]};
  f.thread.runs.push(run);
  f.store.save(f.thread);
  const write=f.info({threadId:f.thread.id,runId:run.id}).candidates;
  assert.equal(write[0].kind,'write-task');
  assert.doesNotMatch(JSON.stringify(write),/不应出现在候选/);
  assert.equal(f.records.confirmedFor(f.project,'developer').length,0);
});

test('candidates use structured evidence only and bind the edited confirmation to its exact source revision',t=>{
  const f=fixture(t);
  const first=f.info(f.source);
  assert.deepEqual(first.candidates.map(item=>item.kind),['review','proof','repair','delivery','verification']);
  assert.match(first.candidates[0].body,/空结果仍然显示错误提示/);
  assert.equal(first.candidates[0].attempt,2);
  assert.equal(first.candidates[1].attempt,1);
  assert.match(first.candidates[2].body,/无匹配时显示空提示/);
  assert.doesNotMatch(JSON.stringify(first.candidates),/private-log|not-public|本地独有/);
  assert.deepEqual(f.records.list(f.project),[]);
  assert.throws(()=>f.save({candidateId:'other'}),/候选/);
  const edited=f.save({candidateId:first.candidates[0].id,body:revised,topic:'搜索分支'});
  assert.equal(edited.body,revised);
  assert.equal(edited.relatedOnly,true);
  assert.equal(edited.candidate,'审查退回');
  f.run.steps[1].rawOutput=JSON.stringify({verdict:'fail',summary:'token: do-not-copy',checks:['C:\\private\\secret.md']});
  f.run.acceptance.items[0].text='alice@example.com';
  f.store.save(f.thread);
  const latest=f.info(f.source);
  assert.doesNotMatch(JSON.stringify(latest.candidates),/do-not-copy|private|alice|example\.com/);
  assert.equal(latest.items[0].sourceAvailable,false);
  assert.throws(()=>f.save({candidateId:first.candidates[0].id,sourceRevision:first.source.revision,topic:'另存'}),/来源/);
  assert.deepEqual(f.records.confirmedFor(f.project,'developer'),[]);
});

test('relevance selection includes an older matching topic before the eight-item limit and omits unrelated topics',t=>{
  const f=fixture(t);
  const first=f.save({relatedOnly:true});
  f.save({relatedOnly:true,topic:'网络',body:'核对离线同步期间的写入权。'});
  for(let i=0;i<10;i++) f.save({relatedOnly:true,topic:'排版'+i,body:'调整海报字号和颜色。'});
  const select=text=>f.records.confirmedFor(f.project,'developer',{prompt:text});
  assert.deepEqual(select(prompt).map(reference),[reference(first)]);
  assert.equal(select('优化海报排版字号').length,8);
  assert.deepEqual(select('修改订单通知'),[]);
  assert.equal(select('核对离线同步').length,1);
  f.save({relatedOnly:true,topic:'SQLite',body:'核对归档记录。'});
  assert.equal(select('Check sqlite rollback')[0].topic,'SQLite');
  const automatic=f.save({topic:'编码约定',body:'遵循现有约定。'});
  assert.deepEqual(select('修改订单通知').map(reference),[reference(automatic)]);
});

test('invalidated sources, disabled roles, expiry and deletion revoke derived global content immediately',async t=>{
  const f=fixture(t);
  const clock=Date.now();
  t.mock.method(Date,'now',()=>clock);
  const local=f.save({roleId:'developer',expiresAt:clock+1000});
  const shared=f.promote(local);
  const read=()=>f.records.confirmedFor(f.other,'manager',{prompt});
  assert.deepEqual(read().map(reference),[reference(shared)]);
  f.store.setRoleEnabled('developer',false);
  assert.deepEqual(read(),[]);
  f.store.setRoleEnabled('developer',true);
  assert.equal(read().length,1);
  f.run.state='running';
  assert.deepEqual(read(),[]);
  f.run.state='failed';
  assert.equal(read().length,1);
  Date.now.mock.mockImplementation(()=>clock+1000);
  assert.deepEqual(read(),[]);
  await f.reopen();
  assert.deepEqual(read(),[]);
  const replaced=f.save({...ref(local),roleId:'developer',body:revised});
  assert.deepEqual(read(),[]);
  assert.equal(f.info().items.find(item=>item.id===shared.id).sourceAvailable,false);
  f.change({action:'delete',...ref(replaced)});
  assert.equal(f.info().items.length,0);
  assert.equal(f.store.db.prepare('SELECT COUNT(*) AS n FROM global_experience_v1').get().n,0);
});

test('actual dispatch and retry preserve permission, scope and anonymous historical reference counts across restarts',async t=>{
  const f=fixture(t);
  const task=f.save({scope:'task',body:revised});
  const shared=f.promote(task);
  const a=await f.engine.send({threadId:f.thread.id,text:prompt});
  const same=await f.settle(a);
  assert.equal(same.state,'completed',same.error);
  assert.equal(f.calls[0].role.access,'read');
  assert.match(f.calls[0].prompt,/本任务/);
  assert.ok(f.calls[0].prompt.includes(revised));
  assert.deepEqual(same.steps[0].experienceRefs,[reference(task)]);
  await f.engine.setProject(f.other);
  f.runStep=async call=>{
    call.beforePrompt(call.role);
    call.onUpdate({sessionId:'retired-session'});
    throw new Error('模拟中断');
  };
  const b=await f.engine.send({text:prompt});
  const failed=await f.settle(b);
  assert.equal(failed.state,'failed');
  assert.equal(f.calls[1].role.access,'read');
  assert.ok(f.calls[1].prompt.includes(publicText));
  for(const text of [revised,'thread-alpha','source-round','private-log',task.id])
    assert.ok(!f.calls[1].prompt.includes(text),text);
  assert.deepEqual(failed.steps[0].experienceRefs,[reference(shared)]);
  const foreign=f.info({project:f.other}).items[0];
  assert.equal(foreign.usage.count,1);
  assert.equal(foreign.usage.last.threadId,b.threadId);
  assert.equal(foreign.usage.last.attempt,1);
  assert.equal(f.info().items.find(item=>item.id===shared.id).usage.count,0);
  await f.reopen();
  f.change({action:'retire',...ref(shared)});
  f.runStep=undefined;
  f.engine.retry({...b,stepId:failed.steps[0].id,expectedAttempt:1});
  const retried=await f.settle(b);
  assert.equal(retried.state,'completed',retried.error);
  assert.equal(f.calls[2].sessionId,undefined);
  assert.ok(!f.calls[2].prompt.includes(publicText));
  const archive=f.store.readArchivedThread(b.threadId);
  assert.ok(!JSON.stringify(archive).includes(publicText));
  assert.deepEqual(archive.runs[0].steps[0].attemptHistory[0].experienceRefs,[reference(shared)]);
  assert.equal(archive.runs[0].steps[0].experienceRefs,undefined);
});

test('a newly disabled scope cancels a pending submission and prevents an old review session from resuming',t=>{
  const f=fixture(t);
  const item=f.save({scope:'task'});
  const step={roleId:'developer',sessionId:'old-session',attempt:1};
  const run={roles:[{id:'developer'}],prompt,steps:[step]};
  captureExperience(f.store,f.project,run,f.thread.id);
  const binding=bindExperience(f.store,f.thread,run,step);
  assert.deepEqual(binding.refs,[reference(item)]);
  step.experienceRefs=binding.refs;
  f.change({action:'toggleScope',scope:'task',enabled:false,expectedEnabled:true});
  assert.throws(()=>binding.assertCurrent(),/经验已变化/);
  assert.equal(step.experienceRefs,undefined);
  assert.equal(step.sessionId,'');
  Object.assign(step,{attempt:2,sessionId:'old-session',attemptHistory:[{experienceRefs:[reference(item)]}]});
  assert.throws(()=>bindExperience(f.store,f.thread,run,step,{record:{}}),/重新发起审查/);
  assert.equal(step.sessionId,'');
  assert.equal(step.freshSessionAttempt,2);
});
