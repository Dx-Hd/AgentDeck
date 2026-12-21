'use strict';

const {diffRows,stepChanges,unlabeledDiffFile}=require('./diff-lines.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {requiredTestError,reviewContinuationError,reReviewTarget,withWriteVersion}=require('./project-verification.cjs');
const {runOutcome,receiptState,recoverySummary}=require('./run-outcome.cjs');
const {ordinaryCollaboration,readOnlyExecutionNote,namedDraftOutcome,taskTitle,checklistView,pendingChecks}=require('./final-delivery-view.cjs');
const {finalDeliveryPreview}=require('./automation-delivery-preview.cjs');
const {verificationFailed,verificationKey,verificationLabel,verificationKind,reusablePreReviewReceipt,
  isReviewCombination,isInterruptedReviewReceipt,interruptedReviewProgress,reviewInterruptionReason,reviewStageTimings}=require('./verification-results.cjs');
const {reviewReceiptSummary}=require('./project-test-log.cjs');
const {runningReviewStage}=require('./review-stage-progress.cjs');
const {receiptId}=require('./history-search-content.cjs');
const {projectTeamKey,projectRolesFor}=require('./project-team.cjs');
const {antigravityDenialReasonLabels,antigravityWriteConflictStageLabel,antigravityWriteConflictReasonLabel,
  isAntigravityEmptyDenialStep,antigravityConfirmedWriteConflictPaths,resolveStepFailureDisplay,
  resolveAntigravityWriteConflictFallback,projectConflictFallbackFor}=require('./provider-errors.cjs');
const {resolveMatchedRecoveryStop}=require('./recovery-stop-view.cjs');

const recentLimit=40;
const maxConflictFiles=5;
const maxConflictPathLength=240;
const projectKey=path=>path.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();
const validTime=value=>typeof value==='number' && Number.isFinite(value) && value>0?value:null;
const nonEmptyText=value=>typeof value==='string'?value.trim():'';

function hasStepContinuationReceipt(run,step) {
  if(!run || !step || typeof step.id!=='string' || !step.id) return false;
  const events=Array.isArray(run.recovery?.events)?run.recovery.events:[];
  if(!events.length) return false;
  const attempt=Number.isInteger(step.attempt) && step.attempt>0?step.attempt:1;
  const event=events.findLast(item=>{
    if(!item || item.stepId!==step.id) return false;
    const eventAttempt=Number.isInteger(item.attempt) && item.attempt>0?item.attempt:1;
    return eventAttempt===attempt;
  });
  if(!event || !['reserved','running'].includes(event.status)) return false;
  const scope=event.kind || run.recovery?.scope || 'automation';
  if(scope==='project-quota' || scope==='project-review') return true;
  const fromProvider=nonEmptyText(event.from?.provider);
  const fromModel=nonEmptyText(event.from?.model);
  const toProvider=nonEmptyText(event.to?.provider);
  const toModel=nonEmptyText(event.to?.model);
  if(!toProvider && !toModel) return false;
  return fromProvider!==toProvider || fromModel!==toModel;
}

function runningStepModel(run,step) {
  if(!step || step.state!=='running') return undefined;
  const reqSource=step.requestedProfile && typeof step.requestedProfile==='object'
    ?step.requestedProfile
    :(step.role && typeof step.role==='object'?step.role:null);
  const provider=nonEmptyText(step.provider) || nonEmptyText(reqSource?.provider);
  const confirmedModel=Number.isFinite(step.startedAt)?nonEmptyText(step.confirmedModel):'';
  const fallback=hasStepContinuationReceipt(run,step);
  const projectConflictFallback=projectConflictFallbackFor(step);
  const source=projectConflictFallback?{projectConflictFallback}:{};
  if(confirmedModel) {
    return {
      provider,
      model:confirmedModel,
      requested:false,
      fallback,
      ...source,
    };
  }
  const requestedModel=nonEmptyText(reqSource?reqSource.model:step.model);
  if(!provider && !requestedModel) return undefined;
  return {
    provider,
    model:requestedModel,
    requested:true,
    fallback,
    ...source,
  };
}

function stepPhase(step) {
  if(!step) return '开发';
  if(step.kind==='plan') return '规划';
  if(step.kind==='review') return step.access==='read'?'只读审查':'审查';
  if(step.kind==='summary') return '汇总';
  return '开发';
}

function runningProgressFor(run,entry) {
  const currentReceipt=entry?.panel==='verification'?run.verifications?.at(-1):undefined;
  const reviewStage=runningReviewStage(currentReceipt);
  if(entry?.status!=='running' && !(entry?.status==='review' && reviewStage)) return undefined;
  const steps=Array.isArray(run?.steps)?run.steps:[];
  const totalSteps=steps.length;
  const completedSteps=steps.filter(item=>item?.state==='completed').length;
  let stageLabel='执行中';
  let currentModel;
  if(reviewStage) {
    return {...reviewStage,verificationId:currentReceipt.id,completedSteps,totalSteps};
  }
  if(entry.kind==='parallel') {
    stageLabel=entry.detail==='验证并行改动'?'正在验证并行改动':'正在采纳并行改动';
  } else if(entry.kind==='visual') {
    stageLabel='正在采纳网页试改';
  } else if(entry.panel==='verification') {
    const runningVerification=run?.verifications?.findLast(item=>item?.state==='running') || run?.verifications?.at(-1);
    const kindLabel=runningVerification?verificationKind(runningVerification):'项目验证';
    stageLabel='正在'+kindLabel;
  } else {
    const runningStep=entry.stepId
      ?steps.find(item=>item?.id===entry.stepId && item?.state==='running')
      :steps.find(item=>item?.state==='running');
    if(runningStep) {
      stageLabel='正在'+stepPhase(runningStep);
      if(!run?.parallel) currentModel=runningStepModel(run,runningStep);
    } else {
      const queuedStep=steps.find(item=>item?.state==='queued');
      if(queuedStep) stageLabel='等待'+stepPhase(queuedStep);
    }
  }
  return {
    stageLabel,
    completedSteps,
    totalSteps,
    stageStartedAt:validTime(entry.at),
    ...(currentModel?{currentModel}:{}),
  };
}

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

function reasonPreview(value) {
  if(typeof value!=='string') return '';
  const text=value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').trimStart();
  // RPC and imported CLI adapters append stderr directly after the exit notice.
  const exit=/^CLI 提前退出（(?:-?\d{1,10}|SIG[A-Z0-9]{1,20})）。/.exec(text) ||
    /^[^\x00-\x1f\x7f]{1,60}? 异常退出（(?:-?\d{1,10}|null)）。/.exec(text);
  if(exit) return exit[0];
  if(text.startsWith('CLI 提前退出')) return 'CLI 提前退出。';
  const message=text
    .split(/(?:^|[\r\n])[^\S\r\n]*at\s+[^\r\n]+:\d+:\d+\)?(?=[\r\n]|$)/,1)[0]
    .replace(/[\x00-\x1f\x7f\s]+/g,' ').trim();
  const characters=Array.from(message).slice(0,121);
  return characters.length>120?characters.slice(0,119).join('')+'…':message;
}

