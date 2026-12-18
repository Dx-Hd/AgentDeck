import {receiptId} from '../core/history-search-content.cjs';
import {namedDraftOutcome,checklistView,pendingChecks,verificationStatus} from '../core/final-delivery-view.cjs';
import {projectTeamKey} from '../core/project-team.cjs';
import {resolveStepFailureDisplay} from '../core/provider-errors.cjs';
import {verificationKind} from '../core/verification-results.cjs';

const isActive=state=>state==='queued' || state==='running';

const stateLabels={
  queued:'排队中',
  running:'执行中',
  completed:'已完成',
  failed:'执行失败',
  interrupted:'已中断',
  cancelled:'已停止',
  skipped:'已跳过',
};

function stepPhase(step) {
  if(!step) return '开发';
  if(step.kind==='plan') return '规划';
  if(step.kind==='review') return '审查';
  if(step.kind==='summary') return '汇总';
  return '开发';
}

function stepTimingPhase(step) {
  if(!step) return {phaseKey:'develop',phaseLabel:'开发'};
  if(step.kind==='plan') return {phaseKey:'plan',phaseLabel:'规划'};
  if(step.kind==='review') return {phaseKey:'review',phaseLabel:step.access==='read'?'只读审查':'审查'};
  if(step.kind==='summary') return {phaseKey:'summary',phaseLabel:'汇总'};
  return {phaseKey:'develop',phaseLabel:'开发'};
}

const validTime=value=>typeof value==='number' && Number.isFinite(value) && value>0?value:null;

export function formatDuration(ms) {
  if(typeof ms!=='number' || !Number.isFinite(ms) || ms<0) return '暂无耗时';
  const rounded=Math.round(ms);
  if(rounded<1000) return rounded+' ms';
  const totalSeconds=rounded/1000;
  if(totalSeconds<60) return totalSeconds.toFixed(1).replace(/\.0$/,'')+' 秒';
  const wholeSeconds=Math.round(totalSeconds);
  const hours=Math.floor(wholeSeconds/3600);
  const minutes=Math.floor((wholeSeconds%3600)/60);
  const seconds=wholeSeconds%60;
  if(hours>0) return hours+' 小时 '+minutes+' 分 '+seconds+' 秒';
  return minutes+' 分 '+seconds+' 秒';
}

function measureInterval({startedAt,finishedAt,running,notStarted,nowMs}) {
  if(notStarted) return {status:'not-started',durationMs:null,label:'未开始',startedAt:null,finishedAt:null};
  if(running) {
    if(startedAt!==null && nowMs>=startedAt) {
      const durationMs=nowMs-startedAt;
      return {status:'running',durationMs,label:'已用 '+formatDuration(durationMs),startedAt,finishedAt:null};
    }
    return {status:'missing',durationMs:null,label:'暂无耗时',startedAt,finishedAt:null};
  }
  if(startedAt!==null && finishedAt!==null && finishedAt>=startedAt) {
    const durationMs=finishedAt-startedAt;
    return {status:'completed',durationMs,label:formatDuration(durationMs),startedAt,finishedAt};
  }
  return {status:'missing',durationMs:null,label:'暂无耗时',startedAt,finishedAt};
}

