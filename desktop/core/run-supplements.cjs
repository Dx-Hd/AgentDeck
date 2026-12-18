'use strict';

function includesNote(receipt,item,index) {
  return Array.isArray(receipt.ids)?receipt.ids.includes(item.id):receipt.count>index;
}

function hasSubmission(step,item,index) {
  return step.supplementSubmissions?.find(receipt=>includesNote(receipt,item,index));
}

function submissionsFor(step,item,index) {
  return (step.supplementSubmissions || []).filter(receipt=>includesNote(receipt,item,index));
}

function queuedRun(thread,id) {
  return thread.runs.find(run=>run.source?.kind==='followup' && run.source.supplementIds?.includes(id));
}

function pendingQueue(thread,run) {
  return (run.supplements || []).filter(item=>item.mode==='next' && !item.withdrawnAt && !queuedRun(thread,item.id));
}

function supplementText(text,others) {
  const value=typeof text==='string'?text.trim():'';
  if(!value) throw new Error('请填写要补充的要求。');
  const length=others.reduce((total,item)=>total+item.text.length+2,value.length);
  if(length>24000) throw new Error('本轮补充要求合计最多 24000 字。');
  return value;
}

module.exports={hasSubmission,submissionsFor,queuedRun,pendingQueue,supplementText};
