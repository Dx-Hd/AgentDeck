'use strict';

const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {checkedBrowser}=require('./local-browser.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {isRequiredTestId,projectTeamKey}=require('./project-team.cjs');
const {isTestProcessResult}=require('./project-commands.cjs');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');

const savedReviewFileScope='Git 项目校验跟踪文件和未忽略的项目文件；非 Git 项目校验目录内的普通文件。'+
  '校验排除 .git 元数据、node_modules、node-compile-cache、Git 忽略的未跟踪文件及项目目录之外的依赖。';

function reviewContinuationError(run,step,expectedAttempt) {
  if(run.parallel || run.proposalId || run.state==='cancelled' || step.kind!=='review' ||
      step.access!=='read' || step.state!=='failed' || step.verdict!=='unverified' ||
      expectedAttempt!==(step.attempt || 1)) return '原审查已不符合继续条件。';
  if(run.steps.some(item=>item!==step && item.kind==='review' && item.state==='running'))
    return '同轮已有其他审查正在执行。';
  if(run.steps.some(item=>item.access==='write' && item.state!=='completed' && item.state!=='skipped'))
    return '同轮还有未完成的写入步骤，请先处理。';
  return '';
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
    if(run.parallel || run.proposalId) continue;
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
  const project=projectTeamKey(thread.project);
  for(const other of engine.store.threads.values()) {
    if(projectTeamKey(other.project)!==project) continue;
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
    ? receipt?'交付验收未通过。'+(receipt.detail || ''):'交付验收仍待核对。'
    : '';
  run.error=deliveryError || requiredTestError(run);
  run.state=run.error?'failed':'completed';
}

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

class ProjectVerification {
  constructor({engine,commands,browser,dataDir}) {
    this.engine=engine;
    this.commands=commands;
    this.browser=browser;
    this.images=path.join(dataDir,'verification-images');
    this.active=new Map();
    this.closing=false;
  }
  recover() {
    for(const thread of this.engine.store.threads.values()) {
      let changed=false;
      for(const run of thread.runs) {
        for(const record of run.verifications || []) {
          if(record?.state==='running') {
            Object.assign(record,{state:'interrupted',finishedAt:Date.now(),error:'上次验证在取得结果前中断。'});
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
    return {project,...available,defaultTest:defaultTest || '',server:project?this.commands.serverState(project):{state:'stopped'},records,reviewReceipts,error};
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
  run(input) {
    const {thread,run}=this.engine.resolve(input);
    const project=projectTeamKey(thread.project);
    if(this.projectJobs(project).some(job=>job.automaticReview)) throw new Error('项目正在自动补测，请稍后验证。');
    if(this.projectJobs(project).some(job=>job.preReview)) throw new Error('项目正在执行审查前测试，请稍后验证。');
    const kind=input.kind;
    let spec;
    if(kind==='browser') spec=checkedBrowser(input);
    else if(kind==='test' && isRequiredTestId(input.scriptId)) spec={scriptId:input.scriptId};
    else throw new Error('请选择项目已有的测试或浏览器操作。');
    const selected=input.reviewContinuation;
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
    const project=projectTeamKey(thread.project);
    let at=latestProjectWrite(thread);
    for(const other of this.engine.store.threads.values()) {
      if(other!==thread && projectTeamKey(other.project)===project) at=Math.max(at,latestProjectWrite(other));
    }
    return at;
  }
  async runPreReviewTest(thread,run,signal,targets,{reuseOnly=false}={}) {
    const writeVersion=reviewWriteVersion(run),lastWriteAt=this.latestWrite(thread);
    const existing=run.verifications?.findLast(record=>record?.scriptId===run.autoReviewTest &&
      record.preReview?.writeVersion===writeVersion && record.preReview.lastWriteAt===lastWriteAt);
    if(existing) {
      const active=this.active.get(existing.id);
      if(existing.state==='running') {
        if(active) return active.job;
      } else {
        const reviews=Array.isArray(targets) && targets.length
          ? targets.filter(isProjectReviewStep)
          : (()=>{
            const queued=run.steps?.filter(step=>isProjectReviewStep(step) && ['queued','running'].includes(step.state));
            return queued?.length?queued:(run.steps?.filter(isProjectReviewStep) || []);
          })();
        if(reuseOnly || !reviews.some(step=>isManualReviewRetry(step,existing,run))) return existing;
      }
    }
    if(reuseOnly) return null;
    const inFlight=this.projectJobs(projectTeamKey(thread.project));
    return this.begin(thread,run,{kind:'test',scriptId:run.autoReviewTest,preReview:{writeVersion,lastWriteAt}},signal,record=>{
      if(record.state==='passed' && (!record.workbenchTest || record.exitCode!==0)) {
        Object.assign(record,{state:'failed',error:'未取得工作台测试进程退出码 0 的回执。'});
        if(!record.workbenchTest) delete record.exitCode;
      }
    },inFlight);
  }
  async runRequired(thread,run,project,signal,{reuseOnly=false}={}) {
    if(!run.requiredTest) return null;
    if(project!==thread.project || run.proposalId || run.parallel) throw new Error('必跑测试对应的项目或任务类型无效。');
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
    if(!run.requiredTest || run.proposalId || run.parallel || !run.steps.length || run.steps.some(step=>step.state!=='completed') ||
      ['queued','running'].includes(run.state) || this.engine.active.has(run.id)) throw new Error('请等本轮职位完成后，再复测必跑测试。');
    if(reference.id && !run.verifications?.some(record=>record?.id===reference.id && record.required && record.scriptId===run.requiredTest)) {
      throw new Error('找不到本轮的必跑测试记录。');
    }
    if(this.closing || this.engine.closing || this.engine.busyProjects.has(thread.project.toLowerCase())) throw new Error('项目正在执行，请稍后复测。');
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
  begin(thread,run,spec,signal,onComplete,inFlight) {
    if(this.closing) throw new Error('工作台正在关闭。');
    if(!inFlight && [...this.active.values()].some(job=>job.runId===run.id)) throw new Error('这轮任务正在验证。');
    const record={id:randomUUID(),state:'running',startedAt:Date.now(),...spec};
    const step=spec.reviewContinuation && run.steps.find(item=>item.id===spec.reviewContinuation.stepId);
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
    active.job=this.complete(thread,record,effective,onComplete,inFlight,binding).finally(()=>this.active.delete(record.id));
    return active.job;
  }
  async complete(thread,record,signal,onComplete,inFlight,binding) {
    const checkFiles=binding?.step.role?.provider==='antigravity' &&
      this.engine.store.projectTeam(thread.project)?.antigravityQuotaFallback;
    let workspaceBefore;
    const onLog=log=>{
      if(this.closing || this.engine.closing || signal.aborted || record.state!=='running' || !this.active.has(record.id)) return;
      const firstOutput=!record.log;
      record.log=log;
      // The panel polls the live record. Only the new log entry point needs a workspace notification.
      if(firstOutput && record.preReview) this.engine.onChange?.(thread.id);
    };
    try {
      if(inFlight?.length) await Promise.all(inFlight.map(job=>awaitExisting(job.job,signal)));
      if(checkFiles) workspaceBefore=await savedReviewWorkspaceKey(thread.project,signal);
      signal.throwIfAborted();
      const result=record.kind==='test'?await this.commands.runTest(thread.project,record.scriptId,{signal,onLog}):await this.browser.run(record,signal);
      const {image,url,workbenchTest:_test,savedReviewProof:_proof,reviewContinuation:_continuation,...outcome}=result;
      if(url) record.finalUrl=url;
      if(image?.length) {
        try {
          await fs.mkdir(this.images,{recursive:true});
          await fs.writeFile(path.join(this.images,record.id+'.jpg'),image,{flag:'wx'});
          record.hasImage=true;
          record.imageSHA256=createHash('sha256').update(image).digest('hex');
        } catch(e) {record.evidenceError='截图未能保存。'+e.message;}
      }
      Object.assign(record,outcome);
      if(record.kind==='test' && isTestProcessResult(result)) record.workbenchTest=true;
    } catch(e) {Object.assign(record,{state:signal.aborted?'interrupted':'failed',
      error:signal.aborted && record.automaticReview?'自动补测已停止。':
        signal.aborted && record.preReview?'审查前测试已停止。':String(e.message || e).slice(0,1600)});}
    record.finishedAt=record.finishedAt || Date.now();
    if(!signal.aborted && binding && record.workbenchTest && record.state==='passed' && record.exitCode===0 &&
        record.startedAt>=binding.step.finishedAt && record.finishedAt>binding.step.finishedAt &&
        binding.key===reviewProofKey(thread,binding.run,binding.step,record)) {
      const workspace=workspaceBefore && workspaceBefore===await savedReviewWorkspaceKey(thread.project,signal)
        ?workspaceBefore:null;
      if(!signal.aborted && binding.key===reviewProofKey(thread,binding.run,binding.step,record)) {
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
  async close() {
    this.closing=true;
    const jobs=[...this.active.values()];
    for(const {controller} of jobs) controller.abort();
    this.browser.close();
    await Promise.allSettled([this.commands.close(),...jobs.map(item=>item.job)]);
  }
}

module.exports={ProjectVerification,requiredTestError,settleRequiredTest,resumedReviewVerification,reviewContinuationError,automaticReviewStep,skipReviewOnClose,reviewWriteVersion,savedReviewFreshnessError,claimedReviewKey};