export function runTimingView(run,{now=Date.now()}={}) {
  if(!run || typeof run!=='object') return null;
  const nowMs=validTime(now) ?? Date.now();
  const steps=Array.isArray(run.steps)?run.steps:[];
  const verifications=Array.isArray(run.verifications)?run.verifications:[];

  const anyStarted=steps.some(step=>validTime(step?.startedAt)!==null ||
      (Array.isArray(step?.attemptHistory) && step.attemptHistory.some(item=>validTime(item?.startedAt)!==null))) ||
    verifications.some(record=>validTime(record?.startedAt)!==null);
  const runActive=isActive(run.state);
  const runStart=validTime(run.startedAt) ?? validTime(run.createdAt);
  const isElapsedFromCreated=validTime(run.startedAt)===null && runStart!==null;
  const runEnd=validTime(run.finishedAt);
  const runNotStarted=run.state==='queued' && validTime(run.startedAt)===null && !anyStarted;
  const runRunning=runActive && !runNotStarted;

  let total;
  if(runNotStarted) {
    total={status:'not-started',durationMs:null,label:'未开始',startedAt:null,finishedAt:null,isElapsedFromCreated:false};
  } else if(runRunning) {
    if(runStart!==null && nowMs>=runStart) {
      const durationMs=nowMs-runStart;
      total={status:'running',durationMs,label:formatDuration(durationMs),startedAt:runStart,finishedAt:null,isElapsedFromCreated};
    } else {
      total={status:'missing',durationMs:null,label:'暂无耗时',startedAt:runStart,finishedAt:null,isElapsedFromCreated};
    }
  } else if(runStart!==null && runEnd!==null && runEnd>=runStart) {
    const durationMs=runEnd-runStart;
    total={status:'completed',durationMs,label:formatDuration(durationMs),startedAt:runStart,finishedAt:runEnd,isElapsedFromCreated};
  } else {
    total={status:'missing',durationMs:null,label:'暂无耗时',startedAt:runStart,finishedAt:runEnd,isElapsedFromCreated};
  }

  const verificationRefs=new Map();
  const addVerificationRef=id=>{
    if(typeof id==='string' && id) verificationRefs.set(id,(verificationRefs.get(id) || 0)+1);
  };

  const entries=[];
  const stepTimings={};
  let order=0;

  for(const step of steps) {
    if(!step) continue;
    const {phaseKey,phaseLabel}=stepTimingPhase(step);
    const history=Array.isArray(step.attemptHistory)?step.attemptHistory:[];
    const hasHistory=history.length>0;
    const baseRole=typeof step.roleName==='string' && step.roleName?step.roleName:phaseLabel;
    const repairTag=step.repairOfStepId?'返工':'';

    history.forEach((item,index)=>{
      if(!item) return;
      const attemptNum=item.attempt || index+1;
      const reusedVerificationId=item.preReviewVerificationId || item.reviewVerificationId || null;
      addVerificationRef(reusedVerificationId);
      const timing=measureInterval({
        startedAt:validTime(item.startedAt),
        finishedAt:validTime(item.finishedAt),
        running:false,
        notStarted:false,
        nowMs,
      });
      const sourceParts=[baseRole,'第 '+attemptNum+' 次'];
      if(repairTag) sourceParts.push(repairTag);
      entries.push({
        id:'step:'+step.id+':attempt:'+attemptNum+':'+index,
        kind:'step',
        phaseKey,
        phaseLabel,
        sourceLabel:sourceParts.join(' · '),
        stepId:step.id,
        attempt:attemptNum,
        isRepair:Boolean(step.repairOfStepId),
        reusedVerificationId,
        parallel:false,
        order:order++,
        ...timing,
      });
    });

    const currentAttempt=step.attempt || 1;
    const startedAt=validTime(step.startedAt);
    const finishedAt=validTime(step.finishedAt);
    const notStarted=step.state==='queued' && startedAt===null ||
      step.state==='skipped' && startedAt===null ||
      step.state==='cancelled' && startedAt===null && finishedAt===null;
    const running=runActive && step.state==='running';
    const timing=measureInterval({startedAt,finishedAt,running,notStarted,nowMs});
    if(step.id) stepTimings[step.id]=timing;

    const reusedVerificationId=step.preReviewVerificationId || step.reviewVerificationId || null;
    addVerificationRef(reusedVerificationId);
    const sourceParts=[baseRole];
    if(hasHistory || currentAttempt>1) sourceParts.push('第 '+currentAttempt+' 次');
    if(repairTag) sourceParts.push(repairTag);

    entries.push({
      id:'step:'+(step.id || order),
      kind:'step',
      phaseKey,
      phaseLabel,
      sourceLabel:sourceParts.join(' · '),
      stepId:step.id || null,
      attempt:currentAttempt,
      isRepair:Boolean(step.repairOfStepId),
      reusedVerificationId,
      parallel:false,
      order:order++,
      ...timing,
    });
  }

  const seenVerifications=new Set();
  for(let index=0;index<verifications.length;index++) {
    const record=verifications[index];
    if(!record) continue;
    const dedupeKey=typeof record.id==='string' && record.id?'id:'+record.id:'idx:'+index;
    if(seenVerifications.has(dedupeKey)) continue;
    seenVerifications.add(dedupeKey);

    const startedAt=validTime(record.startedAt);
    const finishedAt=validTime(record.finishedAt);
    const running=runActive && record.state==='running';
    const notStarted=record.state==='queued' && startedAt===null;
    const timing=measureInterval({startedAt,finishedAt,running,notStarted,nowMs});
    const reuseCount=typeof record.id==='string' && record.id?(verificationRefs.get(record.id) || 0):0;
    const kindLabel=verificationKind(record);
    const sourceParts=[kindLabel];
    if(record.scriptId) sourceParts.push(record.scriptId);

    entries.push({
      id:'verif:'+dedupeKey,
      kind:'verification',
      phaseKey:'verification',
      phaseLabel:record.kind==='test' && record.workbenchTest===true?'工作台验证':'验证记录',
      sourceLabel:sourceParts.join(' · '),
      verificationId:record.id || null,
      reuseCount,
      reused:reuseCount>1,
      parallel:false,
      order:order++,
      ...timing,
    });
  }

  const started=entries.filter(item=>item.startedAt!==null)
    .sort((a,b)=>(a.startedAt-b.startedAt) || (a.order-b.order));
  const missing=entries.filter(item=>item.startedAt===null && item.status!=='not-started')
    .sort((a,b)=>a.order-b.order);
  const notStartedList=entries.filter(item=>item.status==='not-started')
    .sort((a,b)=>a.order-b.order);

  const measured=started.filter(item=>item.durationMs>0);
  for(let i=0;i<measured.length;i++) {
    const current=measured[i];
    for(let j=0;j<i;j++) {
      const prev=measured[j];
      if(current.startedAt<prev.startedAt+prev.durationMs) {
        current.parallel=true;
        prev.parallel=true;
      }
    }
  }

  const orderedEntries=[...started,...missing,...notStartedList].map(({order:_order,...rest})=>rest);
  const hasLive=runRunning || orderedEntries.some(item=>item.status==='running');
  return {total,entries:orderedEntries,stepTimings,hasLive};
}

