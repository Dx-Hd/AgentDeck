'use strict';

const {randomUUID,createHash}=require('node:crypto');
const {serialize}=require('node:v8');
const {maxLog,testLogTruncation}=require('./project-test-log.cjs');
const fs=require('node:fs/promises');
const path=require('node:path');
const {checkedBrowser,checkedBrowserSteps}=require('./local-browser.cjs');
const {ProjectPreview}=require('./preview.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {isChecklist,verificationTarget,verificationBinding,verificationSeal,matches}=require('./delivery-criteria.cjs');
const {isRequiredTestId,projectTeamKey}=require('./project-team.cjs');
const {projectThreads}=require('./project-threads.cjs');
const {isReviewRole}=require('./permission-policy.cjs');
const {isTestProcessResult}=require('./project-commands.cjs');
const {isReviewCombination,isPreReviewCombination,validSuiteProgress,validSuiteBreakdown,reviewInterruptionReason}=require('./verification-results.cjs');
const {requestedProfile,sameProfile}=require('./step-retry.cjs');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');
const {namedBrowserReceipts,actionableNamedBrowserReceipts,namedBrowserReviewError,invalidateNamedBrowserReview}=require('./named-browser-receipts.cjs');

const savedReviewFileScope='Git 项目校验跟踪文件和未忽略的项目文件；非 Git 项目校验目录内的普通文件。'+
  '校验排除 .git 元数据、node_modules、node-compile-cache、Git 忽略的未跟踪文件及项目目录之外的依赖。';

function reviewContinuationError(run,step,expectedAttempt) {
  if(run.parallel || run.proposalId || run.namedDraft || run.state==='cancelled' || step.kind!=='review' ||
      step.access!=='read' || step.state!=='failed' || step.verdict!=='unverified' ||
      expectedAttempt!==(step.attempt || 1)) return '原审查已不符合继续条件。';
  if(run.steps.some(item=>item!==step && item.kind==='review' && item.state==='running'))
    return '同轮已有其他审查正在执行。';
  if(run.steps.some(item=>item.access==='write' && item.state!=='completed' && item.state!=='skipped'))
    return '同轮还有未完成的写入步骤，请先处理。';
  return '';
}

function assertReReviewRole(store,project,step,roleId) {
  store.assertProjectAvailable(project);
  if(!roleId || step.roleId!==roleId || step.role?.id!==roleId || step.kind!=='review' || step.access!=='read' ||
      !store.projectRoles(project).some(role=>role.id===roleId && role.enabled!==false && isReviewRole(role))) {
    throw new Error('原审查职位已停用、移出原项目或不再具备审查资格。');
  }
  store.assertProviderAccess(step.role.provider,'read');
}

function reReviewTarget(thread,run,ignoredReceipt) {
  if(!thread.project || thread.runs.at(-1)!==run || !Array.isArray(run.steps) || run.parallel || run.proposalId || run.namedDraft ||
      run.workflow || run.reviewOnly || run.needsVisualRevision ||
      !['failed','interrupted','cancelled','completed'].includes(run.state) ||
      thread.runs.some(item=>['queued','running'].includes(item.state))) return null;
  const records=(run.verifications || []).filter(record=>record && record!==ignoredReceipt);
  if(records.some(record=>record.state==='running')) return null;
  const latest=records.at(-1);
  const ready=step=>(step.dependsOn || []).every(id=>run.steps.some(item=>item.id===id && item.state==='completed'));
  const waitingReview=item=>item.kind==='review' && item.access==='read' && !item.startedAt &&
    ['interrupted','cancelled'].includes(item.state) && ready(item);
  const interruptedBeforeDispatch=latest?.state==='interrupted' && latest.preReview && latest.scriptId===run.autoReviewTest
    ?run.steps.filter(waitingReview):[];
  const required=run.requiredTest && records.findLast(record=>record.kind==='test' &&
    record.required && record.scriptId===run.requiredTest);
  const postReviewStep=required?.state==='interrupted' && !required.preReview &&
    Number.isFinite(required.startedAt) && run.steps.every(item=>item.state==='completed')
    ?run.steps.findLast(item=>item.kind==='review' && item.access==='read' && item.verdict==='pass' &&
      Number.isFinite(item.finishedAt) && item.finishedAt<=required.startedAt && ready(item))
    :null;
  const step=run.steps.findLast(item=>{
    if(item.kind!=='review' || item.access!=='read' || !ready(item)) return false;
    if(item===postReviewStep) return true;
    if(item.state==='failed' && ['fail','unverified'].includes(item.verdict)) return true;
    const bound=records.find(record=>record.id && record.id===item.preReviewVerificationId);
    const latestTest=bound && records.findLast(record=>record.kind==='test' && record.scriptId===bound.scriptId &&
      !(record.reReview && record.reviewContinuation?.state==='skipped'));
    if(bound?.preReview && latestTest===bound && bound.state==='interrupted' &&
        ['failed','interrupted','cancelled','completed'].includes(item.state)) return true;
    if(!['failed','interrupted','cancelled'].includes(item.state)) return false;
    if(bound?.reReview && bound.reviewContinuation?.stepId===item.id ||
        latest?.reReview && latest.reviewContinuation?.stepId===item.id) return true;
    return interruptedBeforeDispatch.length===1 && interruptedBeforeDispatch[0]===item;
  });
  if(!step?.id || !run.steps.some(item=>item.access==='write' && item.state==='completed')) return null;
  const cancelledSummaries=run.steps.filter(item=>item.kind==='summary' && item.access==='read' &&
    item.state==='cancelled' && !item.startedAt && item.dependsOn?.includes(step.id));
  if(run.steps.some(item=>item!==step && !cancelledSummaries.includes(item) &&
      (item.access==='write' ? !['completed','skipped'].includes(item.state) :
        !['completed','skipped','queued'].includes(item.state)))) return null;
  const expectedAttempt=step.attempt || 1;
  if(!Number.isSafeInteger(expectedAttempt) || expectedAttempt<1) return null;
  const bound=records.find(record=>record.id && (record.id===step.preReviewVerificationId || record.id===step.reviewVerificationId));
  const scriptId=[step===postReviewStep && required.scriptId,bound?.reReview && bound.scriptId,
    run.autoReviewTest,bound?.kind==='test' && bound.scriptId,run.requiredTest].find(isRequiredTestId);
  if(!scriptId) return null;
  const previewKey=createHash('sha256').update(JSON.stringify([
    thread.id,thread.project,run.id,run.state,run.finishedAt,step.id,step.roleId,step.role?.id,expectedAttempt,scriptId,
    run.steps.map(item=>[item.id,item.kind,item.access,item.state,item.attempt,item.startedAt,item.finishedAt,item.verdict,
      item.dependsOn,item.preReviewVerificationId,item.reviewVerificationId]),
    records.map(record=>[record.id,record.scriptId,record.state,record.finishedAt,record.reviewContinuation?.state]),
  ])).digest('hex');
  return {step,cancelledSummaries,preview:{stepId:step.id,expectedAttempt,scriptId,previewKey}};
}

function reviewProofKey(thread,run,step,record) {
  return createHash('sha256').update(JSON.stringify([
    thread.id,projectTeamKey(thread.project),run.id,step,record.id,record.scriptId,
  ])).digest('hex');
}

function passedTestKey(key,record,workspace) {
  return createHash('sha256').update(JSON.stringify([
    key,record.startedAt,record.finishedAt,record.command,record.exitCode,record.log,
    ...(workspace?[workspace]:[]),
  ])).digest('hex');
}

function latestProjectWrite(thread) {
  let at=0;
  for(const run of thread.runs) {
    at=Math.max(at,run.parallel?.applied?.at || 0,run.parallel?.applied?.undo?.at || 0);
    if(run.parallel || run.proposalId || run.namedDraft) continue;
    for(const step of run.steps.filter(item=>item.access==='write')) {
      for(const attempt of [step,...(step.attemptHistory || [])]) {
        at=Math.max(at,attempt.startedAt || 0,attempt.finishedAt || 0);
      }
    }
  }
  for(const edit of thread.visualEdits || []) at=Math.max(at,edit.acceptedAt || 0,edit.undo?.at || 0);
  return at;
}

function newerTestFailure(run,record) {
  const failed=result=>result?.workbenchTest && result.scriptId===record.scriptId && result.state==='failed' &&
    Number.isInteger(result.exitCode) && result.exitCode!==0 &&
    Number.isFinite(result.finishedAt) && result.finishedAt>=record.finishedAt;
  return run.verifications?.some(result=>result?.kind==='test' && failed(result)) ||
    run.parallel?.checks?.some(result=>result?.phase==='project' && result.type==='test' && failed(result));
}

function savedReviewFreshnessError(engine,thread,run,record) {
  for(const other of projectThreads(engine.store,thread.project)) {
    if(latestProjectWrite(other)>record.startedAt || other.runs.some(item=>item!==run &&
        item.state==='queued' && !item.parallel && !item.proposalId && item.steps.some(step=>step.access==='write')))
      return '项目已有后续写入或排队的写入步骤。';
    if(other.runs.some(item=>newerTestFailure(item,record))) return '同一测试脚本已有更新的失败结果。';
  }
  return '';
}

function claimedReviewKey(thread,run,step,record) {
  const receipt=record?.reviewContinuation,proof=record?.savedReviewProof;
  if(receipt?.state!=='resumed' || receipt.stepId!==step.id || step.reviewVerificationId!==record.id ||
      !proof?.recoverable || !Number.isFinite(proof.claimedAt) || typeof proof.key!=='string' ||
      record.kind!=='test' || !record.workbenchTest || record.state!=='passed' || record.exitCode!==0 ||
      !isRequiredTestId(record.scriptId)) return null;
  const key=JSON.stringify([thread.id,projectTeamKey(thread.project),run.id,record.id,record.scriptId,
    receipt.stepId,receipt.expectedAttempt,proof.key,proof.claimedAt,Boolean(record.automaticReview),proof.workspace,proof.fileScope]);
  return passedTestKey(key,record);
}

function skipReviewOnClose(record,error) {
  Object.assign(record.reviewContinuation,{state:'skipped',error});
  if(record.savedReviewProof && record.state==='passed') record.savedReviewProof.recoverable=true;
}

function resumedReviewVerification(run,step,resumedAttempt) {
  if(!step.reviewVerificationId || step.kind!=='review' || step.access!=='read' ||
      !Number.isSafeInteger(resumedAttempt) || resumedAttempt<2) return null;
  const record=run.verifications?.find(item=>item?.id===step.reviewVerificationId);
  const continuation=record?.reviewContinuation;
  if(!['test','browser'].includes(record?.kind) || record.state!=='passed' || continuation?.state!=='resumed' ||
      (record.automaticReview && record.exitCode!==0) ||
      continuation.stepId!==step.id || continuation.expectedAttempt!==resumedAttempt-1) return null;
  const original=step.attemptHistory?.find(item=>item.attempt===continuation.expectedAttempt);
  if(original?.state!=='failed' || original.verdict!=='unverified' || !Number.isFinite(original.finishedAt) ||
      !Number.isFinite(record.finishedAt) || !Number.isFinite(new Date(record.finishedAt).getTime()) ||
      record.finishedAt<original.finishedAt) return null;
  return {record,original};
}

function automaticReviewStep(run) {
  if(run.autoReviewTiming==='before-review' || !isRequiredTestId(run.autoReviewTest) || run.reviewOnly || run.proposalId || run.parallel || run.workflow ||
      run.verifications?.some(record=>record?.automaticReview)) return null;
  const step=run.steps.find(item=>item.state==='failed');
  if(!step || reviewContinuationError(run,step,step.attempt || 1) ||
      !run.steps.some(item=>item.access==='write') ||
      run.steps.some(item=>item!==step && item.state!=='completed' && item.state!=='queued')) return null;
  if(run.steps.some(item=>item.access==='write' && item.state!=='completed')) return null;

  // Every remaining step must be waiting on this review, directly or indirectly.
  const waiting=run.steps.filter(item=>item.state==='queued');
  const blocked=new Set([step.id]);
  for(let size=0;size!==blocked.size;) {
    size=blocked.size;
    for(const item of waiting) {
      if(item.dependsOn.some(id=>blocked.has(id))) blocked.add(item.id);
    }
  }
  return blocked.size===waiting.length+1?step:null;
}

function isProjectReviewStep(step) {
  return step?.access==='read' && (step.kind==='review' || step.roleId==='reviewer');
}

function reviewUsedVerification(step,record) {
  if(!step || !record?.id) return false;
  if(step.preReviewVerificationId===record.id) return true;
  return Boolean(step.attemptHistory?.some(item=>{
    if(item?.preReviewVerificationId) return item.preReviewVerificationId===record.id;
    return Number.isFinite(record.startedAt) && Number.isFinite(item?.startedAt) && item.startedAt>=record.startedAt;
  }));
}

function isManualReviewRetry(step,record,run) {
  if(!step || step.reviewVerificationId) return false;
  if(run?.recovery?.events?.some(event=>event.stepId===step.id && event.attempt===step.attempt && event.status==='reserved')) return false;
  return Boolean(record?.id && (step.preReviewRetryOf===record.id || reviewUsedVerification(step,record)));
}

function reviewWriteVersion(run) {
  return createHash('sha256').update(JSON.stringify(run.steps
    .filter(step=>step.access==='write' && (step.startedAt || step.finishedAt || step.attemptHistory?.length))
    .map(step=>[step.id,step.attempt || 1,step.startedAt,step.finishedAt,step.state]))).digest('hex');
}

// Pass the current version to the renderer without shipping the hashing
// implementation or using a cached value from a persisted task.
function withWriteVersion(run) {
  return run.verifications?.some(record=>record?.preReview?.writeVersion)
    ? {...run,currentWriteVersion:reviewWriteVersion(run)} : run;
}

function requiredTestError(run) {
  if(!run.requiredTest) return '';
  const result=run.verifications?.findLast(record=>record?.kind==='test' && record.required && record.scriptId===run.requiredTest);
  if(!result || result.state==='running' || result.preReview?.writeVersion && result.preReview.writeVersion!==reviewWriteVersion(run))
    return '项目必跑测试尚待完成。';
  if(result.state==='passed') return '';
  if(result.state==='interrupted') return '项目必跑测试已中断。';
  return '项目必跑测试未通过。'+(result.error || '');
}

function settleRequiredTest(run) {
  const receipt=run.deliveryChecks?.at(-1);
  const deliveryError=acceptanceFor(run) && receipt?.state!=='passed'
    ? receipt?(receipt.state==='unverified'?'交付验收未验证。':'交付验收未通过。')+(receipt.detail || ''):'交付验收仍待核对。'
    : '';
  run.error=deliveryError || requiredTestError(run);
  run.state=run.error?'failed':'completed';
}

const browserReviewUpdate=record=>'浏览器回执已更新，请重新进行只读审查。新回执 '+record.id+'。';

async function awaitExisting(job,signal) {
  const finished=job.catch(()=>{});
  if(!signal) return finished;
  if(signal.aborted) return;
  let abort;
  const cancelled=new Promise(resolve=>{
    abort=resolve;
    signal.addEventListener('abort',abort,{once:true});
  });
  try {await Promise.race([finished,cancelled]);} finally {signal.removeEventListener('abort',abort);}
}

// Only the live test's log is append-only. Recompute all other fields on every
// poll, including available actions. Never use a client cursor for authorization.
function pollResponse(info,active,cursor) {
  const record=info.records.at(-1);
  if(record?.kind!=='test' || record.state!=='running' || typeof record.log!=='string' || record.log.length<256) return info;
  const position=active.get(record.id)?.logPosition;
  const {log,id}=record;
  if(!Number.isSafeInteger(position) || position<log.length) return info;
  const head=position>maxLog?testLogTruncation(log)?.tailStart:0;
  if(head===undefined) return info;
  const records=info.records.slice();
  records[records.length-1]={...record,log:''};
  const metadata={...info,records};
  // Never serialize historical logs or a large server log twice. In that
  // case only delta-encode the live log and carry the other fields verbatim.
  const stamp=records.length===1 && !(info.server?.log?.length>4096)
    ?createHash('sha256').update(serialize(metadata)).digest('base64url'):'*';
  const from=cursor?.position;
  const keep=Number.isSafeInteger(from) && from>=0 && from<=position?log.length-head-(position-from):0;
  // If the subscriber fell behind the retained tail, send a fresh basis.
  // Allow room for framing so a small log is cheaper to send whole.
  if(!cursor || cursor.id!==id || keep<256 ||
      typeof cursor.stamp!=='string' || !/^(?:[A-Za-z0-9_-]{43}|\*)$/.test(cursor.stamp)) {
    return {...info,logCursor:{id,position,stamp}};
  }
  const patch={id,from,position,base:cursor.stamp,head,keep,text:log.slice(head+keep)};
  if(head && from<=maxLog) patch.prefix=log.slice(0,head);
  if(stamp==='*' || stamp!==cursor.stamp) Object.assign(patch,{stamp,metadata});
  return {logPatch:patch};
}

class ProjectVerification {
  constructor({engine,commands,browser,dataDir,maxImages=200,maxImageBytes=64*1024*1024}) {
    this.engine=engine;
    this.commands=commands;
    this.browser=browser;
    this.images=path.join(dataDir,'verification-images');
    this.maxImages=maxImages;
    this.maxImageBytes=maxImageBytes;
    this.pruning=null;
    this.active=new Map();
    this.closing=false;
  }
  recover() {
    for(const thread of this.engine.store.threads.loaded?.() || this.engine.store.threads.values()) {
      let changed=false;
      for(const run of thread.runs) {
        for(const record of run.verifications || []) {
          if(record?.state==='running') {
            Object.assign(record,{state:'interrupted',finishedAt:Date.now()});
            if(isPreReviewCombination(record)) record.reviewInterruption='reopened';
            record.error=reviewInterruptionReason(record) || '上次验证在取得结果前中断。';
            if(record.kind==='browser' && record.namedDraft===run.id && record.draftVersion) {
              invalidateNamedBrowserReview(run,browserReviewUpdate(record),Boolean(record.correctsBrowserId));
            }
            changed=true;
          }
          if(record?.reviewContinuation?.state==='pending') {
            skipReviewOnClose(record,'工作台关闭前未接回原审查。');
            if(record.automaticReview && run.state==='interrupted') {
              const original=run.steps.find(step=>step.id===record.reviewContinuation.stepId);
              if(original?.state==='failed' && original.verdict==='unverified') {
                run.state='failed';run.error=original.error;run.finishedAt=record.finishedAt;
              }
            }
            changed=true;
          }
        }
        if(run.namedDraft?.state==='ready') {
          const {reviewStepId,version}=run.namedDraft;
          const review=run.steps.find(step=>step.id===reviewStepId);
          const error=review && namedBrowserReviewError(namedBrowserReceipts(run,version),review,version);
          if(error && invalidateNamedBrowserReview(run,error)) changed=true;
        }
        if(run.state==='completed' && run.steps.length && run.steps.every(step=>step.state==='completed') && requiredTestError(run)) {
          settleRequiredTest(run);
          changed=true;
        }
      }
      if(changed) this.engine.save(thread);
    }
  }
  async info(project,reference) {
    let available={tests:[],servers:[]},error='';
    if(project) try {available=await this.commands.catalog(project);} catch(e){error=e.message;}
    const target=reference?.runId?this.engine.resolve(reference):null;
    const records=target?.run.verifications || [];
    const reviewReceipts=records.flatMap(record=>{
      if(!record?.savedReviewProof?.recoverable || record.reviewContinuation?.state!=='skipped') return [];
      try {this.savedReviewTarget(target,record);return [record.id];}
      catch {return [];}
    });
    const defaultTest=project?this.engine.store.projectTeam?.(project)?.requiredTest:'';
    let browserCorrections=[],browserReruns=[];
    if(target && records.some(record=>record?.kind==='browser' && record.namedDraft===target.run.id &&
        record.draftVersion && Number.isFinite(record.finishedAt))) {
      const {thread,run}=target;
      // Review completion can reach the renderer before the project lock is released.
      // The catalog is advisory; runLinkedBrowser enforces the lock on submission.
      const canListBrowserActions=()=>!this.closing && !this.engine.closing && run.namedDraft?.directory &&
        run.namedDraft.state!=='adopted' && !['queued','running'].includes(run.state);
      try {
        const draft=canListBrowserActions() && await this.engine.proposals.inspectNamed(run.id,thread.project);
        if(draft && canListBrowserActions() && draft.directory===run.namedDraft.directory) {
          const actionable=actionableNamedBrowserReceipts(run,draft.version);
          browserReruns=actionable.map(record=>record.id);
          if(['draft','ready'].includes(run.namedDraft.state) && run.state!=='cancelled') {
            browserCorrections=actionable.filter(record=>record.state!=='passed').map(record=>record.id);
          }
        }
      } catch {}
    }
    const info={project,...available,defaultTest:defaultTest || '',server:project?this.commands.serverState(project):{state:'stopped'},
      records,reviewReceipts,browserCorrections,browserReruns,error};
    return reference?.logCursor===undefined?info:pollResponse(info,this.active,reference.logCursor);
  }
  savedReviewTarget({thread,run},record) {
    const {reviewContinuation:receipt,savedReviewProof:proof}=record || {};
    if(receipt?.state==='resumed' || proof?.claimedAt) throw new Error('这次验证已接回原审查。');
    if(!proof?.recoverable || receipt?.state!=='skipped' || record.kind!=='test' ||
        !record.workbenchTest || record.state!=='passed' || record.exitCode!==0 || !isRequiredTestId(record.scriptId))
      throw new Error('这条记录没有可接回的真实通过回执。');
    if(this.closing || this.engine.busyProjects.has(thread.project.toLowerCase()) ||
        this.projectJobs(projectTeamKey(thread.project)).length) throw new Error('项目正在执行，请稍后继续审查。');
    if(run.workflow || !['failed','interrupted'].includes(run.state)) throw new Error('原轮次已取消或不符合继续条件。');
    const ids={threadId:thread.id,runId:run.id,stepId:receipt.stepId,expectedAttempt:receipt.expectedAttempt};
    const target=this.engine.retryTarget(ids),snapshot=this.engine.reviewContinuation(ids,target);
    const {step}=target;
    if(!Number.isSafeInteger(receipt.expectedAttempt) || receipt.expectedAttempt<1 ||
        !Number.isFinite(step.finishedAt) || !Number.isFinite(record.startedAt) || !Number.isFinite(record.finishedAt) ||
        record.startedAt<step.finishedAt || record.finishedAt<=step.finishedAt || record.finishedAt<record.startedAt ||
        proof.key!==passedTestKey(reviewProofKey(thread,run,step,record),record,proof.workspace) ||
        run.steps.some(item=>item.state==='queued' && !['summary','review'].includes(item.kind)) ||
        run.verifications.some(item=>item?.reviewContinuation?.state==='resumed' &&
          item.reviewContinuation.stepId===step.id && item.reviewContinuation.expectedAttempt===receipt.expectedAttempt))
      throw new Error('原审查已发生变化，或这次验证已接回。');
    const stale=savedReviewFreshnessError(this.engine,thread,run,record);
    if(stale) throw new Error(stale);
    return {ids,snapshot};
  }
  continueReview(reference) {
    const target=this.engine.resolve(reference);
    const record=target.run.verifications?.find(item=>item?.id===reference.id);
    const {ids,snapshot}=this.savedReviewTarget(target,record);
    this.engine.retry(ids,{record,snapshot,saved:true});
    return record;
  }
  async reReview(reference) {
    const {thread,run}=this.engine.resolve(reference);
    const {stepId,expectedAttempt,previewKey}=reference;
    this.engine.store.assertProjectAvailable(thread.project);
    const target=reReviewTarget(thread,run),current=target?.preview;
    if(!current || stepId!==current.stepId || expectedAttempt!==current.expectedAttempt || previewKey!==current.previewKey) {
      throw new Error('任务预览已过期，请刷新看板后重试。');
    }
    const roleId=target.step.roleId;
    assertReReviewRole(this.engine.store,thread.project,target.step,roleId);
    if(this.closing || this.engine.closing || this.engine.active.has(run.id) || this.engine.contextJobs.has(thread.id) ||
        this.engine.busyProjects.has(thread.project.toLowerCase()) || this.projectJobs(projectTeamKey(thread.project)).length) {
      throw new Error('原项目或原任务正在执行，请稍后重试。');
    }
    this.engine.setProjectBusy(thread,true);
    const reviewContinuation={stepId,roleId,expectedAttempt,state:'pending'};
    try {
      return await this.begin(thread,run,{kind:'test',scriptId:current.scriptId,reReview:true,reviewContinuation,
        preReview:{writeVersion:reviewWriteVersion(run),lastWriteAt:this.latestWrite(thread)}},undefined,(record,signal)=>{
        if(signal.aborted && record.state==='passed') Object.assign(record,{state:'interrupted',error:'本次验证已停止。'});
        if(record.state==='passed' && (!record.workbenchTest || record.exitCode!==0)) {
          Object.assign(record,{state:'failed',error:'未取得工作台测试进程退出码 0 的回执。'});
        }
        try {
          if(record.state!=='passed') throw new Error(record.error || '本次验证未通过。');
          if(this.closing || this.engine.closing) throw new Error('工作台正在关闭。');
          if(!record.preReview.workspace || this.latestWrite(thread)!==record.preReview.lastWriteAt) {
            throw new Error('无法确认测试前后的项目文件一致，请重新验证。');
          }
          this.engine.retry({threadId:thread.id,runId:run.id,stepId,expectedAttempt},{record,snapshot:previewKey,reReview:true});
        } catch(error) {
          if(reviewContinuation.state==='pending') Object.assign(reviewContinuation,{state:'skipped',error:error.message});
        }
      });
    } finally {
      this.engine.setProjectBusy(thread,false);
      this.engine.pump();
    }
  }
  assertNamedBrowserLink(thread,run,correction=true) {
    if(this.closing || this.engine.closing || !run.namedDraft?.directory || run.namedDraft.state==='adopted' ||
        ['queued','running'].includes(run.state) ||
        correction && (!['draft','ready'].includes(run.namedDraft.state) || run.state==='cancelled') ||
        this.engine.commits.has(run.id) || this.engine.busyProjects.has(thread.project.toLowerCase())) {
      throw new Error('当前具名草稿无法接续浏览器计划。');
    }
    if(this.projectJobs(projectTeamKey(thread.project)).some(job=>job.runId===run.id)) throw new Error('这轮任务正在验证。');
  }
  async runLinkedBrowser(input,{thread,run}) {
    const correction=input.correctBrowserId!==undefined;
    const id=correction?input.correctBrowserId:input.browserRerunId;
    if(input.kind!=='browser' || input.reviewContinuation!==undefined || input.url!==undefined ||
        correction && input.browserRerunId!==undefined || typeof id!=='string' || !id) {
      throw new Error('请选择一条具名草稿的浏览器回执。');
    }
    this.assertNamedBrowserLink(thread,run,correction);
    const source=run.verifications?.find(record=>record?.id===id && record.kind==='browser' && record.namedDraft===run.id &&
      ['passed','failed','interrupted'].includes(record.state) && Number.isFinite(record.finishedAt));
    if(!source) throw new Error('找不到本轮具名草稿的浏览器回执。');
    const page=correction?input.page:source.page;
    if(page!==undefined && typeof page!=='string') throw new Error('请选择草稿内的网页。');
    const steps=checkedBrowserSteps(correction?input.steps:source.steps);
    const draft=await this.engine.proposals.inspectNamed(run.id,thread.project);
    const current=this.engine.resolve(input);
    if(current.thread!==thread || current.run!==run || draft.directory!==run.namedDraft?.directory) {
      throw new Error('具名草稿已发生变化，请刷新验证记录。');
    }
    this.assertNamedBrowserLink(thread,run,correction);
    if(!actionableNamedBrowserReceipts(run,draft.version).includes(source) || correction && source.state==='passed') {
      throw new Error(correction?'只能修正当前草稿版本中该计划最新的失败回执，请刷新验证记录。':
        '只能重跑当前草稿版本中该计划最新的回执，请刷新验证记录。');
    }
    const browserLink={version:draft.version,receipt:correction?{correctsBrowserId:id}:{rerunsBrowserId:id}};
    return this.begin(thread,run,{kind:'browser',page:page?.trim() || '',steps,namedDraft:run.id,browserLink},undefined,record=>{
      if(record.draftVersion) invalidateNamedBrowserReview(run,browserReviewUpdate(record),correction);
    });
  }
  verifyCriteria(input) {
    const {thread,run}=this.engine.resolve(input);
    const item=run.acceptance?.items?.find(entry=>entry.id===input.itemId);
    if(!item || !isChecklist(run.acceptance)) throw new Error('请选择本轮的验收项。');
    const target=verificationTarget(item);
    return this.engine.withCriteriaLock(thread,run,input.expectedCheckAt,async check=>{
      if(check.workspace && check.workspace!==await savedReviewWorkspaceKey(thread.project))
        throw new Error('原项目已变化，请先重新核验清单。');
      if(item.kind==='test') await this.validateRequiredTest(thread.project,item.scriptId,'清单测试');
      return this.runCriteriaCheck(thread,run,target);
    });
  }
  async runCriteriaCheck(thread,run,target) {
    if(target.kind==='test' && target.scriptId===run.requiredTest) target.required=true;
    run.deliveryCheckPending=true;
    try {
      const record=await this.begin(thread,run,target);
      await this.engine.recordDelivery(thread,run);
      return record;
    } finally {
      run.deliveryCheckPending=false;
      this.engine.save(thread);
    }
  }
  run(input) {
    const {thread,run}=this.engine.resolve(input);
    if(run.goal) throw new Error('持续目标只能在其隔离草稿中按原验收要求验证。');
    if(input.correctBrowserId!==undefined || input.browserRerunId!==undefined) return this.runLinkedBrowser(input,{thread,run});
    if(run.namedDraft) {
      if(input.reviewContinuation || !run.namedDraft.directory || ['queued','running'].includes(run.state) ||
          run.namedDraft.state==='adopted' || this.engine.commits.has(run.id)) {
        throw new Error('请在当前步骤结束后验证仍待采纳的具名草稿。');
      }
      if(input.kind==='browser') {
        if(input.url || input.page!==undefined && typeof input.page!=='string') throw new Error('请选择草稿内的网页。');
        return this.begin(thread,run,{kind:'browser',page:input.page?.trim() || '',steps:checkedBrowserSteps(input.steps),namedDraft:run.id},
          undefined,record=>invalidateNamedBrowserReview(run,browserReviewUpdate(record)));
      }
      if(input.kind!=='test' || input.scriptId!==run.namedDraft.scriptId) throw new Error('请选择草稿已绑定的项目测试。');
      return this.begin(thread,run,{kind:'test',scriptId:input.scriptId,namedDraft:run.id});
    }
    const project=projectTeamKey(thread.project);
    if(this.projectJobs(project).some(job=>job.automaticReview)) throw new Error('项目正在自动补测，请稍后验证。');
    if(this.projectJobs(project).some(job=>job.preReview)) throw new Error('项目正在执行审查前测试，请稍后验证。');
    const kind=input.kind;
    let spec;
    if(kind==='browser') spec=checkedBrowser(input);
    else if(kind==='test' && isRequiredTestId(input.scriptId)) spec={scriptId:input.scriptId};
    else throw new Error('请选择项目已有的测试或浏览器操作。');
    const selected=input.reviewContinuation;
    if(selected===undefined && isChecklist(run.acceptance) && run.acceptance.items.some(item=>matches(item,{kind,...spec})) &&
        run.steps.every(step=>step.state==='completed')) {
      return this.engine.withCriteriaLock(thread,run,run.deliveryChecks?.at(-1)?.checkedAt,
        ()=>this.runCriteriaCheck(thread,run,{kind,...spec}));
    }
    if(selected===undefined) return this.begin(thread,run,{kind,...spec});
    const {stepId,expectedAttempt}=selected || {};
    if(typeof stepId!=='string' || !stepId || !Number.isSafeInteger(expectedAttempt) || expectedAttempt<1)
      throw new Error('请选择明确的原审查步骤和尝试次数。');
    const ids={threadId:thread.id,runId:run.id,stepId,expectedAttempt};
    const reviewContinuation={stepId,expectedAttempt,state:'pending'};
    let snapshot,blocked;
    try {snapshot=this.engine.reviewContinuation(ids);}
    catch(error) {blocked=error.message;}
    return this.begin(thread,run,{kind,...spec,reviewContinuation},undefined,(record,signal)=>{
      if(!signal.aborted && (this.closing || this.engine.closing) && record.savedReviewProof) {
        skipReviewOnClose(record,'工作台关闭前未接回原审查。');
        return;
      }
      if(signal.aborted || record.state!=='passed' || blocked) {
        Object.assign(reviewContinuation,{state:'skipped',error:signal.aborted?'本次验证已停止。':
          record.state!=='passed'?'本次验证未通过。':blocked});
        return;
      }
      // Keep the verification receipt even if the original review is no longer eligible.
      try {this.engine.retry(ids,{record,snapshot});}
      catch(error) {Object.assign(reviewContinuation,{state:'skipped',error:error.message});}
    });
  }
  async validateRequiredTest(project,scriptId,label='必跑测试') {
    if(scriptId==null || scriptId==='') return;
    if(!isRequiredTestId(scriptId)) throw new Error('请选择本项目清单中的'+label+'。');
    const {tests}=await this.commands.catalog(project);
    if(!tests.some(item=>item.id===scriptId)) throw new Error('所选'+label+'已不在项目测试清单中。');
  }
  projectJobs(project) {
    return [...this.active.values()].filter(job=>job.project===project);
  }
  runAutomaticReviewTest(thread,run,step,signal) {
    if(signal.aborted || this.closing || step!==automaticReviewStep(run)) return null;
    const inFlight=this.projectJobs(projectTeamKey(thread.project));
    const reviewContinuation={stepId:step.id,expectedAttempt:step.attempt || 1,state:'pending'};
    return this.begin(thread,run,{kind:'test',scriptId:run.autoReviewTest,automaticReview:true,reviewContinuation},signal,(record,effective)=>{
      if(effective.aborted || record.state!=='passed' || record.exitCode!==0) {
        if(effective.aborted && record.state==='passed') {
          Object.assign(record,{state:'interrupted',error:'自动补测已停止。'});
        } else if(record.state==='passed') {
          Object.assign(record,{state:'failed',error:'自动补测未取得退出码 0。'});
        }
        Object.assign(reviewContinuation,{state:'skipped',error:record.error ||
          (effective.aborted?'自动补测已停止。':'自动补测未取得退出码 0。')});
      }
    },inFlight);
  }
  latestWrite(thread) {
    let at=latestProjectWrite(thread);
    for(const other of projectThreads(this.engine.store,thread.project)) {
      if(other!==thread) at=Math.max(at,latestProjectWrite(other));
    }
    return at;
  }
  canReusePreReviewStateNow(thread,run,existing,reviews) {
    if(run.namedDraft || run.parallel || run.proposalId || run.workflow || run.reviewOnly) return false;
    if(!existing || existing.kind!=='test' || !existing.workbenchTest || existing.state!=='passed' ||
        existing.exitCode!==0 || !isRequiredTestId(existing.scriptId) || existing.scriptId!==run.autoReviewTest) return false;
    if(!existing.preReview || existing.preReview.writeVersion!==reviewWriteVersion(run) ||
        existing.preReview.lastWriteAt!==this.latestWrite(thread)) return false;
    if(!Number.isFinite(existing.startedAt) || !Number.isFinite(existing.finishedAt) ||
        existing.finishedAt<existing.startedAt || existing.startedAt<existing.preReview.lastWriteAt) return false;
    const expectedWorkspace=existing.preReview.workspace;
    if(typeof expectedWorkspace!=='string' || !/^[a-f0-9]{64}$/.test(expectedWorkspace)) return false;
    const retried=reviews.filter(step=>isManualReviewRetry(step,existing,run));
    if(!retried.length) return false;
    for(const step of retried) {
      if(!isProjectReviewStep(step) || !Number.isSafeInteger(step.attempt) || step.attempt<2) return false;
      const sw=step.preReviewModelSwitch;
      const ev=step.preReviewEvidenceReuse;
      if(!sw && !ev) return false;
      const currentProfile=requestedProfile(step);
      const prior=step.attemptHistory?.find(item=>item.attempt===step.attempt-1);
      if(!prior || prior.state!=='failed' || prior.preReviewVerificationId!==existing.id) return false;
      const priorProfile=prior.requested || {provider:prior.provider,model:prior.model || '',effort:prior.effort || ''};
      if(ev) {
        if(ev.verificationId!==existing.id || ev.attempt!==step.attempt || ev.fromAttempt!==step.attempt-1) return false;
        if(typeof ev.supplementId!=='string' || !ev.supplementId) return false;
        const hasSupplement=run.supplements?.some(item=>item?.id===ev.supplementId && !item.withdrawnAt &&
          (!item.mode || item.mode==='steps') && typeof item.text==='string' && item.text.trim());
        if(!hasSupplement || prior.verdict!=='unverified') return false;
        if(!sw && !sameProfile(priorProfile,currentProfile)) return false;
      }
      if(sw) {
        if(sw.verificationId!==existing.id || sw.attempt!==step.attempt || sw.fromAttempt!==step.attempt-1) return false;
        if(!sameProfile(sw.to,currentProfile) || sameProfile(sw.from,sw.to)) return false;
        if(!ev && (prior.failure?.kind!=='model' || prior.failure?.sawReplyText ||
            String(prior.output || '').trim() || prior.verdict)) return false;
        if(!sameProfile(priorProfile,sw.from)) return false;
      }
    }
    if(savedReviewFreshnessError(this.engine,thread,run,existing)) return false;
    if(this.projectJobs(projectTeamKey(thread.project)).length) return false;
    return true;
  }
  async canReusePreReviewOnModelSwitch(thread,run,existing,reviews,signal) {
    if(!this.canReusePreReviewStateNow(thread,run,existing,reviews)) return false;
    const expectedWorkspace=existing.preReview.workspace;
    try {
      let command;
      if(typeof this.commands.root==='function' && typeof this.commands.entry==='function') {
        const root=await this.commands.root(thread.project);
        command=(await this.commands.entry(root,existing.scriptId,'tests'))?.command;
      } else if(typeof this.commands.catalog==='function') {
        const {tests}=await this.commands.catalog(thread.project);
        command=tests?.find(item=>item.id===existing.scriptId)?.command;
      }
      if(!command || command!==existing.command) return false;
    } catch {
      return false;
    }
    signal?.throwIfAborted();
    const currentWorkspace=await savedReviewWorkspaceKey(thread.project,signal);
    signal?.throwIfAborted();
    if(!currentWorkspace || currentWorkspace!==expectedWorkspace) return false;
    return this.canReusePreReviewStateNow(thread,run,existing,reviews);
  }
  async runPreReviewTest(thread,run,signal,targets,{reuseOnly=false,force=false}={}) {
    const preReviewReviews=()=>{
      if(Array.isArray(targets) && targets.length) return targets.filter(isProjectReviewStep);
      const queued=run.steps?.filter(step=>isProjectReviewStep(step) && ['queued','running'].includes(step.state));
      return queued?.length?queued:(run.steps?.filter(isProjectReviewStep) || []);
    };
    const lookup=()=>{
      const writeVersion=reviewWriteVersion(run);
      const lastWriteAt=run.namedDraft?Math.max(0,...run.steps.filter(step=>step.access==='write').map(step=>step.finishedAt || 0))
        :this.latestWrite(thread);
      const latest=run.verifications?.findLast(record=>record?.scriptId===run.autoReviewTest &&
        record.preReview?.writeVersion===writeVersion && record.preReview.lastWriteAt===lastWriteAt);
      const existing=latest?.reReview && preReviewReviews().some(step=>step.id!==latest.reviewContinuation?.stepId)
        ?null:latest;
      return {writeVersion,lastWriteAt,existing};
    };
    let {writeVersion,lastWriteAt,existing}=lookup();
    if(force && !reuseOnly && existing?.state!=='running') existing=null;
    const reviews=preReviewReviews();
    const evidenceRetry=!reuseOnly && reviews.find(step=>step.preReviewEvidenceReuse?.attempt===step.attempt &&
      step.preReviewEvidenceReuse?.verificationId);
    if(evidenceRetry) {
      const candidate=run.verifications?.find(record=>record?.id===evidenceRetry.preReviewEvidenceReuse.verificationId);
      if(await this.canReusePreReviewOnModelSwitch(thread,run,candidate,reviews,signal) &&
          run.verifications.includes(candidate) &&
          this.canReusePreReviewStateNow(thread,run,candidate,preReviewReviews())) return candidate;
      ({writeVersion,lastWriteAt}=lookup());
    } else if(existing) {
      const activeJob=this.active.get(existing.id)?.job;
      if(activeJob) return activeJob;
      if(existing.state!=='running') {
        if(reuseOnly || !reviews.some(step=>isManualReviewRetry(step,existing,run))) return existing;
        const candidate=existing;
        const canReuse=await this.canReusePreReviewOnModelSwitch(thread,run,candidate,reviews,signal);
        ({writeVersion,lastWriteAt,existing}=lookup());
        if(existing) {
          const currentJob=this.active.get(existing.id)?.job;
          if(currentJob) return currentJob;
          const currentReviews=preReviewReviews();
          if(existing===candidate && canReuse && this.canReusePreReviewStateNow(thread,run,existing,currentReviews)) return existing;
          if(existing.state!=='running' && !currentReviews.some(step=>isManualReviewRetry(step,existing,run))) return existing;
        }
      }
    }
    if(reuseOnly) return null;
    const inFlight=this.projectJobs(projectTeamKey(thread.project));
    return this.begin(thread,run,{kind:'test',scriptId:run.autoReviewTest,preReview:{writeVersion,lastWriteAt},
      ...(run.namedDraft?{namedDraft:run.id,required:true}:{})},signal,record=>{
      if(record.state==='passed' && (!record.workbenchTest || record.exitCode!==0)) {
        Object.assign(record,{state:'failed',error:'未取得工作台测试进程退出码 0 的回执。'});
        if(!record.workbenchTest) delete record.exitCode;
      }
    },inFlight);
  }
  async runRequired(thread,run,project,signal,{reuseOnly=false}={}) {
    if(!run.requiredTest) return null;
    if(project!==thread.project || run.proposalId || run.parallel || run.namedDraft) throw new Error('必跑测试对应的项目或任务类型无效。');
    const active=[...this.active.values()].find(job=>job.runId===run.id);
    if(active) await awaitExisting(active.job,signal);
    if(signal?.aborted) return null;
    if(run.autoReviewTiming==='before-review' && run.autoReviewTest===run.requiredTest) {
      const existing=run.verifications?.findLast(record=>record?.kind==='test' && record.scriptId===run.requiredTest);
      if(existing?.preReview?.writeVersion===reviewWriteVersion(run) &&
          existing.preReview.lastWriteAt===this.latestWrite(thread) && existing.workbenchTest &&
          existing.state==='passed' && existing.exitCode===0 && existing.startedAt>=existing.preReview.lastWriteAt) {
        existing.required=true;
        return existing;
      }
    }
    if(reuseOnly) return null;
    const recovered=run.verifications?.findLast(record=>record?.kind==='test' && record.scriptId===run.requiredTest);
    if(recovered?.workbenchTest && recovered.state==='passed' && recovered.exitCode===0 &&
        run.steps.some(step=>step.reviewSessionRecovery?.verificationId===recovered.id &&
          step.reviewSessionRecovery.state==='completed') &&
        run.steps.every(step=>step.access!=='write' || step.finishedAt<=recovered.startedAt)) {
      recovered.required=true;
      return recovered;
    }
    if(run.source?.kind==='automation') {
      const existing=run.verifications?.findLast(record=>record?.kind==='test' && record.scriptId===run.requiredTest);
      if(existing?.automaticReview && existing.state==='passed' && existing.exitCode===0 &&
        run.steps.every(step=>step.access!=='write' || step.finishedAt<=existing.startedAt)) {
        existing.required=true;
        return existing;
      }
    }
    return this.begin(thread,run,{kind:'test',scriptId:run.requiredTest,required:true},signal);
  }
  async recheckRequired(reference) {
    const {thread,run}=this.engine.resolve(reference);
    if(run.namedDraft) return this.run({...reference,kind:'test',scriptId:run.requiredTest});
    if(!run.requiredTest || run.proposalId || run.parallel || !run.steps.length || run.steps.some(step=>step.state!=='completed') ||
      ['queued','running'].includes(run.state) || this.engine.active.has(run.id)) throw new Error('请等本轮职位完成后，再复测必跑测试。');
    if(reference.id && !run.verifications?.some(record=>record?.id===reference.id && record.required && record.scriptId===run.requiredTest)) {
      throw new Error('找不到本轮的必跑测试记录。');
    }
    if(this.closing || this.engine.closing || this.engine.busyProjects.has(thread.project.toLowerCase())) throw new Error('项目正在执行，请稍后复测。');
    if(isChecklist(run.acceptance)) return this.engine.withCriteriaLock(thread,run,run.deliveryChecks?.at(-1)?.checkedAt,
      ()=>this.runCriteriaCheck(thread,run,{kind:'test',scriptId:run.requiredTest}));
    this.engine.setProjectBusy(thread,true);
    try {
      const manualRecheck=run.state!=='completed' && run.source?.kind==='automation' &&
        run.steps.some(step=>step.originalReviewContinuation);
      return await this.begin(thread,run,{kind:'test',scriptId:run.requiredTest,required:true,
        ...(manualRecheck && {manualRecheck:true})},undefined,()=>settleRequiredTest(run));
    } finally {
      this.engine.setProjectBusy(thread,false);
      this.engine.pump();
    }
  }
  begin(thread,run,{browserLink,...spec},signal,onComplete,inFlight) {
    if(this.closing) throw new Error('工作台正在关闭。');
    this.engine.store?.assertProjectAvailable?.(thread.project);
    this.engine.assertAutomationEvidence?.(thread,run);
    if(!inFlight && [...this.active.values()].some(job=>job.runId===run.id)) throw new Error('这轮任务正在验证。');
    const record={id:randomUUID(),state:'running',startedAt:Date.now(),...spec};
    const step=!spec.reReview && spec.reviewContinuation && run.steps.find(item=>item.id===spec.reviewContinuation.stepId);
    const binding=spec.kind==='test' && step?.access==='read' && step.verdict==='unverified' &&
      spec.reviewContinuation.expectedAttempt===(step.attempt || 1) && Number.isFinite(step.finishedAt)
      ? {run,step,key:reviewProofKey(thread,run,step,record)}:null;
    if(!run.verifications) run.verifications=[];
    run.verifications.push(record);
    const controller=new AbortController();
    const active={controller,runId:run.id,project:projectTeamKey(thread.project),automaticReview:spec.automaticReview,preReview:spec.preReview};
    this.active.set(record.id,active);
    try {this.engine.save(thread);} catch(error) {
      this.active.delete(record.id);run.verifications.pop();throw error;
    }
    const effective=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
    active.job=this.complete(thread,run,record,effective,onComplete,inFlight,binding,browserLink).finally(()=>this.active.delete(record.id));
    return active.job;
  }
  async complete(thread,run,record,signal,onComplete,inFlight,binding,browserLink) {
    const tracksReviewStages=isReviewCombination(record);
    const preReviewCombination=isPreReviewCombination(record);
    let stoppedBy;
    const noteInterruption=()=>{
      stoppedBy=this.closing || this.engine.closing?'close':'cancelled';
    };
    const checkFiles=binding?.step.role?.provider==='antigravity' &&
      this.engine.store.projectTeam(thread.project)?.antigravityQuotaFallback;
    const checkPreReviewFiles=Boolean(record.preReview && !record.namedDraft && record.kind==='test' && isRequiredTestId(record.scriptId));
    const reviewScope=()=>JSON.stringify([thread.id,thread.project,run.id,record.id,record.kind,record.scriptId,
      record.preReview?.writeVersion,record.preReview?.lastWriteAt,reviewWriteVersion(run)]);
    const initialScope=checkPreReviewFiles?reviewScope():null;
    const criteriaCheck=isChecklist(run.acceptance) && run.acceptance.items.some(item=>matches(item,record));
    let initialBinding;
    const initialTime=record.startedAt;
    let workspaceBefore, namedProtection, testProtection, draftPreview;
    const isLive=()=>!this.closing && !this.engine.closing && !signal.aborted &&
      record.state==='running' && this.active.has(record.id);
    const onLog=(log,position)=>{
      if(!isLive()) return;
      const firstOutput=!record.log;
      record.log=log;
      this.active.get(record.id).logPosition=position;
      // The panel polls the live record. Only the new log entry point needs a workspace notification.
      if(firstOutput && record.preReview) this.engine.onChange?.(thread.id);
    };
    const onReviewStage=tracksReviewStages?(id,event,value,total,breakdown)=>{
      if(!isLive() || run.verifications.at(-1)!==record) return;
      if(event==='start') {
        const startedAt=value ?? Date.now();
        if(startedAt<record.startedAt) return;
        record.reviewStages??={receiptId:record.id,stages:{}};
        if(record.reviewStages.stages[id]) return;
        record.reviewStages.stages[id]={startedAt};
      } else {
        const stage=record.reviewStages?.stages[id];
        if(!stage || stage.finishedAt!=null) return;
        if(event==='end') {
          const finishedAt=value ?? Date.now();
          if(finishedAt<stage.startedAt) return;
          stage.finishedAt=finishedAt;
        } else if(event==='suites' && preReviewCombination && id==='windows-ui' && validSuiteProgress(value,total)) {
          const completed=value;
          const previous=stage.suites;
          if(breakdown!==undefined && !validSuiteBreakdown(completed,breakdown)) return;
          const hadBreakdown=validSuiteBreakdown(previous?.completed,previous);
          if(previous && (total!==previous.total || completed<previous.completed ||
              (completed===previous.completed && (!breakdown || hadBreakdown)) ||
              (hadBreakdown && (!breakdown || breakdown.passed<previous.passed || breakdown.failed<previous.failed)))) return;
          stage.suites={completed,total,...(breakdown?{passed:breakdown.passed,failed:breakdown.failed}:{})};
        } else return;
      }
      // Each accepted update must be durable before its one save notification.
      // Engine and Store fall back to a full save for concurrent or older rounds.
      this.engine.save(thread,{archive:false,checkpoint:run});
    }:undefined;
    if(preReviewCombination) {
      if(signal.aborted) noteInterruption();
      else signal.addEventListener('abort',noteInterruption,{once:true});
    }
    const assertProject=()=>this.engine.assertAutomationEvidence?.(thread,run);
    try {
      if(inFlight?.length) await Promise.all(inFlight.map(job=>awaitExisting(job.job,signal)));
      assertProject();
      if(checkFiles || checkPreReviewFiles || criteriaCheck) workspaceBefore=await savedReviewWorkspaceKey(thread.project,signal);
      if(criteriaCheck) initialBinding=verificationBinding(thread,run,record,workspaceBefore);
      assertProject();
      if(!record.namedDraft || record.kind!=='browser') signal.throwIfAborted();
      let result, verifyTestInputs;
      if(record.namedDraft) {
        const requestedPage=record.page;
        if(record.kind==='browser') {
          draftPreview=new ProjectPreview();
          if(!browserLink) {
            const draft=await this.engine.proposals.inspectNamed(record.namedDraft,thread.project);
            record.draftVersion=draft.version;
            // Keep the intended plan even if preparing or loading the test page fails.
            if(!requestedPage) record.page=(await draftPreview.info(draft.directory)).defaultFile;
          }
          signal.throwIfAborted();
        }
        namedProtection=await this.engine.proposals.holdNamed(record.namedDraft,thread.project,signal);
        const copy=await this.engine.proposals.namedTestCopy(record.namedDraft,thread.project);
        if(browserLink && copy.version!==browserLink.version) {
          throw new Error('草稿版本已变化，未执行原计划。请刷新验证记录。');
        }
        Object.assign(record,{draftVersion:copy.version,testDirectory:copy.cwd,protectedInputs:copy.manifest,
          testVersion:copy.testVersion,testIdentity:copy.testIdentity,...browserLink?.receipt});
        if(draftPreview) record.page=requestedPage || (await draftPreview.info(copy.cwd)).defaultFile;
        this.engine.save(thread);
        testProtection=await copy.hold(signal);
        await copy.verify();
        const effective=AbortSignal.any([signal,namedProtection.signal,testProtection.signal]);
        if(record.kind==='browser') {
          const opened=await draftPreview.open(copy.cwd,record.page);
          Object.assign(record,{page:opened.file,url:opened.url});
          result=await this.browser.run(record,effective);
        } else result=await this.commands.runNamedTest(copy.cwd,record.scriptId,copy.tests,{signal:effective,onLog});
        verifyTestInputs=copy.verify;
      } else result=record.kind==='test'
        ?await this.commands.runTest(thread.project,record.scriptId,{signal,onLog,onReviewStage,assertProject})
        :await this.browser.run(record,signal);
      assertProject();
      const {image,url,stderrExcerpt,timedOut,workbenchTest:_test,savedReviewProof:_proof,reviewContinuation:_continuation,reReview:_reReview,...outcome}=result;
      if(url) record.finalUrl=url;
      if(image?.length) {
        try {
          await fs.mkdir(this.images,{recursive:true});
          await fs.writeFile(path.join(this.images,record.id+'.jpg'),image,{flag:'wx'});
          record.hasImage=true;
          record.imageSHA256=createHash('sha256').update(image).digest('hex');
          await this.pruneImages().catch(()=>{});
        } catch(e) {record.evidenceError='截图未能保存。'+e.message;}
      }
      Object.assign(record,outcome);
      if(preReviewCombination && timedOut===true && record.state==='failed') record.reviewInterruption='timeout';
      if(record.kind==='test' && isTestProcessResult(result)) {
        record.workbenchTest=true;
        if(stderrExcerpt) record.stderrExcerpt=stderrExcerpt;
      }
      namedProtection?.signal.throwIfAborted();
      testProtection?.signal.throwIfAborted();
      await verifyTestInputs?.();
    } catch(e) {Object.assign(record,{state:signal.aborted?'interrupted':'failed',
      error:signal.aborted && record.automaticReview?'自动补测已停止。':
        signal.aborted && record.preReview?'审查前测试已停止。':String(e.message || e).slice(0,1600)});}
    finally {
      if(preReviewCombination) signal.removeEventListener('abort',noteInterruption);
      await Promise.all([draftPreview?.close(),testProtection?.close(),namedProtection?.close()]);
    }
    if(record.state==='interrupted' && stoppedBy==='cancelled') record.reviewInterruption='cancelled';
    if(record.state==='interrupted' && stoppedBy==='close') record.error='工作台关闭，审查前测试已中断。';
    const interruptionReason=reviewInterruptionReason(record);
    if(interruptionReason) record.error=interruptionReason;
    record.finishedAt=record.finishedAt || Date.now();
    const criteriaCurrent=()=>criteriaCheck && initialBinding && !signal.aborted && isChecklist(run.acceptance) &&
      record.startedAt>=initialTime &&
      initialBinding===verificationBinding(thread,run,{...record,startedAt:initialTime},workspaceBefore);
    const passed=()=>!signal.aborted && record.workbenchTest && record.state==='passed' && record.exitCode===0;
    const reviewCurrent=()=>binding && passed() && record.startedAt>=binding.step.finishedAt &&
      record.finishedAt>binding.step.finishedAt && binding.key===reviewProofKey(thread,binding.run,binding.step,record);
    // All three consumers refer to one completed process and one point in
    // time. Re-check each binding after I/O, then attach synchronously.
    const preReviewCurrent=()=>checkPreReviewFiles && passed() && record.preReview && initialScope===reviewScope();
    const bindCriteria=criteriaCurrent(),bindPreReview=preReviewCurrent(),bindReview=reviewCurrent();
    const workspaceAfter=workspaceBefore && (bindCriteria || bindPreReview || bindReview)
      ?await savedReviewWorkspaceKey(thread.project,signal):null;
    if(record.state==='passed') {
      try {assertProject();}
      catch(error) {Object.assign(record,{state:'failed',error:error.message});}
    }
    const workspace=workspaceBefore && workspaceBefore===workspaceAfter?workspaceBefore:null;
    if(bindCriteria && workspace && criteriaCurrent()) {
      record.criteriaBinding=verificationSeal(verificationBinding(thread,run,record,workspaceBefore),record);
    }
    if(bindPreReview && workspace && preReviewCurrent()) {
      record.preReview.workspace=workspace;
      record.preReview.fileScope=savedReviewFileScope;
    }
    if(bindReview) {
      if(reviewCurrent()) {
        record.savedReviewProof={key:passedTestKey(binding.key,record,workspace),
          ...(checkFiles?{fileScope:savedReviewFileScope}:{}),...(workspace?{workspace}:{})};
      }
      // Automatic verification already saves before the engine tries the handoff.
      if(!record.automaticReview) this.engine.save(thread);
    }
    onComplete?.(record,signal);
    this.engine.save(thread);
    return record;
  }
  cancel(reference) {
    const {run}=this.engine.resolve(reference),active=this.active.get(reference.id);
    if(!active || active.runId!==run.id) return false;
    active.controller.abort();
    return true;
  }
  async image(reference) {
    const {run}=this.engine.resolve(reference);
    const item=run.verifications?.find(record=>record && record.id===reference.id && record.hasImage);
    if(!item || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(item.id)) throw new Error('找不到这次验证的截图。');
    const data=await fs.readFile(path.join(this.images,item.id+'.jpg'));
    if(createHash('sha256').update(data).digest('hex')!==item.imageSHA256) throw new Error('保存的截图已发生变化。');
    return 'data:image/jpeg;base64,'+data.toString('base64');
  }
  record(reference) {
    const id=typeof reference?.id==='string'?reference.id.trim():'';
    if(!id || id.startsWith('index:')) throw new Error('找不到这条测试回执。');
    const {run}=this.engine.resolve(reference);
    const item=run.verifications?.find(entry=>entry && entry.id===id);
    if(!item || item.kind!=='test' || item.workbenchTest!==true || item.legacy) {
      throw new Error('找不到这条测试回执。');
    }
    return item;
  }
  async pruneImages(limits) {
    const run=async()=>{
      const maxImages=limits?.maxImages ?? this.maxImages;
      const maxImageBytes=limits?.maxImageBytes ?? this.maxImageBytes;
      let entries;
      try {entries=await fs.readdir(this.images,{withFileTypes:true});}
      catch(error) {if(error?.code==='ENOENT') return {removed:0,kept:0,totalBytes:0}; throw error;}
      const files=[];
      for(const entry of entries) {
        if(!entry.isFile() || !/\.jpg$/i.test(entry.name)) continue;
        const full=path.join(this.images,entry.name);
        try {
          const stat=await fs.stat(full);
          files.push({path:full,mtimeMs:stat.mtimeMs,size:stat.size});
        } catch(error) {if(error?.code!=='ENOENT') throw error;}
      }
      files.sort((a,b)=>b.mtimeMs-a.mtimeMs || b.path.localeCompare(a.path));
      let kept=0,totalBytes=0,removed=0;
      for(const file of files) {
        const keep=(kept===0 && maxImages>0) || (kept<maxImages && totalBytes+file.size<=maxImageBytes);
        if(keep) {kept++;totalBytes+=file.size;}
        else {
          await fs.rm(file.path,{force:true}).catch(()=>{});
          removed++;
        }
      }
      return {removed,kept,totalBytes};
    };
    const task=Promise.resolve(this.pruning).catch(()=>{}).then(run);
    this.pruning=task;
    try {return await task;}
    finally {if(this.pruning===task) this.pruning=null;}
  }
  async deleteImages(ids) {
    if(!Array.isArray(ids) || !ids.length) return 0;
    const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    const targets=[...new Set(ids.filter(id=>typeof id==='string' && uuid.test(id)))];
    await Promise.all(targets.map(id=>fs.rm(path.join(this.images,id+'.jpg'),{force:true}).catch(()=>{})));
    return targets.length;
  }
  async close() {
    this.closing=true;
    const jobs=[...this.active.values()];
    for(const {controller} of jobs) controller.abort();
    this.browser.close();
    await Promise.allSettled([this.commands.close(),...jobs.map(item=>item.job)]);
  }
}

module.exports={ProjectVerification,requiredTestError,settleRequiredTest,resumedReviewVerification,reviewContinuationError,reReviewTarget,assertReReviewRole,automaticReviewStep,skipReviewOnClose,reviewWriteVersion,withWriteVersion,savedReviewFreshnessError,claimedReviewKey};