function antigravityDenialReason(step,conflictFiles) {
  if(!isAntigravityEmptyDenialStep(step)) return '';
  const labels=antigravityDenialReasonLabels(step.failure.denialReasons);
  if(!labels.length) return '';
  if(!conflictFiles.length && step.failure.denialReasons.includes('write-conflict')) {
    labels.push(antigravityWriteConflictStageLabel(),antigravityWriteConflictReasonLabel());
  }
  return reasonPreview(['Antigravity 未返回正文','工作台记录到权限拒绝',...labels].join('。')+'。');
}

function conflictPathPreview(relative) {
  const characters=Array.from(relative);
  if(characters.length<=maxConflictPathLength) return relative;
  return characters.slice(0,119).join('')+'…'+characters.slice(-120).join('');
}

function readableStepDiffFiles(step,project='') {
  const files=new Set();
  if(!step || step.changeEvidence?.source!=='workspace' || typeof step.diff!=='string' || !step.diff.trim()) return files;
  for(const [file,patches] of stepChanges(step,project)) {
    if(!file || file===unlabeledDiffFile) continue;
    if(patches.some(patch=>diffRows(patch).some(row=>row.hunk!==undefined && /^[+-]/.test(row.line)))) {
      files.add(file);
    }
  }
  return files;
}

