'use strict';

const {requestedProfile,sameProfile,retryChoice,requeueStep}=require('./step-retry.cjs');
const {resumedReviewVerification}=require('./project-verification.cjs');

function initialRecovery(source) {
  const limit=source?.recoveryPolicy?.maxRetries;
  return source?.kind==='automation' && Number.isInteger(limit) && limit>=1 && limit<=3?{maxRetries:limit,used:0,events:[]}:null;
}

function recoverableFailure(error,kind) {
  const message=String(error?.message || error || '');
  if(error?.name==='AbortError' || error?.code==='ABORT_ERR' || /(?:\b(?:EACCES|EPERM|ABORT_ERR)\b|cancelled|canceled|已停止|已取消|用户拒绝|审批|沙箱|文件权限|权限不符|未声明的权限|requires? approval|sandbox|read.only|certificate|cert_has_expired|self.signed)/i.test(message)) return '';
  if(kind==='region') return kind; // Some providers report a location restriction as HTTP 403.
  if(/permission.denied|access.denied|not permitted|not authori[sz]ed|权限|\b403\b/i.test(message)) return '';
  if(['network','login','quota','model','verification'].includes(kind)) return kind;
  return /(?:\b(?:408|502|503|504|EPIPE|ENETUNREACH|EHOSTUNREACH)\b|socket hang up|connection reset|服务暂时不可用)/i.test(message)?'network':'';
}

function eventFor(run,step) {
  return run.recovery?.events.findLast(event=>event.stepId===step.id && event.attempt===step.attempt);
}

function note(run,step,reason,detail) {
  run.recovery.lastStop={at:Date.now(),stepId:step?.id || '',reason,detail};
  return false;
}

function paused(engine,run) {
  return run.source?.kind==='automation' && Boolean(engine.isAutomationPaused?.(run.source.id));
}

function rolePermitted(engine,step) {
  const role=engine.store.roles.find(item=>item.id===step.roleId);
  return role && role.enabled!==false && (step.access==='read' || role.access==='write');
}

function toolPermitted(engine,id,access) {
  if(!engine.store.hasProvider(id)) return false;
  const manifest=engine.store.settings.get('cliAdaptersV1')?.find(item=>item.id===id);
  const tool=engine.tools.find(item=>item.id===id);
  if(tool?.available===false || (tool?.access && !tool.access.includes(access)) || (manifest && !manifest.access.includes(access))) return false;
  if(engine.adapters.findBinary && !engine.adapters.findBinary(id,engine.overrides[id])) return false;
  return true;
}

function summaryRecoveryPermitted(engine,run,step) {
  return !paused(engine,run) && rolePermitted(engine,step) &&
    toolPermitted(engine,step.role.provider,step.access);
}

async function availableModel(engine,thread,choice,signal) {
  // A catalogue/adapter handshake does not send a model task or open a login flow.
  const catalog=await engine.adapters.listModels({provider:choice.provider,project:thread.project,overrides:engine.overrides,signal});
  const model=catalog?.models?.find(item=>item.id===(choice.model || catalog.defaultModel));
  return model && (!choice.effort || model.efforts?.includes(choice.effort))?{model,defaultModel:catalog.defaultModel}:null;
}

async function fallbackFor(engine,thread,step,input,signal) {
  if(!input) return null;
  try {
    const choice=retryChoice(step,input,id=>engine.store.hasProvider(id));
    if(!choice || !toolPermitted(engine,choice.provider,step.access)) return null;
    const current=requestedProfile(step);
    if(step.failure?.recoverableKind==='verification' && current.provider===choice.provider) return null;
    if(current.provider===choice.provider && current.model===choice.model) return null;
    const available=await availableModel(engine,thread,choice,signal);
    if(!available) return null;
    const currentModel=step.model || current.model || available.defaultModel;
    if(current.provider===choice.provider && available.model.id===currentModel) return null;
    return choice;
  } catch {return null;}
}

function observedProfile(step) {
  const prior=requestedProfile(step);
  return {provider:step.provider || prior.provider,model:step.model || prior.model,effort:step.effort ?? prior.effort};
}

