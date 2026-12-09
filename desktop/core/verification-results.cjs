'use strict';

const {isProjectTestScriptId}=require('./project-test-script.cjs');
const {isRequiredTestId}=require('./project-team.cjs');
const {parseExpectedCount}=require('./browser-steps.cjs');
const {namedBrowserReceipts}=require('./named-browser-receipts.cjs');

const automaticReviewLabels={testing:'正在自动补测',resumed:'自动补测后已接回原审查',unverified:'自动补测后仍待验证'};
const preReviewTestLabels={running:'审查前测试中',passed:'审查前测试通过',failed:'审查前测试失败',interrupted:'审查前测试中断'};
const originalReviewLabels={
  connecting:'正在连接原审查会话',
  running:'正在继续原审查（已发送）',
  unsent:'原审查续审未确认发送',
  failed:'原审查续审失败',
  interrupted:'原审查续审已中断',
  cancelled:'原审查续审已停止',
  fail:'原审查续审未通过',
  unverified:'原审查续审仍待验证',
  recovered:'原审查自动续审通过',
};

function originalReviewTarget(step) {
  const record=step?.originalReviewContinuation;
  const history=step?.attemptHistory;
  if(step?.kind!=='review' || step.access!=='read' || typeof step.id!=='string' || !step.id ||
      !Number.isSafeInteger(record?.originalAttempt) || record.originalAttempt<1 ||
      !Number.isSafeInteger(record.attempt) || record.attempt!==record.originalAttempt+1 || !Array.isArray(history) ||
      !history.some(item=>item?.attempt===record.originalAttempt) ||
      (step.attempt!==record.attempt && !history.some(item=>item?.attempt===record.attempt))) return;
  return {stepId:step.id,attempt:record.attempt};
}

const verificationFailed=record=>record?.state==='failed' || record?.state==='interrupted';
const verificationKind=record=>record.kind==='browser'?'浏览器验证':
  record.preReview?'审查前测试':record.automaticReview?'自动补测':record.required?'必跑测试':record.kind==='test'?'项目测试':'项目验证';

function isReviewCombination(record) {
  return record?.kind==='test' && record.scriptId==='npm:test:review' &&
    !record.legacy && !record.namedDraft;
}

function isPreReviewCombination(record) {
  return isReviewCombination(record) && record.preReview;
}

function isReviewTestCommand(record) {
  return record?.kind==='test' && (record.scriptId==='npm:test:review' ||
    (!record.scriptId && typeof record.command==='string' && record.command.trim()==='npm run test:review'));
}

function isInterruptedReviewReceipt(record) {
  return typeof record?.id==='string' && Boolean(record.id.trim()) && !record.id.trim().startsWith('index:') &&
    isReviewTestCommand(record) && !record.legacy && !record.namedDraft &&
    (record.state==='interrupted' || (record.state==='failed' && Boolean(reviewInterruptionReason(record))));
}

function reviewStageTimings(record) {
  const progress=record?.reviewStages;
  if(!isReviewCombination(record) || !['passed','failed','interrupted'].includes(record.state) ||
      typeof record.id!=='string' || !record.id || progress?.receiptId!==record.id ||
      !Number.isFinite(record.startedAt) || record.startedAt<=0 ||
      !Number.isFinite(record.finishedAt) || record.finishedAt<record.startedAt) return [];
  const timings=[];
  for(const [id,label] of [['node','Node'],['windows-ui','Windows UI']]) {
    const stage=progress.stages?.[id];
    if(!Number.isFinite(stage?.startedAt) || stage.startedAt<record.startedAt) continue;
    const end=stage.finishedAt;
    if(!Number.isFinite(end) || end<stage.startedAt || end>record.finishedAt) continue;
    timings.push({id,label,durationMs:end-stage.startedAt});
  }
  return timings;
}

function verificationDuration(ms) {
  if(!Number.isFinite(ms) || ms<0) return '';
  if(ms<1000) return Math.round(ms)+' 毫秒';
  if(ms<60000) return (ms/1000).toFixed(1)+' 秒';
  return Math.floor(ms/60000)+' 分 '+Math.floor((ms%60000)/1000)+' 秒';
}

function formatReviewStageTiming({label,durationMs}) {
  return `${label} 阶段耗时 ${verificationDuration(durationMs)}`;
}

function validSuiteProgress(completed,total) {
  return Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(completed) && completed>=0 && completed<=total;
}

function validSuiteBreakdown(completed,breakdown) {
  return Number.isSafeInteger(breakdown?.passed) && breakdown.passed>=0 &&
    Number.isSafeInteger(breakdown?.failed) && breakdown.failed>=0 && breakdown.passed+breakdown.failed===completed;
}

function reviewInterruptionReason(record) {
  if(!isPreReviewCombination(record)) return;
  if(record.state==='failed' && record.reviewInterruption==='timeout') return '测试已超时并停止。';
  if(record.state!=='interrupted') return;
  if(record.reviewInterruption==='cancelled') return '用户取消，审查前测试已停止。';
  if(record.reviewInterruption==='reopened') return '工作台重新打开时，上次审查前测试尚未记录最终结果。';
}