function antigravityWriteConflictFiles(step,project='') {
  const confirmed=antigravityConfirmedWriteConflictPaths(step);
  if(!confirmed.length) return [];
  const diffFiles=readableStepDiffFiles(step,project);
  const files=new Map();
  for(const {relative,stage,reason} of confirmed) {
    const file=conflictPathPreview(relative);
    const previous=files.get(file);
    if(previous) {
      if(previous.relative!==relative) previous.relative='';
      if(previous.relative!==relative || previous.stage!==stage) previous.stage='';
      if(previous.relative!==relative || previous.reason!==reason) previous.reason='';
    } else if(files.size<maxConflictFiles) files.set(file,{relative,stage,reason});
  }
  return [...files].map(([file,{relative,stage,reason}])=>({
    file,
    stageLabel:antigravityWriteConflictStageLabel(stage),
    reasonLabel:antigravityWriteConflictReasonLabel(reason),
    ...(relative && diffFiles.has(relative)?{diffFile:relative}:{}),
  }));
}

function inactiveGoalDetail(run,isLatest) {
  const goal=run.goal;
  if(goal?.state==='paused' && require('./goal-plan.cjs').pauseDeadline(run)<=Date.now())
    return (isLatest?'持续目标':'旧轮次')+'已截止 · 可核对记录或取消目标，继续工作请新建目标';
  if(isLatest) return '';
  if(goal?.state==='paused') return goal.stage==='proof'?'旧轮次待复核证据 · 可查看记录或取消目标':'旧轮次已暂停 · 可查看记录或取消目标';
  if(goal?.state==='passed' && goal.files?.length && !goal.adoptedAt && !goal.retainedAt) {
    return '旧轮次草稿 · 核对差异并决定是否保留，不能写回项目';
  }
  return '';
}

