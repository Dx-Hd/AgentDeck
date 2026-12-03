'use strict';

const {diffRows,stepChanges,unlabeledDiffFile}=require('./diff-lines.cjs');

const isActive=state=>state==='queued' || state==='running';
const canRetry=state=>['failed','interrupted','cancelled'].includes(state);
const verificationStatus={passed:'通过',failed:'失败',running:'中',interrupted:'已中断'};
const verificationKind=record=>record.kind==='browser'?'浏览器验证':
  record.required?'必跑测试':record.kind==='test'?'项目测试':'项目验证';
const verificationFailed=record=>['failed','interrupted'].includes(record?.state);
const titleText=value=>typeof value==='string'?value.slice(0,220).replace(/\s+/g,' ').trim().slice(0,150):'';
const taskTitle=(thread,run)=>titleText(run.prompt) || titleText(thread.title) || '任务对话';

function collaborationView(run,steps,browser,test,verification) {
  if(run.parallel || run.proposalId ||
    new Set(steps.map(step=>step.roleId || step.roleName).filter(Boolean)).size<2) return null;
  if(isActive(run.state)) return {running:steps.filter(step=>step.state==='running' || canRetry(step.state))};

  const receipt=run.deliveryChecks?.at(-1);
  const required=run.requiredTest && run.verifications?.findLast(record=>
    record?.required && record.scriptId===run.requiredTest);
  const attentionTest=verificationFailed(required)?required:test;
  const otherFailure=verification!==attentionTest && verificationFailed(verification) &&
    !['browser','test'].includes(verification.kind)?verification:null;
  const attentionChecks=[browser,attentionTest,otherFailure];
  const verificationAttention=attentionChecks.some(verificationFailed);
  const failedDelivery=receipt?.state==='failed';
  const failedSteps=steps.filter(step=>['failed','interrupted'].includes(step.state) ||
    step.state==='cancelled' && (step.startedAt || step.error));
  const unresolvedReviews=steps.filter(step=>['fail','unverified'].includes(step.verdict) &&
    !steps.some(check=>check.repairOfStepId===step.id && check.state==='completed' && check.verdict==='pass'));
  const attention=canRetry(run.state) || failedDelivery || verificationAttention || failedSteps.length>0 || unresolvedReviews.length>0;
  if(attention) {
    const issues=failedSteps.length?failedSteps:unresolvedReviews.length?unresolvedReviews:
      steps.filter(step=>step.state==='cancelled').slice(0,1);
    return {issues,failedDelivery,attentionChecks:verificationAttention?attentionChecks:null};
  }
  if(run.state!=='completed' || !steps.every(step=>['completed','skipped'].includes(step.state))) return null;
  const answers=steps.filter(step=>step.state==='completed' && !step.handoff && step.kind!=='plan' &&
    (step.kind!=='review' || step.verdict==='pass') && step.output?.trim());
  const accepted=receipt?.state==='passed' && answers.find(step=>step.id===receipt.replyStepId);
  const result=(accepted?.deliveryRemediation?.scopes?.includes('reply') && accepted) ||
    answers.findLast(step=>step.kind==='summary') || accepted ||
    answers.findLast(step=>!step.deliveryRemediation || step.deliveryRemediation.scopes?.includes('reply'));
  return {result};
}

function finalChanges(run,project) {
  const latest=new Map();
  for(const step of run.steps) {
    if(step.access!=='write' || !step.id || !step.diff) continue;
    for(const [file,patches] of stepChanges(step,project)) {
      if(file===unlabeledDiffFile || !patches.some(patch=>diffRows(patch).some(row=>
        row.hunk!==undefined && /^[+-]/.test(row.line)))) continue;
      const previousFinish=latest.get(file)?.finishedAt;
      if(Number.isFinite(previousFinish) && Number.isFinite(step.finishedAt) && previousFinish>step.finishedAt) continue;
      latest.set(file,step);
    }
  }
  return [...latest];
}

module.exports={collaborationView,finalChanges,taskTitle,verificationKind,verificationStatus};
