'use strict';

const {acceptanceFor}=require('./delivery-remediation.cjs');
const {requiredTestError,reviewContinuationError}=require('./project-verification.cjs');
const {ordinaryCollaboration,readOnlyExecutionNote,taskTitle}=require('./final-delivery-view.cjs');
const {unresolvedVerifications,verificationFailed,verificationKey,verificationLabel}=require('./verification-results.cjs');
const {receiptId}=require('./history-search-content.cjs');

const recentLimit=40;
const projectKey=path=>path.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();

function latestReview(parallel) {
  if(parallel.state==='applied' && parallel.applied && !parallel.applied.undo) {
    const projectCheck=parallel.checks?.findLast(item=>item.phase==='project' && item.reviewKey===parallel.applied.reviewKey);
    if(projectCheck?.state==='failed' || projectCheck?.state==='interrupted') {
      return {kind:'parallel',status:'review',detail:'需要复核原项目验证',recordId:projectCheck.id,at:projectCheck.finishedAt};
    }
  }
  if(!['ready','conflicts','validated'].includes(parallel.state)) return null;
  const review=parallel.review;
  if(parallel.pendingManual || parallel.state==='conflicts' || review?.conflicts?.length) {
    return {kind:'parallel',status:'review',detail:'处理文件冲突'};
  }
  if(!review?.reviewKey || !review.files?.length) return null;
  const check=parallel.checks?.findLast(item=>item.phase==='combined' && item.reviewKey===review.reviewKey);
  if(parallel.state==='validated' && check?.state==='passed') {
    return {kind:'parallel',status:'adopt',detail:'合并验证已通过',at:check.finishedAt};
  }
  return {kind:'parallel',status:'review',detail:check?.state==='failed'?'合并验证未通过':'需要验证合并结果',recordId:check?.id,at:check?.finishedAt};
}

function verificationReview(run,record,label='需要复核项目验证') {
  const collaboration=record && ordinaryCollaboration(run);
  const detail=collaboration?label+' · '+verificationLabel(record):label;
  const recordId=collaboration?receiptId(record,run.verifications.lastIndexOf(record)):record?.id;
  return {kind:'run',status:'review',panel:'verification',detail,recordId,at:record?.finishedAt};
}

function verificationResolvedAt(history=[]) {
  const failed=new Set();
  let resolvedAt=0;
  for(const item of history) {
    if(!item || item.required) continue;
    const key=verificationKey(item);
    if(!key) continue;
    if(verificationFailed(item)) failed.add(key);
    else if(item.state==='passed' && failed.delete(key) && Number.isFinite(item.finishedAt)) {
      resolvedAt=Math.max(resolvedAt,item.finishedAt);
    }
  }
  return resolvedAt;
}

function runEntry(run,edit,isLatest) {
  const verification=run.verifications?.at(-1);
  const pendingFailure=verification?.state==='running' && isLatest && ordinaryCollaboration(run) &&
    unresolvedVerifications(run.verifications)[0];
  if(pendingFailure) return verificationReview(run,pendingFailure);
  if(run.state==='queued' || run.state==='running') {
    const step=run.steps?.find(item=>item.state===run.state);
    if(!step && verification?.state==='running') {
      return {kind:'run',status:'running',panel:'verification',detail:'运行项目验证',recordId:verification.id,at:verification.startedAt};
    }
    return {kind:'run',status:run.state,stepId:step?.id,detail:step?.roleName,at:step?.startedAt};
  }

  const parallel=run.parallel;
  const parallelCheck=parallel?.checks?.findLast(check=>check.state==='running');
  if(parallel?.state==='applying' || parallelCheck) {
    return {kind:'parallel',status:'running',detail:parallelCheck?'验证并行改动':'采纳并行改动',recordId:parallelCheck?.id,at:parallelCheck?.startedAt};
  }
  if(edit?.applying) return {kind:'visual',status:'running',detail:'采纳网页试改',at:edit.updatedAt};
  if(verification?.state==='running') {
    return {kind:'run',status:'running',panel:'verification',detail:'运行项目验证',recordId:verification.id,at:verification.startedAt};
  }

  if(run.state==='completed') {
    const configuredReview=parallel && latestReview(parallel);
    if(configuredReview) return configuredReview;
    if(edit?.state==='ready' && edit.files?.length) {
      return edit.reviewStale
        ? {kind:'visual',status:'review',detail:'需要重新核对网页草稿',at:edit.updatedAt}
        : {kind:'visual',status:'adopt',detail:'网页试改已完成',at:edit.updatedAt};
    }
  }

  if(!isLatest) return null;
  const branch=run.state==='failed' && parallel && run.steps?.find(step=>step.failure?.kind==='delivery');
  if(branch) return {kind:'parallel',status:'review',stepId:branch.id,detail:'需要复核职位交付',at:branch.finishedAt};
  const delivery=run.deliveryChecks?.at(-1);
  if(delivery?.state==='failed') {
    return {kind:'run',status:'review',panel:'delivery',detail:'需要复核交付条件',at:delivery.checkedAt};
  }
  if(run.requiredTest && run.steps?.length && run.steps.every(step=>step.state==='completed')) {
    const required=run.verifications?.findLast(item=>item?.required && item.scriptId===run.requiredTest);
    if(required?.state!=='passed') {
      return verificationReview(run,required,'需要复测本轮必跑测试');
    }
  }
  if(edit?.state==='failed' && (run.state==='failed' || run.state==='interrupted' || run.state==='completed')) {
    return {kind:'visual',status:'attention',panel:'preview',detail:'处理网页试改',at:edit.updatedAt};
  }
  const reviewStep=run.state==='failed' && run.steps?.findLast(step=>step.kind==='review' && ['fail','unverified'].includes(step.verdict));
  if(reviewStep) return {kind:'run',status:'review',stepId:reviewStep.id,reviewStep,detail:'职位审查待复核',at:reviewStep.finishedAt};

  if(run.state==='failed' || run.state==='interrupted') {
    const step=run.steps?.find(item=>item.state===run.state) || run.steps?.find(item=>['failed','interrupted'].includes(item.state));
    const reason=run.state==='failed'?'执行失败':'执行中断';
    return {kind:parallel && !step?'parallel':'run',status:'attention',stepId:step?.id,
      detail:step?.roleName?step.roleName+' · '+reason:reason,at:step?.finishedAt || run.finishedAt};
  }
  if(parallel?.state==='failed') return {kind:'parallel',status:'attention',detail:'需要检查合并预览',at:run.finishedAt};

  const [remaining]=unresolvedVerifications(run.verifications);
  if(remaining) return verificationReview(run,remaining);
  return null;
}