function runEntry(run,edit,isLatest,project='') {
  if(run.goal?.state==='unverified') return {kind:'run',status:'review',panel:'delivery',
    detail:'持续目标的证据或授权待核对',at:run.finishedAt};
  if(run.goal?.state==='paused' || run.goal?.state==='passed' && run.goal.files?.length && !run.goal.adoptedAt && !run.goal.retainedAt) {
    const status=run.goal.state==='passed'?'adopt':run.goal.stage==='proof'?'review':'attention';
    const detail=inactiveGoalDetail(run,isLatest) ||
      (run.goal.state==='paused'?'持续目标暂停 · '+run.goal.reason:'持续目标达标 · 等待本机采纳');
    return {kind:'run',status,panel:'delivery',detail,at:run.finishedAt};
  }
  const verification=run.verifications?.at(-1);
  if(verification?.reReview && verification.state==='running') {
    return {kind:'run',status:'running',panel:'verification',detail:'重新验证并复审 · 运行项目测试',
      recordId:verification.id,at:verification.startedAt};
  }
  const pendingFailure=verification?.state==='running' && isLatest && ordinaryCollaboration(run) &&
    pendingChecks(run)[0];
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

  const checklist=isLatest && checklistView(run);
  if(checklist?.blocked) {
    return {kind:'run',status:'review',panel:'delivery',detail:checklist.detail,at:checklist.checkedAt};
  }
  if(run.state==='completed') {
    const draft=namedDraftOutcome(run);
    if(draft && draft.status!=='completed') {
      const [remaining]=pendingChecks(run,checklist);
      if(remaining) return verificationReview(run,remaining);
      return {kind:'run',status:draft.status,panel:'named-draft',detail:draft.label};
    }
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
  if(!checklist && delivery?.state==='failed') {
    return {kind:'run',status:'review',panel:'delivery',detail:'需要复核交付条件',at:delivery.checkedAt};
  }
  if(run.requiredTest && (run.steps || []).every(step=>['completed','skipped'].includes(step.state))) {
    const required=run.verifications?.findLast(item=>item?.kind==='test' && item.required && item.scriptId===run.requiredTest);
    // Historical imports may have a completed run without a workbench test
    // identity. Keep it in history and mark the evidence as unconfirmed.
    if(required?.state!=='passed' || receiptState(required,withWriteVersion(run))==='stale') {
      return verificationReview(run,required,'需要复测本轮必跑测试');
    }
  }
  if(edit?.state==='failed' && (run.state==='failed' || run.state==='interrupted' || run.state==='completed')) {
    return {kind:'visual',status:'attention',panel:'preview',detail:'处理网页试改',at:edit.updatedAt};
  }
  const ordinaryFailure=!parallel && !run.proposalId && !run.namedDraft;
  const failedStep=run.state==='failed' && run.steps?.find(step=>step.state==='failed');
  const reviewStep=run.state==='failed' && run.steps?.findLast(step=>step.kind==='review' &&
    ['fail','unverified'].includes(step.verdict) && (!ordinaryFailure || !failedStep || step.state==='failed'));
  if(reviewStep) {
    const confirmed=resolveStepFailureDisplay(reviewStep)?.kind==='review';
    const rejected=(ordinaryFailure || confirmed) && reviewStep.state==='failed' && reviewStep.verdict==='fail';
    const conflictFiles=ordinaryFailure && reviewStep.verdict==='unverified'?antigravityWriteConflictFiles(reviewStep,project):[];
    const stop=ordinaryFailure && reviewStep.verdict==='unverified'?resolveMatchedRecoveryStop(run,reviewStep):null;
    const denial=ordinaryFailure && reviewStep.verdict==='unverified'?antigravityDenialReason(reviewStep,conflictFiles):'';
    const reason=rejected
      ?(typeof reviewStep.error==='string'
        ?reasonPreview(reviewStep.error.trimStart().replace(/^验收未通过(?:[。.!！]|$)/,'')):'') || '未记录具体原因'
      :confirmed && typeof reviewStep.error==='string'
        ?reasonPreview(reviewStep.error.trimStart().replace(/^验收仍待验证(?:[。.!！]|$)/,''))
        :(stop && reasonPreview(stop.detail)) || denial || (run.namedDraft?reasonPreview(reviewStep.error):'');
    const recoveryEvidence=stop && (stop.captureIncomplete || stop.fileCount>0 || stop.unverifiedCount>0)
      ?{captureIncomplete:stop.captureIncomplete,files:stop.files,fileCount:stop.fileCount,unverifiedCount:stop.unverifiedCount}
      :undefined;
    return {kind:'run',status:'review',stepId:reviewStep.id,reviewStep,
      detail:rejected?'职位审查待复核 · 审查退回':'职位审查待复核',at:reviewStep.finishedAt,
      ...(reason?{reason}:{}),...(conflictFiles.length?{conflictFiles}:{}),
      ...(recoveryEvidence?{recoveryEvidence}:{})};
  }

  if(run.state==='failed' || run.state==='interrupted') {
    const step=(run.state==='failed'?failedStep:run.steps?.find(item=>item.state==='interrupted')) ||
      run.steps?.find(item=>['failed','interrupted'].includes(item.state));
    let category=run.state==='failed'?'执行失败':'执行中断';
    let reason, conflictFiles, recoveryEvidence;
    if(ordinaryFailure) {
      const state=step?.state || run.state;
      category=state==='interrupted'?'任务中断':step && step.failure?.kind!=='delivery'?'模型执行失败':'执行失败';
      const failure=step?.failure;
      conflictFiles=antigravityWriteConflictFiles(step,project);
      const stop=resolveMatchedRecoveryStop(run,step);
      reason=(stop && reasonPreview(stop.detail)) || antigravityDenialReason(step,conflictFiles) || reasonPreview(step?step.error:run.error) ||
        (failure?.kind && failure.kind!=='other' && reasonPreview(failure.title)) || '未记录具体原因';
      if(stop && (stop.captureIncomplete || stop.fileCount>0 || stop.unverifiedCount>0)) {
        recoveryEvidence={captureIncomplete:stop.captureIncomplete,files:stop.files,fileCount:stop.fileCount,unverifiedCount:stop.unverifiedCount};
      }
    }
    return {kind:parallel && !step?'parallel':'run',status:'attention',stepId:step?.id,
      detail:step?.roleName?step.roleName+' · '+category:category,at:step?.finishedAt || run.finishedAt,
      ...(reason?{reason}:{}),...(conflictFiles?.length?{conflictFiles}:{}),
      ...(recoveryEvidence?{recoveryEvidence}:{}),
      ...(ordinaryFailure && step?{failedStep:step}:{})};
  }
  if(parallel?.state==='failed') return {kind:'parallel',status:'attention',detail:'需要检查合并预览',at:run.finishedAt};

  const [remaining]=pendingChecks(run,checklist);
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
    run.namedDraft?.state==='adopted'?validTime(run.namedDraft.acceptedAt) || 0:0,
    verificationResolvedAt(run.verifications),
    run.requiredTest && run.verifications?.findLast(item=>item?.kind==='test' && item.required && item.scriptId===run.requiredTest)?.finishedAt || 0);
}

