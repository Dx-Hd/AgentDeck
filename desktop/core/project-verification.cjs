'use strict';

const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {checkedBrowser}=require('./local-browser.cjs');
const {acceptanceFor}=require('./delivery-remediation.cjs');
const {isRequiredTestId,projectTeamKey}=require('./project-team.cjs');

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
  if(!isRequiredTestId(run.autoReviewTest) || run.reviewOnly || run.proposalId || run.parallel || run.workflow ||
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

function requiredTestError(run) {
  if(!run.requiredTest) return '';
  const result=run.verifications?.findLast(record=>record?.kind==='test' && record.required && record.scriptId===run.requiredTest);
  if(result?.state==='passed') return '';
  if(!result || result.state==='running') return '项目必跑测试尚待完成。';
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
            Object.assign(record.reviewContinuation,{state:'skipped',error:'工作台关闭前未接回原审查。'});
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
    const records=reference?.runId?this.engine.resolve(reference).run.verifications || []:[];
    let available={tests:[],servers:[]},error='';
    if(project) try {available=await this.commands.catalog(project);} catch(e){error=e.message;}
    const defaultTest=project?this.engine.store.projectTeam?.(project)?.requiredTest:'';
    return {project,...available,defaultTest:defaultTest || '',server:project?this.commands.serverState(project):{state:'stopped'},records,error};
  }
  run(input) {
    const {thread,run}=this.engine.resolve(input);
    const project=projectTeamKey(thread.project);
    if(this.projectJobs(project).some(job=>job.automaticReview)) throw new Error('项目正在自动补测，请稍后验证。');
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
  async runRequired(thread,run,project,signal) {
    if(!run.requiredTest) return null;
    if(project!==thread.project || run.proposalId || run.parallel) throw new Error('必跑测试对应的项目或任务类型无效。');
    const active=[...this.active.values()].find(job=>job.runId===run.id);
    if(active) await awaitExisting(active.job,signal);
    if(signal?.aborted) return null;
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
      return await this.begin(thread,run,{kind:'test',scriptId:run.requiredTest,required:true},undefined,()=>settleRequiredTest(run));
    } finally {
      this.engine.setProjectBusy(thread,false);
      this.engine.pump();
    }
  }
  begin(thread,run,spec,signal,onComplete,inFlight) {
    if(this.closing) throw new Error('工作台正在关闭。');
    if(!inFlight && [...this.active.values()].some(job=>job.runId===run.id)) throw new Error('这轮任务正在验证。');
    const record={id:randomUUID(),state:'running',startedAt:Date.now(),...spec};
    if(!run.verifications) run.verifications=[];
    run.verifications.push(record);
    const controller=new AbortController();
    const active={controller,runId:run.id,project:projectTeamKey(thread.project),automaticReview:spec.automaticReview};
    this.active.set(record.id,active);
    try {this.engine.save(thread);} catch(error) {
      this.active.delete(record.id);run.verifications.pop();throw error;
    }
    const effective=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
    active.job=this.complete(thread,record,effective,onComplete,inFlight).finally(()=>this.active.delete(record.id));
    return active.job;
  }
  async complete(thread,record,signal,onComplete,inFlight) {
    try {
      if(inFlight?.length) await Promise.all(inFlight.map(job=>awaitExisting(job.job,signal)));
      signal.throwIfAborted();
      const result=record.kind==='test'?await this.commands.runTest(thread.project,record.scriptId,{signal}):await this.browser.run(record,signal);
      const {image,url,...outcome}=result;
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
    } catch(e) {Object.assign(record,{state:signal.aborted?'interrupted':'failed',
      error:signal.aborted && record.automaticReview?'自动补测已停止。':String(e.message || e).slice(0,1600)});}
    record.finishedAt=record.finishedAt || Date.now();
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

module.exports={ProjectVerification,requiredTestError,settleRequiredTest,resumedReviewVerification,reviewContinuationError,automaticReviewStep};
