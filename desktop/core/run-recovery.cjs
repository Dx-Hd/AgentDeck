'use strict';

const {requestedProfile,sameProfile,retryChoice,requeueStep}=require('./step-retry.cjs');
const {resumedReviewVerification}=require('./project-verification.cjs');
const {checkCodexQuota}=require('./codex-provider.cjs');
const {within}=require('./workspace.cjs');

const profileOnly=choice=>choice?{provider:choice.provider,model:choice.model || '',effort:choice.effort || ''}:null;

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

function eventScope(run,event) {
  if(event?.kind) return event.kind;
  return run?.recovery?.scope || 'automation';
}

function isProjectScope(scope) {
  return scope==='project-review' || scope==='project-quota';
}

function isReliableAntigravityQuotaFailure(error) {
  if(!error) return false;
  if(error.name==='AbortError' || error.code==='ABORT_ERR' ||
      error.code==='LOCAL_REPLY_TIMEOUT' || error.code==='LOCAL_SESSION_RESUME_TIMEOUT' ||
      error.constructor?.name==='AntigravityEmptyAfterDenial') return false;
  const message=String(error?.message || error || '').trim();
  if(!message) return false;
  if(recoverableFailure(error,'quota')!=='quota') return false;
  if(/Antigravity 要求完成账号验证|Verification Required/i.test(message)) return false;
  if(/user location|detected location|location.{0,60}(?:eligible|supported)|地区(?:不支持|资格)|地域限制/i.test(message)) return false;
  if(/(?:\b401\b|UNAUTHENTICATED|not logged in|login required|authentication required|token.{0,25}(?:expired|invalid)|请先登录|未登录)/i.test(message)) return false;
  if(/(?:model|模型).{0,70}(?:not found|unsupported|unavailable|unknown|不存在|不可用|不支持)|unknown model|invalid model|当前账户没有模型/i.test(message)) return false;
  if(/(?:\b(?:408|500|502|503|504)\b|CONNECTION_CHECK_TIMEOUT|timed?\s*out|timeout|超时|ECONN|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ENETUNREACH|EHOSTUNREACH|fetch failed|socket hang up|connection reset|TLS|certificate|network|网络连接|bad gateway|gateway timeout|service(?: temporarily)? unavailable|endpoint unavailable)/i.test(message)) return false;
  if(/找不到.*CLI|未找到.*CLI|CLI 路径|ENOENT|无法启动 CLI|CLI 的协议连接已关闭|无效的 JSON 协议消息|缺少结果|提前退出/i.test(message)) return false;
  if(/^Antigravity (?:第三方模型额度已达上限|个人额度已达上限)/.test(message)) return true;
  if(/^Antigravity 服务返回 429（/.test(message)) return true;
  if(/\bRESOURCE_EXHAUSTED\b/.test(message)) return true;
  if(/(?:\bHTTP\s*429\b|\bstatus(?:\s*code)?\s*[:=]?\s*429\b|\bcode\s*[:=]?\s*429\b|\b429\s+(?:Too\s+Many\s+Requests|RESOURCE_EXHAUSTED|RATE_LIMIT|quota\s+(?:exceeded|exhausted|reached)|rate[\s-]*limit))/i.test(message)) return true;
  if(/(?:\b(?:individual|third-party)\s+quota\s+reached\b|\bquota\s+(?:exceeded|exhausted|reached|limit\s+(?:exceeded|reached))\b|\bexceeded\s+(?:your\s+)?(?:current\s+)?quota\b|\binsufficient\s+quota\b|\brate[\s-]*limit(?:ed|\s+(?:exceeded|reached))\b|\btoo\s+many\s+requests\b)/i.test(message)) return true;
  return false;
}