async function reserveRetry(engine,thread,run,step,signal) {
  const reason=step.failure?.recoverableKind;
  if(signal.aborted || engine.closing || !reason || step.state!=='failed') return false;
  const budget=run.recovery;
  if(!budget) return reserveProjectReview(engine,thread,run,step,reason,signal);
  if(budget.scope==='project-review' || reason==='empty') return false;
  if(paused(engine,run)) return note(run,step,'paused','自动化已暂停或删除，已停止自动重试。');
  if(!rolePermitted(engine,step)) return note(run,step,'permission','原职位已停用、移除或不再具有本步骤的权限。');
  if(Math.max(budget.used,budget.events.length)>=budget.maxRetries) return note(run,step,'budget','本轮自动重试次数已用完。');
  const current=requestedProfile(step);
  const prior=budget.events.findLast(event=>event.stepId===step.id && event.attempt===step.attempt);
  const sameAvailable=toolPermitted(engine,current.provider,step.access);
  let replacement=null;
  if(reason!=='network' || !sameAvailable || prior?.reason==='network') replacement=await fallbackFor(engine,thread,step,run.source.recoveryPolicy.fallback,signal);
  if(signal.aborted || engine.closing) return false;
  if(paused(engine,run)) return note(run,step,'paused','自动化已暂停或删除，已停止自动重试。');
  if(!rolePermitted(engine,step)) return note(run,step,'permission','原职位已停用、移除或不再具有本步骤的权限。');
  if(replacement && !toolPermitted(engine,replacement.provider,step.access)) replacement=null;
  if(!replacement && (reason!=='network' || !toolPermitted(engine,current.provider,step.access))) {
    return note(run,step,'no-fallback','没有已选择且可用的其他工具或模型能以本步骤原权限继续。');
  }
  return reserve(engine,thread,run,step,replacement,reason);
}

function isProjectReviewFailure(reason) {
  return reason==='empty' || reason==='reply-timeout';
}

function isProjectReviewStep(step) {
  return step.access==='read' && (step.kind==='review' || step.roleId==='reviewer');
}

function originalReviewPermitted(engine,thread,run,step,team) {
  return team?.continueOriginalReview===true && team===engine.store.projectTeamSnapshot(thread.project) &&
    team.roleIds.includes(step.roleId) && !paused(engine,run) &&
    rolePermitted(engine,step) && toolPermitted(engine,'antigravity','read');
}

function projectReviewChoice(engine,thread,step) {
  if(!isProjectReviewStep(step)) return null;
  const team=engine.store.projectTeam(thread.project);
  return team?.roleIds.includes(step.roleId) && rolePermitted(engine,step)?team.reviewFallback:null;
}

async function reserveProjectReview(engine,thread,run,step,reason,signal) {
  if(!isProjectReviewFailure(reason) || run.parallel || paused(engine,run)) return false;
  const input=projectReviewChoice(engine,thread,step);
  const replacement=await fallbackFor(engine,thread,step,input,signal);
  if(!replacement || signal.aborted || engine.closing || paused(engine,run) || run.recovery ||
      !projectReviewPermitted(engine,thread,step,replacement)) return false;
  run.recovery={scope:'project-review',maxRetries:1,used:0,events:[]};
  return reserve(engine,thread,run,step,replacement,reason);
}

function projectReviewPermitted(engine,thread,step,choice) {
  const current=projectReviewChoice(engine,thread,step);
  return current && sameProfile(current,choice) && toolPermitted(engine,choice.provider,step.access);
}

function reserve(engine,thread,run,step,replacement,reason) {
  const budget=run.recovery,from=observedProfile(step);
  const trigger=budget.scope==='project-review'?resumedReviewVerification(run,step,step.attempt):null;
  requeueStep(step,replacement);
  if(trigger) step.reviewVerificationId=trigger.record.id;
  const event={at:Date.now(),stepId:step.id,roleName:step.roleName,attempt:step.attempt,from,to:requestedProfile(step),reason,status:'reserved'};
  budget.events.push(event);budget.used=budget.events.length;delete budget.lastStop;
  // The attempt snapshot, its new number and the debit are persisted in one thread row before dispatch.
  engine.save(thread);
  return true;
}

