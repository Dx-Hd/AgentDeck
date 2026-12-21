'use strict';

// One projection for chat, the board and copied evidence. It never grants
// permission to deliver, retry, or accept a draft.
const {receiptId}=require('./history-search-content.cjs');
const {checklistView,pendingChecks}=require('./final-delivery-view.cjs');

function latestWriteTime(run) {
  let latest=Math.max(run?.parallel?.applied?.at || 0,run?.parallel?.applied?.undo?.at || 0);
  for(const step of Array.isArray(run?.steps)?run.steps:[]) {
    if(step?.access!=='write') continue;
    for(const item of [step,...(Array.isArray(step.attemptHistory)?step.attemptHistory:[])]) {
      if(Number.isFinite(item?.startedAt)) latest=Math.max(latest,item.startedAt);
      if(Number.isFinite(item?.finishedAt)) latest=Math.max(latest,item.finishedAt);
    }
  }
  return latest;
}

function isStaleAfterWrite(record,latestWriteAt,run) {
  if(!record) return false;
  if(record.preReview?.writeVersion && run?.currentWriteVersion &&
      record.preReview.writeVersion!==run.currentWriteVersion) return true;
  if(record.draftVersion && run?.namedDraft?.version && record.draftVersion!==run.namedDraft.version) return true;
  if(!latestWriteAt) return false;
  if(Number.isFinite(record.preReview?.lastWriteAt) && record.preReview.lastWriteAt<latestWriteAt) return true;
  const time=Number.isFinite(record.startedAt)?record.startedAt:record.finishedAt;
  return Number.isFinite(time) && time>0 && time<latestWriteAt;
}

function receiptState(record,run,lastWrite=latestWriteTime(run)) {
  if(!record) return 'missing';
  if(record.state==='running') return 'running';
  if(isStaleAfterWrite(record,lastWrite,run)) return 'stale';
  if(record.state==='passed' && record.kind==='test' &&
     (record.workbenchTest!==true || record.exitCode!==0)) return 'unknown';
  return ['passed','failed','interrupted','cancelled'].includes(record.state)?record.state:'unknown';
}

const labels={missing:'暂无回执',passed:'通过',failed:'失败',interrupted:'已中断',cancelled:'已停止',
  unknown:'待核实',running:'验证中',stale:'回执已过期'};

function runOutcome(run) {
  if(!run || !['completed','failed','interrupted'].includes(run.state) || run.parallel || run.proposalId) return null;
  const steps=Array.isArray(run.steps)?run.steps:[];
  const records=Array.isArray(run.verifications)?run.verifications:[];
  const reviews=steps.filter(step=>step?.kind==='review' && step.state!=='skipped');
  const review=reviews.findLast(step=>['fail','unverified'].includes(step.verdict) &&
    !reviews.some(other=>other.repairOfStepId===step.id && other.state==='completed' && other.verdict==='pass')) || reviews.at(-1);
  const checklist=checklistView(run);
  const manual=checklist?.items.filter(item=>item.condition.kind==='manual') || [];
  const writing=steps.some(step=>step?.access==='write' && step.state!=='skipped');
  if(!review && !writing && !records.length && !run.requiredTest && !manual.length) return null;
  const lastWrite=latestWriteTime(run);
  const pending=pendingChecks(run,checklist);
  const items=[];
  if(review) {
    const state=review.verdict==='fail'?'failed':review.verdict==='unverified'?'unknown':
      review.state==='completed' && review.verdict==='pass'?'passed':
      ['interrupted','failed','cancelled'].includes(review.state)?review.state:'unknown';
    items.push({kind:'review',name:'审查',state,label:state==='passed'?'审查通过':review.verdict==='fail'?'审查退回':
      state==='unknown'?'审查待核实':'审查'+labels[state]});
  }
  function addRecord(kind,record,required=false) {
    const state=receiptState(record,run,lastWrite);
    const name=kind==='browser'?'浏览器验证':required?'必跑测试':'项目测试';
    items.push({kind,name,state,label:name+labels[state],required,
      ...(record?{recordId:receiptId(record,records.lastIndexOf(record))}:{}),
      ...(kind==='test' && (record?.scriptId || required)?{scriptId:record?.scriptId || run.requiredTest}:{})});
  }
  const required=run.requiredTest && records.findLast(r=>r?.kind==='test' && r.required && r.scriptId===run.requiredTest);
  if(run.requiredTest) addRecord('test',required,true);
  const optional=r=>r?.kind==='test' && (!run.requiredTest || !r.required || r.scriptId!==run.requiredTest);
  const test=pending.find(optional) || records.findLast(optional);
  if(test || (!run.requiredTest && (writing || review || records.some(r=>r?.kind==='browser')))) addRecord('test',test);
  const browser=pending.find(r=>r.kind==='browser') || records.findLast(r=>r?.kind==='browser');
  if(browser) addRecord('browser',browser);
  if(manual.length) {
    const state=manual.some(i=>i.state==='failed')?'failed':manual.every(i=>i.state==='passed')?'passed':'unknown';
    items.push({kind:'manual',name:'人工确认',state,label:'人工确认'+labels[state]});
  }
  if(!items.length) return null;
  const needsTest=items.some(i=>i.required && i.state!=='passed');
  return {items,needsTest};
}

function withOutcome(text,outcome) {
  if(!outcome?.items.length) return text;
  return text+'\n\n工作台记录（本轮）\n'+outcome.items.map(item=>item.label+
    (item.scriptId?'（'+item.scriptId+'）':'')).join(' · ');
}

function recoverySummary(run) {
  if(!run || !['failed','interrupted'].includes(run.state) || run.parallel || run.proposalId || run.goal || run.namedDraft) return null;
  const steps=run.steps || [];
  const step=steps.find(item=>item.state===run.state) || steps.find(item=>['failed','interrupted'].includes(item.state));
  if(!step) return null;
  const labelFor=item=>({plan:'规划',review:'审查',summary:'汇总'}[item.kind] ||
    (item.access==='write'?'开发':item.roleName || '执行'));
  const label=labelFor(step);
  const cause=step.verdict==='fail'?'退回':step.verdict==='unverified'?'待核实':
    step.failure?.kind==='network'?'连接失败':step.state==='interrupted'?'中断':'失败';
  const done=steps.slice(0,steps.indexOf(step)).findLast(item=>item.state==='completed');
  const previous=done?labelFor(done)+'已完成':'';
  return {label:label+cause,previous,stepId:step.id,attempt:step.attempt || 1,
    retryLabel:step.kind==='review'?'重试审查':step.kind==='summary'?'重试汇总':step.kind==='plan'?'重试规划':'重试这一步'};
}

module.exports={latestWriteTime,isStaleAfterWrite,receiptState,runOutcome,withOutcome,recoverySummary};
