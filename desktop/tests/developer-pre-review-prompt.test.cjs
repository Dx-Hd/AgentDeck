'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {workerPrompt}=require('../core/planning.cjs');

const developer={id:'dev',roleId:'developer',roleName:'开发工程师',role:{provider:'codex',prompt:''},
  kind:'work',access:'write',state:'running',dependsOn:[],goal:'实施改动'};
const review={id:'review',roleId:'reviewer',roleName:'审查员',role:{provider:'codex',prompt:''},
  kind:'review',access:'read',state:'queued',dependsOn:[developer.id],goal:'核对改动'};
const project=path.resolve('fixture');
const hint=/工作台审查前测试安排/;

function renderPrompt(runFields={},step=developer) {
  const run={id:'run',prompt:'修改项目后审查',steps:[developer,review],
    autoReviewTest:'npm:test:review',autoReviewTiming:'before-review',...runFields};
  return workerPrompt({id:'chat',project,runs:[run]},run,step);
}

test('developer prompt uses the saved project test and leaves its execution to the workbench after delivery',()=>{
  for(const [scriptId,command] of [
    ['npm:test:review','npm run test:review'],
    ['npm:test','npm test'],
    ['node:test','node --test'],
  ]) {
    const manualReceipt={id:'early-manual-receipt',kind:'test',scriptId,state:'passed',
      workbenchTest:true,exitCode:0,startedAt:2,finishedAt:3};
    const activeDeveloper={...developer,startedAt:1};
    const prompt=renderPrompt({autoReviewTest:scriptId,steps:[activeDeveloper,review],
      verifications:[manualReceipt]},activeDeveloper);
    assert.match(prompt,hint,scriptId);
    assert.ok(prompt.includes(`${scriptId}（${command}）`),scriptId);
    assert.match(prompt,/开发步骤全部交付后、派发只读审查前自动执行/);
    assert.match(prompt,/必要的静态检查后直接交付代码和已完成检查/);
    assert.match(prompt,/不要在开发仍在运行时另外启动同一个项目测试脚本/);
    assert.match(prompt,/可在当前权限内执行其他针对性静态检查/);
    assert.match(prompt,/开发交付后绑定到本轮审查的回执/);
    assert.match(prompt,/未绑定或开发期间生成的回执不能作为本轮审查通过的依据/);
    assert.ok(!prompt.includes(manualReceipt.id));
  }
});

test('named drafts and repair writes with a queued review receive the developer handoff',()=>{
  const namedPrompt=renderPrompt({namedDraft:{directory:path.join(project,'draft')}});
  assert.match(namedPrompt,hint);

  const finishedDeveloper={...developer,state:'completed',output:'已提交改动'};
  const failedReview={...review,state:'failed',output:'需要修正'};
  const repair={...developer,id:'repair',dependsOn:[review.id],repairOfStepId:review.id};
  const recheck={...review,id:'recheck',dependsOn:[repair.id],repairOfStepId:review.id};
  const repairPrompt=renderPrompt({steps:[finishedDeveloper,failedReview,repair,recheck]},repair);
  assert.match(repairPrompt,hint);
  assert.match(repairPrompt,/仅修正失败项/);
});

test('developer handoff requires an eligible run with a configured before-review test',()=>{
  for(const [label,runFields] of [
    ['review-only run',{reviewOnly:true}],
    ['other timing',{autoReviewTiming:'after-review'}],
    ['missing timing',{autoReviewTiming:undefined}],
    ['invalid script',{autoReviewTest:'npm:start'}],
    ['missing script',{autoReviewTest:undefined}],
    ['parallel run',{parallel:true}],
    ['proposal run',{proposalId:'proposal'}],
    ['saved workflow',{workflow:{}}],
    ['named draft without a directory',{namedDraft:{state:'read-only'}}],
  ]) {
    assert.doesNotMatch(renderPrompt(runFields),hint,label);
  }
});

test('developer handoff requires a write step and a queued read-only review',()=>{
  const reviewPrompt=renderPrompt({},review);
  assert.doesNotMatch(reviewPrompt,hint);
  assert.match(reviewPrompt,/审查阶段保持只读/);
  assert.doesNotMatch(renderPrompt({steps:[developer]}),hint);
  for(const reviewFields of [
    {state:'completed'},{state:'failed'},{state:'running'},{state:'cancelled'},
    {access:'write'},{kind:'work',roleId:'designer'},
  ]) {
    const steps=[developer,{...review,...reviewFields}];
    assert.doesNotMatch(renderPrompt({steps}),hint,JSON.stringify(reviewFields));
  }
});
