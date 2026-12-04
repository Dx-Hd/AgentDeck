'use strict';

const {isProjectTestScriptId}=require('./project-test-script.cjs');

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

function unresolvedVerifications(history=[]) {
  const checked=new Set();
  const failures=[];
  for(let index=history.length-1;index>=0;index--) {
    const record=history[index];
    if(!record || record.state!=='passed' && !verificationFailed(record)) continue;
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
  return run.state==='completed'?unresolvedVerifications(run.verifications)[0]:undefined;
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

function parseExpectedCount(raw) {
  if(typeof raw==='number') return Number.isSafeInteger(raw) && raw>=0 ? (raw===0?0:raw) : null;
  if(typeof raw==='string') {
    const text=raw.trim();
    if(!/^\d+$/.test(text)) return null;
    const count=Number(text);
    return Number.isSafeInteger(count) && count>=0 ? count : null;
  }
  return null;
}

module.exports={verificationFailed,verificationKind,verificationKey,verificationLabel,unresolvedVerifications,completedVerificationFailure,
  preReviewTestLabels,originalReviewLabels,originalReviewTarget,legacyNpmScriptId,parseExpectedCount};
