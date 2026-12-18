'use strict';

const {verificationKind}=require('./verification-results.cjs');

function excerpt(value,limit) {
  const text=String(value ?? '').trim();
  if(text.length<=limit) return text;
  return text.slice(0,limit).replace(/[\uD800-\uDBFF]$/u,'')+'…（节选）';
}

function executionScope(run) {
  if(run?.goal) return '持续目标隔离草稿';
  if(run?.parallel) return '职位独立副本';
  if(run?.proposalId) return '网页试改副本';
  if(run?.namedDraft?.directory) return '具名隔离草稿';
  return '原项目';
}

function verificationRef(record) {
  if(!record) return null;
  return {id:record.id || '',label:verificationKind(record),state:record.state || 'unknown'};
}

function transferCheck(run,transfer) {
  const records=run?.verifications || [];
  if(!transfer || !Object.hasOwn(transfer,'verification')) return records.findLast(record=>record && !record.preReview);
  const reference=transfer.verification;
  if(!reference) return;
  const match=records.findLast(record=>record && !record.preReview && (record.id || '')===reference.id);
  if(match?.state===reference.state) return match;
}

function asideSnapshot(run) {
  const steps=run.steps.slice(-8).map(step=>({
    role:step.roleName,attempt:step.attempt || 1,state:step.state,goal:excerpt(step.goal,220),
    progress:excerpt(step.detail,160),verdict:step.verdict || '',
    files:(step.files || []).slice(0,5).map(file=>excerpt(file,120)),fileCount:step.files?.length || 0,
    unverifiedChanges:step.unverifiedFileChanges?.length || 0,
  }));
  const latest=run.steps.findLast(step=>step.state==='completed' && step.output);
  return {
    request:excerpt(run.prompt,1400),state:run.state,scope:executionScope(run),stepCount:run.steps.length,steps,
    lastReply:excerpt(latest?.output,800),verification:verificationRef(run.verifications?.at(-1)),
    draftState:run.namedDraft?.state || '',
  };
}

module.exports={excerpt,executionScope,verificationRef,transferCheck,asideSnapshot};
