'use strict';

const {diffRows,stepChanges,unlabeledDiffFile}=require('./diff-lines.cjs');
const {verificationFailed,verificationKind,unresolvedVerifications}=require('./verification-results.cjs');

const isActive=state=>state==='queued' || state==='running';
const canRetry=state=>['failed','interrupted','cancelled'].includes(state);
const verificationStatus={passed:'通过',failed:'失败',running:'中',interrupted:'已中断'};
const ordinaryCollaboration=(run,steps=run.steps || [])=>!run.parallel && !run.proposalId &&
  new Set(steps.map(step=>step.roleId || step.roleName).filter(Boolean)).size>1;
const titleText=value=>typeof value==='string'?value.slice(0,220).replace(/\s+/g,' ').trim().slice(0,150):'';
const taskTitle=(thread,run)=>titleText(run.prompt) || titleText(thread.title) || '任务对话';
const canAnswer=step=>step.state==='completed' && !step.handoff && step.kind!=='plan' &&
  (step.kind!=='review' || step.verdict==='pass') && step.output?.trim();
const deliversReply=step=>!step.deliveryRemediation || step.deliveryRemediation.scopes?.includes('reply');

function collaborationView(run,steps) {
  const attentionChecks=unresolvedVerifications(run.verifications);
  if(isActive(run.state)) {
    const running=steps.filter(step=>step.state==='running' || canRetry(step.state));
    return attentionChecks.length && run.verifications.at(-1)?.state==='running'
      ?{running,issues:[],attentionChecks}:{running};
  }

  const receipt=run.deliveryChecks?.at(-1);
  const failedDelivery=receipt?.state==='failed';
  const failedSteps=steps.filter(step=>['failed','interrupted'].includes(step.state) ||
    step.state==='cancelled' && (step.startedAt || step.error));
  const unresolvedReviews=steps.filter(step=>['fail','unverified'].includes(step.verdict) &&
    !steps.some(check=>check.repairOfStepId===step.id && check.state==='completed' && check.verdict==='pass'));
  if(canRetry(run.state) || failedDelivery || failedSteps.length || unresolvedReviews.length) {
    const issues=failedSteps.length?failedSteps:unresolvedReviews.length?unresolvedReviews:
      steps.filter(step=>step.state==='cancelled').slice(0,1);
    return {issues,failedDelivery,attentionChecks:attentionChecks.length?attentionChecks:null};
  }
  if(run.state!=='completed' || !steps.every(step=>['completed','skipped'].includes(step.state))) return null;
  const answers=steps.filter(canAnswer);
  const accepted=receipt?.state==='passed' && answers.find(step=>step.id===receipt.replyStepId);
  const result=(accepted?.deliveryRemediation?.scopes?.includes('reply') && accepted) ||
    answers.findLast(step=>step.kind==='summary') || accepted ||
    answers.findLast(deliversReply);
  if(attentionChecks.length) return {issues:[],attentionChecks,completedReply:result};
  return {result};
}

function existingVerificationAttention(run,browser,test,verification) {
  const required=run.requiredTest && run.verifications?.findLast(record=>record?.required && record.scriptId===run.requiredTest);
  return verificationFailed(browser) || verificationFailed(test) || verificationFailed(required) ||
    verificationFailed(verification) && !['browser','test'].includes(verification.kind);
}

function finalDeliveryView(run) {
  const steps=run.steps || [];
  const records=run.verifications;
  const verification=records?.findLast(record=>record?.state);
  const browser=records?.findLast(record=>record?.kind==='browser');
  const test=records?.findLast(record=>record?.kind==='test');
  const ordinary=!run.parallel && !run.proposalId;
  const multiRole=ordinaryCollaboration(run,steps);
  const collaboration=multiRole?collaborationView(run,steps):null;
  const result=collaboration?.result;
  // Preserve the existing delivery record eligibility while the heading shows all outstanding checks.
  const recordableReply=collaboration?.completedReply && !existingVerificationAttention(run,browser,test,verification)
    ?collaboration.completedReply:undefined;
  const finalReply=!result && run.state==='completed'
    ?steps.findLast(step=>step.state==='completed' && step.output?.trim()):undefined;
  const directReply=ordinary && !multiRole && finalReply && canAnswer(finalReply) && deliversReply(finalReply)
    ?finalReply:undefined;
  return {collaboration,finalReply,saveableReply:result || recordableReply || directReply,browser,test,verification};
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

module.exports={finalDeliveryView,finalChanges,ordinaryCollaboration,taskTitle,verificationKind,verificationStatus};
