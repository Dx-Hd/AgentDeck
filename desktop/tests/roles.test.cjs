'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store, defaults, rolesForRun} = require('../core/store.cjs');
const {projectTeamKey,projectRolesFor} = require('../core/project-team.cjs');
const {currentRoles} = require('../core/workflows.cjs');

function database(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-roles-'));
  const file = path.join(directory,'state.sqlite');
  let current = new Store(file);
  t.after(()=>{
    current.close();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file+suffix,{force:true});
    fs.rmdirSync(directory);
  });
  return {
    get store() {return current;},
    reopen() {current.close();current=new Store(file);return current;},
  };
}

test('creating and copying roles retains official CLI settings and assigns independent, planner-compatible identities',t=>{
  const db=database(t), store=db.store;
  const original=store.createRole({
    name:'文案主编',prompt:'检查用户可见的中文文案。',provider:'antigravity',
    model:'configured-custom-id',effort:'high',access:'read',
  });
  const copy=store.createRole({...original,name:'审校主编'});
  assert.match(original.id,/^role_[a-zA-Z0-9_-]+$/);
  assert.ok(original.id.length<=32);
  assert.notEqual(copy.id,original.id);
  assert.deepEqual(copy,{...original,id:copy.id,name:'审校主编'});
  assert.ok(copy.enabled);
  const edited=store.updateRole({id:copy.id,name:'交付主编',prompt:'给出可交付的文案。',access:'write'});
  assert.equal(edited.id,copy.id);
  assert.equal(edited.model,original.model);
  assert.equal(edited.effort,'high');
  assert.equal(edited.provider,'antigravity');
  assert.equal(store.roles.find(r=>r.id===original.id).name,'文案主编');
  const changed=store.updateRole({id:copy.id,provider:'codex'});
  assert.equal(changed.model,'');
  assert.equal(changed.effort,'');
  const next=db.reopen();
  assert.deepEqual(next.roles.find(r=>r.id===original.id),original);
  assert.deepEqual(next.roles.find(r=>r.id===copy.id),changed);
});

test('disabled roles are omitted from new runs and their names stay reserved until renamed',t=>{
  const {store}=database(t);
  const role=store.createRole({name:'值班经理',prompt:'协调当值任务。'});
  const earlier=rolesForRun(store.roles,{[role.id]:{model:'one-time'}});
  assert.equal(store.setRoleEnabled(role.id,false).enabled,false);
  assert.ok(!rolesForRun(store.roles).some(r=>r.id===role.id));
  assert.equal(earlier.find(r=>r.id===role.id).model,'one-time');
  assert.equal(earlier.find(r=>r.id===role.id).enabled,true);
  assert.throws(()=>rolesForRun(store.roles,{[role.id]:{model:'one-time'}}),/值班经理.*已停用/);
  assert.throws(()=>store.createRole({name:role.name,prompt:'新职责'}),/停用职位/);
  assert.throws(()=>store.updateRole({id:'designer',name:role.name}),/停用职位/);
  assert.throws(()=>store.setRoleEnabled(role.id,'false'),/状态/);
  assert.equal(store.updateRole({...role,prompt:'当值协调与交接。'}).enabled,false);
  assert.equal(store.setRoleEnabled(role.id,true).enabled,true);
  assert.equal(rolesForRun(store.roles).find(r=>r.id===role.id).prompt,'当值协调与交接。');
  assert.throws(()=>store.createRole({name:role.name,prompt:'重复'}),/已被使用/);
  assert.equal(store.setRoleEnabled('manager',true).enabled,true);
  assert.throws(()=>store.setRoleEnabled('manager',false),/调度入口/);
  assert.throws(()=>store.updateRole({id:'manager',enabled:false}),/调度入口/);
  assert.throws(()=>store.setRoleEnabled('nonexistent',true),/找不到/);
});

