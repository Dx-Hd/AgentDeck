'use strict';

const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {checklistView}=require('./final-delivery-view.cjs');
const {isProjectTestScriptId,isLocalProjectTestId,completeCases}=require('./project-test-script.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {reviewWriteVersion}=require('./project-verification.cjs');
const {checkedBrowser}=require('./local-browser.cjs');
const {answerStep,hasGoalReply}=require('./delivery-answer.cjs');
const {normalizeAcceptance}=require('./delivery-check.cjs');
const {verificationBinding,verificationSeal,projectVersion,baselineBinding,matches}=require('./delivery-criteria.cjs');

const digest=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const localId=value=>typeof value==='string' && /^[a-z0-9_.:-]{1,128}$/i.test(value);
const sha=value=>createHash('sha256').update(value).digest('hex');
const hash=value=>sha(JSON.stringify(value));
// Board summaries inherit the thread identity without copying its full body.
// Bind the draft receipt to that same ID even when it is non-enumerable.
const scope=(thread,run)=>run.goal?.directory?{id:thread.id,project:run.goal.directory}:thread;

function recordIndex(run) {
  const records=new Map();
  for(const item of run.verifications || []) {
    if(localId(item?.id)) records.set(item.id,records.has(item.id)?null:item);
  }
  return records;
}

function validBrowser(item) {
  try {
    const {url,steps}=checkedBrowser(item);
    if(url!==item.url || url!==item.finalUrl || !Array.isArray(item.results) ||
        item.results.length!==steps.length || !['assertText','assertCount'].includes(steps.at(-1).action)) return false;
    let last=item.startedAt;
    for(const [index,row] of item.results.entries()) {
      if(row.action!==steps[index].action || row.selector!==steps[index].selector ||
          row.state!==(index===steps.length-1?item.state:'passed') ||
          !Number.isFinite(row.startedAt) || !Number.isFinite(row.finishedAt) || row.startedAt<last ||
          row.finishedAt<row.startedAt || row.finishedAt>item.finishedAt) return false;
      if(row.action==='assertText' && (row.textMismatch===true)!==(row.state==='failed')) return false;
      if(row.action==='assertCount' && (!Number.isSafeInteger(row.actualCount) || row.actualCount<0 ||
          row.expectedCount!==item.steps[index].value || (row.actualCount===row.expectedCount)!==(row.state==='passed'))) return false;
      last=row.finishedAt;
    }
    return true;
  } catch {return false;}
}

function validRecord(run,item,after=run.startedAt ?? run.createdAt ?? 0,thread,index=recordIndex(run),observedAt=Date.now()) {
  if(!localId(item?.id) || index.get(item.id)!==item || item.runId!=null && item.runId!==run.id ||
      item.threadId!=null && item.threadId!==thread?.id ||
      item.project!=null && (!thread || projectTeamKey(item.project)!==projectTeamKey(scope(thread,run).project)) ||
      !Number.isFinite(item.startedAt) || !Number.isFinite(item.finishedAt) ||
      item.startedAt<after || item.finishedAt<item.startedAt || item.finishedAt>observedAt ||
      !['passed','failed'].includes(item.state)) return false;
  if(item.required && run.requiredTest && (item.kind!=='test' || item.scriptId!==run.requiredTest)) return false;
  if(item.state==='passed' && (isLocalProjectTestId(item.scriptId) || item.kind==='test' && run.goal) &&
      !completeCases(item)) return false;
  if(item.preReview || item.automaticReview) {
    if(item.kind!=='test' || item.scriptId!==run.autoReviewTest) return false;
    if(item.preReview && (!Array.isArray(run.steps) || item.preReview.writeVersion!==reviewWriteVersion(run) ||
        !Number.isFinite(item.preReview.lastWriteAt) || item.preReview.lastWriteAt>item.startedAt ||
        item.preReview.workspace!=null && !digest(item.preReview.workspace) ||
        !run.steps.some(step=>step.access==='write' && step.state==='completed' && step.finishedAt<=item.preReview.lastWriteAt) ||
        run.steps.some(step=>step.access==='write' && step.finishedAt>item.preReview.lastWriteAt))) return false;
    if(item.automaticReview && !item.reviewContinuation?.stepId) return false;
  }
  if(item.kind==='test') return isProjectTestScriptId(item.scriptId) && item.workbenchTest===true &&
    Number.isInteger(item.exitCode) && (item.exitCode===0)===(item.state==='passed');
  return item.kind==='browser' && validBrowser(item);
}

function validFile(condition,evidence,thread,run) {
  if(!condition.path || evidence.path!==condition.path || evidence.fileState!==evidence.state) return false;
  if(evidence.state==='passed' && (!digest(evidence.sha256) || !Number.isSafeInteger(evidence.bytes) || evidence.bytes<0)) return false;
  if(condition.freshness==='changed') {
    const before=run.deliveryBaseline;
    if(before?.version!==1 || !Array.isArray(before.items) || before.binding!==baselineBinding(thread,run,before.items)) return false;
    const original=before.items.find(row=>row.id===condition.id);
    if(!original || original.path!==condition.path || !['missing','present'].includes(original.state) ||
        original.state==='present' && !digest(original.sha256)) return false;
    if(evidence.state==='passed' && (original.state==='missing'?evidence.freshness!=='created':
        evidence.freshness!=='changed' || original.sha256===evidence.sha256)) return false;
  }
  return true;
}

function checklistRefs(thread,run,receipt,after=run.startedAt ?? run.createdAt ?? 0,observedAt=Date.now()) {
  try {return checkedRefs(thread,run,receipt,after,observedAt);}
  catch {return [];} // Malformed historic rows never become a new receipt.
}

function checkedRefs(thread,run,receipt,after,observedAt) {
  if(!thread || run.deliveryCheckPending || !digest(receipt?.revision) || !digest(receipt.workspace) ||
      receipt.runId!=null && receipt.runId!==run.id || !Array.isArray(receipt.items) ||
      !Number.isFinite(receipt.checkedAt) || receipt.checkedAt<after || receipt.checkedAt>observedAt) return [];
  const spec=run.acceptance;
  if(spec?.version!==1 || !Array.isArray(spec.items) || spec.items.length!==receipt.items.length ||
      new Set(spec.items.map(row=>row.id)).size!==spec.items.length) return [];
  if(receipt.state==='passed' && hasGoalReply(run)) {
    // A valid final answer alone cannot establish a first pass after repair
    // or stand in for the original workflow and its acceptance conditions.
    const initial=run.goal.rounds?.[0];
    if(!require('./workflow-goal.cjs').intactGoal(run) ||
        receipt===(run.deliveryChecks?.[0] ?? run.deliveryCheck) &&
        (run.goal.round!==1 || initial?.number!==1 || initial.state!=='passed' || run.steps.some(step=>step.goalRepair))) return [];
  }
  const current=scope(thread,run);
  const version=projectVersion(current,run),answer=answerStep(run);
  const versionKey=hash([version,receipt.workspace,answer?.id,answer?.attempt,answer?.output]);
  // Recompute the same scope as assessCriteria. A hash-shaped string on a
  // foreign copy, another attempt or a revised checklist is not proof.
  if(receipt.versionKey!==versionKey) return [];
  const index=recordIndex(run),refs=[];
  const config=run.goal?.config?.performance;
  const measurement=config && require('./goal-performance.cjs').compare(run);
  if(config && (!isDeepStrictEqual(measurement,receipt.performance) ||
      !spec.items.some(item=>item.kind==='test' && item.required && item.scriptId===config.scriptId))) return [];
  const inputs=receipt.items.map((row,i)=>{
    const criterion=spec.items[i];
    const measured=config && criterion.kind==='test' && criterion.scriptId===config.scriptId;
    const state=measured && index.get(row.verificationId)?.state==='passed'?'passed':row.state;
    return [row.id,state,row.sha256,row.replySHA256,row.verificationId,row.manualNote];
  });
  const revision=hash([version,versionKey,inputs]);
  if(receipt.revision!==(config?hash([revision,measurement,receipt.items.map(row=>[row.id,row.state])]):revision)) return [];
  const items=checklistView({acceptance:spec,deliveryChecks:[receipt]}).items;
  const attempt=run.steps.findLast(step=>step.access==='write')?.attempt || answer?.attempt || 1;
  for(const {condition,evidence,state} of items) {
    if(state==='unverified' || !localId(condition.id) || evidence.workspaceVersion!==receipt.workspace ||
        evidence.kind!=null && evidence.kind!==condition.kind || !Number.isFinite(evidence.checkedAt) ||
        evidence.checkedAt<after || evidence.checkedAt>receipt.checkedAt ||
        condition.kind!=='reply' && evidence.attempt!==attempt) continue;
    const ref={id:condition.id,kind:condition.kind,state,finishedAt:evidence.checkedAt,revision:receipt.revision};
    if(condition.kind==='file') {
      if(!validFile(condition,evidence,current,run)) continue;
      if(digest(evidence.sha256)) ref.sha256=evidence.sha256;
    } else if(condition.kind==='reply') {
      if(!answer || evidence.replyStepId!==answer.id || (answer.attempt || 1)!==evidence.attempt ||
          typeof answer.output!=='string' || sha(answer.output)!==evidence.replySHA256 ||
          evidence.replyMatched!==(state==='passed') || answer.output.includes(condition.replyContains)!==evidence.replyMatched) continue;
      ref.sha256=evidence.replySHA256;
    } else if(condition.kind==='manual') {
      if(typeof evidence.manualNote!=='string' || !evidence.manualNote.trim()) continue;
    } else if(['test','browser'].includes(condition.kind)) {
      const record=index.get(evidence.verificationId);
      if(!validRecord(run,record,after,current,index,observedAt) || !matches(condition,record) ||
          record.finishedAt!==evidence.checkedAt || run.goal && record.goalRound!==run.goal.round) continue;
      if(config && condition.kind==='test' && condition.scriptId===config.scriptId && record.state==='passed') {
        if(measurement.after?.ids.at(-1)!==record.id || measurement.state!==state) continue;
      } else if(record.state!==state) continue;
      const binding=verificationBinding(current,run,record,receipt.workspace);
      if(!binding || record.criteriaBinding!==verificationSeal(binding,record)) continue;
      ref.verificationId=record.id;
    } else continue;
    refs.push(ref);
  }
  return refs;
}

// Older versions did not capture a checkout hash. Their historical labels
// remain visible unless their own fields conflict. They never produce refs.
function legacyMatches(condition,item,run,index,thread) {
  if(!condition || !item || item.kind!=null && item.kind!==condition.kind) return false;
  if(condition.kind==='file') {
    const failedReply=condition.replyContains && item.replyMatched===false && item.state==='failed';
    if(!condition.path || item.path!==condition.path || item.fileState && item.state!==item.fileState && !failedReply) return false;
    if(item.state==='passed' && (item.sha256!=null && !digest(item.sha256) ||
       condition.freshness==='changed' && (!digest(item.sha256) || !['changed','created'].includes(item.freshness)))) return false;
  } else if(condition.kind==='reply' && run.goal) {
    // An unsealed historic label cannot prove who supplied a goal answer.
    return false;
  } else if(condition.kind==='reply' && item.replyStepId) {
    if(!run.steps.some(step=>step.id===item.replyStepId && (item.attempt==null || item.attempt===(step.attempt || 1)))) return false;
  } else if(['test','browser'].includes(condition.kind)) {
    const record=index.get(item.verificationId);
    if(!validRecord(run,record,undefined,thread,index) || !matches(condition,record) || item.state!==record.state) return false;
  }
  return true;
}

// Reconstruct only the first, historical delivery. Remediation is appended
// after its triggering check. Current evidence and actionable refs always
// use the complete run, including every repair.
function firstDeliveryRun(run) {
  const first=run.deliveryChecks?.[0];
  if(!first || run.deliveryChecks.length<2 || !Number.isFinite(first.checkedAt) || !Array.isArray(run.steps)) return run;
  if(run.goal?.config?.version===2 && hasGoalReply(run)) {
    // The independent review is appended after the original checklist.
    // Only reconstruct a known first failure, never infer an initial pass
    // from a successful repair. checkedRefs still verifies the original seal.
    const at=run.steps.findIndex(step=>step?.goalReview===1),review=run.steps[at];
    const initial=run.goal.rounds?.[0];
    if(first.state!=='failed' || initial?.number!==1 || initial.state!=='failed' ||
        run.goal.round<2 || at<1 || review.state!=='completed' || review.verdict!=='pass' ||
        !Number.isFinite(review.startedAt) || review.startedAt<first.checkedAt || !run.steps[at+1]?.goalRepair ||
        !require('./workflow-goal.cjs').intactGoal(run)) return run;
    return {...run,steps:run.steps.slice(0,at),goal:{...run.goal,round:1}};
  }
  const at=run.steps.findIndex(step=>step?.deliveryRemediation);
  if(at<1) return run;
  // The user can recheck a failed result before requesting its repair.
  const checks=new Set(run.deliveryChecks.slice(0,-1).map(row=>row?.checkedAt).filter(Number.isFinite));
  if(!run.steps.slice(at).every(step=>checks.has(step?.deliveryRemediation?.checkAt) &&
      step.deliveryRemediation.checkAt>=first.checkedAt)) return run;
  return {...run,steps:run.steps.slice(0,at)};
}

// Single-condition receipts predate checklist seals. Preserve a sparse
// historical label, but reject contradictory fields in either direction.
function singleReceiptState(thread,run,item,observedAt=Date.now()) {
  const unknown='unverified';
  if(!['passed','failed'].includes(item?.state) || item.runId!=null && item.runId!==run.id ||
      item.threadId!=null && item.threadId!==thread?.id ||
      item.project!=null && (!thread || projectTeamKey(item.project)!==projectTeamKey(scope(thread,run).project))) return unknown;
  const input=run.acceptance ?? run.source?.acceptance;
  if(input==null) return item.state;
  let spec;
  try {spec=normalizeAcceptance(input);}
  catch {return unknown;}
  if(item.kind!=null && item.kind!==(spec.path?'file':'reply')) return unknown;
  if(item.checkedAt!=null && (!Number.isFinite(item.checkedAt) || item.checkedAt<(run.startedAt ?? run.createdAt ?? 0) ||
      item.checkedAt>observedAt)) return unknown;
  const checks=new Map();
  if(spec.path) {
    const passed=item.fileState==='passed' || item.state==='passed';
    if(item.path!==spec.path || item.fileState!=null && !['passed','failed'].includes(item.fileState) ||
        item.sha256!=null && (passed || item.sha256!=='') && !digest(item.sha256) ||
        item.bytes!=null && (!Number.isSafeInteger(item.bytes) || item.bytes<0)) return unknown;
    if(spec.freshness==='changed') {
      if(passed && (!digest(item.sha256) || !['changed','created'].includes(item.freshness))) return unknown;
      const baseline=run.deliveryBaseline;
      if(baseline && ['changed','created'].includes(item.freshness) &&
          (baseline.path!==spec.path || (item.freshness==='created'?baseline.state!=='missing':
            baseline.state!=='present' || !digest(baseline.sha256) || baseline.sha256===item.sha256))) return unknown;
    }
    checks.set('file',item.fileState);
  } else if(item.path || item.fileState!=null) return unknown;
  if(spec.replyContains) {
    if(item.replyMatched!=null && typeof item.replyMatched!=='boolean') return unknown;
    let matched=item.replyMatched;
    if(item.replyStepId!=null) {
      if(!Array.isArray(run.steps) || run.steps.filter(step=>step?.id===item.replyStepId).length!==1) return unknown;
      let answer;
      try {answer=answerStep(run);} catch {return unknown;}
      if(!answer || answer.id!==item.replyStepId || item.attempt!=null && item.attempt!==(answer.attempt || 1) ||
          item.checkedAt!=null && answer.finishedAt>item.checkedAt) return unknown;
      if(item.replySHA256!=null && (typeof answer.output!=='string' || sha(answer.output)!==item.replySHA256)) return unknown;
      if(typeof answer.output==='string') {
        const found=answer.output.includes(spec.replyContains);
        if(matched!=null && found!==matched) return unknown;
        matched=found;
      }
    } else if(item.replySHA256!=null) return unknown;
    checks.set('reply',matched==null?undefined:matched?'passed':'failed');
  } else if(item.replyMatched!=null || item.replySHA256!=null) return unknown;
  const failures=item.failureKinds;
  if(failures!=null) {
    if(!Array.isArray(failures) || new Set(failures).size!==failures.length ||
        failures.some(key=>!checks.has(key)) || Boolean(failures.length)!==(item.state==='failed')) return unknown;
    for(const [key,state] of checks) if(state && (state==='failed')!==failures.includes(key)) return unknown;
  }
  const outcomes=[...checks.values()];
  if(item.state==='passed'?outcomes.includes('failed'):outcomes.every(state=>state==='passed')) return unknown;
  return item.state;
}

function receiptView(thread,run,receipt) {
  if(!receipt || !['passed','failed','unverified'].includes(receipt.state)) return receipt;
  const spec=run.acceptance || run.source?.acceptance;
  if(!Array.isArray(spec?.items)) {
    if(singleReceiptState(thread,run,receipt)!==receipt.state) {
      return {...receipt,state:'unverified',detail:'交付回执与本轮要求或记录不匹配。'};
    }
    return receipt;
  }
  const rows=Array.isArray(receipt.items)?receipt.items:[];
  const modern=run.goal?.config?.performance || receipt.revision!=null || receipt.versionKey!=null ||
    receipt.workspace!=null || rows.some(item=>item?.workspaceVersion!=null);
  const refs=modern?new Set(checklistRefs(thread,run,receipt).map(ref=>ref.id)):null;
  const index=modern?null:recordIndex(run);
  const conditions=new Map(spec.items.map(item=>[item.id,item]));
  let replaced=false;
  const items=rows.map(row=>{
    if(!['passed','failed'].includes(row?.state)) return row;
    if(modern?refs.has(row.id):legacyMatches(conditions.get(row.id),row,run,index,thread)) return row;
    replaced=true;
    return {...row,state:'unverified',invalidEvidence:true};
  });
  const checked=checklistView({acceptance:spec,deliveryChecks:[{state:receipt.state,items}]});
  if(!replaced && (!checked || checked.state===receipt.state)) return receipt;
  return {...receipt,items,state:checked?.state || 'unverified',detail:checked?.detail || '验收证据待核对'};
}

function receiptHistory(thread,run) {
  const receipts=run.deliveryChecks;
  if(!Array.isArray(receipts) || !receipts.length) return receipts;
  // Only the first decision and the latest state are projected. Historical
  // records and intervention counts stay on the original run.
  let projected=receipts;
  for(const index of new Set([0,receipts.length-1])) {
    const row=receiptView(thread,index===0?firstDeliveryRun(run):run,receipts[index]);
    if(row===receipts[index]) continue;
    if(projected===receipts) projected=receipts.slice();
    projected[index]=row;
  }
  return projected;
}

function verificationHistory(thread,run) {
  const records=run.verifications;
  if(!Array.isArray(records) || !records.length) return records;
  const index=recordIndex(run);
  let projected=records;
  for(const [i,item] of records.entries()) {
    if(!['passed','failed'].includes(item?.state)) continue;
    const strict=item.kind==='browser' || item.preReview || item.automaticReview || item.criteriaBinding ||
      isLocalProjectTestId(item.scriptId) || item.required && run.requiredTest && item.scriptId!==run.requiredTest ||
      item.project!=null || item.runId!=null || item.threadId!=null || item.id && index.get(item.id)!==item;
    if(!strict || validRecord(run,item,undefined,thread,index)) continue;
    if(projected===records) projected=records.slice();
    // No spreading records here: the potentially large log is loaded only
    // when a user explicitly opens the activity log.
    projected[i]=Object.create(item,{state:{value:'unverified'},error:{value:'验收回执与本轮不匹配。'}});
  }
  return projected;
}

// Server-side display projection only. It never modifies source records,
// queries the filesystem, or supplies an action grant to a device.
function evidenceRun(thread,run) {
  if(run.goal && require('./goal-plan.cjs').incompleteHistory(run))
    return {...run,goal:{...run.goal,state:'unverified',phase:'记录待核对',rounds:[]},
      deliveryChecks:[],deliveryCheck:undefined,verifications:[]};
  const deliveryChecks=receiptHistory(thread,run);
  const deliveryCheck=run.deliveryCheck && receiptView(thread,run,run.deliveryCheck);
  const verifications=verificationHistory(thread,run);
  const latest=deliveryChecks?.at(-1) || deliveryCheck;
  let unverifiedGoal=run.goal?.state==='passed' && (latest && latest.state!=='passed' ||
    run.goal.config?.performance && !latest);
  if(run.goal?.state==='passed' && (run.goal.config?.version===2 || run.goal.binding)) {
    // A legacy draft with a bound file receipt may predate the workflow and
    // its separate review step. Only managed goals carry that obligation.
    const requiresReview=run.goal.config?.version===2 || !!run.workflow || !!run.goal.planSeal || !!run.goal.actions;
    const review=run.steps?.findLast(step=>step.goalReview===run.goal.round);
    unverifiedGoal=unverifiedGoal || !latest || !require('./workflow-goal.cjs').intactGoal(run) ||
      requiresReview && (review?.state!=='completed' || review.verdict!=='pass');
  }
  if(!unverifiedGoal && deliveryChecks===run.deliveryChecks && deliveryCheck===run.deliveryCheck &&
      verifications===run.verifications) return run;
  const projected={...run,deliveryChecks,deliveryCheck,verifications};
  if(unverifiedGoal) {
    const {goal}=run;
    projected.goal={...goal,state:'unverified',phase:'证据待核对',next:'核对本轮原始验收、审查结论和动作记录。',
      rounds:goal.rounds?.map(item=>
      item.number===goal.round?{...item,state:'unverified'}:item)};
  }
  return projected;
}

module.exports={recordIndex,validRecord,checklistRefs,evidenceRun,firstDeliveryRun,singleReceiptState};
