'use strict';

const {diffRows,stepChanges,unlabeledDiffFile}=require('./diff-lines.cjs');
const {verificationFailed,verificationKind,unresolvedVerifications}=require('./verification-results.cjs');
const {answerStep,hasGoalReply}=require('./delivery-answer.cjs');

const isActive=state=>state==='queued' || state==='running';
const canRetry=state=>['failed','interrupted','cancelled'].includes(state);
const verificationStatus={passed:'通过',failed:'失败',unverified:'未验证',running:'中',interrupted:'已中断'};
const ordinaryCollaboration=(run,steps=run.steps || [])=>!run.parallel && !run.proposalId &&
  new Set(steps.map(step=>step.roleId || step.roleName).filter(Boolean)).size>1;
const titleText=value=>typeof value==='string'?value.slice(0,220).replace(/\s+/g,' ').trim().slice(0,150):'';
const taskTitle=(thread,run)=>titleText(run.prompt) || titleText(thread.title) || '任务对话';
const canAnswer=step=>step.state==='completed' && !step.handoff && step.kind!=='plan' &&
  (step.kind!=='review' || step.verdict==='pass') && step.output?.trim();
const deliversReply=step=>!step.deliveryRemediation || step.deliveryRemediation.scopes?.includes('reply');

function checklistView(run) {
  const spec=run.acceptance ?? run.source?.acceptance;
  if(spec?.version!==1 || !Array.isArray(spec.items)) return null;
  const receipt=run.deliveryChecks?.at(-1);
  const byId=new Map();
  for(const item of Array.isArray(receipt?.items)?receipt.items:[]) {
    if(item?.id) byId.set(item.id,byId.has(item.id)?null:item);
  }
  const items=spec.items.map(condition=>{
    const evidence=byId.get(condition.id);
    const state=['passed','failed'].includes(evidence?.state)?evidence.state:'unverified';
    return {condition,evidence,state};
  });
  const required=items.filter(item=>item.condition.required!==false);
  const failed=required.filter(item=>item.state==='failed').length;
  const missing=required.filter(item=>item.state==='unverified').length;
  const state=failed?'failed':missing || !items.length || run.deliveryCheckPending || receipt?.state!=='passed'
    ?'unverified':'passed';
  const optionalFailed=items.filter(item=>item.condition.required===false && item.state==='failed').length;
  const optionalMissing=items.filter(item=>item.condition.required===false && item.state==='unverified').length;
  const detail=['交付验收'+verificationStatus[state],failed && `必需项失败 ${failed}`,
    missing && `必需项未验证 ${missing}`,optionalFailed && `选填失败 ${optionalFailed}`,
    optionalMissing && `选填未验证 ${optionalMissing}`].filter(Boolean).join(' · ');
  const blocked=state!=='passed' && ['completed','failed'].includes(run.state);
  return {items,state,detail,blocked,checkedAt:receipt?.checkedAt};
}

function pendingChecks(run,checklist=checklistView(run)) {
  const pending=unresolvedVerifications(Array.isArray(run.verifications)?run.verifications:[],run);
  if(!checklist) return pending;
  return pending.filter(record=>record.required || !record.id ||
    !checklist.items.some(({condition,evidence})=>condition.required===false && evidence?.verificationId===record.id) ||
    checklist.items.some(({condition,evidence})=>condition.required!==false && evidence?.verificationId===record.id));
}

// The renderer receives a projected goal report. Resolve the same answer
// used for acceptance, never the earlier summary or the reviewer's note.
function deliveryAnswer(run,checklist,ordinary) {
  if(!hasGoalReply(run)) return ordinary;
  if(run.goal.state!=='passed' || checklist?.state!=='passed') return;
  const answer=answerStep(run);
  const review=run.steps.findLast(step=>step.goalReview===run.goal.round);
  if(!answer || !canAnswer(answer) || !review?.goalReview || review.state!=='completed' || review.verdict!=='pass') return;
  for(const {condition,evidence,state} of checklist.items) {
    if(condition.kind!=='reply' || condition.required===false) continue;
    if(state!=='passed' || evidence.replyStepId!==answer.id || evidence.attempt!==(answer.attempt || 1) ||
        !evidence.replyMatched || !answer.output.includes(condition.replyContains)) return;
  }
  return answer;
}