function latestWriteTime(run) {
  let latest=Math.max(run?.parallel?.applied?.at || 0,run?.parallel?.applied?.undo?.at || 0);
  const steps=Array.isArray(run?.steps)?run.steps:[];
  for(const step of steps) {
    if(!step || step.access!=='write') continue;
    const attempts=[step,...(Array.isArray(step.attemptHistory)?step.attemptHistory:[])];
    for(const item of attempts) {
      if(!item) continue;
      if(Number.isFinite(item.startedAt)) latest=Math.max(latest,item.startedAt);
      if(Number.isFinite(item.finishedAt)) latest=Math.max(latest,item.finishedAt);
    }
  }
  return latest;
}

function isStaleAfterWrite(record,latestWriteAt) {
  if(!record || !latestWriteAt) return false;
  const preWriteAt=record.preReview?.lastWriteAt;
  if(Number.isFinite(preWriteAt) && preWriteAt<latestWriteAt) return true;
  const recordTime=Number.isFinite(record.startedAt)
    ?record.startedAt
    :(Number.isFinite(record.finishedAt)?record.finishedAt:0);
  return recordTime>0 && recordTime<latestWriteAt;
}

function resolveBoundReceipt(run,steps,latestStep,pendingVerifications,latestWriteAt) {
  const verifications=Array.isArray(run.verifications)?run.verifications:[];
  if(!verifications.length) return {record:null,recordId:undefined};

  const running=verifications.findLast(item=>item?.state==='running');
  if(running) {
    return {record:running,recordId:receiptId(running,verifications.lastIndexOf(running))};
  }

  if(pendingVerifications.length>0) {
    const failed=pendingVerifications[0];
    const index=verifications.lastIndexOf(failed);
    if(index>=0) return {record:failed,recordId:receiptId(failed,index)};
  }

  const latestStateRecord=verifications.findLast(item=>item?.state &&
    (run.state!=='cancelled' || item.state!=='passed')) || null;
  const latestStateIndex=latestStateRecord?verifications.lastIndexOf(latestStateRecord):-1;
  const reviewStep=latestStep?.kind==='review'?latestStep:
    (!isActive(run.state)?steps.findLast(step=>step?.kind==='review'):null);
  const preId=reviewStep?.preReviewVerificationId;
  if(run.state!=='cancelled' && typeof preId==='string' && preId) {
    const preIndex=verifications.findLastIndex(item=>item?.id===preId);
    const preRecord=preIndex>=0?verifications[preIndex]:null;
    if(preRecord?.preReview && isPassedWorkbenchTest(preRecord) && !isStaleAfterWrite(preRecord,latestWriteAt)) {
      return {record:preRecord,recordId:receiptId(preRecord,preIndex)};
    }
  }

  if(latestStateRecord && !isStaleAfterWrite(latestStateRecord,latestWriteAt)) {
    return {record:latestStateRecord,recordId:receiptId(latestStateRecord,latestStateIndex)};
  }
  return {record:null,recordId:undefined};
}