function isAntigravityQuotaStep(step) {
  return step?.state==='failed' && step.failure?.recoverableKind==='quota' && requestedProfile(step).provider==='antigravity';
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

async function availableModel(engine,thread,choice,signal,project=thread.project) {
  // A catalogue/adapter handshake does not send a model task or open a login flow.
  const catalog=await engine.adapters.listModels({provider:choice.provider,project,overrides:engine.overrides,signal});
  const model=catalog?.models?.find(item=>item.id===(choice.model || catalog.defaultModel));
  return model && (!choice.effort || model.efforts?.includes(choice.effort))?{model,defaultModel:catalog.defaultModel}:null;
}

async function fallbackFor(engine,thread,step,input,signal,project) {
  if(!input) return null;
  try {
    const choice=retryChoice(step,input,id=>engine.store.hasProvider(id));
    if(!choice || !toolPermitted(engine,choice.provider,step.access)) return null;
    const current=requestedProfile(step);
    if(step.failure?.recoverableKind==='verification' && current.provider===choice.provider) return null;
    if(current.provider===choice.provider && current.model===choice.model) return null;
    const available=await availableModel(engine,thread,choice,signal,project);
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

async function reserveRetry(engine,thread,run,step,signal,project) {
  const reason=step.failure?.recoverableKind;
  if(signal.aborted || engine.closing || !reason || step.state!=='failed') return false;
  const budget=run.recovery;
  if(!budget || isProjectScope(budget.scope)) {
    if(isAntigravityQuotaStep(step)) return reserveAntigravityQuota(engine,thread,run,step,reason,signal,project);
    return reserveProjectReview(engine,thread,run,step,reason,signal);
  }
  if(reason==='empty') return false;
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

function antigravityQuotaChoice(engine,thread,step) {
  const team=engine.store.projectTeam(thread.project);
  if(!team?.antigravityQuotaFallback || !team.roleIds.includes(step.roleId)) return null;
  return team.antigravityQuotaFallback;
}

function antigravityQuotaPermitted(engine,thread,step,choice) {
  const current=profileOnly(antigravityQuotaChoice(engine,thread,step));
  return Boolean(current && sameProfile(current,profileOnly(choice)) && rolePermitted(engine,step) && toolPermitted(engine,choice.provider,step.access));
}

function effectiveCodexReserve(engine,thread,run,step) {
  const projectReserve=antigravityQuotaChoice(engine,thread,step)?.codexReservePercent;
  const automationReserve=run.source?.kind==='automation'?run.source.codexReservePercent:undefined;
  const values=[projectReserve,automationReserve].filter(value=>typeof value==='number' && Number.isFinite(value) && value>=0 && value<=100);
  return values.length?Math.max(...values):run.parallel?0:null;
}

async function checkCodexQuotaForHandoff(engine,thread,signal,reserve,project=thread.project) {
  if(reserve===null) return null;
  const reader=engine.readAutomationQuota
    ?(sig,pct)=>engine.readAutomationQuota(sig,pct)
    :(engine.adapters?.readCodexRateLimits && engine.readAutomationCodexQuota
      ?(sig,pct)=>engine.readAutomationCodexQuota(project,sig,pct)
      :null);
  return checkCodexQuota(reader,signal,reserve);
}

function parallelWorkspaceStop(error) {
  return {ok:false,reason:'parallel-workspace',detail:'无法确认原职位副本可安全接续，未发出 Codex 请求。'+String(error.message || error).slice(0,500)};
}

async function parallelReservedDirectory(engine,thread,run,step,event,verifyFiles) {
  if(!event?.branch?.identity || event.branch.access!==step.access ||
      !sameProfile(event.to,requestedProfile(step))) throw new Error('原职位副本、步骤权限或执行配置缺少可核对的预留记录。');
  const {cwd}=await engine.parallel.continuationDirectory(thread,run,step,event.branch.identity,verifyFiles);
  if(within(thread.project,cwd) || within(cwd,thread.project)) throw new Error('原职位副本与项目路径重叠。');
  return cwd;
}

function recordProjectStop(engine,thread,run,step,reason,detail) {
  if(!run.recovery) run.recovery={scope:'project-quota',used:0,events:[]};
  note(run,step,reason,detail);
  if(run.parallel) {
    step.detail=detail;
    step.recoveryStop={reason,detail};
  }
  engine.save(thread);
  return false;
}

async function reserveAntigravityQuota(engine,thread,run,step,reason,signal,project) {
  if(reason!=='quota' || requestedProfile(step).provider!=='antigravity' || paused(engine,run)) return false;
  const input=antigravityQuotaChoice(engine,thread,step);
  if(!input) return false;
  if(run.recovery?.events.some(event=>event.stepId===step.id && eventScope(run,event)==='project-quota')) return false;
  if(!rolePermitted(engine,step)) {
    return recordProjectStop(engine,thread,run,step,'permission','原职位已停用、移除或不再具有本步骤的权限，未自动切换 Codex。');
  }
  if(step.handoffUnsafe) {
    return recordProjectStop(engine,thread,run,step,'unsafe-handoff','写入步骤在额度受限前存在未完整采集的文件改动，无法确认安全交接，已保守停止。请核对项目改动后再手动继续。');
  }
  if(!toolPermitted(engine,input.provider,step.access)) {
    return recordProjectStop(engine,thread,run,step,'no-fallback','Codex CLI 当前不可用或不支持本步骤的文件权限，未自动切换。');
  }
  let branch;
  if(run.parallel) {
    try {
      const copy=await engine.parallel.continuationDirectory(thread,run,step);
      if(!project || !within(project,copy.cwd) || !within(copy.cwd,project)) throw new Error('执行目录与原职位副本不一致。');
      branch={identity:copy.identity,access:step.access};
    } catch(error) {
      if(signal.aborted || engine.closing) return false;
      return recordProjectStop(engine,thread,run,step,'parallel-workspace',parallelWorkspaceStop(error).detail);
    }
    if(signal.aborted || engine.closing) return false;
  }
  const replacement=await fallbackFor(engine,thread,step,profileOnly(input),signal,run.parallel?project:undefined);
  if(signal.aborted || engine.closing) return false;
  if(paused(engine,run)) return recordProjectStop(engine,thread,run,step,'paused','自动化已暂停或删除，已停止自动切换。');
  if(!replacement) {
    return recordProjectStop(engine,thread,run,step,'no-fallback','所选 Codex 接续模型当前不可用或思考强度不受支持，未自动切换。');
  }
  // Parallel positions get their own quota read immediately before dispatch,
  // so an earlier continuation cannot authorize a later one.
  const quotaBlock=branch?null:await checkCodexQuotaForHandoff(engine,thread,signal,effectiveCodexReserve(engine,thread,run,step));
  if(signal.aborted || engine.closing) return false;
  if(paused(engine,run)) return recordProjectStop(engine,thread,run,step,'paused','自动化已暂停或删除，已停止自动切换。');
  if(quotaBlock) {
    return recordProjectStop(engine,thread,run,step,'codex-quota',quotaBlock.error);
  }
  if(!antigravityQuotaPermitted(engine,thread,step,replacement)) {
    return recordProjectStop(engine,thread,run,step,'permission','项目 Codex 接续设置、职位权限或 CLI 可用性已变化，未自动切换。');
  }
  if(!run.recovery) run.recovery={scope:'project-quota',used:0,events:[]};
  return reserve(engine,thread,run,step,replacement,reason,'project-quota',branch);
}

function projectReviewUsed(run) {
  return Boolean(run.recovery?.events.some(event=>eventScope(run,event)==='project-review'));
}

async function reserveProjectReview(engine,thread,run,step,reason,signal) {
  if(!isProjectReviewFailure(reason) || run.parallel || paused(engine,run)) return false;
  if(run.recovery && (!isProjectScope(run.recovery.scope) || projectReviewUsed(run))) return false;
  const input=projectReviewChoice(engine,thread,step);
  const replacement=await fallbackFor(engine,thread,step,input,signal);
  if(!replacement || signal.aborted || engine.closing || paused(engine,run) ||
      (run.recovery && (!isProjectScope(run.recovery.scope) || projectReviewUsed(run))) ||
      !projectReviewPermitted(engine,thread,step,replacement)) return false;
  if(!run.recovery) run.recovery={scope:'project-review',maxRetries:1,used:0,events:[]};
  return reserve(engine,thread,run,step,replacement,reason,'project-review');
}

function projectReviewPermitted(engine,thread,step,choice) {
  const current=projectReviewChoice(engine,thread,step);
  return current && sameProfile(current,choice) && toolPermitted(engine,choice.provider,step.access);
}

function reserve(engine,thread,run,step,replacement,reason,kind,branch) {
  const budget=run.recovery,from=observedProfile(step);
  const scope=kind || budget.scope || 'automation';
  const trigger=scope==='project-review' || scope==='project-quota'?resumedReviewVerification(run,step,step.attempt):null;
  requeueStep(step,replacement);
  if(trigger) step.reviewVerificationId=trigger.record.id;
  const event={at:Date.now(),stepId:step.id,roleName:step.roleName,attempt:step.attempt,from,to:requestedProfile(step),reason,status:'reserved',
    ...(branch?{branch}:{}),
    ...(kind && (kind==='project-quota' || budget.scope!==kind)?{kind}:{})};
  budget.events.push(event);budget.used=budget.events.length;delete budget.lastStop;
  // The attempt snapshot, its new number and the debit are persisted in one thread row before dispatch.
  engine.save(thread);
  return true;
}

async function recheckReservedModel(engine,thread,run,step,signal,project) {
  const event=eventFor(run,step);
  const scope=eventScope(run,event);
  if(signal.aborted || engine.closing || paused(engine,run)) return false;
  if(scope==='project-review' && !projectReviewPermitted(engine,thread,step,event.to)) return false;
  if(scope==='project-quota' && !antigravityQuotaPermitted(engine,thread,step,event.to)) return false;
  try {return Boolean(await availableModel(engine,thread,event.to,signal,project));}
  catch {return false;}
}

async function recheckReserved(engine,thread,run,step,signal,project) {
  const event=eventFor(run,step);
  if(!event || event.status!=='reserved') return {ok:true};
  const scope=eventScope(run,event);
  if(event.resumedAt) {
    const modelAvailable=await recheckReservedModel(engine,thread,run,step,signal,project);
    if(!modelAvailable) return {ok:false};
  }
  if(scope==='project-quota' && (event.resumedAt || run.parallel)) {
    const reserve=effectiveCodexReserve(engine,thread,run,step);
    const quotaBlock=await checkCodexQuotaForHandoff(engine,thread,signal,reserve,project);
    if(quotaBlock) return {ok:false,reason:'codex-quota',detail:quotaBlock.error};
    if(run.parallel && !signal.aborted && !engine.closing) {
      try {
        const cwd=await parallelReservedDirectory(engine,thread,run,step,event,true);
        if(cwd!==project) throw new Error('原职位副本路径已变化。');
      } catch(error) {return parallelWorkspaceStop(error);}
    }
    return {ok:true,reserve};
  }
  return {ok:true};
}

function startReserved(engine,thread,run,step,signal,check=true) {
  const event=eventFor(run,step);
  if(!event || event.status!=='reserved') return;
  const scope=eventScope(run,event);
  const projectReview=scope==='project-review';
  const projectQuota=scope==='project-quota';
  if(signal.aborted || engine.closing) throw new Error('自动重试已停止。');
  const result=typeof check==='object' && check!==null?check:{ok:Boolean(check)};
  if(result.ok===false && result.reason) {
    const detail=result.detail || '未达到 Codex 最低剩余额度保留要求，未发出这次请求。';
    note(run,step,result.reason,detail);
    if(run.parallel) {event.detail=detail;event.stopReason=result.reason;}
    event.status='cancelled';event.finishedAt=Date.now();
    throw new Error(detail);
  }
  const modelAvailable=result.ok!==false;
  if(paused(engine,run) || !rolePermitted(engine,step) || !toolPermitted(engine,step.provider,step.access) ||
      (projectReview && (!modelAvailable || !projectReviewPermitted(engine,thread,step,event.to))) ||
      (projectQuota && (!modelAvailable || !antigravityQuotaPermitted(engine,thread,step,event.to) ||
        (run.parallel && result.reserve!==effectiveCodexReserve(engine,thread,run,step))))) {
    const stopped=paused(engine,run);
    const detail=stopped?'自动化已暂停或删除，未发出这次请求。'
      :projectReview?'备用审查设置、模型可用性或职位权限已变化，未发出这次请求。'
      :projectQuota?'项目 Codex 接续设置、模型可用性或职位权限已变化，未发出这次请求。'
      :'职位或 CLI 的可用权限已变化，未发出这次请求。';
    note(run,step,stopped?'paused':'permission',detail);
    if(run.parallel) event.detail=detail;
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
    const projectScoped=isProjectScope(run.recovery?.scope);
    if(!run.recovery || (!projectScoped && run.source?.kind!=='automation') || engine.active.has(run.id) || engine.pending.some(item=>item.run.id===run.id)) continue;
    let changed=false,resume=false;
    for(const event of run.recovery.events) {
      if(!['reserved','running'].includes(event.status)) continue;
      const scope=eventScope(run,event);
      const projectReview=scope==='project-review',projectQuota=scope==='project-quota';
      const step=run.steps.find(item=>item.id===event.stepId && item.attempt===event.attempt);
      changed=true;
      if(step && ['completed','failed','cancelled'].includes(step.state)) {finishEvent(run,step);continue;}
      const depsDone=step && step.dependsOn.every(id=>run.steps.some(other=>other.id===id && other.state==='completed'));
      const parallelSafe=!run.parallel || (projectQuota && event.branch?.identity && event.branch.access===step?.access &&
        ['running','interrupted'].includes(run.parallel.state) && run.parallel.prepared && !run.parallel.applied &&
        !run.parallel.pendingManual && !run.steps.some(item=>item.state==='cancelled'));
      const safe=step && parallelSafe && event.status==='reserved' && !event.startedAt && ['queued','interrupted','running'].includes(step.state) &&
        ['queued','interrupted','running'].includes(run.state) && thread.runs.at(-1)===run && !engine.closing && !paused(engine,run) &&
        rolePermitted(engine,step) && toolPermitted(engine,step.provider,step.access) &&
        (!projectReview || (projectReviewPermitted(engine,thread,step,event.to) && depsDone)) &&
        (!projectQuota || (antigravityQuotaPermitted(engine,thread,step,event.to) && depsDone));
      if(safe) {
        if(projectReview || projectQuota) event.resumedAt=Date.now();
        Object.assign(step,{state:'queued',startedAt:undefined,finishedAt:undefined,error:'',detail:'继续上次已预留的重试'});
        resume=true;continue;
      }
      const detail=event.startedAt || (run.parallel && event.status==='running')?'上次 CLI 已开始执行，尚无可确认的完成回执，请核对已有交付。'
        :run.parallel?'上次预留的接续已停止，无法确认原职位副本、运行状态或执行权限。'
        :'上次预留的重试已停止，当前规则或执行权限已变化。';
      event.status='interrupted';event.finishedAt=Date.now();
      if(run.parallel) event.detail=detail;
      note(run,step,'interrupted',detail);
      if(step && ['queued','running','interrupted'].includes(step.state)) Object.assign(step,{state:'interrupted',error:detail});
      if(['queued','running','interrupted'].includes(run.state)) Object.assign(run,{state:'interrupted',error:detail});
    }
    if(resume) {
      if(run.parallel) for(const step of run.steps) {
        if(step.state==='queued' && eventFor(run,step)?.status!=='reserved') {
          Object.assign(step,{state:'interrupted',error:'上次运行缺少已预留的接续，未重新派发该职位。'});
        }
      }
      run.state='queued';run.error='';delete run.finishedAt;
    } else if(changed && run.parallel && run.state==='interrupted' && ['running','interrupted'].includes(run.parallel.state)) {
      Object.assign(run.parallel,{state:'interrupted',error:run.error});
    }
    if(changed) engine.save(thread);
    if(resume) {engine.enqueue(thread,run);enqueued++;}
  }
  return enqueued;
}

module.exports={initialRecovery,recoverableFailure,isReliableAntigravityQuotaFailure,isProjectReviewFailure,isProjectReviewStep,isAntigravityQuotaStep,originalReviewPermitted,summaryRecoveryPermitted,reserveRetry,recheckReserved,recheckReservedModel,startReserved,finishEvent,recoverReservations,eventFor,eventScope,parallelReservedDirectory,parallelWorkspaceStop};
