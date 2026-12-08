'use strict';

const {checkedBrowserSteps}=require('./browser-steps.cjs');

function browserPlan(record) {
  if(record.page!=null && typeof record.page!=='string') return null;
  try {
    return JSON.stringify([record.page || '',checkedBrowserSteps(record.steps)]);
  } catch {
    // Records without a recoverable plan cannot supersede another attempt.
    return null;
  }
}

function namedBrowserReceipts(run,version) {
  if(!version) return [];
  // Verification records are appended at dispatch. Finishing later does not
  // make an older attempt the latest run of its plan.
  const records=(run.verifications || []).filter(record=>record?.kind==='browser' && record.namedDraft===run.id &&
    record.draftVersion===version && ['passed','failed','interrupted'].includes(record.state) && Number.isFinite(record.finishedAt));
  const byInputs=new Map(), byId=new Map(), latest=new Map();
  for(const record of records) {
    const input=browserPlan(record);
    const source=byId.get(record.correctsBrowserId || record.rerunsBrowserId);
    const plan=source?.plan ?? (input && byInputs.get(input)) ?? record.id;
    if(record.correctsBrowserId && source && byInputs.get(source.input)===plan) {
      // The corrected plan now follows its receipt ID. The general form may
      // start an independent plan even with the original (incorrect) inputs.
      byInputs.delete(source.input);
    }
    if(!source && input) byInputs.set(input,plan);
    byId.set(record.id,{plan,input});
    latest.set(plan,record);
  }
  return records.map(record=>({record,latest:latest.get(byId.get(record.id).plan)===record}));
}

function actionableNamedBrowserReceipts(run,version) {
  return namedBrowserReceipts(run,version).filter(({record,latest})=>
    latest && browserPlan(record)).map(({record})=>record);
}

function namedBrowserReviewError(receipts,step,version) {
  const failed=receipts.find(({record,latest})=>latest && record.state!=='passed');
  if(failed) return '浏览器验证尚未通过，请在验证列表查看回执 '+failed.record.id+'。';
  const reviewed=step.namedBrowserReview;
  const ids=reviewed?.ids ?? (step.namedBrowserVerificationId?[step.namedBrowserVerificationId]:[]);
  if((reviewed && reviewed.version!==version) || ids.length!==receipts.length ||
      receipts.some(({record},index)=>record.id!==ids[index])) {
    return '浏览器回执已变化，请重新进行只读审查。';
  }
  return '';
}

function canResumeNamedReview(run,review) {
  return review?.kind==='review' && review.access==='read' && run.steps.every(step=>
    step===review || step.state==='completed' ||
    (step.state==='queued' && step.kind==='summary' && step.roleId==='manager' && step.access==='read' &&
      step.dependsOn?.includes(review.id) && step.dependsOn.every(id=>
        id===review.id || run.steps.some(dependency=>dependency.id===id && dependency.state==='completed'))));
}

function pendingNamedReview(run,step) {
  const draft=run.namedDraft;
  return draft?.state==='draft' && draft.browserReviewPending && draft.reviewStepId===step?.id && canResumeNamedReview(run,step);
}

function invalidateNamedBrowserReview(run,error,correction=false) {
  const draft=run.namedDraft;
  if(draft?.state!=='ready' && !(correction && draft?.state==='draft')) return false;
  const review=run.steps.findLast(step=>step.kind==='review' && step.access==='read' &&
    (!draft.reviewStepId || step.id===draft.reviewStepId) &&
    ['completed','failed','interrupted'].includes(step.state));
  if(!canResumeNamedReview(run,review)) return false;
  Object.assign(draft,{state:'draft',reviewStepId:review.id,browserReviewPending:true,error});
  Object.assign(run,{state:'failed',error});
  return true;
}

function namedBrowserPrompt(receipts) {
  if(!receipts.length) return '';
  const heading='\n\n以下是工作台在同一草稿版本的独立副本运行或尝试运行 Chromium 验证的回执，按派发顺序排列。各计划以标为「最新」的结果为准。详情省略时，可按回执 ID 在验证列表查询页面、步骤、结果和错误。\n';
  const rows=receipts.map(({record,latest})=>{
    const label=record.id+' '+(latest?'最新':'历史')+' '+record.state;
    const details=JSON.stringify({page:record.page || '默认页面未解析',error:record.error || '',steps:record.steps || [],results:record.results || [],
      ...(record.correctsBrowserId?{correctsBrowserId:record.correctsBrowserId}:{}),
      ...(record.rerunsBrowserId?{rerunsBrowserId:record.rerunsBrowserId}:{})});
    return {label,details};
  });
  const shortened='（详情省略）';
  const minimum=rows.map(({label})=>label+' '+shortened).join('\n');
  let remaining=Math.max(0,16000-heading.length-minimum.length);
  return heading+rows.map(({label,details},index)=>{
    const budget=shortened.length+Math.floor(remaining/(rows.length-index));
    if(details.length<=budget) {
      remaining+=shortened.length-details.length;
      return label+' '+details;
    }
    const excerpt=details.slice(0,budget-shortened.length);
    remaining-=excerpt.length;
    return label+' '+excerpt+shortened;
  }).join('\n');
}

module.exports={namedBrowserReceipts,actionableNamedBrowserReceipts,namedBrowserReviewError,
  namedBrowserPrompt,invalidateNamedBrowserReview,pendingNamedReview};