function isPassedWorkbenchTest(record) {
  return record.kind==='test' && record.workbenchTest===true && record.state==='passed' && record.exitCode===0;
}

function receiptDisplay(record) {
  if(!record) return {receiptLabel:'暂无回执',receiptTone:'neutral',hasReceipt:false};
  if(record.state==='running') return {receiptLabel:'验证中',receiptTone:'info',hasReceipt:true};
  if(record.state==='passed') {
    if(record.kind==='test' && !isPassedWorkbenchTest(record)) {
      return {receiptLabel:'状态待确认',receiptTone:'warning',hasReceipt:true};
    }
    return {receiptLabel:'已通过',receiptTone:'success',hasReceipt:true};
  }
  if(record.state==='failed') return {receiptLabel:'未通过',receiptTone:'danger',hasReceipt:true};
  if(record.state==='interrupted') return {receiptLabel:'已中断',receiptTone:'warning',hasReceipt:true};
  if(record.state==='cancelled') return {receiptLabel:'已停止',receiptTone:'warning',hasReceipt:true};
  return {receiptLabel:'状态待确认',receiptTone:'neutral',hasReceipt:true};
}

export function runStatusView(thread,{expectedProject='',now=Date.now()}={}) {
  if(!thread || !Array.isArray(thread.runs) || !thread.runs.length) return null;
  if(expectedProject && thread.project && projectTeamKey(expectedProject)!==projectTeamKey(thread.project)) {
    return null;
  }
  const run=thread.runs.at(-1);
  if(!run?.id) return null;

  const steps=Array.isArray(run.steps)?run.steps:[];
  const verifications=Array.isArray(run.verifications)?run.verifications:[];
  const totalSteps=steps.length;
  const completedSteps=steps.filter(step=>step?.state==='completed').length;

  const runningStep=steps.find(step=>step?.state==='running') || null;
  const queuedStep=steps.find(step=>step?.state==='queued') || null;
  const failedStep=steps.findLast(step=>['failed','interrupted'].includes(step?.state)) || null;
  const cancelledStep=steps.findLast(step=>step?.state==='cancelled') || null;
  const unresolvedReviewStep=steps.findLast(step=>step?.kind==='review' &&
    ['fail','unverified'].includes(step.verdict) &&
    (!failedStep || step.state==='failed') &&
    !steps.some(check=>check?.repairOfStepId===step.id && check.state==='completed' && check.verdict==='pass')) || null;

  const latestStep=runningStep || (isActive(run.state)?queuedStep:null) || failedStep || unresolvedReviewStep ||
    cancelledStep || steps.findLast(step=>step?.state==='completed') || queuedStep || steps.at(-1) || null;

  const latestWriteAt=latestWriteTime(run);

  const runningVerification=verifications.findLast(item=>item?.state==='running') || null;
  const checklist=checklistView(run);
  const pendingVerifications=pendingChecks(run,checklist);
  const failedDelivery=run.deliveryChecks?.at(-1)?.state==='failed';
  const edit=run.proposalId && Array.isArray(thread.visualEdits)
    ?thread.visualEdits.find(item=>item?.id===run.proposalId)
    :null;

  let stageLabel='';
  let stageTone='neutral';
  let isLive=false;

  if(runningVerification && (!runningStep || !isActive(run.state))) {
    stageLabel='正在项目验证';
    stageTone='info';
    isLive=true;
  } else if(runningStep && isActive(run.state)) {
    stageLabel='正在'+stepPhase(runningStep);
    stageTone='info';
    isLive=true;
  } else if(isActive(run.state)) {
    stageLabel=queuedStep?'等待'+stepPhase(queuedStep):'排队中';
    stageTone='warning';
  } else if(run.state==='cancelled') {
    stageLabel='已停止';
    stageTone='warning';
  } else if(checklist?.blocked) {
    stageLabel='待处理 · '+checklist.detail;
    stageTone=checklist.state==='failed'?'danger':'warning';
  } else if(run.state==='interrupted' || failedStep?.state==='interrupted') {
    stageLabel='待处理 · 已中断';
    stageTone='danger';
  } else if(run.state==='failed' || failedStep || unresolvedReviewStep || failedDelivery ||
      pendingVerifications.length>0 || run.needsVisualRevision || edit?.state==='failed') {
    const confirmed=resolveStepFailureDisplay(unresolvedReviewStep)?.kind==='review';
    if(unresolvedReviewStep && (confirmed || !pendingVerifications.length)) {
      stageLabel=unresolvedReviewStep.verdict==='fail'?'待处理 · 审查退回':'待处理 · 审查待复核';
    } else if(pendingVerifications.length>0) stageLabel='待处理 · 验证未通过';
    else if(failedDelivery) stageLabel='待处理 · 交付待复核';
    else stageLabel='待处理 · 执行失败';
    stageTone='danger';
  } else if(run.state==='completed') {
    const draft=namedDraftOutcome(run);
    if(draft) {
      stageLabel=draft.label;
      stageTone=draft.tone;
    } else if(edit?.state==='ready' || run.parallel?.state==='validated') {
      stageLabel='待采纳';
      stageTone='warning';
    } else if(totalSteps>0 && steps.every(step=>step?.state==='completed' || step?.state==='skipped')) {
      stageLabel='本轮已完成';
      stageTone='success';
    } else {
      stageLabel='待处理';
      stageTone='warning';
    }
  } else {
    stageLabel=stateLabels[run.state] || '待处理';
    stageTone='neutral';
  }

  const {record:boundReceipt,recordId:boundReceiptId}=resolveBoundReceipt(run,steps,latestStep,pendingVerifications,latestWriteAt);
  const showChecklist=checklist && !isLive && (checklist.blocked ||
    run.state==='completed' && !pendingVerifications.length);
  const {receiptLabel,receiptTone,hasReceipt}=showChecklist
    ?{receiptLabel:checklist.blocked?verificationStatus[checklist.state]:checklist.detail,
      receiptTone:checklist.blocked?stageTone:'success',hasReceipt:Boolean(run.deliveryChecks?.length)}
    :receiptDisplay(boundReceipt);
  const targetId=showChecklist?checklist.items.find(item=>item.condition.required!==false &&
    item.state===checklist.state && item.evidence?.verificationId)?.evidence.verificationId:boundReceiptId;

  const ran=Boolean(latestStep && latestStep.state!=='queued' &&
    (Number.isFinite(latestStep.startedAt) || latestStep.state==='completed'));
  const actualModel=ran && typeof latestStep?.confirmedModel==='string'?latestStep.confirmedModel.trim():'';

  const timing=runTimingView(run,{now});

  return {
    runId:run.id,
    stageLabel,
    stageTone,
    isLive,
    totalSteps,
    completedSteps,
    latestRoleName:typeof latestStep?.roleName==='string'?latestStep.roleName:'',
    actualModel,
    hasReceipt,
    receiptLabel,
    receiptTone,
    timing,
    inspectTarget:{runId:run.id,stepId:latestStep?.id || null},
    verificationTarget:{runId:run.id,recordId:targetId},
  };
}
