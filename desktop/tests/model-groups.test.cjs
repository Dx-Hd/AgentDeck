'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {modelGroupPlan,projectTeamKey}=require('../core/project-team.cjs');

function fixture(context) {
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-model-groups-')));
  const project=path.join(root,'one','shop'),other=path.join(root,'two','shop');
  for(const folder of [project,other]) fs.mkdirSync(folder,{recursive:true});
  const file=path.join(root,'state.sqlite');
  let store=new Store(file);
  context.after(()=>{
    store.close();
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  });
  return {store,project,other,reopen(){store.close();store=new Store(file);return store;}};
}

function profile(model,effort='',provider='codex') {
  return {provider,model,effort};
}

function group(overrides={}) {
  return {enabled:true,allowCrossProvider:false,allowPaid:false,maxRetries:2,
    candidates:[profile('first','high'),profile('second','low','antigravity')],...overrides};
}

test('legacy teams retain their shape and one-run overrides without opting into model groups',context=>{
  const {store,project,reopen}=fixture(context);
  const legacy={roleIds:['manager','developer'],profiles:{developer:profile('project','high')},
    requiredTest:'node:test',reviewFallback:profile('review'),antigravityQuotaFallback:profile('quota')};
  store.set('projectTeamsV1',{[projectTeamKey(project)]:legacy});
  const restored=reopen();
  assert.deepEqual(restored.projectTeam(project),legacy);
  const original=restored.findRole('developer');
  const role=restored.rolesForRun({developer:profile('once','low')},project).find(item=>item.id===original.id);
  assert.deepEqual(role,{...original,...profile('once','low')});
  assert.equal(modelGroupPlan(original,null,role,true),null);
  assert.equal(modelGroupPlan(original,restored.projectTeam(project),role,true),null);
  assert.deepEqual(restored.saveProjectTeam(project,{...legacy,modelGroups:{}}),legacy);
});

test('project model groups survive reopen, disabling retains choices and team drafts omit all group authorizations',context=>{
  const {store,project,other,reopen}=fixture(context);
  const profiles={developer:profile('project','medium')};
  const base={roleIds:['developer','reviewer'],profiles};
  store.saveProjectTeam(project,base);
  const before=store.rolesForRun(undefined,project);
  const groups={developer:group({allowCrossProvider:true,allowPaid:true,maxRetries:3}),
    reviewer:group({enabled:false}),manager:group({enabled:false,candidates:[],maxRetries:1})};
  const expected=structuredClone(groups);
  const saved=store.saveProjectTeam(project,{...base,modelGroups:groups});
  assert.deepEqual(saved.modelGroups,expected);
  groups.developer.candidates.reverse();
  saved.modelGroups.developer.candidates[0].model='changed';
  assert.deepEqual(store.rolesForRun(undefined,project),before);
  assert.equal(store.projectTeam(other),null);
  const restored=reopen();
  const team=restored.projectTeam(project);
  assert.deepEqual(team.modelGroups,expected);
  assert.deepEqual(restored.projectTeams()[projectTeamKey(project)],team);
  const draft=restored.projectTeamDraft(other,projectTeamKey(project));
  assert.deepEqual(draft.profiles,profiles);
  assert.equal(Object.hasOwn(draft,'modelGroups'),false);
  restored.saveProjectTeam(other,{roleIds:draft.roleIds,profiles:draft.profiles});
  assert.equal(restored.projectTeam(other).modelGroups,undefined);
  team.modelGroups.developer.enabled=false;
  assert.equal(restored.projectTeam(project).modelGroups.developer.enabled,true);
  restored.saveProjectTeam(project,team);
  const disabled=reopen();
  assert.deepEqual(disabled.projectTeam(project),team);
  const role=disabled.findRole('developer');
  assert.equal(modelGroupPlan(role,disabled.projectTeam(project),role,true),null);
  disabled.saveProjectTeam(project,null);
  assert.equal(disabled.projectTeam(project),null);
  assert.deepEqual(disabled.projectTeam(other).profiles,profiles);
});

test('saving a group keeps the first effort per provider and model across restart',context=>{
  const {store,project,reopen}=fixture(context);
  const first=profile('shared','low'),other=profile('shared','high','antigravity');
  const candidates=[first,profile(' shared ','high'),other,{...first}];
  const team=store.saveProjectTeam(project,{roleIds:['developer'],modelGroups:{developer:group({candidates})}});
  assert.deepEqual(team.modelGroups.developer.candidates,[first,other]);
  const restored=reopen();
  assert.deepEqual(restored.projectTeamSnapshot(project).modelGroups.developer.candidates,[first,other]);
  assert.deepEqual(restored.projectTeam(project),team);
});

test('plan orders explicit round, project, candidates and global without transferring role or fallback privileges',context=>{
  const {store,project}=fixture(context);
  const globalRole=store.updateRole({id:'developer',model:'default',effort:'high'});
  const configured=group({candidates:[profile('project','high'),profile('first','low'),
    profile('first','high','antigravity'),profile('first','medium')]});
  const team=store.saveProjectTeam(project,{roleIds:['developer'],profiles:{developer:profile('project','low')},
    modelGroups:{developer:configured},reviewFallback:profile('review'),antigravityQuotaFallback:profile('quota')});
  const round=profile('once','medium','antigravity');
  const runRole=store.rolesForRun({developer:round},project).find(role=>role.id==='developer');
  const before=structuredClone({team,runRole,globalRole});
  const expected=[
    {...round,origin:'round'},
    {...profile('project','low'),origin:'project'},
    {...profile('first','low'),origin:'candidate'},
    {...profile('first','high','antigravity'),origin:'candidate'},
    {...profile('default','high'),origin:'global'},
  ];
  const plan=modelGroupPlan(globalRole,team,runRole,true);
  assert.deepEqual(plan,{...configured,candidates:expected});
  assert.deepEqual(modelGroupPlan(globalRole,team,round,true),plan);
  assert.deepEqual(modelGroupPlan(globalRole,team,runRole).candidates,expected.slice(1));
  plan.candidates[2].model='edited';
  assert.deepEqual({team,runRole,globalRole},before);
});

