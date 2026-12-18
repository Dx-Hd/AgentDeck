'use strict';

const {attemptDisplayError,summaryRecoveryVisibleErrors}=require('./summary-recovery-view.cjs');
const {parseExpectedCount}=require('./verification-results.cjs');
const {antigravityConfirmedWriteConflictPaths,normalizeConflictRelativePath}=require('./provider-errors.cjs');
const array=value=>Array.isArray(value)?value:[];
const receiptId=(record,index)=>String((record?.id || record?.checkedAt) ?? 'index:'+index);
const savedVerificationId=record=>!record.legacy && typeof record.id==='string' && record.id.trim()?record.id:null;

function searchableWriteConflictPaths(attempt,project) {
  const conflicts=antigravityConfirmedWriteConflictPaths(attempt);
  if(!conflicts.length) return conflicts;
  const windowsPath=typeof project==='string' && /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(project);
  const key=relative=>windowsPath?relative.toLowerCase():relative;
  const seen=new Set(array(attempt.files).map(file=>key(normalizeConflictRelativePath(file))));
  return conflicts.filter(({relative})=>{
    const pathKey=key(relative);
    if(seen.has(pathKey)) return false;
    seen.add(pathKey);
    return true;
  });
}

// The source is a conversation archive, not a document to stringify. Only
// index fields that have a user-visible surface; keep the exact navigation
// path even when several records contain the same words.
function searchContent(thread) {
  const entries=[];
  function add(field,location,valuePath,value) {
    if(typeof value==='string' && value.length) entries.push({field,location:{...location,valuePath},value});
  }
  function fields(field,location,object,base,...keys) {
    for(const key of keys) add(field,location,[...base,key],object?.[key]);
  }
  function files(location,object,base) {
    for(const [i,name] of array(object?.files).entries()) add('file',location,[...base,'files',i],name);
  }
  function attemptFiles(location,attempt,base) {
    files(location,attempt,base);
    for(const {recordIndex,pathIndex,rawPath} of searchableWriteConflictPaths(attempt,thread.project)) {
      add('file',location,[...base,'unverifiedFileChanges',recordIndex,'paths',pathIndex],rawPath);
    }
  }
  function evidence(location,entry,base) {
    fields('file',location,entry,base,'path');
    fields('verification',location,entry,base,'detail','sha256','replySHA256');
    for(const [index,item] of array(entry?.items).entries()) {
      const path=[...base,'items',index];
      fields('file',location,item,path,'path');
      fields('verification',location,item,path,'id','state','detail','sha256','replySHA256','replyStepId',
        'verificationId','manualNote','workspace','freshness');
    }
  }
  function requirement(location,spec,base) {
    fields('file',location,spec,base,'path');
    fields('verification',location,spec,base,'contains','replyContains');
    if(spec?.version!==1) return;
    for(const [index,item] of array(spec.items).entries()) {
      const path=[...base,'items',index];
      fields('file',location,item,path,'path');
      fields('verification',location,item,path,'id','text','contains','replyContains','freshness','scriptId','url');
      for(const [stepIndex,step] of array(item?.steps).entries()) {
        const stepPath=[...path,'steps',stepIndex];
        fields('verification',location,step,stepPath,'selector');
        if(step.action==='assertText') fields('verification',location,step,stepPath,'value');
        if(step.action==='assertCount' && parseExpectedCount(step.value)!==null) {
          add('verification',location,[...stepPath,'value'],String(step.value));
        }
      }
    }
  }
  add('title',{scope:'thread'},['title'],thread.title);
  for(const [ri,run] of array(thread.runs).entries()) {
    if(!run) continue;
    const r=['runs',ri],runLocation={scope:'run',runId:run.id};
    fields('prompt',runLocation,run,r,'prompt');
    for(const [i,item] of array(run.supplements).entries()) {
      if(item) fields('prompt',{...runLocation,recordId:item.id},item,[...r,'supplements',i],'text');
    }
    fields('error',runLocation,run,r,'error');
    const receipt={...runLocation,scope:'delivery'};
    if(run.acceptance) requirement(receipt,run.acceptance,[...r,'acceptance']);
    else requirement(receipt,run.source?.acceptance,[...r,'source','acceptance']);
    evidence(receipt,run.deliveryBaseline,[...r,'deliveryBaseline']);
    for(const [i,check] of array(run.deliveryChecks).entries()) {
      if(check) evidence({...receipt,recordId:receiptId(check,i)},check,[...r,'deliveryChecks',i]);
    }
    for(const [si,step] of array(run.steps).entries()) {
      if(!step) continue;
      const s=[...r,'steps',si],current={...runLocation,scope:'step',stepId:step.id,roleName:step.roleName,attempt:step.attempt || 1};
      fields('prompt',current,step,s,'goal');
      fields('prompt',current,step.handoff,[...s,'handoff'],'goal');
      fields('reply',current,step,s,'output','detail');
      fields('verification',current,step,s,'previewNote');
      fields('error',current,step.visualEvidence,[...s,'visualEvidence'],'error');
      if(step.rawOutput!==step.output) fields('reply',current,step,s,'rawOutput');
      fields('error',current,step,s,'error');
      if(step.error && step.failure?.kind!=='other') fields('error',current,step.failure,[...s,'failure'],'hint');
      const stepRecovery=summaryRecoveryVisibleErrors(step.summarySessionRecovery,step.state,step.error);
      fields('error',current,stepRecovery,[...s,'summarySessionRecovery'],'error','recoveryError');
      fields('diff',current,step,s,'diff');
      attemptFiles(current,step,s);
      for(const [j,old] of array(step.attemptHistory).entries()) {
        if(!old) continue;
        const a=[...s,'attemptHistory',j],loc={...current,scope:'attempt',attempt:old.attempt || j+1};
        fields('reply',loc,old,a,'output');
        fields('error',loc,old,a,'error');
        const oldRecovery=summaryRecoveryVisibleErrors(old.summarySessionRecovery,old.state,attemptDisplayError(old));
        fields('error',loc,oldRecovery,[...a,'summarySessionRecovery'],'error','recoveryError');
        fields('diff',loc,old,a,'diff');
        attemptFiles(loc,old,a);
      }
      const branch={...current,scope:'branch-delivery'};
      requirement(branch,step.branchAcceptance,[...s,'branchAcceptance']);
      evidence(branch,step.branchBaseline,[...s,'branchBaseline']);
      for(const [j,check] of array(step.branchChecks).entries()) {
        if(check) evidence({...branch,attempt:check.attempt || 1,recordId:receiptId(check,j)},check,[...s,'branchChecks',j]);
      }
    }
    for(const [i,record] of array(run.verifications).entries()) {
      if(!record) continue;
      const b=[...r,'verifications',i],loc={...runLocation,scope:'verification',recordId:receiptId(record,i)};
      add('verification',loc,[...b,'id'],savedVerificationId(record));
      if(record.kind==='test') fields('verification',loc,record,b,'scriptId');
      fields('verification',loc,record,b,'command','url','log');
      if(record.hasImage) fields('verification',loc,record,b,'imageSHA256');
      if(record.finalUrl!==record.url) fields('verification',loc,record,b,'finalUrl');
      fields('error',loc,record,b,'error','evidenceError');
      if(record.reviewContinuation?.error!==record.error) {
        fields('error',loc,record.reviewContinuation,[...b,'reviewContinuation'],'error');
      }
      if(record.kind==='test' && record.workbenchTest && record.state==='failed') {
        fields('error',loc,record,b,'stderrExcerpt');
      }
      const results=array(record.results),plan=array(record.steps);
      for(let j=0;j<Math.max(plan.length,results.length);j++) {
        const action=results[j]?.action || plan[j]?.action;
        if(results[j]?.selector) fields('verification',loc,results[j],[...b,'results',j],'selector');
        else fields('verification',loc,plan[j],[...b,'steps',j],'selector');
        if(plan[j]?.action==='assertText') fields('verification',loc,plan[j],[...b,'steps',j],'value');
        else if(action==='assertCount') {
          const expected=parseExpectedCount(plan[j]?.value);
          if(expected!==null) add('verification',loc,[...b,'steps',j,'value'],String(expected));
          else if(Number.isSafeInteger(results[j]?.expectedCount) && results[j].expectedCount>=0) {
            add('verification',loc,[...b,'results',j,'expectedCount'],String(results[j].expectedCount));
          }
          if(Number.isSafeInteger(results[j]?.actualCount) && results[j].actualCount>=0) {
            add('verification',loc,[...b,'results',j,'actualCount'],String(results[j].actualCount));
          }
        }
        fields('verification',loc,results[j],[...b,'results',j],'detail');
      }
    }
    const parallel=run.parallel;
    if(!parallel) continue;
    const p=[...r,'parallel'],review=parallel.review,rp=[...p,'review'];
    const reviewLocation={...runLocation,scope:'parallel-review'};
    fields('error',reviewLocation,parallel,p,'error');
    fields('diff',reviewLocation,review,rp,'diff');
    files(reviewLocation,review,rp);
    const roles=new Map(array(run.steps).filter(Boolean).map(step=>[step.id,step.roleName]));
    for(const [i,branch] of array(review?.branches).entries()) {
      if(!branch) continue;
      const b=[...rp,'branches',i],loc={...runLocation,scope:'parallel-branch',stepId:branch.id,roleName:branch.roleName || roles.get(branch.id)};
      files(loc,branch,b);
      fields('diff',loc,branch,b,'diff');
    }
    for(const [i,check] of array(parallel.checks).entries()) {
      if(!check) continue;
      const b=[...p,'checks',i],loc={...runLocation,scope:'parallel-check',recordId:receiptId(check,i)};
      fields('verification',loc,check,b,'command','log');
      if(!check.command) fields('verification',loc,check,b,'scriptId');
      fields('error',loc,check,b,'error');
      for(const [j,delivery] of array(check.deliveries).entries()) {
        if(delivery) evidence({...loc,stepId:delivery.stepId,roleName:delivery.roleName || roles.get(delivery.stepId)},delivery,[...b,'deliveries',j]);
      }
    }
  }
  return entries;
}

module.exports={searchContent,receiptId,savedVerificationId,searchableWriteConflictPaths};