test('legacy settings upgrade on disk while completed run and step snapshots retain their original data',t=>{
  const db=database(t);
  const previous=defaults.map(({enabled,effort,...role})=>({...role}));
  Object.assign(previous[0],{name:'排期主管',model:'original-model'});
  Object.assign(previous[2],{name:'实施负责人',provider:'antigravity',access:'read',prompt:'历史职责'});
  db.store.set('roles',previous);
  const thread={id:'historic',title:'旧版项目',project:'C:/project',runs:[{
    id:'r1',state:'completed',roles:previous,steps:[{
      id:'s1',state:'completed',roleName:'实施负责人',role:previous[2],output:'原始交付',
    }],
  }]};
  db.store.save(thread);
  const upgraded=db.reopen();
  assert.deepEqual(upgraded.roles.map(r=>r.id),previous.map(r=>r.id));
  assert.ok(upgraded.roles.every(r=>r.enabled && r.effort===''));
  assert.equal(upgraded.roles[0].model,'original-model');
  assert.equal(upgraded.roles[2].provider,'antigravity');
  assert.equal(upgraded.roles[2].access,'read');
  assert.deepEqual(upgraded.settings.get('roles'),upgraded.roles);
  upgraded.updateRole({id:'developer',name:'今日实施',prompt:'新的职责'});
  upgraded.setRoleEnabled('developer',false);
  assert.deepEqual(db.reopen().threads.get('historic'),thread);
  assert.equal(db.store.roles.find(r=>r.id==='developer').enabled,false);
});

test('rejected role changes leave the SQLite and in-memory role lists intact',t=>{
  const db=database(t), store=db.store, before=structuredClone(store.roles);
  const valid={name:'试验职位',prompt:'对照要求检查文档。'};
  for (const patch of [{name:'name with space'},{prompt:''},{provider:'other'},{access:'admin'},{enabled:1},{model:'a\nb'},{effort:'invalid effort'}]) {
    assert.throws(()=>store.createRole({...valid,...patch}));
  }
  assert.deepEqual(store.roles,before);
  assert.deepEqual(db.reopen().roles,before);
});

test('project teams isolate defaults and compose with one-run choices while keeping the manager available',t=>{
  const db=database(t),store=db.store;
  const a=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-team-a-')));
  const b=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-team-b-')));
  t.after(()=>{fs.rmdirSync(a);fs.rmdirSync(b);});
  store.updateRole({id:'developer',model:'global-model'});
  assert.equal(store.projectTeam(a),null);
  const team=store.saveProjectTeam(a,{
    roleIds:['developer','reviewer'],
    profiles:{developer:{provider:'antigravity',model:'project-a',effort:'high'}},
    requiredTest:'npm:test:unit',
  });
  store.saveProjectTeam(b,{roleIds:['developer'],profiles:{developer:{model:'project-b'}}});

  assert.deepEqual(team.roleIds,['manager','developer','reviewer']);
  const refreshed=db.reopen();
  const alternate=process.platform==='win32'?a.toUpperCase().replaceAll('\\','/')+'/':a;
  assert.deepEqual(refreshed.projectTeam(alternate),team);
  assert.equal(refreshed.projectTeams()[projectTeamKey(a)].requiredTest,'npm:test:unit');
  assert.equal(refreshed.projectTeam(b).requiredTest,undefined);
  assert.deepEqual(projectRolesFor(refreshed.roles,refreshed.projectTeams()[projectTeamKey(a)]),refreshed.projectRoles(a));
  assert.deepEqual(refreshed.rolesForRun(undefined,a).map(role=>role.id),['manager','developer','reviewer']);
  assert.equal(refreshed.rolesForRun(undefined,a).find(role=>role.id==='developer').model,'project-a');
  assert.equal(refreshed.rolesForRun({developer:{model:'one-off'}},a).find(role=>role.id==='developer').model,'one-off');
  assert.equal(refreshed.rolesForRun(undefined,b).find(role=>role.id==='developer').model,'project-b');
  assert.equal(refreshed.rolesForRun().find(role=>role.id==='developer').model,'global-model');
  assert.throws(()=>refreshed.rolesForRun({designer:{model:'one-off'}},a),/已停用/);
  const reviewer={roleId:'reviewer',access:'read'};
  assert.equal(currentRoles(refreshed,[reviewer],a)[0].id,'reviewer');
  assert.throws(()=>currentRoles(refreshed,[reviewer],b),/已停用/);
  refreshed.setRoleEnabled('developer',false);
  assert.equal(refreshed.projectRoles(a).find(role=>role.id==='developer').enabled,false);
  refreshed.saveProjectTeam(a,null);
  assert.equal(refreshed.projectTeam(a),null);
  assert.equal(refreshed.projectRoles(a).find(role=>role.id==='designer').enabled,true);
  assert.equal(db.reopen().projectTeam(b).profiles.developer.model,'project-b');
});