function interruptedReviewProgress(record) {
  if(!isPreReviewCombination(record) ||
      (record.state!=='interrupted' && !(record.state==='failed' && record.reviewInterruption==='timeout')) ||
      typeof record.id!=='string' || !record.id || record.reviewStages?.receiptId!==record.id ||
      !Number.isFinite(record.startedAt) || record.startedAt<=0 ||
      !Number.isFinite(record.finishedAt) || record.finishedAt<record.startedAt) return;
  const stage=record.reviewStages.stages?.['windows-ui'];
  const suites=stage?.suites;
  if(!Number.isFinite(stage?.startedAt) || stage.startedAt<record.startedAt || stage.startedAt>record.finishedAt ||
      (stage.finishedAt!=null && (!Number.isFinite(stage.finishedAt) || stage.finishedAt<stage.startedAt ||
        stage.finishedAt>record.finishedAt)) || !validSuiteProgress(suites?.completed,suites?.total)) return;
  return {
    completed:suites.completed,total:suites.total,
    ...(validSuiteBreakdown(suites.completed,suites)?{passed:suites.passed,failed:suites.failed}:{}),
  };
}

function verificationKey(record) {
  if(record.kind==='browser') return JSON.stringify([record.kind,record.url,record.steps]);
  const command=typeof record.command==='string' && record.command.trim()?record.command:undefined;
  const scriptId=record.scriptId || (record.kind==='test' && legacyNpmScriptId(command));
  if(!scriptId && !command) return undefined;
  const identity=scriptId?['script',scriptId]:['command',command];
  return JSON.stringify([record.kind,identity,Boolean(record.required)]);
}

function legacyNpmScriptId(command) {
  if(command==='npm test') return 'npm:test';
  const name=/^npm run (\S+)$/u.exec(command)?.[1];
  const id='npm:'+name;
  return name && isProjectTestScriptId(id)?id:undefined;
}

function unresolvedVerifications(history=[],run) {
  const named=run?.namedDraft;
  const latestVersion=named && history.findLast(record=>record?.kind==='browser' &&
    record.namedDraft===run.id && record.draftVersion)?.draftVersion;
  const version=named?.state==='draft'?(latestVersion || named.version):(named?.version || latestVersion);
  const currentBrowser=named && new Set(namedBrowserReceipts(run,version).filter(({latest})=>latest).map(({record})=>record.id));
  const checked=new Set();
  const failures=[];
  for(let index=history.length-1;index>=0;index--) {
    const record=history[index];
    if(!record || record.state!=='passed' && !verificationFailed(record)) continue;
    if(currentBrowser && record.kind==='browser' && record.namedDraft===run.id && record.draftVersion) {
      if(currentBrowser.has(record.id) && verificationFailed(record)) failures.push(record);
      continue;
    }
    const key=verificationKey(record);
    if(key) {
      if(record.state==='passed' && record.preReview && record.required) checked.add(verificationKey({...record,required:false}));
      if(checked.has(key)) continue;
      checked.add(key);
    }
    if(verificationFailed(record)) failures.push(record);
  }
  return failures;
}

function completedVerificationFailure(run) {
  return run.state==='completed'?unresolvedVerifications(run.verifications,run)[0]:undefined;
}

function verificationLabel(record) {
  const kind=verificationKind(record);
  if(record.kind!=='browser') {
    const script=record.scriptId || record.command;
    return script?kind+'（'+script+'）':kind;
  }
  const index=record.results?.findIndex(verificationFailed) ?? -1;
  const step=index>=0?(record.steps?.[index] || record.results[index]):record.steps?.[0];
  const page=record.url;
  const target=step?.selector && '步骤 '+(index>=0?index+1:1)+' '+step.selector;
  const detail=[page,target].filter(Boolean).join(' · ');
  return detail?kind+'（'+detail+'）':kind;
}

function reusablePreReviewReceipt(run,step) {
  if(!run || !step || run.parallel || run.proposalId || run.workflow || run.namedDraft || run.reviewOnly) return null;
  if(step.kind!=='review' || step.access!=='read' || step.state!=='failed' || step.verdict!=='unverified') return null;
  const id=step.preReviewVerificationId;
  if(typeof id!=='string' || !id) return null;
  const record=run.verifications?.find(item=>item?.id===id);
  if(!record || record.kind!=='test' || record.workbenchTest!==true || record.state!=='passed' || record.exitCode!==0 ||
      record.automaticReview || record.namedDraft || !record.preReview || typeof record.preReview!=='object' ||
      !isRequiredTestId(record.scriptId) || record.scriptId!==run.autoReviewTest) return null;
  return record;
}

module.exports={verificationFailed,verificationKind,verificationKey,verificationLabel,unresolvedVerifications,completedVerificationFailure,
  automaticReviewLabels,preReviewTestLabels,originalReviewLabels,originalReviewTarget,legacyNpmScriptId,parseExpectedCount,reusablePreReviewReceipt,
  isReviewCombination,isPreReviewCombination,isReviewTestCommand,isInterruptedReviewReceipt,validSuiteProgress,validSuiteBreakdown,
  interruptedReviewProgress,reviewInterruptionReason,reviewStageTimings,verificationDuration,formatReviewStageTiming};