test('the highest priority effort wins and implicit tool defaults stay last without a project profile',()=>{
  const globalRole={id:'reviewer',...profile('same','low')};
  const configured=group({candidates:[profile('same','high'),profile('different')]});
  const team={profiles:{reviewer:profile('same','medium')},modelGroups:{reviewer:configured}};
  const round={id:'reviewer',...profile('same','max')};
  assert.deepEqual(modelGroupPlan(globalRole,team,round,true).candidates,[
    {...profile('same','max'),origin:'round'},{...profile('different'),origin:'candidate'},
  ]);
  const inherited={...team,profiles:{}};
  assert.deepEqual(modelGroupPlan(globalRole,inherited,round).candidates,[
    {...profile('same','high'),origin:'candidate'},{...profile('different'),origin:'candidate'},
  ]);
  const implicit={id:'reviewer',provider:'codex'};
  assert.deepEqual(modelGroupPlan(implicit,inherited,implicit).candidates.at(-1),{...profile(''),origin:'global'});
  assert.equal(modelGroupPlan(globalRole,team,{...round,id:'designer'},true),null);
  assert.equal(modelGroupPlan({id:'manager'},team,{id:'manager'}),null);
});

test('invalid model group edits fail atomically without changing the saved roles, groups or grants',context=>{
  const {store,project,reopen}=fixture(context);
  const base={roleIds:['developer'],profiles:{developer:profile('original')}};
  const saved=store.saveProjectTeam(project,{...base,modelGroups:{developer:group()}});
  const invalidGroups=[null,[],{missing:group()},{reviewer:group()},{developer:null},
    ...[{enabled:1},{enabled:undefined},{allowCrossProvider:'false'},{allowPaid:undefined},{allowPaid:1},
      {maxRetries:0},{maxRetries:4},{maxRetries:1.5},{maxRetries:'2'},{fallback:true},
      {candidates:[]},{candidates:{}},{candidates:Array(1)},
      {enabled:false,candidates:Array.from({length:5},(value,index)=>profile(String(index)))}]
      .map(patch=>({developer:group(patch)})),
    ...[null,[],{},'model',{model:'missing-provider'},{provider:'codex'},profile('  '),
      profile('missing','','not-registered'),profile('bad\nmodel'),profile('字'.repeat(121)),profile('bad','no effort'),
      {...profile('test'),access:'write'},{...profile('test'),origin:'round'}]
      .map(choice=>({developer:group({candidates:[profile('valid'),choice]})}))];
  for(const modelGroups of invalidGroups) {
    assert.throws(()=>store.saveProjectTeam(project,{roleIds:['developer'],modelGroups}));
  }
  assert.deepEqual(store.projectTeam(project),saved);
  assert.deepEqual(reopen().projectTeam(project),saved);
});

test('invalid saved groups are isolated per role and cannot grant implicit cross-provider or paid access',context=>{
  const {store,project,reopen}=fixture(context);
  const saved={roleIds:['manager','developer','reviewer'],profiles:{reviewer:profile('review')},
    modelGroups:{developer:group(),reviewer:group({allowPaid:'true'}),manager:group({enabled:true,candidates:[]}),
      designer:group({allowPaid:true}),missing:group()}};
  store.set('projectTeamsV1',{[projectTeamKey(project)]:saved});
  const restored=reopen();
  const team=restored.projectTeam(project);
  assert.deepEqual(team,{...saved,modelGroups:{developer:group()}});
  assert.equal(modelGroupPlan(restored.findRole('reviewer'),team,team.profiles.reviewer),null);
  assert.deepEqual(restored.projectTeamSnapshot(project),saved);
});

test('a disconnected external candidate keeps its position and never supplies authorization by itself',context=>{
  const {store,project,reopen}=fixture(context);
  store.set('cliAdaptersV1',[{id:'external-reader',access:['read']}]);
  const candidates=[profile('remote','','external-reader'),profile('local')];
  const team=store.saveProjectTeam(project,{roleIds:['developer'],modelGroups:{developer:group({candidates})}});
  store.set('cliAdaptersV1',[]);
  const restored=reopen();
  assert.deepEqual(restored.projectTeam(project),team);
  const role=restored.findRole('developer');
  const plan=modelGroupPlan(role,restored.projectTeam(project),role);
  assert.deepEqual(plan.candidates[0],{...candidates[0],origin:'candidate'});
  assert.equal(plan.allowCrossProvider,false);
  assert.equal(plan.allowPaid,false);
  assert.equal(restored.hasProvider(candidates[0].provider),false);
  assert.throws(()=>restored.saveProjectTeam(project,team),/已注册/);
  team.modelGroups.developer.enabled=false;
  assert.deepEqual(restored.saveProjectTeam(project,team),team);
  team.modelGroups.developer.candidates[0].model='new-remote';
  assert.throws(()=>restored.saveProjectTeam(project,team),/已注册/);
  const disabled=reopen().projectTeam(project);
  assert.deepEqual(disabled.modelGroups.developer,group({enabled:false,candidates}));
  assert.equal(modelGroupPlan(role,disabled,role),null);
});
