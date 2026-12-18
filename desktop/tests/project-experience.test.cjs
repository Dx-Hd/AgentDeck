'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

function fixture(context) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-experience-'));
  const project=path.join(root,'one','shop'),other=path.join(root,'two','shop');
  for(const folder of [project,other]) fs.mkdirSync(folder,{recursive:true});
  const db=path.join(root,'legacy.sqlite');
  const legacy=new DatabaseSync(db);
  legacy.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  const source={project,id:'thread',runs:[{id:'run',state:'failed',steps:[{roleId:'developer'}]}]};
  legacy.prepare('INSERT INTO threads VALUES(?,?)').run(source.id,JSON.stringify(source));
  legacy.close();
  let store=new Store(db);
  context.after(()=>{
    store.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  const input={confirmed:true,threadId:'thread',runId:'run',topic:'商城验收',body:'逐项检查网络错误和空结果。'};
  const ref={project,threadId:input.threadId,runId:input.runId};
  return {store,project,other,source,input,ref,db,reopen(){store.close();store=new Store(db);return store;}};
}

test('project experience opens old databases, isolates paths and resolves role overrides by stable ID',context=>{
  const {store,project,other,source,input,reopen}=fixture(context);
  const records=store.projectExperience;
  assert.deepEqual(records.list(project),[]);
  assert.throws(()=>records.confirm(other,input),/来源/);
  const common=records.confirm(project,input);
  assert.throws(()=>records.confirm(project,input),/同主题/);
  const specific=records.confirm(project,{...input,roleId:'developer',body:'先写两个独立用例。'});
  assert.deepEqual(records.confirmedFor(project,'reviewer'),[common]);
  assert.deepEqual(records.confirmedFor(project,'developer'),[specific]);
  assert.deepEqual(records.list(other),[]);
  assert.throws(()=>records.withdraw(other,{id:common.id,expectedVersion:1},'delete'),/更新/);
  store.persistRole({...store.roles.find(role=>role.id==='developer'),name:'商城开发'});
  assert.deepEqual(records.confirmedFor(project,'developer'),[specific]);
  store.setRoleEnabled('developer',false);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  const restored=reopen();
  assert.deepEqual(restored.readArchivedThread(source.id),source);
  assert.equal(restored.projectExperience.list(project).length,2);
  assert.deepEqual(restored.projectExperience.confirmedFor(project,'developer'),[]);
  restored.setRoleEnabled('developer',true);
  assert.deepEqual(restored.projectExperience.confirmedFor(project,'developer'),[specific]);
});

test('experience rejects implicit saves and credentials; withdrawal and deletion require current version',context=>{
  const {store,project,input,reopen}=fixture(context);
  const records=store.projectExperience;
  for(const patch of [{confirmed:false},{roleId:'unknown'},{roleId:'reviewer'},{runId:'missing'},
    {body:'Authorization: abc'},{body:'api_key=secret'},{body:'日志\n详情'},{body:'字'.repeat(401)},{expiresAt:1}])
    assert.throws(()=>records.confirm(project,{...input,...patch}));
  const {id}=records.confirm(project,input);
  const edit={...input,id,expectedVersion:1,body:'仅退回已确认的失败项。'};
  assert.equal(records.confirm(project,edit).version,2);
  assert.throws(()=>records.confirm(project,edit),/更新/);
  assert.throws(()=>records.withdraw(project,edit,'delete'),/更新/);
  records.withdraw(project,{id,expectedVersion:2},'retire');
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  const restored=reopen().projectExperience;
  assert.deepEqual(restored.confirmedFor(project,'developer'),[]);
  assert.equal(restored.list(project)[0].version,3);
  restored.withdraw(project,{id,expectedVersion:3},'delete');
  assert.deepEqual(reopen().projectExperience.list(project),[]);
});

test('expired project experience remains manageable but no longer matches a new task',context=>{
  const {store,project,input}=fixture(context);
  const records=store.projectExperience;
  const now=Date.now();
  context.mock.method(Date,'now',()=>now);
  records.confirm(project,{...input,expiresAt:now+1000});
  assert.equal(records.confirmedFor(project,'developer').length,1);
  Date.now.mock.mockImplementation(()=>now+1000);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  assert.equal(records.list(project).length,1);
});

test('the 4.1a table migrates in place and binds the next explicit confirmation to the current source',context=>{
  const {store,project,input,reopen}=fixture(context);
  const existing=store.projectExperience.confirm(project,input);
  store.db.exec('ALTER TABLE project_experience_v1 DROP COLUMN sourceRevision');
  const restored=reopen();
  const records=restored.projectExperience;
  assert.deepEqual(records.confirmedFor(project,'developer'),[existing]);
  const {source}=records.info({project,threadId:input.threadId,runId:input.runId});
  records.change({...input,project,action:'confirm',roleId:'',id:existing.id,expectedVersion:1,
    sourceRevision:source.revision,body:'按本轮交付重新确认。'});
  const revised=restored.readArchivedThread(input.threadId);
  revised.runs[0].state='completed';
  restored.save(revised);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  assert.equal(reopen().projectExperience.info({project}).items[0].sourceAvailable,false);
});

test('experience preview only exposes the selected delivery and project role choices without saving',context=>{
  const {store,project,source,ref,input}=fixture(context);
  const records=store.projectExperience;
  const run=source.runs[0];
  Object.assign(run,{prompt:'检查商城\n 搜索',state:'completed',steps:[
    {roleId:'developer',state:'completed',output:'完整交付原文'},
    {roleId:'reviewer',state:'completed'},{roleId:'developer',state:'completed'},
    {roleId:'designer',state:'skipped'},
  ]});
  store.save(source);
  store.saveProjectTeam(project,{roleIds:['developer','designer']});
  const preview=records.info(ref);
  const {revision}=preview.source;
  assert.ok(typeof revision==='string' && revision.length);
  assert.deepEqual(preview,{enabled:true,items:[],
    roles:store.projectRoles(project).map(({id,name,enabled})=>({id,name,enabled})),
    source:{threadId:source.id,runId:run.id,title:'检查商城 搜索',roleIds:['developer','reviewer'],revision}});
  const save={...input,project,action:'confirm',roleId:'developer',sourceRevision:revision};
  for(const patch of [{confirmed:1},{confirmed:undefined},{roleId:'designer'},{roleId:'reviewer'},
    {roleId:undefined},{sourceRevision:undefined},{sourceRevision:'old'},{action:'replace'},{body:'token: secret'}])
    assert.throws(()=>records.change({...save,...patch}));
  assert.deepEqual(records.info({project}),{enabled:true,items:[],roles:preview.roles});
  const saved=records.change(save);
  const [item]=records.list(project);
  assert.deepEqual(saved,{enabled:true,items:[{...item,sourceAvailable:true}],roles:preview.roles});
  assert.equal(Object.hasOwn(item,'sourceRevision'),false);
  assert.equal(item.scope,'role');
  assert.equal(item.version,1);
  assert.deepEqual(store.readArchivedThread(source.id),source);
  assert.throws(()=>records.change(save),/同主题/);
  store.saveProjectTeam(project,{roleIds:['reviewer']});
  assert.throws(()=>records.change({...save,id:item.id,expectedVersion:1}),/职位/);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
});

test('management requires a known available directory and refuses partial or cross-project sources',context=>{
  const {store,project,other,ref,db,input}=fixture(context);
  const records=store.projectExperience;
  const {revision}=records.info(ref).source;
  const toggle={action:'toggle',enabled:false,expectedEnabled:true};
  assert.throws(()=>records.info({project:other}),/工作台/);
  assert.throws(()=>records.change({...toggle,project:other}),/工作台/);
  assert.throws(()=>records.info({project:'shop'}),/项目文件夹/);
  store.set('selectedProjectsV1',[other,db]);
  assert.equal(records.info({project:other}).enabled,true);
  assert.throws(()=>records.info({project:db}),/文件夹/);
  for(const patch of [{threadId:undefined},{runId:undefined},{threadId:null},{runId:''},{project:other},{runId:'missing'}])
    assert.throws(()=>records.info({...ref,...patch}),/来源/);
  const save={...input,project,action:'confirm',roleId:'',sourceRevision:revision};
  assert.throws(()=>records.change({...save,project:other}),/来源/);
  const [item]=records.change(save).items;
  for(const action of ['retire','delete'])
    assert.throws(()=>records.change({project:other,action,id:item.id,expectedVersion:1}),/更新/);
  assert.deepEqual(records.info({project:other}).items,[]);
  store.set('removedProjectsV1',[projectTeamKey(project)]);
  assert.throws(()=>records.info(ref),/删除/);
  assert.throws(()=>records.change({...toggle,project}),/删除/);
  assert.throws(()=>records.change({project,action:'delete',id:item.id,expectedVersion:1}),/删除/);
  assert.throws(()=>records.confirmedFor(project,'developer'),/删除/);
});

test('experience edits bind the original scope, topic, source and current version across all actions',context=>{
  const {store,project,source,ref,input,reopen}=fixture(context);
  const records=store.projectExperience;
  source.runs.push({...source.runs[0],id:'second'});
  store.save(source);
  const sourceRevision=records.info(ref).source.revision;
  const save={...input,action:'confirm',roleId:'',project,sourceRevision};
  const [{id}]=records.change(save).items;
  const edit={...save,id,expectedVersion:1,body:'核对重试后的结果。',expiresAt:Date.now()+60000};
  const second=records.info({...ref,runId:'second'}).source;
  for(const patch of [{topic:'新主题'},{roleId:'developer'},{expectedVersion:undefined},
    {id:undefined},{runId:second.runId,sourceRevision:second.revision}])
    assert.throws(()=>records.change({...edit,...patch}),/更新/);
  const [updated]=records.change(edit).items;
  assert.deepEqual([updated.version,updated.body,updated.expiresAt],[2,edit.body,edit.expiresAt]);
  assert.throws(()=>records.change(edit),/更新/);
  const retire={project,id,action:'retire',expectedVersion:2};
  const [retired]=records.change(retire).items;
  assert.equal(retired.version,3);
  assert.ok(retired.retiredAt);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  assert.throws(()=>records.change(retire),/更新/);
  assert.throws(()=>records.change({...retire,action:'delete'}),/更新/);
  const [restored]=records.change({...edit,expectedVersion:3}).items;
  assert.equal(restored.retiredAt,null);
  assert.equal(restored.version,4);
  const remove={project,id,action:'delete',expectedVersion:4};
  assert.deepEqual(records.change(remove).items,[]);
  assert.throws(()=>records.change(remove),/更新/);
  assert.deepEqual(reopen().projectExperience.info({project}).items,[]);
});

test('later rounds keep earlier references while a revised delivery invalidates previews and saved references',context=>{
  const {store,project,source,ref,input,reopen}=fixture(context);
  const records=store.projectExperience;
  const run=source.runs[0];
  run.steps[0].output='初次结果';
  store.save(source);
  const sourceRevision=records.info(ref).source.revision;
  const save={...input,project,action:'confirm',roleId:'developer',sourceRevision};
  const [{id}]=records.change(save).items;
  source.runs.push({id:'next',state:'completed',steps:[]});
  source.updatedAt=Date.now();
  store.save(source);
  assert.equal(records.info(ref).source.revision,sourceRevision);
  assert.equal(records.confirmedFor(project,'developer')[0].id,id);
  run.steps[0].output='新的结果';
  store.save(source);
  assert.notEqual(records.info(ref).source.revision,sourceRevision);
  assert.throws(()=>records.change({...save,topic:'另一主题'}),/来源/);
  assert.throws(()=>records.change({...save,id,expectedVersion:1}),/来源/);
  assert.deepEqual(records.confirmedFor(project,'developer'),[]);
  const restored=reopen().projectExperience;
  assert.equal(restored.info({project}).items[0].sourceAvailable,false);
  assert.deepEqual(restored.confirmedFor(project,'developer'),[]);
  for(const state of ['running','interrupted','cancelled']) {
    run.state=state;
    restored.store.save(source);
    assert.throws(()=>restored.info(ref),/来源/);
  }
  source.runs.shift();
  restored.store.save(source);
  assert.throws(()=>restored.info(ref),/来源/);
  assert.equal(restored.change({project,id,action:'retire',expectedVersion:1}).items[0].sourceAvailable,false);
  assert.deepEqual(restored.change({project,id,action:'delete',expectedVersion:2}).items,[]);
});

test('the independent project switch checks the last read value across connections and survives reopen',context=>{
  const {store,project,other,db,input,reopen}=fixture(context);
  store.set('selectedProjectsV1',[project,other]);
  const records=store.projectExperience;
  const item=records.confirm(project,input);
  const disable={project,action:'toggle',enabled:false,expectedEnabled:true};
  assert.equal(records.enabled(project),true);
  const concurrent=new Store(db);
  try {
    for(const patch of [{enabled:'false'},{expectedEnabled:undefined},{expectedEnabled:1},{expectedEnabled:false}])
      assert.throws(()=>records.change({...disable,...patch}),/开关/);
    const disabled=records.change(disable);
    assert.equal(disabled.enabled,false);
    assert.deepEqual(disabled.items,[{...item,sourceAvailable:true}]);
    assert.equal(concurrent.projectExperience.enabled(project),false);
    assert.throws(()=>concurrent.projectExperience.change(disable),/更新/);
    assert.equal(concurrent.projectExperience.enabled(other),true);
    assert.deepEqual(records.confirmedFor(project,'developer'),[]);
    assert.deepEqual(records.confirmedGroups(project,store.roles),[]);
  } finally {
    concurrent.close();
  }
  const restored=reopen().projectExperience;
  assert.equal(restored.info({project}).enabled,false);
  assert.equal(restored.info({project:other}).enabled,true);
  restored.change({...disable,project:other});
  assert.equal(restored.change({...disable,enabled:true,expectedEnabled:false}).enabled,true);
  assert.deepEqual(restored.confirmedFor(project,'developer'),[item]);
  assert.equal(reopen().projectExperience.enabled(other),false);
});

test('group capture shares one source read and excludes disabled, duplicate, empty and foreign roles',context=>{
  const {store,project,other,input}=fixture(context);
  const records=store.projectExperience;
  store.saveProjectTeam(project,{roleIds:['developer','reviewer']});
  const roles=[{id:'reviewer'},{id:'designer'},{id:'developer'},{id:'manager',enabled:false},
    {id:'missing'},{id:'developer'}];
  const roleRead=context.mock.method(store,'projectRoles');
  const sourceRead=context.mock.method(store,'readArchivedThread');
  assert.deepEqual(records.confirmedGroups(project,roles),[]);
  assert.equal(roleRead.mock.callCount(),0);
  assert.equal(sourceRead.mock.callCount(),0);
  const specific=records.confirm(project,{...input,roleId:'developer'});
  assert.deepEqual(records.confirmedGroups(project,roles),[['developer',[specific]]]);
  const common=records.confirm(project,input);
  const shared=records.confirm(project,{...input,topic:'验收流程'});
  roleRead.mock.resetCalls();
  sourceRead.mock.resetCalls();
  const groups=records.confirmedGroups(project,roles);
  assert.equal(roleRead.mock.callCount(),1);
  assert.equal(sourceRead.mock.callCount(),1);
  assert.deepEqual(groups,[['reviewer',records.confirmedFor(project,'reviewer')],['developer',[specific,shared]]]);
  assert.ok(groups[0][1].some(item=>item.id===common.id));
  assert.deepEqual(records.confirmedGroups(other,roles),[]);
  store.setRoleEnabled('developer',false);
  assert.deepEqual(records.confirmedGroups(project,roles),[groups[0]]);
});

test('each role gets up to eight usable topics after overrides, expiration, withdrawal and source loss',context=>{
  const {store,project,input,source}=fixture(context);
  const records=store.projectExperience;
  let now=Date.now();
  context.mock.method(Date,'now',()=>now);
  const specific=records.confirm(project,{...input,roleId:'developer',topic:'主题9',body:'优先使用职位经验。'});
  const common=[];
  for(let index=0;index<10;index++) {
    now++;
    common.unshift(records.confirm(project,{...input,topic:'主题'+index}));
  }
  const alternate=structuredClone(source);
  alternate.id='alternate';
  store.save(alternate);
  const losing=records.confirm(project,{...input,roleId:'developer',threadId:alternate.id,topic:'主题8'});
  records.confirm(project,{...input,roleId:'developer',topic:'主题7',expiresAt:now+1});
  const retired=records.confirm(project,{...input,roleId:'developer',topic:'主题6'});
  records.withdraw(project,{id:retired.id,expectedVersion:1},'retire');
  now++;
  store.threads.delete(alternate.id);
  assert.equal(records.info({project}).items.find(item=>item.id===losing.id).sourceAvailable,false);
  assert.deepEqual(records.confirmedGroups(project,[{id:'developer'},{id:'reviewer'}]),[
    ['developer',[specific,...common.slice(1,8)]],['reviewer',common.slice(0,8)],
  ]);
  assert.deepEqual(records.confirmedFor(project,'developer'),[specific,...common.slice(1,8)]);
});