function boundVerificationReceipt(run,entry) {
  const verifications=Array.isArray(run?.verifications)?run.verifications:[];
  if(!verifications.length) return undefined;
  const boardId=entry?.kind!=='parallel' && typeof entry?.recordId==='string'?entry.recordId:'';
  const reviewStep=entry.reviewStep || (entry.kind==='run' && run.steps?.findLast(step=>step.kind==='review' &&
    (entry.status==='completed' || step.id===entry.stepId)));
  const preReviewId=typeof reviewStep?.preReviewVerificationId==='string'?reviewStep.preReviewVerificationId:'';
  const targetId=boardId || preReviewId;
  if(!targetId) return undefined;
  const index=verifications.findIndex((item,idx)=>item && (item.id===targetId || receiptId(item,idx)===targetId));
  if(index<0) return undefined;
  const record=verifications[index];
  if(!record || record.kind!=='test') return undefined;
  const stageTimings=reviewStageTimings(record);
  const stoppedCombination=isReviewCombination(record) &&
    (record.state==='interrupted' || (record.state==='failed' && record.reviewInterruption==='timeout'));
  if(record.workbenchTest!==true && !stoppedCombination && !stageTimings.length &&
      !(record.reReview && ['running','failed','interrupted'].includes(record.state))) return undefined;
  const startedAt=validTime(record.startedAt);
  const finishedAt=validTime(record.finishedAt);
  const durationMs=startedAt!==null && finishedAt!==null && finishedAt>=startedAt?finishedAt-startedAt:null;
  const summary=reviewReceiptSummary(record);
  const interrupted=entry.status==='review' && isInterruptedReviewReceipt(record);
  return {
    recordId:receiptId(record,index),
    label:verificationLabel(record),
    state:record.state==='passed'?receiptState(record,withWriteVersion(run)):record.state || 'unknown',
    ...(durationMs!==null?{durationMs}:{}),
    ...(stageTimings.length?{stageTimings}:{}),
    ...(interrupted?{interruption:{
      reason:reviewInterruptionReason(record),
      progress:interruptedReviewProgress(record),
    }}:{}),
    ...(record.legacy?{legacy:true}:{}),
    ...(Number.isInteger(record.exitCode)?{exitCode:record.exitCode}:{}),
    ...(summary?{reviewSummary:{
      node:{completeStats:summary.node.completeStats},
      windowsUi:{
        state:summary.windowsUi.state,
        suites:summary.windowsUi.suites,
        breakdown:summary.windowsUi.breakdown?{counts:summary.windowsUi.breakdown.counts}:null,
      },
    }}:{}),
  };
}

