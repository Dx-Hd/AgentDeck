'use strict';

const {createHash}=require('node:crypto');
const {noDelegation}=require('./planning.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const integer=(value,min,max)=>Number.isSafeInteger(value) && value>=min && value<=max;
const own=(value,keys)=>value && typeof value==='object' && !Array.isArray(value) &&
  Object.keys(value).every(key=>keys.includes(key));

function limits(input,acceptance) {
  if(input.version!==2) return {};
  const {durationMinutes,parallelism,decompose=false,performance}=input;
  if(!integer(durationMinutes,1,10080) || !integer(parallelism,1,4) || typeof decompose!=='boolean')
    throw new Error('长期目标需要 1 至 10080 分钟的时长和 1 至 4 个并行位置。');
  const result={version:2,durationMinutes,parallelism,decompose};
  if(performance!==undefined) {
    if(!own(performance,['scriptId','samples','minImprovementPercent']) ||
       ![3,5,7,9].includes(performance.samples) || !Number.isFinite(performance.minImprovementPercent) ||
       performance.minImprovementPercent<0 || performance.minImprovementPercent>=100 ||
       !acceptance.items.some(item=>item.required && item.kind==='test' && item.scriptId===performance.scriptId))
      throw new Error('性能基线须指定必需测试、3/5/7/9 个样本及 0 至小于 100% 的最低改善。');
    result.performance={scriptId:performance.scriptId,samples:performance.samples,minImprovementPercent:performance.minImprovementPercent};
  }
  return result;
}

const {endsAt,timeState}=require('./goal-clock.cjs');

function pauseDeadline(run) {
  if(run.goal?.state!=='paused' || !run.goal.config) return Infinity;
  const limit=endsAt(run);
  if(run.goal.config.version===2 && timeState(run).expired) return Math.min(limit,Date.now());
  return Number.isSafeInteger(limit)?limit:Infinity;
}

function decompose(run,makeStep) {
  const {config}=run.goal;
  if(config.version!==2 || !config.decompose) return;
  if(noDelegation(run.prompt)) throw new Error('原任务限制委派，不能增加拆解步骤。请关闭自动拆解。');
  const manager=run.roles.find(role=>role.id==='manager' && role.enabled!==false);
  if(!manager) throw new Error('缺少原流程的只读规划职位。');
  const required=run.acceptance.items.filter(item=>item.required);
  // The workbench fixes each subtask to the original user-approved checks.
  // Model text cannot change a dependency, create permissions or add commands.
  const groups=Array.from({length:Math.min(required.length,8)},()=>[]);
  required.forEach((item,index)=>groups[index%groups.length].push(item));
  const analyses=groups.map(group=>{
    const step=makeStep({...manager,access:'read'},'work',
      '规划并核对以下验收项的前提、现状及需要保留的证据。仅给出后续职位可以执行的建议。'+
      JSON.stringify(group.map(item=>({id:item.id,text:item.text,kind:item.kind}))),[],true);
    step.goalAnalysis=group.map(item=>item.id);
    step.noDelegation=true;
    return step;
  });
  for(const item of run.steps) if(!item.dependsOn.length) item.dependsOn=analyses.map(step=>step.id);
  run.steps.unshift(...analyses);
}

function shape(step) {
  return [step.id,step.roleId,step.role?.id,step.access,step.kind,step.goal,step.dependsOn,
    step.workflowStepId,step.goalWriter,step.goalAnalysis,step.goalRepair,step.goalReview,step.goalTargets,step.goalCheckOf,
    step.relation,step.parentStepId,step.resumeFromStepId,step.returnFromStepId,step.goalPaths,
    step.role?.name,step.role?.prompt,step.role?.access,step.noDelegation];
}
function planSeal(run) {
  return hash([run.goal.binding,run.createdAt,run.roles,run.modelPlans,run.source,run.reviewOnly,run.noDelegation,run.steps.map(shape)]);
}
function sameProfile(left,right) {
  return !!left && !!right && left.provider===right.provider && (left.model || '')===(right.model || '') &&
    (left.effort || '')===(right.effort || '');
}
function assigned(run,step) {
  const original=run.roles.find(role=>role.id===step.roleId);
  if(!original || !step.role || step.provider!==step.role.provider || step.role.access!=='read') return false;
  if(sameProfile(original,step.role)) return true;
  const group=run.modelPlans?.[step.roleId];
  if(group) return group.candidates.some(choice=>sameProfile(choice,step.role)) &&
    sameProfile(step.modelDecision?.selected,step.role);
  const fallback=run.source?.recoveryPolicy?.fallback;
  return run.source?.kind==='automation' && sameProfile(fallback,step.role) &&
    !!run.recovery?.events?.some(event=>event.stepId===step.id && event.attempt===step.attempt && sameProfile(event.to,step.role));
}
function validateGraph(run) {
  if(run.steps.length>500) throw new Error('持续目标步骤超出可核验上限。');
  const prior=new Set();
  for(const step of run.steps) {
    if(!step.id || prior.has(step.id) || !Array.isArray(step.dependsOn) ||
       new Set(step.dependsOn).size!==step.dependsOn.length || !step.dependsOn.every(id=>prior.has(id)))
      throw new Error('目标依赖重复、缺失或形成循环，不能派发。');
    if(step.access!=='read' || step.role?.id!==step.roleId || !run.roles.some(role=>role.id===step.roleId &&
       role.enabled!==false && (!step.goalWriter || role.access==='write'))) throw new Error('计划包含未授权职位或写入动作。');
    prior.add(step.id);
  }
}

function bindPlan(run) {
  if(run.goal.config.version!==2) return;
  validateGraph(run);
  run.goal.planSeal=planSeal(run);
}

// Plain draft receipts predate the managed workflow and have no action
// history. A saved workflow goal, on the other hand, must retain its ledger.
function incompleteHistory(run) {
  const goal=run?.goal;
  if(!goal || !(goal.version!=null || goal.planSeal || goal.config?.version===2 || run.workflow && goal.binding)) return false;
  const records=items=>Array.isArray(items) && items.every(item=>item && typeof item==='object' && !Array.isArray(item));
  return !goal.config || typeof goal.config!=='object' || Array.isArray(goal.config) ||
    !run.workflow || typeof run.workflow.name!=='string' || !records(run.acceptance?.items) ||
    !records(goal.rounds) || !records(goal.actions) || !Array.isArray(goal.files) ||
    !goal.files.every(file=>typeof file==='string') || goal.changes!=null && !records(goal.changes) ||
    goal.interventions!=null && !records(goal.interventions);
}

function validPlan(run) {
  if(incompleteHistory(run)) return false;
  if(run.goal.config.version!==2) return true;
  const goal=run.goal;
  if(!Array.isArray(run.roles) || !Array.isArray(run.steps) || !Array.isArray(goal.actions) ||
      !Number.isSafeInteger(run.createdAt) || !Number.isSafeInteger(endsAt(run)) ||
      !goal.planSeal || goal.planSeal!==planSeal(run) || !run.steps.every(step=>assigned(run,step)) || !integer(goal.round,1,goal.config.maxRounds) ||
      !integer(goal.remaining,0,goal.config.maxActions) || goal.actions.length+goal.remaining!==goal.config.maxActions ||
      goal.actions.some(record=>!record || typeof record.id!=='string' || !record.id ||
        record.unissued===true && (!unissued(record) || record.round!==goal.round)) ||
      new Set(goal.actions.map(record=>record.id)).size!==goal.actions.length) return false;
  const spent=goal.config.billing?require('./goal-cost.cjs').total(goal.actions.map(record=>record.costBound ?? 0)):
    goal.actions.reduce((sum,record)=>sum+(record.costBound ?? 0),0);
  return !goal.budgetBreach && Number.isFinite(spent) && spent>=0 && spent===goal.spent &&
    (!goal.config.billing || require('./goal-cost.cjs').validLedger(run)) &&
    (goal.config.maxCost==null || spent<=goal.config.maxCost) &&
    goal.actions.every(record=>record.costBound==null || Number.isFinite(record.costBound) && record.costBound>=0);
}

function unsent(record) {
  return record && record.dispatchedAt==null && record.applyingAt==null && record.appliedAt==null &&
    record.verificationId==null && record.costBound==null && record.actualCost==null && record.editKey==null;
}
function unissued(record) {
  return record?.state==='interrupted' && record.unissued===true && unsent(record);
}
const hasBudget=goal=>goal.remaining>0 || goal.actions.some(unissued);

function ready(run) {
  const goal=run.goal;
  const waiting=run.steps.filter(item=>!item.goalReview && item.state!=='completed');
  if(!waiting.length) return [];
  if(!hasBudget(goal)) throw new Error('动作预算已用尽。');
  const complete=new Set(run.steps.filter(item=>item.state==='completed').map(item=>item.id));
  const choices=waiting.filter(item=>item.state==='queued' && item.dependsOn.every(id=>complete.has(id)));
  if(!choices.length) throw new Error('前置步骤没有完成。');
  const prepaid=choices.find(step=>goal.actions.some(record=>unissued(record) && record.stepId===step.id && record.attempt===step.attempt));
  if(prepaid) return [prepaid];
  const first=choices[0];
  const solo=step=>step.goalWriter || step.goalRepair || step.kind==='review' || step.relation ||
    step.kind==='continue' || step.attempt>1 || step.modelDecision;
  if(solo(first) || goal.config.version!==2 || goal.config.parallelism===1) return [first];
  // Do not move a read past the next write, even when the source recipe
  // omitted a dependency. All jobs in the batch get a fresh, read-only session.
  const barrier=waiting.findIndex(solo);
  const readOnly=(barrier<0?waiting:waiting.slice(0,barrier)).filter(step=>choices.includes(step));
  return readOnly.length?readOnly.slice(0,Math.min(goal.config.parallelism,goal.remaining)):[first];
}

function changesFor(run,items) {
  const writers=run.steps.filter(step=>step.workflowStepId && step.goalWriter);
  const groups=new Map();
  for(const item of items) {
    const reply=item.kind==='reply';
    const target=reply?run.steps.findLast(step=>step.workflowStepId && step.kind!=='review'):
      writers.findLast(step=>item.path && step.files?.includes(item.path)) || writers.at(-1);
    if(!target || item.kind==='manual') throw new Error('缺少有权处理该失败项的原职位，需人工决定。');
    const key=target.id+(reply?':read':':edit');
    if(!groups.has(key)) groups.set(key,{target,reply,items:[]});
    groups.get(key).items.push(item);
  }
  return [...groups.values()].sort((a,b)=>Number(a.reply)-Number(b.reply));
}

module.exports={limits,endsAt,pauseDeadline,decompose,bindPlan,validPlan,ready,changesFor,unsent,unissued,hasBudget,incompleteHistory};
