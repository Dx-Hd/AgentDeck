'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {teamMembers,accountRemaining,statusGroups}=require('../ui/studio/studio-view.mjs');
const {projectGroups}=require('../ui/project-groups.mjs');
const {filterProjectGroups}=require('../ui/sidebar-history.mjs');
const {projectFileReferences}=require('../core/workspace.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');

test('草稿引用仅返回项目内相对路径，拒绝混入外部路径、目录和跳出项目的链接',async t=>{
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ad-studio-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'app'),docs=path.join(project,'docs');
  await fs.mkdir(docs,{recursive:true});
  const sibling=path.join(root,'app-copy');
  await fs.mkdir(sibling);
  const local=path.join(docs,'@审查员 记录.md'),outside=path.join(sibling,'outside.md');
  const unusual=path.join(docs,'a`b');
  for(const file of [local,outside,unusual]) await fs.writeFile(file,'不要插入文件内容');
  assert.deepEqual(await projectFileReferences(project,[local]),['docs/@审查员 记录.md']);
  await assert.rejects(projectFileReferences(project,[local,outside]),/当前项目/);
  await assert.rejects(projectFileReferences(project,[docs]),/当前项目/);
  await assert.rejects(projectFileReferences(project,[unusual]),/反引号/);
  const link=path.join(project,'junction');
  await fs.symlink(sibling,link,'junction');
  await assert.rejects(projectFileReferences(project,[path.join(link,'outside.md')]),/当前项目/);
});

test('工作台筛选保留自动化历史中的旧异常，并按续聊最新状态和验收状态分类',()=>{
  const thread=(id,state,time)=>({
    id,project:'D:/work',title:'部署 '+id,active:state==='running',runCount:1,latestRunState:state,
    updatedAt:time,firstRun:{state,createdAt:time,source:{id:'daily',kind:'automation'}}
  });
  const groups=projectGroups([
    thread('latest','completed',500),
    thread('older','failed',100),
    {...thread('continued','failed',200),runCount:2,active:true,latestRunState:'running'},
    {...thread('unchecked','completed',300),latestDeliveryState:'unverified'},
    {...thread('resolved','failed',400),runCount:2,latestRunState:'completed'},
  ]);
  const ids=groups=>groups.flatMap(g=>g.history.flatMap(b=>b.items.map(item=>item.thread.id))).sort();
  const attention=statusGroups(groups,'attention');
  assert.deepEqual(ids(attention),['older','unchecked']);
  assert.equal(attention[0].historyFiltered,true);
  assert.deepEqual(ids(statusGroups(groups,'running')),['continued']);
  assert.deepEqual(ids(statusGroups(filterProjectGroups(groups,'older',s=>s),'attention')),['older']);
  assert.equal(ids(groups).length,5);
});

test('协作栏显示正在执行的实际步骤，后续排队步骤、项目改配不覆盖当前执行者',()=>{
  const roles=[{id:'manager',provider:'codex',name:'项目经理'}];
  const overrides={manager:{provider:'antigravity',model:'gemini'}};
  assert.equal(teamMembers(roles,overrides)[0].provider,'antigravity');
  const steps=['manager','design','developer','review'].map((roleId,i)=>({
    roleId,id:'s'+i,state:'completed',provider:'codex'
  }));
  steps[3]={...steps[3],state:'running',confirmedModel:'active-model',provider:'other'};
  steps.push({...steps[3],id:'s4',state:'queued',provider:'codex'});
  const members=teamMembers(roles,overrides,{state:'running',steps});
  assert.equal(members.length,4);
  assert.equal(members[0].stepId,'s3');
  assert.equal(members[0].model,'active-model');
  assert.equal(members[0].provider,'other');
  assert.equal(members.find(member=>member.id==='manager').provider,'codex');
});

test('额度按最小窗口展示，切换程序、重置、数据缺失与真实零值可区分',()=>{
  const reading={path:'codex',windows:[{remainingPercent:80},{remainingPercent:0,resetsAt:20}]};
  assert.equal(accountRemaining(reading,'codex',19000),0);
  assert.equal(accountRemaining(reading,'other',19000),null);
  assert.equal(accountRemaining(reading,'codex',20000),null);
  assert.equal(accountRemaining(null,'codex',20000),null);
  assert.equal(accountRemaining({...reading,windows:[{},reading.windows[0]]},'codex',19000),null);
});
