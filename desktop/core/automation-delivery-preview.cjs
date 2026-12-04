'use strict';

const {finalDeliveryView}=require('./final-delivery-view.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {completedVerificationFailure,verificationLabel}=require('./verification-results.cjs');

const previewLimit=160;
const graphemes=new Intl.Segmenter();

function excerpt(output) {
  const reply=output.trim();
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

function automationDeliveryPreview(run,{canRetryDelivery=false}={}) {
  if(run.state!=='completed') return {};
  const failure=completedVerificationFailure(run);
  if(failure) return {deliveryAttention:verificationLabel(failure)+(failure.state==='interrupted'?'已中断':'失败'),
    deliveryAttentionRecordId:failure.id};
  const receipt=run.deliveryChecks?.at(-1);
  if(receipt?.state==='failed') return {deliveryAttention:receipt.detail || '交付验收未通过。'};
  if(canRetryDelivery || run.deliveryCheckPending || acceptanceFor(run) && receipt?.state!=='passed') return {};

  const reply=finalDeliveryView(run).saveableReply;
  const deliveryPreview=reply?.id && excerpt(reply.output);
  return deliveryPreview?{deliveryPreview}:{};
}

module.exports={automationDeliveryPreview};
