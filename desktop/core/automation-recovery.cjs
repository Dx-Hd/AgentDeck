'use strict';

const {modelSettings} = require('./store.cjs');
const {createHash} = require('node:crypto');
const {automationDeliveryStatus}=require('./delivery-record.cjs');
const {automationDeliveryPreview}=require('./automation-delivery-preview.cjs');
const {overviewRanges,overviewTimeBounds}=require('./overview-time.cjs');
const {reviewWriteVersion}=require('./project-verification.cjs');
const {eventFor,isProjectReviewStep}=require('./run-recovery.cjs');
const {isRequiredTestId}=require('./project-team.cjs');
const {preReviewTestLabels,originalReviewLabels,originalReviewTarget,verificationFailed}=require('./verification-results.cjs');
const retiredKey = 'automationRetiredHistory.v1';
const projectKey=value=>String(value || '').replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();

function normalizeRecoveryPolicy(input, hasProvider) {
  if (input == null) return null;
  if (typeof input !== 'object' || Array.isArray(input) ||
      !Number.isInteger(input.maxRetries) || input.maxRetries < 0 || input.maxRetries > 3) {
    throw new Error('每次运行的自动重试次数应为 0 至 3 的整数。');
  }
  if (!input.maxRetries) return null;
  if (input.fallback == null) return {maxRetries:input.maxRetries};
  const choice=input.fallback;
  if (typeof choice !== 'object' || Array.isArray(choice) || typeof choice.provider !== 'string' ||
      !hasProvider(choice.provider) || Object.keys(choice).some(key=>!['provider','model','effort'].includes(key))) {
    throw new Error('请选择已注册的备用 CLI 和模型。');
  }
  const fallback=modelSettings({provider:choice.provider,model:'',effort:''},choice,hasProvider);
  return {maxRetries:input.maxRetries,fallback};
}

function category(state,automatic) {
  if (state==='completed') return automatic?'recovered':'delivered';
  if (state==='running' || state==='queued' || state==='dispatching') return 'running';
  if (state==='skipped' || state==='cancelled') return 'skipped';
  return 'attention';
}

function automaticReviewStatus(run) {
  const record=run.verifications?.find(item=>item?.automaticReview);
  const continuation=record?.reviewContinuation;
  if(!continuation) return undefined;
  let state='testing';
  if(continuation.state==='skipped') state='unverified';
  if(continuation.state==='resumed') {
    const step=run.steps.find(item=>item.id===continuation.stepId);
    const resumedAttempt=continuation.expectedAttempt+1;
    const resumed=step?.attempt===resumedAttempt?step:step?.attemptHistory?.find(item=>item.attempt===resumedAttempt);
    state=resumed?.verdict==='unverified'?'unverified':'resumed';
  }
  return {state,recordId:record.id};
}

