'use strict';

const {finalDeliveryView}=require('./final-delivery-view.cjs');
const {acceptanceFor,hasGoalReply}=require('./delivery-answer.cjs');
const {completedVerificationFailure,verificationLabel}=require('./verification-results.cjs');
const {runOutcome}=require('./run-outcome.cjs');

const previewLimit=160;
const graphemes=new Intl.Segmenter();

function excerpt(output) {
  const reply=typeof output==='string'?output.trim():'';
  if(!reply) return '';
  const first=reply.split(/\r?\n[^\S\r\n]*\r?\n/u,1)[0];
  const paragraph=first.replace(/\s+/gu,' ').trimEnd();
  if(first===reply && paragraph.length<=previewLimit) return paragraph;
  if(paragraph.length<=previewLimit-1) return paragraph+'…';
  let end=0,boundary=0;
  for(const {segment,index} of graphemes.segment(paragraph)) {
    if(index+segment.length>=previewLimit) break;
    end=index+segment.length;
    if(/[\s。！？；.!?;]/u.test(segment)) boundary=end;
  }
  return end?paragraph.slice(0,boundary>=previewLimit/2?boundary:end).trimEnd()+'…':'';
}

function deliveryResult(thread,run) {
  if(hasGoalReply(run)) {
    if(!thread?.id) return null;
    run=require('./project-evidence-view.cjs').evidenceRun(thread,run);
  }
  return finalDeliveryView(run).saveableReply || null;
}

function eligibleFinalDeliveryReply(thread,runId) {
  if(!thread || typeof runId!=='string' || !runId) return null;
  const runs=Array.isArray(thread.runs)?thread.runs:[];
  const run=runs.find(item=>item?.id===runId);
  if(!run || run.state!=='completed') return null;
  if(completedVerificationFailure(run)) return null;
  const receipt=run.deliveryChecks?.at(-1);
  if(receipt?.state==='failed') return null;
  if(run.deliveryCheckPending || acceptanceFor(run) && receipt?.state!=='passed') return null;
  return deliveryResult(thread,run);
}

function finalDeliveryExcerpt(thread,runId) {
  return finalDeliveryPreview(thread,runId)?.deliveryExcerpt || '';
}

function deliveryIdentity(reply) {
  return reply?.id?{
    stepId:reply.id,
    attempt:Number.isSafeInteger(reply.attempt) && reply.attempt>0?reply.attempt:1,
  }:null;
}

function finalDeliveryPreview(thread,runId) {
  const reply=eligibleFinalDeliveryReply(thread,runId);
  const deliveryExcerpt=excerpt(reply?.output);
  if(!deliveryExcerpt) return null;
  const deliveryIdentityRef=deliveryIdentity(reply);
  return {deliveryExcerpt,...(deliveryIdentityRef?{deliveryIdentity:deliveryIdentityRef}:{})};
}

function finalDeliveryCopy(thread,runId,includeOutcome=false) {
  const reply=eligibleFinalDeliveryReply(thread,runId);
  const identity=deliveryIdentity(reply);
  if(!identity || typeof reply.output!=='string' || !reply.output.trim()) return null;
  return {
    threadId:thread.id,
    runId,
    ...identity,
    output:reply.output,
    ...(includeOutcome?{outcome:runOutcome(require('./project-verification.cjs').withWriteVersion(
      thread.runs.find(item=>item.id===runId)))}:{}),
  };
}

function automationDeliveryPreview(run,{canRetryDelivery=false}={},thread) {
  if(run.state!=='completed') return {};
  const failure=completedVerificationFailure(run);
  if(failure) return {deliveryAttention:verificationLabel(failure)+(failure.state==='interrupted'?'已中断':'失败'),
    deliveryAttentionRecordId:failure.id};
  const receipt=run.deliveryChecks?.at(-1);
  if(receipt?.state==='failed') return {deliveryAttention:receipt.detail || '交付验收未通过。'};
  if(canRetryDelivery || run.deliveryCheckPending || acceptanceFor(run) && receipt?.state!=='passed') return {};

  const reply=deliveryResult(thread,run);
  const deliveryPreview=reply?.id && excerpt(reply.output);
  return deliveryPreview?{deliveryPreview}:{};
}

module.exports={automationDeliveryPreview,excerpt,finalDeliveryExcerpt,finalDeliveryPreview,finalDeliveryCopy};
