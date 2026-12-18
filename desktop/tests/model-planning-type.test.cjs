'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {workspace,proposal,review,acceptance,file}=require('./fixtures/long-goal.cjs');
const {taskType,EfficiencyIndex}=require('../core/efficiency.cjs');
const {preview}=require('../core/model-routing.cjs');
const {recommend}=require('../core/model-strategy-history.cjs');

const choice=model=>({provider:'codex',model,effort:''});

async function planner(t,tasks) {
  const f=await workspace(t);
  f.store.saveProjectTeam(f.project,{roleIds:['manager','developer','reviewer','designer'],
    profiles:{manager:choice('alpha'),designer:choice('alpha')},
    modelGroups:{manager:{enabled:true,maxRetries:1,allowCrossProvider:false,allowPaid:false,
      strategy:'speed',candidates:[choice('beta')]}}});
  f.engine.tools=[{id:'codex',available:true,access:['read','write']}];
  f.engine.adapters.listModels=async()=>({provider:'codex',defaultModel:'alpha',models:[{id:'alpha'},{id:'beta'}]});
  f.engine.adapters.runStep=async call=>{
    call.beforePrompt(call.role);
    f.calls.push({role:call.role.id,model:call.role.model,access:call.role.access});
    if(call.schema?.properties?.tasks && call.role.model===f.unavailable) throw Error('model unavailable');
    const text=call.schema?.properties?.tasks?JSON.stringify({reply:'已安排',tasks:tasks.map(role=>({
      key:role,role,goal:'按原要求处理标题',after:[]}))}):call.schema?.properties?.verdict?
      JSON.stringify({verdict:'pass',summary:'已核对',checks:[]}):'已完成';
    return {text,confirmedModel:call.role.model || 'alpha'};
  };
  // Opposite speed order for the same manager, project and planning phase.
  // Prefer beta only for ordinary work. Each duration is a synthetic sample.
  for(const read of [false,true]) for(const model of ['alpha','beta']) for(let i=0;i<3;i++) {
    const id='history-'+f.store.threads.size,startedAt=1000;
    const plan={id:'plan',roleId:'manager',access:'read',kind:'plan',attempt:1,state:'completed',
      startedAt,finishedAt:startedAt+(read===(model==='alpha')?10:100)+i,provider:'codex',confirmedModel:model};
    const work={...plan,id:'work',kind:'work',roleId:'developer',access:read?'read':'write',startedAt:1200,finishedAt:1300};
    const run={id:'run-'+id,state:'completed',startedAt,finishedAt:1400,reviewOnly:read,steps:[plan,work]};
    f.store.save({id,project:f.project,runs:[run],createdAt:startedAt,updatedAt:1400});
  }
  return f;
}

for(const [label,text,tasks,type,reviewOnly] of [
  ['ordinary edit','请修改 title.txt 的内容为完成。',['developer'],'普通任务',false],
  ['mixed roles','@开发工程师 @审查员 请修改 title.txt，审查员保持只读。',['developer','reviewer'],'普通任务',false],
  ['read instruction','请只读分析 title.txt 的内容，不修改任何文件。',['developer'],'只读任务',true],
  ['only named readers','@交互设计师 @审查员 请修改 title.txt 的内容为完成。',['designer','reviewer'],'只读任务',false],
]) test('manager planning uses the matching preview, dispatch and history bucket · '+label,async t=>{
  const f=await planner(t,tasks);
  const expected=await preview(f.engine,{project:f.project,roleId:'manager',taskType:type});
  const preferred=type==='普通任务'?'beta':'alpha';
  assert.equal(expected.selected.model,preferred);
  assert.equal(f.calls.length,0);
  f.ids=await f.engine.send({text});
  const run=await f.settle();
  assert.equal(run.state,'completed',run.error);
  assert.equal(run.reviewOnly,reviewOnly);
  assert.equal(run.steps[0].kind,'plan');
  const actual=run.steps[0].modelDecision;
  assert.equal(actual.taskType,type);
  assert.deepEqual(actual.recommendation.rows,expected.recommendation.rows);
  assert.deepEqual(f.calls[0],{role:'manager',model:preferred,access:'read'});
  assert.equal(f.calls.some(call=>call.access==='write'),type==='普通任务');
  assert.equal(taskType(run),type);
  const rows=new EfficiencyIndex(f.store).query({groupBy:'type'}).rows;
  assert.equal(rows.find(row=>row.label===type).samples,7);
  assert.equal(rows.find(row=>row.label!==type).samples,6);
});

test('a planner retry keeps the ordinary task type and uses the originally permitted read access',async t=>{
  const f=await planner(t,['developer']);
  f.unavailable='beta';
  f.ids=await f.engine.send({text:'请修改 title.txt 的内容为完成。'});
  const run=await f.settle();
  assert.equal(run.state,'completed',run.error);
  const [plan]=run.steps;
  assert.deepEqual(f.calls.slice(0,2),['beta','alpha'].map(model=>({role:'manager',model,access:'read'})));
  assert.equal(plan.attemptHistory[0].modelDecision.taskType,'普通任务');
  assert.equal(plan.modelDecision.taskType,'普通任务');
  assert.equal(run.recovery.used,1);
  assert.equal(taskType(run),'普通任务');
});