function preReviewTestStatus(run) {
  if(run.autoReviewTiming!=='before-review' || !isRequiredTestId(run.autoReviewTest) ||
      run.reviewOnly || run.workflow || run.parallel || run.proposalId || !run.verifications?.length) return;
  const writes=run.steps.filter(step=>step.access==='write');
  if(!writes.some(step=>step.state==='completed')) return;
  const lastWriteAt=Math.max(...writes.map(step=>Math.max(step.startedAt || 0,step.finishedAt || 0)));
  const writeVersion=reviewWriteVersion(run);
  const attempts=run.steps.filter(isProjectReviewStep).flatMap(step=>[step,...(step.attemptHistory || [])]);
  if(!attempts.length) return;
  const dispatched=attempts.filter(attempt=>Number.isFinite(attempt.startedAt) && attempt.startedAt>=lastWriteAt);
  const record=run.verifications.findLast(item=>{
    if(typeof item?.id!=='string' || !item.id || item.automaticReview || item.kind!=='test' || item.scriptId!==run.autoReviewTest ||
        item.preReview?.writeVersion!==writeVersion || !Number.isFinite(item.preReview.lastWriteAt) ||
        item.preReview.lastWriteAt<lastWriteAt || !Number.isFinite(item.startedAt) || item.startedAt<item.preReview.lastWriteAt ||
        !Object.hasOwn(preReviewTestLabels,item.state)) return false;
    if(item.state!=='running' && (!Number.isFinite(item.finishedAt) || item.finishedAt<item.startedAt)) return false;
    if(item.state==='passed' && (item.workbenchTest!==true || item.exitCode!==0)) return false;
    // The attempt keeps the original binding even after retry. Before dispatch there is only the test record.
    return !dispatched.length || dispatched.some(attempt=>attempt.preReviewVerificationId===item.id && item.finishedAt<=attempt.startedAt);
  });
  if(!record) return;
  const result={state:record.state,recordId:record.id,hasLog:record.state!=='running' || Boolean(record.log)};
  if(verificationFailed(record)) {
    const reason=typeof record.error==='string'?record.error.trim().replace(/\s+/g,' '):'';
    result.scriptId=record.scriptId;
    result.reason=reason.length>120?reason.slice(0,119)+'…':reason ||
      (Number.isInteger(record.exitCode)?'退出码 '+record.exitCode:'');
  }
  return result;
}

function originalReviewStatus(run,delivery={}) {
  const step=run.steps?.find(item=>item.kind==='review' && isProjectReviewStep(item) && item.originalReviewContinuation);
  // Later manual or backup attempts can change the run's outcome while the original record remains available.
  const target=originalReviewTarget(step);
  const status=originalReviewOutcome(run,step,delivery);
  if(target || status) return {...status,target};
}

function originalReviewOutcome(run,step,delivery) {
  const record=step?.originalReviewContinuation;
  if(!record || !Number.isInteger(record.attempt) || step.attempt!==record.attempt) return;
  const submitted=Number.isFinite(record.submittedAt) && record.submittedAt>0;
  if(run.state==='running' && step.state==='running' && ['connecting','running'].includes(record.state)) {
    return {stepId:step.id,state:submitted && record.state==='running'?'running':'connecting'};
  }
  if(!submitted) {
    if(['failed','interrupted','cancelled','completed'].includes(record.state)) return {state:'unsent'};
    return;
  }
  if(record.verdict==='fail' || record.verdict==='unverified') return {state:record.verdict};
  if(['failed','interrupted','cancelled'].includes(record.state)) return {state:record.state};
  if(run.state!=='completed' || record.state!=='completed' || record.verdict!=='pass' ||
      step.state!=='completed' || step.verdict!=='pass' || step.sessionId!==record.sessionId ||
      !record.sessionId || !Number.isFinite(record.finishedAt) || record.finishedAt<record.submittedAt ||
      record.manualContinuationAt || run.recovery?.manualContinuationAt || run.deliveryCheckPending ||
      delivery.deliveryAttention || delivery.canRetryDelivery ||
      run.deliveryChecks?.some(check=>check.state==='failed') ||
      run.verifications?.some(check=>check?.required && (check.manualRecheck ||
        verificationFailed(check) && check.finishedAt>=record.submittedAt)) ||
      run.recovery?.events?.some(event=>event.at>=record.submittedAt &&
        run.steps.some(item=>item.id===event.stepId && isProjectReviewStep(item))) ||
      run.steps.some(item=>item.attemptHistory?.some(attempt=>attempt.finishedAt>=record.submittedAt &&
        (item!==step || attempt.attempt!==record.originalAttempt)))) return;
  return {state:'recovered'};
}

