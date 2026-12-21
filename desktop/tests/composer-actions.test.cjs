'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {dispatchPreview,buildPreset,presetBody,reviewSelection}=require('../ui/dispatch-preview.mjs');
const {supplementRecipients,resolveRecipient}=require('../ui/supplement-recipient.mjs');
const {mentions,runPermissionPolicy}=require('../core/permission-policy.cjs');
const {validatePlan}=require('../core/planning.cjs');

const roles=[
  {id:'manager',name:'项目经理',access:'read',provider:'codex'},
  {id:'developer',name:'开发工程师',access:'write',provider:'codex'},
  {id:'reviewer',name:'审查员',access:'read',provider:'codex'},
  {id:'check',name:'验收员',access:'read',provider:'codex'},
];
const tools=[{id:'codex',available:true}];
const team={autoReviewTiming:'before-review',autoReviewTest:'npm:test:review',requiredTest:'node:test'};

test('切换分工保留已有点名、原文和用户写入的只读约束，快捷分工匹配真实计划依赖',()=>{
  const body='@验收员 修复列表样式。\n保留代码示例 `@开发工程师`。';
  const named=new Set(mentions(body,roles));
  const selection=reviewSelection({roles,tools,named});
  const ordered=buildPreset(body,'ordered',selection.members,named);
  const requested=mentions(ordered.text,roles);
  assert.deepEqual(requested,['developer','check']);
  const plan=validatePlan({reply:'',tasks:[
    {key:'check1',role:'check',goal:'验收',after:[]},
    {key:'work',role:'developer',goal:'修改',after:[]},
  ]},roles,requested,true);
  assert.deepEqual(plan.tasks.at(-1).after,['work']);
  const view=dispatchPreview({text:ordered.text,roles,team,developThenReview:true});
  assert.match(view.assignment,/开发工程师 → 验收员/);
  assert.match(view.access,/开发可修改.*审查只读/);
  assert.match(view.tests,/审查前 npm:test:review.*必测 node:test/);
  const edited=ordered.text.replace('列表样式','表单');
  const reverted=presetBody(edited,ordered.preset);
  assert.equal(reverted,body.replace('列表样式','表单'));
  const userText='本轮只读，禁止写入。\n'+reverted;
  const readonly=buildPreset(userText,'read');
  assert.equal(presetBody(readonly.text,readonly.preset),userText);
  assert.equal(presetBody('改写后的草稿',ordered.preset),'改写后的草稿');
});

test('只读分析不承诺修改权限、未选定职位或自动审查，仍保留已配置的项目必测项',()=>{
  const {text}=buildPreset('请把搜索框改成绿色。','read');
  assert.equal(runPermissionPolicy(text).reviewOnly,true);
  const view=dispatchPreview({text,roles,team});
  assert.equal(view.assignment,'由项目经理安排');
  assert.equal(view.access,'只读');
  assert.doesNotMatch(view.tests,/审查前/);
  assert.match(view.tests,/必测 node:test/);
  assert.equal(dispatchPreview({text:'@开发工程师 请修改样式。',roles,team}).access,'可直接修改项目');
  const noDeveloper=roles.filter(role=>role.id!=='developer');
  assert.equal(dispatchPreview({text:'修复搜索。',roles:noDeveloper}).access,'只读');
  assert.match(dispatchPreview({text:'@开发工程师 修复搜索。',roles:noDeveloper,allRoles:roles}).error,/未启用/);
});

test('变更当轮模型或验收条件时，具名草稿预览同步降为只读',()=>{
  const text='@开发工程师 @审查员 请在 delivery.txt 更新交付内容。acceptance.cjs 是独立验收条件，请不要修改。';
  const draft={text,roles,team:{requiredTest:'node:test'}};
  assert.equal(dispatchPreview(draft).access,'仅限隔离草稿');
  assert.equal(dispatchPreview({...draft,overrides:{developer:{provider:'other'}}}).access,'只读');
  assert.equal(dispatchPreview({...draft,acceptance:{replyContains:'已总结'}}).access,'只读');
  assert.equal(dispatchPreview({...draft,team}).access,'只读');
  assert.equal(dispatchPreview({...draft,text:'继续上次任务。',continuesNamedDraft:true}).access,'只读');
});

test('即时补充绑定具体轮次、步骤和执行次数，不能自动回退到其他步骤或新轮次',()=>{
  const run={id:'run1',steps:[{id:'one'},{id:'two'}],steerSteps:[
    {id:'one',attempt:1,roleName:'开发工程师'},{id:'two',attempt:1,roleName:'开发工程师'},
  ]};
  const caps={canSteer:true,canQueue:true};
  const recipients=supplementRecipients(run,caps);
  const first=recipients.find(item=>item.stepId==='one');
  assert.notEqual(first.label,recipients.find(item=>item.stepId==='two').label);
  const selection={key:first.key,runId:run.id};
  assert.equal(resolveRecipient(run,recipients).key,'steps');
  assert.equal(resolveRecipient(run,recipients,selection),first);
  for(const changed of [
    {...run,id:'run2'},
    {...run,steerSteps:run.steerSteps.slice(1)},
    {...run,steerSteps:[{...run.steerSteps[0],attempt:2}]},
    {...run,goal:{id:'goal'}},
  ]) assert.equal(resolveRecipient(changed,supplementRecipients(changed,caps),selection),null);
  assert.equal(resolveRecipient(run,supplementRecipients(run,{canSteer:false,canQueue:true}),selection),null);
  assert.equal(resolveRecipient(run,supplementRecipients(run,{canQueue:false}),{runId:run.id,key:'next'}),null);
});