function collaborationView(run,steps,checklist) {
  const attentionChecks=pendingChecks(run,checklist);
  if(isActive(run.state)) {
    const running=steps.filter(step=>step.state==='running' || canRetry(step.state));
    return attentionChecks.length && run.verifications.at(-1)?.state==='running'
      ?{running,issues:[],attentionChecks}:{running};
  }

  const receipt=run.deliveryChecks?.at(-1);
  const failedDelivery=checklist?checklist.state==='failed':receipt?.state==='failed';
  const failedSteps=steps.filter(step=>['failed','interrupted'].includes(step.state) ||
    step.state==='cancelled' && (step.startedAt || step.error));
  const unresolvedReviews=steps.filter(step=>['fail','unverified'].includes(step.verdict) &&
    !steps.some(check=>check.repairOfStepId===step.id && check.state==='completed' && check.verdict==='pass'));
  if(canRetry(run.state) || checklist?.blocked || failedDelivery || failedSteps.length || unresolvedReviews.length) {
    const issues=failedSteps.length?failedSteps:unresolvedReviews.length?unresolvedReviews:
      steps.filter(step=>step.state==='cancelled').slice(0,1);
    return {issues,failedDelivery,attentionChecks:attentionChecks.length?attentionChecks:null};
  }
  if(run.state!=='completed' || !steps.every(step=>['completed','skipped'].includes(step.state))) return null;
  const answers=steps.filter(canAnswer);
  const replyId=checklist?checklist.items.find(item=>item.condition.kind==='reply' && item.state==='passed')?.evidence.replyStepId:receipt?.replyStepId;
  const accepted=receipt?.state==='passed' && answers.find(step=>step.id===replyId);
  const result=deliveryAnswer(run,checklist,(accepted?.deliveryRemediation?.scopes?.includes('reply') && accepted) ||
    answers.findLast(step=>step.kind==='summary') || accepted ||
    answers.findLast(deliversReply));
  if(attentionChecks.length) return {issues:[],attentionChecks,completedReply:result};
  return {result};
}

function existingVerificationAttention(run,browser,test,verification) {
  const required=run.requiredTest && run.verifications?.findLast(record=>record?.required && record.scriptId===run.requiredTest);
  return verificationFailed(browser) || verificationFailed(test) || verificationFailed(required) ||
    verificationFailed(verification) && !['browser','test'].includes(verification.kind);
}

function readOnlyExecutionNote(run) {
  if(!run || run.state!=='completed' || run.parallel || run.proposalId ||
    run.workflow || run.source?.workflowId || run.source?.kind==='workflow') return '';
  const steps=Array.isArray(run.steps)?run.steps:[];
  if(!steps.length || !steps.some(step=>step?.state==='completed') ||
    !steps.every(step=>step?.state==='completed' || step?.state==='skipped') ||
    !steps.every(step=>step?.access==='read')) return '';
  const required=run.requiredTest && Array.isArray(run.verifications)
    ? run.verifications.findLast(record=>record?.kind==='test' && record.required && record.scriptId===run.requiredTest)
    : null;
  const verifiedCurrentState=required?.workbenchTest===true && required.state==='passed' && required.exitCode===0;
  return verifiedCurrentState
    ? '本轮职位按只读权限执行；必跑测试通过仅反映执行时的项目状态。'
    : '本轮职位按只读权限执行。';
}

function namedDraftOutcome(run) {
  if(run.state!=='completed' || !run.namedDraft) return null;
  switch(run.namedDraft.state) {
    case 'ready': return {status:'adopt',label:'具名草稿 · 待采纳',tone:'warning'};
    case 'conflict': return {status:'attention',label:'采纳冲突 · 草稿已保留',tone:'danger'};
    case 'adopted': return {status:'completed',label:'具名草稿 · 已采纳',tone:'success'};
    case 'read-only': return {status:'completed',label:'具名请求 · 只读执行完成',tone:'success'};
    default: return {status:'review',label:'具名草稿 · 待复核',tone:'warning'};
  }
}

function finalDeliveryView(run) {
  const steps=run.steps || [];
  const records=run.verifications;
  const verification=records?.findLast(record=>record?.state);
  const browser=records?.findLast(record=>record?.kind==='browser');
  const test=records?.findLast(record=>record?.kind==='test');
  const ordinary=!run.parallel && !run.proposalId;
  const multiRole=ordinaryCollaboration(run,steps);
  const checklist=checklistView(run);
  const collaboration=multiRole?collaborationView(run,steps,checklist):null;
  const result=collaboration?.result;
  // Preserve the existing delivery record eligibility while the heading shows all outstanding checks.
  const recordableReply=collaboration?.completedReply && !existingVerificationAttention(run,browser,test,verification)
    ?collaboration.completedReply:undefined;
  const finalReply=!result && run.state==='completed' && !checklist?.blocked
    ?deliveryAnswer(run,checklist,steps.findLast(step=>step.state==='completed' && step.output?.trim() &&
      (!checklist || !step.deliveryRemediation || step.deliveryRemediation.scopes?.includes('reply')))):undefined;
  const directReply=ordinary && !multiRole && finalReply && canAnswer(finalReply) && deliversReply(finalReply)
    ?finalReply:undefined;
  const readOnlyNote=readOnlyExecutionNote(run);
  return {collaboration,finalReply,saveableReply:result || recordableReply || directReply,browser,test,verification,readOnlyNote,
    ...(checklist?{checklist}:{})};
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

module.exports={finalDeliveryView,finalChanges,ordinaryCollaboration,readOnlyExecutionNote,namedDraftOutcome,taskTitle,verificationKind,verificationStatus,
  checklistView,pendingChecks};