function runningProgress(run,preReviewTest,originalReview) {
  if(run.state!=='running') return;
  const stages=new Map();
  const add=label=>stages.set(label,(stages.get(label) || 0)+1);
  if(preReviewTest?.state==='running') add('审查前正在测试');
  for(const step of run.steps || []) {
    if(step.state!=='running') continue;
    if(step.kind==='plan') add('正在拆分');
    else if(step.kind==='summary') add('正在汇总');
    else if(isProjectReviewStep(step)) {
      const handoff=run.recovery?.scope==='project-review'?eventFor(run,step):null;
      if(handoff?.status==='reserved') continue;
      if(handoff?.status==='running' && Number.isFinite(handoff.startedAt)) add('正在审查（备用）');
      else add(originalReview?.stepId===step.id?originalReviewLabels[originalReview.state]:'正在审查');
    } else if(step.access==='write') add('正在开发');
    else add(step.roleName?'正在执行（'+step.roleName+'）':'正在执行');
  }
  if(stages.size) return Array.from(stages,([label,count])=>count>1?label+' ×'+count:label).join(' · ');
}

function fromRule(rule,entry) {
  return {key:rule.id+'/'+entry.occurrence,ruleId:rule.id,ruleName:rule.name,project:entry.project ?? rule.project,
    at:entry.at,trigger:entry.trigger,state:entry.state,error:entry.error || '',roleId:rule.roleId || '',
    threadId:entry.threadId || '',runId:entry.runId || ''};
}

// A rejected dispatch or a skipped timer may have no chat to reconstruct it from.
function unlinkedSetting(store,rule,now,entries=rule.history) {
  const {since}=overviewTimeBounds('week',now);
  const newlyArchived=entries.filter(entry=>entry.at>=since && !entry.runId);
  if (!newlyArchived.length) return;
  const records=new Map((store.settings.get(retiredKey) || []).filter(item=>item.at>=since).map(item=>[item.key,item]));
  for (const entry of newlyArchived) {
    const record=fromRule(rule,entry);
    records.set(record.key,record);
  }
  // Dropping the original entry and saving its last copy must commit together.
  return [retiredKey,[...records.values()]];
}