test('a completed all-read history stays read-only and special task categories keep precedence',()=>{
  const plan={roleId:'manager',kind:'plan',access:'read'};
  const roles=[{id:'manager',access:'read'},{id:'developer',access:'write'}];
  const run={roles,reviewOnly:false,state:'running',steps:[plan]};
  for(const state of ['completed','failed','interrupted','cancelled'])
    assert.equal(taskType({...run,state}),'只读任务');
  assert.equal(taskType({...run,steps:[plan,{kind:'work',access:'read'}]}),'只读任务');
  assert.equal(taskType({...run,roles:[roles[0]]}),'只读任务');
  assert.equal(taskType({...run,roles:[roles[0],{...roles[1],enabled:false}]}),'只读任务');
  assert.equal(taskType({...run,restrictedRoleIds:['developer']}),'只读任务');
  for(const [patch,type] of [
    [{workflow:{}},'工作流'],[{source:{kind:'automation'}},'自动化'],[{source:{kind:'device'}},'设备只读任务'],
    [{source:{kind:'inbox'}},'外部事件'],[{goal:{},workflow:{},source:{kind:'automation'}},'持续目标'],
    [{parallel:{}},'并行试改'],[{namedDraft:{}},'具名草稿'],[{proposalId:'example'},'网页试改'],
  ]) assert.equal(taskType({...run,...patch}),type);
});

async function goalHistory(t) {
  const f=await workspace(t);
  f.handler=(kind,input)=>{
    const model=input.role.model;
    return {...(kind==='review'?review():kind==='write'?proposal():{text:'交付号 AD-12'}),
      confirmedModel:model,confirmedCost:{currency:'USD',amount:model==='alpha'?2:1}};
  };
  f.launch=async(model,patch={})=>{
    f.store.saveProjectTeam(f.project,{roleIds:['manager','developer'],
      profiles:{manager:choice('planner'),developer:choice(model)}});
    await f.start({decompose:true,...patch});
    const run=await f.settle();
    assert.equal(run.goal.state,'passed',run.error);
    assert.equal(run.deliveryChecks[0].state,'passed');
    return run;
  };
  f.query=(step,strategy='quality',store=f.store)=>recommend(store,f.project,step,'持续目标',
    (step.roleId==='manager'?['planner']:['alpha','beta']).map(model=>({choice:choice(model)})),strategy);
  return f;
}

test('sealed goal planning does not claim the sole writer’s first check or contaminate manager work samples',async t=>{
  const f=await goalHistory(t);
  let run;
  for(const model of ['alpha','beta']) for(let i=0;i<3;i++) run=await f.launch(model);
  const writer=run.steps.find(step=>step.goalWriter),plan=run.steps.find(step=>step.goalAnalysis);
  const query=()=>{
    const observed={};
    for(const strategy of ['quality','speed','economy','balanced']) {
      const result=f.query(writer,strategy);
      assert.deepEqual(result.rows.map(row=>[row.samples,row.known,row.passed,row.durationSamples,row.costSamples,row.medianCost]),
        [[3,3,3,3,3,2],[3,3,3,3,3,1]]);
      assert.ok(result.selected);
      if(strategy==='economy') assert.equal(result.selected.model,'beta');
      observed[strategy]=result;
    }
    const [planning]=f.query(plan).rows;
    assert.equal(planning.samples,6);
    assert.equal(planning.known,0);
    assert.equal(f.query({roleId:'manager',kind:'work',access:'read'}).rows[0].samples,0);
    return observed;
  };
  const before=query();
  assert.deepEqual(query(),before);
  await f.reopen();
  assert.deepEqual(query(),before);
});

test('real work by another role or a required answer from a summary keeps the writer’s individual score unknown',async t=>{
  const f=await goalHistory(t);
  const answer={id:'answer-number',kind:'reply',required:true,text:'答复中的交付号',replyContains:'AD-12'};
  const other={id:'other',roleId:'manager',kind:'summary',access:'read',goal:'给出交付号',dependsOn:['title']};
  f.workflow.steps.push(other);
  for(const decompose of [false,true]) {
    const run=await f.launch('alpha',{decompose,acceptance:acceptance(file,answer)});
    assert.equal(run.deliveryChecks[0].items[1].replyStepId,run.steps.find(step=>step.kind==='summary').id);
  }
  f.workflow.steps[1]={...other,kind:'work'};
  const shared=await f.launch('alpha');
  const [row]=f.query(shared.steps.find(step=>step.goalWriter)).rows;
  assert.deepEqual([row.samples,row.known,row.unverified],[3,0,3]);
});

test('a sole writer who delivers both the file and the required answer can earn a first pass',async t=>{
  const f=await goalHistory(t);
  const answer={id:'reply',kind:'reply',required:true,text:'说明修改内容',replyContains:'更新交付文件'};
  const run=await f.launch('alpha',{acceptance:acceptance(file,answer)});
  const writer=run.steps.find(step=>step.goalWriter);
  assert.equal(run.deliveryChecks[0].items[1].replyStepId,writer.id);
  const [row]=f.query(writer).rows;
  assert.deepEqual([row.samples,row.known,row.passed],[1,1,1]);
});

test('legacy or inconsistent goal metadata cannot suppress a contributor to gain a first pass',async t=>{
  const f=await goalHistory(t);
  const original=await f.launch('alpha');
  const writer=original.steps.find(step=>step.goalWriter);
  for(const change of [
    run=>{delete run.goal.planSeal;},
    run=>{run.goal.config.version=1;delete run.goal.planSeal;},
    run=>{run.steps[0].goalAnalysis=['unrelated'];},
    run=>{run.goal.actions[0].kind='work';},
    run=>{run.goal.actions[0].stepId=writer.id;},
    run=>{run.goal.actions[0].id='a'.repeat(64);},
    run=>{delete run.goal.actions[0].dispatchedAt;},
  ]) {
    const thread=structuredClone(f.thread());
    change(thread.runs[0]);
    const [row]=f.query(writer,'quality',{threads:new Map([[thread.id,thread]])}).rows;
    assert.equal(row.known,0);
    assert.equal(row.passed,0);
  }
});