function resolveConflictFallback(thread,run,entry,removed,context) {
  if(!context || entry?.kind!=='run' || entry?.status!=='attention' || !entry.failedStep) return undefined;
  const project=thread.project || '';
  const projectKeyValue=projectTeamKey(project);
  const projectRemoved=!project || removed.has(projectKeyValue);
  const projectTeam=typeof context.projectTeam==='function'
    ?context.projectTeam(project)
    :context.projectTeams?.[projectKeyValue];
  const allRoles=Array.isArray(context.roles)?context.roles:[];
  const enabledRoles=projectRolesFor(allRoles,projectTeam).filter(role=>role.enabled!==false);
  const tools=Array.isArray(context.tools)?context.tools:[];
  const fallback=resolveAntigravityWriteConflictFallback({
    run,
    step:entry.failedStep,
    projectTeam,
    enabledRoles,
    allRoles,
    tools,
    projectRemoved,
  });
  if(!fallback?.eligible) return undefined;
  const {eligible,available,disabledReason,modelOverride}=fallback;
  return {
    eligible,
    available,
    ...(disabledReason?{disabledReason}:{}),
    ...(modelOverride?{modelOverride}:{}),
    expectedAttempt:entry.failedStep.attempt || 1,
  };
}

function getTaskBoard(threads,options,removedProjects=[],context=null) {
  const recent=options?.view==='completed';
  const project=recent && typeof options.project==='string'?projectKey(options.project):'';
  const removed=new Set(recent?[]:removedProjects);
  const rows=[];
  const recentById=recent?new Map():null;
  for(const thread of threads) {
    if(!thread?.id || !thread.runs?.length) continue;
    if(removed.has(projectTeamKey(thread.project))) continue;
    if(project && projectKey(thread.project || '')!==project) continue;
    const edits=new Map((thread.visualEdits || []).map(edit=>[edit.runId,edit]));
    const latest=thread.runs.at(-1);
    for(const [runIndex,run] of thread.runs.entries()) {
      if(!run?.id) continue;
      const candidate=run.proposalId && edits.get(run.id);
      const edit=candidate?.id===run.proposalId?candidate:null;
      const goal=run.goal && (run.goal.state==='passed' || require('./goal-plan.cjs').incompleteHistory(run))?
        require('./project-evidence-view.cjs').evidenceRun(thread,run).goal:run.goal;
      const checked=goal===run.goal?run:Object.create(run,{goal:{value:goal}});
      const completedAt=recent?completionTime(checked,edit):0;
      const completedDetail=completedAt?[namedDraftOutcome(run)?.label || readOnlyExecutionNote(run),
        checklistView(run)?.detail].filter(Boolean).join(' · '):'';
      let entry=recent?(completedAt && {at:completedAt,kind:'run',status:'completed',...(completedDetail?{detail:completedDetail}:{})}):runEntry(checked,edit,run===latest,thread.project || '');
      const reReview=recent?undefined:reReviewTarget(thread,run)?.preview;
      if(reReview) {
        const verification=run.verifications?.at(-1);
        const stopped=verification?.reReview && verification.reviewContinuation?.state==='skipped';
        if(entry?.status==='review') {
          if(stopped) entry={...entry,reason:reasonPreview(verification.reviewContinuation.error),
            ...(!entry.recordId?{recordId:verification.id,at:verification.finishedAt}:{})};
        } else {
          entry={kind:'run',status:'review',stepId:reReview.stepId,detail:'需要重新验证并复审',
            ...(verification?.id?{recordId:verification.id,at:verification.finishedAt}:{}),
            ...(stopped?{reason:reasonPreview(verification.reviewContinuation.error)}:{})};
        }
      }
      const {at,kind,status,stepId,panel,detail,recordId,reviewStep,reason,conflictFiles,recoveryEvidence}=entry || {};
      if(!status) continue;
      const rowId=`${thread.id}/${run.id}`;
      if(recentById) recentById.set(rowId,{thread,run,entry});
      const verificationReceipt=recent?undefined:boundVerificationReceipt(run,entry);
      const expectedAttempt=reviewStep?.attempt || 1;
      const reviewContinuation=reviewStep?.id && thread.project && !run.needsVisualRevision &&
        Number.isSafeInteger(expectedAttempt) && expectedAttempt>0 && !reviewContinuationError(run,reviewStep,expectedAttempt) &&
        !thread.runs.some(item=>item!==run && ['queued','running'].includes(item.state))
        ?{stepId,expectedAttempt}:undefined;
      const canSupplementReview=Boolean(reviewContinuation && reusablePreReviewReceipt(run,reviewStep));
      const conflictFallback=resolveConflictFallback(thread,run,entry,removed,context);
      const recovery=stepId && kind==='run' && !recent?recoverySummary(run):null;
      const canRetry=Boolean(recovery && recovery.stepId===stepId && entry.failedStep && !conflictFallback &&
        !reReview && !run.needsVisualRevision && !thread.archivedAt && run===latest &&
        !['device','relay'].includes(run.source?.kind) && !thread.runs.some(item=>['queued','running'].includes(item.state)));
      const outcome=!recent && kind==='run' && (status==='attention' || status==='review')?runOutcome(withWriteVersion(run)):null;
      const runningProgress=runningProgressFor(run,entry);
      const executionStartedAt=validTime(run.startedAt);
      const executionFinishedAt=validTime(run.finishedAt);
      const executionDurationMs=recent && executionStartedAt!==null && executionFinishedAt!==null && executionFinishedAt>=executionStartedAt
        ?executionFinishedAt-executionStartedAt
        :null;
      rows.push({id:rowId,threadId:thread.id,runId:run.id,kind,status,project:thread.project || '',
        title:taskTitle(thread,run),updatedAt:at || run.finishedAt || run.createdAt || thread.updatedAt || 0,
        ...(recent && thread.runs.length>1?{round:runIndex+1}:{}),
        ...(kind==='visual'?{proposalId:edit.id}:{}),...(stepId?{stepId}:{}),...(panel?{panel}:{}),...(detail?{detail}:{}),...(recordId?{recordId}:{}),
        ...(reason?{reason}:{}),...(conflictFiles?.length?{conflictFiles}:{}),
        ...(outcome?{outcome}:{}),
        ...(recovery && recovery.stepId===stepId?{recovery:{...recovery,canRetry}}:{}),
        ...(recoveryEvidence?{recoveryEvidence}:{}),
        ...(runningProgress?{runningProgress}:{}),
        ...(executionDurationMs!==null?{executionDurationMs}:{}),
        ...(verificationReceipt?{verificationReceipt}:{}),
        ...(reviewContinuation?{panel:'verification',reviewContinuation}:{}),
        ...(canSupplementReview?{canSupplementReview:true}:{}),
        ...(reReview?{reReview}:{}),
        ...(conflictFallback?{conflictFallback}:{})});
    }
  }
  rows.sort((a,b)=>b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
  if(!recent) return rows;
  return rows.slice(0,recentLimit).map(row=>{
    const item=recentById.get(row.id);
    const verificationReceipt=item?boundVerificationReceipt(item.run,item.entry):undefined;
    const deliveryPreview=item?finalDeliveryPreview(item.thread,row.runId):null;
    const outcome=item?runOutcome(withWriteVersion(item.run)):null;
    if(!verificationReceipt && !deliveryPreview && !outcome) return row;
    return {
      ...row,
      ...(outcome?{outcome}:{}),
      ...(verificationReceipt?{verificationReceipt}:{}),
      ...deliveryPreview,
    };
  });
}

module.exports={getTaskBoard,inactiveGoalDetail};