test('invalid team edits preserve the saved selection and obsolete provider overrides return to the role default',t=>{
  const {store}=database(t);
  const project=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-team-provider-')));
  t.after(()=>fs.rmdirSync(project));
  store.set('cliAdaptersV1',[{id:'adapter',access:['read','write']},{id:'reader',access:['read']}]);
  const saved=store.saveProjectTeam(project,{roleIds:['developer'],profiles:{developer:{provider:'adapter',model:'configured'}}});

  for(const input of [
    {roleIds:['missing']},
    {roleIds:['developer'],profiles:[]},
    {roleIds:['developer'],profiles:{missing:{model:'one-off'}}},
    {roleIds:['developer'],profiles:{developer:{provider:'reader'}}},
    {roleIds:['developer'],profiles:{developer:{provider:'not-registered'}}},
    {roleIds:['developer'],profiles:{developer:{effort:'invalid effort'}}},
    {roleIds:['developer'],profiles:{developer:{access:'read'}}},
    {roleIds:['developer'],requiredTest:true},
  ]) assert.throws(()=>store.saveProjectTeam(project,input));
  assert.throws(()=>store.saveProjectTeam('relative-folder',saved),/项目文件夹/);
  assert.throws(()=>store.saveProjectTeam(path.join(project,'missing'),saved),/项目文件夹/);
  assert.deepEqual(store.projectTeam(project),saved);

  store.set('cliAdaptersV1',[{id:'adapter',access:['read']}]);
  assert.deepEqual(store.projectTeam(project),{roleIds:['manager','developer'],profiles:{}});
  assert.equal(store.rolesForRun(undefined,project).find(role=>role.id==='developer').provider,'codex');
});

test('team drafts read only another saved project and report stale settings without changing either record',t=>{
  const {store}=database(t);
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-team-draft-')));
  const target=path.join(root,'target'),source=path.join(root,'source');
  fs.mkdirSync(target);
  fs.mkdirSync(source);
  t.after(()=>{
    if(fs.existsSync(source)) fs.rmdirSync(source);
    fs.rmdirSync(target);
    fs.rmdirSync(root);
  });
  store.set('cliAdaptersV1',[{id:'adapter',access:['read','write']}]);
  store.saveProjectTeam(target,{roleIds:['developer'],requiredTest:'npm:test:target'});
  store.saveProjectTeam(source,{
    roleIds:['designer','developer','reviewer'],
    profiles:{developer:{provider:'adapter',model:'removed'},reviewer:{provider:'codex',model:'explicit',effort:'low'}},
    reviewFallback:{provider:'adapter',model:'removed'},requiredTest:'npm:test:source',autoReviewTest:'node:test',
  });
  store.setRoleEnabled('designer',false);
  store.set('cliAdaptersV1',[]);
  const records=structuredClone(store.settings.get('projectTeamsV1'));
  fs.rmdirSync(source);
  const sourceKey=projectTeamKey(source);
  assert.deepEqual(store.projectTeamDraft(target,sourceKey),{
    roleIds:['manager','developer','reviewer'],
    profiles:{reviewer:{provider:'codex',model:'explicit',effort:'low'}},
    reviewFallback:null,
    skipped:['职位「交互设计师」已停用或不存在','「开发工程师」的项目模型设置已失效','备用审查模型设置已失效'],
  });
  for(const invalid of [projectTeamKey(target),root,'__proto__',null]) {
    assert.throws(()=>store.projectTeamDraft(target,invalid),/找不到可沿用/);
  }
  if(process.platform==='win32') {
    assert.throws(()=>store.projectTeamDraft(source.toUpperCase().replaceAll('\\','/'),sourceKey),/找不到可沿用/);
  }
  assert.deepEqual(store.settings.get('projectTeamsV1'),records);
});