function overview(store,rules,now) {
  const {since}=overviewTimeBounds('week',now);
  const byId=new Map(rules.map(rule=>[rule.id,rule]));
  const entries=new Map();
  for (const stale of store.settings.get(retiredKey) || []) if(stale.at>=since) entries.set(stale.key,{...stale,ruleAvailable:byId.has(stale.ruleId)});
  for (const rule of rules) {
    for (const entry of rule.history) {
      if (entry.at<since) continue;
      const record=fromRule(rule,entry);
      entries.set(record.key,{...record,ruleAvailable:true});
    }
  }
  for (const thread of store.threads?.loaded?.() || store.threads?.values() || []) {
    if (Number.isFinite(thread.updatedAt) && thread.updatedAt<since) continue;
    for (const run of thread.runs) {
      const src=run.source;
      if(src?.kind!=='automation' || !src.occurrence) continue;
      const key=src.id+'/'+src.occurrence, candidate=entries.get(key);
      const saved=projectKey(candidate?.project)===projectKey(thread.project)?candidate:undefined;
      const scheduled=src.occurrence.startsWith('schedule:');
      const scheduledFor=scheduled?Number(src.occurrence.slice(9)):NaN;
      const at=saved?.at ?? src.at ?? (Number.isFinite(scheduledFor)?scheduledFor:run.createdAt);
      if(!Number.isFinite(at) || at<since) continue;
      const rule=byId.get(src.id),step=run.steps?.find(s=>s.error) || run.steps?.at(-1);
      const stepError=run.state==='failed'?step?.error:
        ['skipped','cancelled','interrupted'].includes(run.state)?run.steps?.find(s=>s.state===run.state && s.error)?.error:'';
      const delivery=automationDeliveryStatus(thread,run);
      const preview=automationDeliveryPreview(run,delivery,thread);
      const preReviewTest=preReviewTestStatus(run);
      const originalReview=originalReviewStatus(run,{...delivery,...preview});
      entries.set(key,{key,ruleId:src.id,ruleName:src.name || saved?.ruleName || rule?.name || '已移除的规则',ruleAvailable:Boolean(rule),
        project:thread.project,at,trigger:saved?.trigger || src.trigger || (scheduled?'schedule':'manual'),state:run.state,
        waitingForProject:run.waitingForProject,
        error:run.error || stepError || (saved?.state===run.state?saved.error:'') || '',roleId:step?.roleId || rule?.roleId || '',
        roleName:step?.roleName || '',progress:runningProgress(run,preReviewTest,originalReview),threadId:thread.id,runId:run.id,recovery:run.recovery,
        ...delivery,...preview,autoReview:automaticReviewStatus(run),preReviewTest,originalReview,
        manuallyVerified:Boolean(run.deliveryChecks?.some(check=>check.state==='failed'))});
    }
  }
  const counts={delivered:0,recovered:0,attention:0,running:0,skipped:0};
  const digest=createHash('sha256');
  for (const record of entries.values()) {
    record.recovery=record.recovery || {used:0,events:[]};
    const automatic=!record.recovery.manualContinuationAt && !record.manuallyVerified &&
      record.recovery.events?.some(event=>event.status==='completed');
    record.category=record.deliveryAttention || record.canRetryDelivery?'attention':
      category(record.state,automatic || record.originalReview?.state==='recovered');
    counts[record.category]++;
    const event=record.recovery.events?.at(-1);
    digest.update([record.key,record.ruleName,record.ruleAvailable,record.project,record.at,record.state,
      record.category,record.error,record.runId,record.roleName,record.progress,record.waitingForProject,record.recovery.used,event?.at,event?.status,event?.finishedAt,
      record.recovery.lastStop?.at,record.recovery.manualContinuationAt,record.deliveryRecord?.state,
      record.deliveryRecord?.filename,record.deliveryRecord?.error,record.deliveryRecord?.retryError,record.deliveryRecord?.originalError,
      record.autoReview?.state,record.autoReview?.recordId,JSON.stringify(record.originalReview),record.preReviewTest?.state,record.preReviewTest?.recordId,
      record.preReviewTest?.hasLog,record.preReviewTest?.scriptId,record.preReviewTest?.reason,
      record.deliveryAttention,record.deliveryAttentionRecordId,record.deliveryPreview].join('\0')+'\n');
  }
  return {since,generatedAt:now,revision:digest.digest('hex'),counts,entries:[...entries.values()].sort((a,b)=>b.at-a.at || a.key.localeCompare(b.key))};
}

function queryOverview(report,{range='week',project='',category:filter='all',offset=0,limit=60}={}, {complete=false}={}) {
  if (!overviewRanges.includes(range) || typeof project!=='string' || project.length>4096 ||
      (filter!=='all' && !Object.hasOwn(report.counts,filter)) || !Number.isSafeInteger(offset) || offset<0 ||
      !Number.isInteger(limit) || limit<1 || limit>120) throw new Error('总览筛选条件或页码无效。');
  const {since,through}=overviewTimeBounds(range,report.generatedAt,report.since);
  const selected=projectKey(project);
  const projects=new Map(), counts={delivered:0,recovered:0,attention:0,running:0,skipped:0};
  const entries=[];
  let total=0;
  for (const entry of report.entries) {
    if (!(entry.at>=since && entry.at<=through)) continue;
    const key=projectKey(entry.project);
    if (key && !projects.has(key)) projects.set(key,entry.project);
    if (selected && key!==selected) continue;
    counts[entry.category]++;
    if (filter!=='all' && entry.category!==filter) continue;
    if (complete || (total>=offset && entries.length<limit)) entries.push(entry);
    total++;
  }
  return {entries,total,counts,projects:[...projects.values()].sort(),since,through,generatedAt:report.generatedAt};
}

module.exports={normalizeRecoveryPolicy,overview,unlinkedSetting,queryOverview,automaticReviewStatus,preReviewTestStatus,
  originalReviewStatus,runningProgress,projectKey};