async function recheckReservedModel(engine,thread,run,step,signal) {
  const event=eventFor(run,step);
  if(signal.aborted || engine.closing || paused(engine,run) ||
      !projectReviewPermitted(engine,thread,step,event.to)) return false;
  try {return Boolean(await availableModel(engine,thread,event.to,signal));}
  catch {return false;}
}

function startReserved(engine,thread,run,step,signal,modelAvailable=true) {
  const event=eventFor(run,step);
  if(!event || event.status!=='reserved') return;
  const projectReview=run.recovery.scope==='project-review';
  if(signal.aborted || engine.closing) throw new Error('自动重试已停止。');
  if(paused(engine,run) || !rolePermitted(engine,step) || !toolPermitted(engine,step.provider,step.access) ||
      (projectReview && (!modelAvailable || !projectReviewPermitted(engine,thread,step,event.to)))) {
    const stopped=paused(engine,run);
    const detail=stopped?'自动化已暂停或删除，未发出这次请求。':projectReview?
      '备用审查设置、模型可用性或职位权限已变化，未发出这次请求。':'职位或 CLI 的可用权限已变化，未发出这次请求。';
    note(run,step,stopped?'paused':'permission',detail);
    event.status='cancelled';event.finishedAt=Date.now();
    throw new Error(detail);
  }
  event.status='running';event.startedAt=Date.now();
  // A crash after this write has an unknown provider outcome and must never cause an automatic resend.
  engine.save(thread);
}

function finishEvent(run,step) {
  const event=eventFor(run,step);
  if(!event || !['reserved','running'].includes(event.status)) return;
  event.status=step.state;event.finishedAt=step.finishedAt || Date.now();
  if(event.startedAt) event.effective=observedProfile(step);
  if(step.failure) event.failureKind=step.failure.recoverableKind || step.failure.kind;
}

function recoverReservations(engine) {
  let enqueued=0;
  for(const thread of engine.store.threads.values()) for(const run of thread.runs) {
    const projectReview=run.recovery?.scope==='project-review';
    if(!run.recovery || (!projectReview && run.source?.kind!=='automation') || engine.active.has(run.id) || engine.pending.some(item=>item.run.id===run.id)) continue;
    let changed=false,resume=false;
    for(const event of run.recovery.events) {
      if(!['reserved','running'].includes(event.status)) continue;
      const step=run.steps.find(item=>item.id===event.stepId && item.attempt===event.attempt);
      changed=true;
      if(step && ['completed','failed','cancelled'].includes(step.state)) {finishEvent(run,step);continue;}
      const safe=step && event.status==='reserved' && !event.startedAt && ['queued','interrupted','running'].includes(step.state) &&
        ['queued','interrupted','running'].includes(run.state) && thread.runs.at(-1)===run && !engine.closing && !paused(engine,run) &&
        rolePermitted(engine,step) && toolPermitted(engine,step.provider,step.access) &&
        (!projectReview || (projectReviewPermitted(engine,thread,step,event.to) &&
          step.dependsOn.every(id=>run.steps.some(other=>other.id===id && other.state==='completed'))));
      if(safe) {
        if(projectReview) event.resumedAt=Date.now();
        Object.assign(step,{state:'queued',startedAt:undefined,finishedAt:undefined,error:'',detail:'继续上次已预留的重试'});
        resume=true;continue;
      }
      event.status='interrupted';event.finishedAt=Date.now();
      const detail=event.startedAt?'上次 CLI 已开始执行，尚无可确认的完成回执，请核对已有交付。':'上次预留的重试已停止，当前规则或执行权限已变化。';
      note(run,step,'interrupted',detail);
      if(step && ['queued','running','interrupted'].includes(step.state)) Object.assign(step,{state:'interrupted',error:detail});
      if(['queued','running','interrupted'].includes(run.state)) Object.assign(run,{state:'interrupted',error:detail});
    }
    if(resume) {run.state='queued';run.error='';delete run.finishedAt;}
    if(changed) engine.save(thread);
    if(resume) {engine.enqueue(thread,run);enqueued++;}
  }
  return enqueued;
}

module.exports={initialRecovery,recoverableFailure,isProjectReviewFailure,isProjectReviewStep,originalReviewPermitted,summaryRecoveryPermitted,reserveRetry,recheckReservedModel,startReserved,finishEvent,recoverReservations,eventFor};
