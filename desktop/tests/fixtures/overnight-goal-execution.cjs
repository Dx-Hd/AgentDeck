'use strict';

const assert=require('node:assert/strict');
const {workbenchFeatures}=require('../../core/workbench-features.cjs');

// Neither Node fixture runs the workbench startup path. Record the build
// default separately, even when the forced engine flag happens to match it.
function runtime(engine,entry) {
  assert.equal(engine.goalTrial,true);
  assert.ok(!engine.adapters.meteredGoals);
  return {scope:'isolated-node-core',entry,activation:'fixture-override',goalTrial:engine.goalTrial,
    standardLongGoals:workbenchFeatures('','',{}).longGoals,provider:'simulated'};
}

function checkRuntime(value,entry) {
  assert.deepEqual(value,{scope:'isolated-node-core',entry,activation:'fixture-override',goalTrial:true,
    standardLongGoals:workbenchFeatures('','',{}).longGoals,provider:'simulated'});
}

function scopeLine(value) {
  return '仅验证隔离 Node 核心。夹具强制开启 goalTrial，构建默认 longGoals='+value.standardLongGoals+
    '。使用模拟提供方，未验证标准工作台入口。';
}

// Record the adapter invocation against the already durable action, including
// when two planning steps with the same role are in progress.
function observeDispatch(engine,saved,input,kind,dispatches) {
  assert.equal(engine.goalTrial,true);
  assert.equal(input.project,saved.goal.directory);
  assert.equal(input.role.access,'read');
  assert.equal(input.sessionId,undefined);
  const current=saved.goal.actions.filter(action=>action.state==='running' && action.dispatchedAt &&
    !dispatches.some(row=>row.actionId===action.id));
  assert.equal(current.length,1);
  dispatches.push({at:Date.now(),kind,roleId:input.role.id,runId:saved.id,actionId:current[0].id,
    version:saved.goal.config.version});
}

function checkDispatches(dispatches,runs) {
  const expected=new Map();
  for(const {runId,actions} of runs) for(const action of actions) {
    if(action.kind==='verify') continue;
    const [kind,roleId]=({plan:['analysis','manager'],work:['write','developer'],
      review:['review','manager'],rework:['write','developer']})[action.kind] || [];
    assert.ok(kind && action.roleId===roleId);
    assert.equal(action.attempt,1);
    assert.match(action.id,/^[a-f0-9]{64}$/);
    assert.ok(!expected.has(action.id));
    expected.set(action.id,{runId,action,kind,roleId});
  }
  assert.ok(Array.isArray(dispatches) && dispatches.length===expected.size);
  for(const row of dispatches) {
    assert.ok(expected.has(row.actionId));
    const {runId,action,kind,roleId}=expected.get(row.actionId);
    assert.deepEqual(row,{at:row.at,kind,roleId,runId,actionId:action.id,version:2});
    assert.ok(Number.isSafeInteger(row.at) && action.startedAt<=action.dispatchedAt &&
      action.dispatchedAt<=row.at && row.at<=action.finishedAt);
    expected.delete(row.actionId);
  }
}

// The scheduled fixture deliberately leaves a review running. Its original
// action, receipt and remaining budget must still match after both restarts.
function scheduledExecution(run) {
  const {source,goal}=run;
  const {version,deadline,durationMinutes,parallelism,decompose,maxActions,maxRounds,maxReworks,allowedPaths}=goal.config;
  for(const field of ['allowMetered','costCurrency','billing','maxCost']) assert.equal(goal.config[field],undefined);
  const keys=['id','kind','state','round','startedAt','dispatchedAt','finishedAt','stepId','roleId','attempt','verificationId','scriptId'];
  return {runId:run.id,ruleId:source.id,workflowId:source.workflowId,origin:source.kind,trigger:source.trigger,
    occurrence:source.occurrence,remaining:goal.remaining,spent:goal.spent,
    config:{version,deadline,durationMinutes,parallelism,decompose,maxActions,maxRounds,maxReworks,allowedPaths},
    actions:goal.actions.map(action=>Object.fromEntries(keys.filter(key=>key in action).map(key=>[key,action[key]])))};
}

function checkScheduledExecution(row,plan,index,ruleId) {
  const {execution,detail}=row;
  assert.equal(execution.runId,row.run);
  assert.equal(execution.ruleId,ruleId);
  assert.equal(execution.workflowId,'night-sequence');
  assert.equal(execution.origin,'automation');
  assert.equal(execution.trigger,'schedule');
  assert.equal(execution.occurrence,'schedule:'+plan.due[index]);
  assert.equal(execution.spent,0);
  assert.deepEqual(execution.config,{version:2,deadline:plan.deadline,durationMinutes:30,parallelism:2,decompose:false,
    maxActions:6,maxRounds:2,maxReworks:1,allowedPaths:['title.txt']});
  const {actions}=execution;
  assert.equal(execution.remaining,detail.remaining);
  assert.equal(actions.length+execution.remaining,execution.config.maxActions);
  assert.equal(new Set(actions.map(action=>action.id)).size,actions.length);
  assert.deepEqual(actions.map(action=>[action.kind,action.round,action.state]),index?
    [['work',1,'passed'],['verify',1,'failed'],['review',1,'passed'],['rework',2,'passed'],['verify',2,'passed'],['review',2,'passed']]:
    [['work',1,'passed'],['verify',1,'passed'],['review',1,'interrupted']]);
  let previous=detail.startedAt;
  for(const action of actions) {
    assert.match(action.id,/^[a-f0-9]{64}$/);
    assert.ok(previous<=action.startedAt && action.startedAt<=action.finishedAt && action.finishedAt<=detail.finishedAt);
    previous=action.finishedAt;
    if(action.kind==='verify') {
      const check=detail.checks[action.round-1];
      assert.equal(action.verificationId,check.id);
      assert.equal(action.scriptId,'node:test');
      assert.ok(action.startedAt<=check.startedAt && check.finishedAt<=action.finishedAt);
    }
  }
}

module.exports={runtime,checkRuntime,scopeLine,observeDispatch,checkDispatches,scheduledExecution,checkScheduledExecution};