function completionTime(run,edit) {
  // Historical runs must pass the same checks even when the active board
  // hides their old attention items.
  if(run.state!=='completed' || runEntry(run,edit,true) || requiredTestError(run)) return 0;
  const receipt=run.deliveryChecks?.at(-1);
  if(run.deliveryCheckPending || acceptanceFor(run) && receipt?.state!=='passed') return 0;
  if(run.proposalId && !['accepted','unchanged'].includes(edit?.state)) return 0;

  const parallel=run.parallel;
  const applied=parallel?.applied;
  const projectCheck=applied?.reviewKey && parallel.checks?.findLast(item=>item.phase==='project' && item.reviewKey===applied.reviewKey);
  if(parallel && parallel.state!=='unchanged' && (parallel.state!=='applied' || projectCheck?.state!=='passed')) return 0;

  const finished=Number.isFinite(run.finishedAt) && run.finishedAt>0?run.finishedAt:
    (run.steps || []).reduce((at,step)=>Math.max(at,Number.isFinite(step.finishedAt)?step.finishedAt:0),0);
  return Math.max(finished,receipt?.checkedAt || 0,edit?.acceptedAt || 0,applied?.at || 0,projectCheck?.finishedAt || 0,
    verificationResolvedAt(run.verifications),
    run.requiredTest && run.verifications?.findLast(item=>item?.kind==='test' && item.required && item.scriptId===run.requiredTest)?.finishedAt || 0);
}

function getTaskBoard(threads,options) {
  const recent=options?.view==='completed';
  const project=recent && typeof options.project==='string'?projectKey(options.project):'';
  const rows=[];
  for(const thread of threads) {
    if(!thread?.id || !thread.runs?.length) continue;
    if(project && projectKey(thread.project || '')!==project) continue;
    const edits=new Map((thread.visualEdits || []).map(edit=>[edit.runId,edit]));
    const latest=thread.runs.at(-1);
    for(const run of thread.runs) {
      if(!run?.id) continue;
      const candidate=run.proposalId && edits.get(run.id);
      const edit=candidate?.id===run.proposalId?candidate:null;
      const completedAt=recent?completionTime(run,edit):0;
      const completedDetail=completedAt?readOnlyExecutionNote(run):'';
      const entry=recent?(completedAt && {at:completedAt,kind:'run',status:'completed',...(completedDetail?{detail:completedDetail}:{})}):runEntry(run,edit,run===latest);
      const {at,kind,status,stepId,panel,detail,recordId,reviewStep}=entry || {};
      if(!status) continue;
      const expectedAttempt=reviewStep?.attempt || 1;
      const reviewContinuation=reviewStep?.id && thread.project && !run.needsVisualRevision &&
        Number.isSafeInteger(expectedAttempt) && expectedAttempt>0 && !reviewContinuationError(run,reviewStep,expectedAttempt) &&
        !thread.runs.some(item=>item!==run && ['queued','running'].includes(item.state))
        ?{stepId,expectedAttempt}:undefined;
      rows.push({id:`${thread.id}/${run.id}`,threadId:thread.id,runId:run.id,kind,status,project:thread.project || '',
        title:taskTitle(thread,run),updatedAt:at || run.finishedAt || run.createdAt || thread.updatedAt || 0,
        ...(kind==='visual'?{proposalId:edit.id}:{}),...(stepId?{stepId}:{}),...(panel?{panel}:{}),...(detail?{detail}:{}),...(recordId?{recordId}:{}),
        ...(reviewContinuation?{panel:'verification',reviewContinuation}:{})});
    }
  }
  rows.sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
  return recent?rows.slice(0,recentLimit):rows;
}

module.exports={getTaskBoard};
