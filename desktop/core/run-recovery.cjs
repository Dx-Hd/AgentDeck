'use strict';

const {requestedProfile,sameProfile,retryChoice,requeueStep}=require('./step-retry.cjs');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const path=require('node:path');
const {projectTeamKey}=require('./project-team.cjs');
const {directoryId}=require('./relay-lock.cjs');
const {resumedReviewVerification,savedReviewFreshnessError,claimedReviewKey}=require('./project-verification.cjs');
const {antigravityQuotaFailure}=require('./antigravity-provider.cjs');
const {checkCodexQuota}=require('./codex-provider.cjs');
const {within}=require('./workspace.cjs');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');
const routing=require('./model-routing.cjs');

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
  return scope==='project-review' || scope==='project-quota' || scope==='model-group';
}

function isReliableAntigravityQuotaFailure(error) {
  if(!error || error.observedPermissionDenial || recoverableFailure(error,'quota')!=='quota' ||
      error.code==='LOCAL_REPLY_TIMEOUT' || error.code==='LOCAL_SESSION_RESUME_TIMEOUT') return false;
  const warning=antigravityQuotaFailure(error.providerOutput);
  return Boolean(warning && warning===error.message);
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

async function availableModel(engine,thread,choice,signal,project=thread.project,overrides=engine.overrides) {
  // A catalogue/adapter handshake does not send a model task or open a login flow.
  const catalog=await engine.adapters.listModels({provider:choice.provider,project,overrides,signal});
  const model=catalog?.models?.find(item=>item.id===(choice.model || catalog.defaultModel));
  return model && (!choice.effort || model.efforts?.includes(choice.effort))?{model,defaultModel:catalog.defaultModel}:null;
}

async function fallbackFor(engine,thread,step,input,signal,project,overrides) {
  if(!input) return null;
  try {
    const choice=retryChoice(step,input,id=>engine.store.hasProvider(id));
    if(!choice || !toolPermitted(engine,choice.provider,step.access)) return null;
    const current=requestedProfile(step);
    if(step.failure?.recoverableKind==='verification' && current.provider===choice.provider) return null;
    if(current.provider===choice.provider && current.model===choice.model) return null;
    const available=await availableModel(engine,thread,choice,signal,project,overrides);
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

function automationPermission(engine,thread,run,step) {
  const {source,recovery}=run,policy=source?.recoveryPolicy;
  if(source?.kind!=='automation' || !source.id || !source.occurrence || paused(engine,run) ||
      !policy || ![1,2,3].includes(policy.maxRetries) || !recovery || recovery.scope ||
      recovery.maxRetries!==policy.maxRetries || !Array.isArray(recovery.events) ||
      recovery.used!==recovery.events.length || recovery.used>policy.maxRetries ||
      run.relayPause || engine.closing || engine.stopped) return false;
  const {store}=engine;
  const rules=store.settings.get('automations.v1');
  if(rules!==undefined) {
    const live=Array.isArray(rules) && rules.find(rule=>rule.id===source.id);
    if(!live?.enabled || projectTeamKey(live.project)!==projectTeamKey(thread.project) ||
        !isDeepStrictEqual(live.recoveryPolicy,policy)) return false;
  }
  try {
    store.assertProjectAvailable(thread.project);
    const current=store.projectRoles(thread.project).find(role=>role.id===step.roleId);
    if(!current || current.enabled===false || step.role?.id!==step.roleId ||
       !['read','write'].includes(step.access) || step.access==='write' &&
       (current.access!=='write' || step.role.access!=='write' || run.reviewOnly || run.restrictedRoleIds?.includes(step.roleId)) ||
       !routing.planFor(run,step) && store.projectTeam(thread.project)?.modelGroups?.[step.roleId]?.enabled) return false;
    return true;
  } catch {return false;}
}

function automationBinding(engine,thread,run,step) {
  const {provider}=step;
  const identity=engine.adapters.cliIdentity?.(provider,engine.overrides[provider]);
  const rule=engine.store.settings.get('automations.v1')?.find(row=>row.id===run.source.id);
  const role=engine.store.projectRoles(thread.project).find(item=>item.id===step.roleId);
  return createHash('sha256').update(JSON.stringify([
    directoryId(thread.project),run.source.id,run.source.occurrence,run.source.recoveryPolicy,step.access,
    rule?.roleId,rule?.workflow,role,requestedProfile(step),engine.dispatchProfile?.(provider),identity,
  ])).digest('hex');
}

function automationFailure(step,reason) {
  if(!['network','quota','model','region','login','verification'].includes(reason) ||
      step?.state!=='failed' || step.failure?.recoverableKind!==reason || step.failure.observedPermissionDenial ||
      step.failure.unverifiedTurn || step.verdict || step.unverifiedFileChanges?.length || step.handoffUnsafe ||
      /tests? failed|测试失败|验证失败|exit code [1-9]/i.test(step.error || '') ||
      recoverableFailure(step.error,step.failure.kind)!==reason) return false;
  if(step.access==='read' && (step.files?.length || step.diff)) return false;
  const warning=reason==='quota' && step.provider==='antigravity' &&
    (!step.output || step.output===step.rawOutput) &&
    isReliableAntigravityQuotaFailure({message:step.error,providerOutput:step.rawOutput});
  // A quota diagnostic may include raw CLI metadata and a captured file
  // excerpt. A partial answer or uncertain write still needs manual review.
  return warning || !step.failure.sawReplyText && !step.output && (!step.rawOutput || reason==='quota');
}

function automationReserve(engine,run,step) {
  if(step.provider!=='codex') return null;
  const floors=[run.source.codexReservePercent,engine.automationCodexReserve?.(run.source.id),
    engine.store.settings.get('automations.v1')?.find(item=>item.id===run.source.id)?.codexReservePercent]
    .filter(value=>value!=null);
  if(floors.some(value=>!Number.isFinite(value) || value<0 || value>100)) throw new Error('自动化额度配置无效。');
  return floors.length?Math.max(...floors):null;
}

function validAutomation(engine,thread,run,step,event,restart=false) {
  if(!automationPermission(engine,thread,run,step) || eventScope(run,event)!=='automation' ||
      step.modelDecision || routing.planFor(run,step) || event.codexHandoff || event.savedReview || event.branch ||
      !event.to || !event.from || !Number.isSafeInteger(event.attempt) || event.attempt<2 ||
      !sameProfile(event.to,requestedProfile(step)) || event.to.provider!==step.provider ||
      run.recovery.events.at(-1)!==event || run.recovery.events.some(item=>item!==event &&
        (['reserved','running'].includes(item.status) || item.stepId===step.id && item.attempt===event.attempt))) return false;
  const history=step.attemptHistory,prior=history?.at(-1);
  if(!prior?.requested || prior.attempt!==event.attempt-1 || prior.access!==step.access ||
      history.filter(item=>item.attempt===prior.attempt).length!==1 || !sameProfile(event.from,observedProfile(prior)) ||
      prior.requested.provider!==prior.provider || !automationFailure(prior,event.reason) ||
      restart && (step.access!=='read' || !sameProfile(step,event.to) || step.output || step.rawOutput ||
        step.diff || step.files?.length || step.unverifiedFileChanges?.length || step.verdict)) return false;
  const same=sameProfile(prior.requested,event.to);
  const choice=run.source.recoveryPolicy.fallback;
  if(same?event.reason!=='network':!choice || !sameProfile(profileOnly(choice),event.to)) return false;
  try {
    if(event.automationBinding && event.automationBinding!==automationBinding(engine,thread,run,step)) return false;
    if(!event.automationBinding && (!same || step.access!=='read')) return false;
    return toolPermitted(engine,step.provider,step.access) &&
      (event.reservePercent ?? null)===automationReserve(engine,run,step);
  } catch {return false;}
}

function assertAutomationReservation(engine,thread,run,step) {
  if(run.source?.kind!=='automation' || !run.recovery) return;
  const event=eventFor(run,step);
  if(event?.status==='running' && eventScope(run,event)==='automation' && !validAutomation(engine,thread,run,step,event))
    throw new Error('自动化接续的权限、工具或授权规则已变化，未派发。');
}

async function reserveGroup(engine,thread,run,step,signal,reason) {
  const plan=routing.planFor(run,step);
  const notice=isAntigravityQuotaStep(step) && (!step.output || step.output===step.rawOutput) &&
    isReliableAntigravityQuotaFailure({message:step.error,providerOutput:step.rawOutput,
      observedPermissionDenial:step.failure?.observedPermissionDenial});
  if(!plan || plan.autoFailover===false || !step.modelDecision?.selected || routing.rejectRecovery(step,reason,notice)) return false;
  if(paused(engine,run) || run.source?.kind==='automation' && !run.recovery) return false;
  if(!run.recovery) run.recovery={scope:'model-group',maxRetries:plan.maxRetries,used:0,events:[]};
  if(!routing.remaining(run,plan)) return note(run,step,'budget','本轮自动重试次数已用完。');
  const directory=run.goal?.directory || thread.project;
  const next=await routing.choose(engine,thread,run,step,directory,signal,{retry:reason});
  if(signal.aborted || engine.closing || paused(engine,run)) return false;
  if(!next.selected) {
    step.modelDecision.skipped.push(...next.skipped);
    return note(run,step,'no-fallback','没有其他符合授权且可用的候选模型。');
  }
  if(!routing.remaining(run,plan) || !routing.currentPlan(engine,thread,run,step,directory)) return false;
  next.remaining--;
  return reserve(engine,thread,run,step,routing.profile(next.selected),reason,'model-group',null,null,null,next);
}

async function reserveRetry(engine,thread,run,step,signal,project) {
  const reason=step.failure?.recoverableKind;
  // A cross-device confirmation names the receiver's exact local role. A
  // project fallback cannot replace it or consume a synthetic second try.
  if(run.source?.kind==='relay' || run.source?.kind==='device') return false;
  if(signal.aborted || engine.closing || !reason || step.state!=='failed') return false;
  if(routing.planFor(run,step)) return reserveGroup(engine,thread,run,step,signal,reason);
  const budget=run.recovery;
  if(!budget || isProjectScope(budget.scope)) {
    if(isAntigravityQuotaStep(step)) return reserveAntigravityQuota(engine,thread,run,step,reason,signal,project);
    return reserveProjectReview(engine,thread,run,step,reason,signal,project);
  }
  if(!automationFailure(step,reason)) return false;
  if(paused(engine,run)) return note(run,step,'paused','自动化已暂停或删除，已停止自动重试。');
  if(!automationPermission(engine,thread,run,step)) return note(run,step,'permission','自动化授权、项目或原职位的权限已经变化。');
  if(Math.max(budget.used,budget.events.length)>=budget.maxRetries) return note(run,step,'budget','本轮自动重试次数已用完。');
  const current=requestedProfile(step);
  const prior=budget.events.findLast(event=>event.stepId===step.id && event.attempt===step.attempt);
  const sameAvailable=toolPermitted(engine,current.provider,step.access);
  let replacement=null;
  if(reason!=='network' || !sameAvailable || prior?.reason==='network') replacement=await fallbackFor(engine,thread,step,run.source.recoveryPolicy.fallback,signal);
  if(signal.aborted || engine.closing) return false;
  if(paused(engine,run)) return note(run,step,'paused','自动化已暂停或删除，已停止自动重试。');
  if(!automationPermission(engine,thread,run,step) || !automationFailure(step,reason))
    return note(run,step,'permission','自动化授权、项目或原职位的权限已经变化。');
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

function savedReviewConfig(engine,thread,step) {
  const team=engine.store.projectTeamSnapshot(thread.project);
  const role=engine.store.roles.find(item=>item.id===step.roleId);
  const adapters=engine.store.settings.get('cliAdaptersV1')?.filter(item=>['antigravity','codex'].includes(item.id));
  const {antigravity,codex}=engine.overrides;
  const originalBinary=engine.adapters.findBinary?.('antigravity',antigravity);
  return createHash('sha256').update(JSON.stringify([team,role,adapters,antigravity,codex,originalBinary])).digest('hex');
}

function savedReviewQuotaClaim(engine,thread,run,step,record) {
  if(!antigravityQuotaChoice(engine,thread,step) || requestedProfile(step).provider!=='antigravity') return null;
  const key=claimedReviewKey(thread,run,step,record);
  const codexBinary=engine.adapters.findBinary?.('codex',engine.overrides.codex);
  return key?{key,config:savedReviewConfig(engine,thread,step),codexBinary}:null;
}

function savedReviewQuotaBlock(engine,thread,run,step,claim,attempt) {
  const block=(reason,detail)=>({ok:false,reason,detail});
  if(run.parallel || run.proposalId || run.workflow || run.state!=='running' || thread.runs.at(-1)!==run ||
      !engine.active.has(run.id) || !engine.busyProjects.has(thread.project.toLowerCase()) ||
      engine.hasActiveProjectVerification?.(thread.project) ||
      run.steps.some(item=>item.access==='write' && !['completed','skipped'].includes(item.state)))
    return block('saved-review','无法确认当前项目可安全接续已保存的审查，未发出 Codex 请求。');
  const record=resumedReviewVerification(run,step,attempt)?.record;
  if(!claim || claimedReviewKey(thread,run,step,record)!==claim.key)
    return block('saved-review','原工作台测试回执已失效，未发出 Codex 请求。');
  if(!/^[a-f0-9]{64}$/.test(record.savedReviewProof.workspace || ''))
    return block('saved-review-files','缺少可核对的补测文件指纹，未发出 Codex 请求。');
  const stale=savedReviewFreshnessError(engine,thread,run,record);
  if(stale) return block('saved-review',stale+'未发出 Codex 请求。');
  if(!claim.codexBinary || claim.codexBinary!==engine.adapters.findBinary?.('codex',engine.overrides.codex) ||
      claim.config!==savedReviewConfig(engine,thread,step) || !toolPermitted(engine,'antigravity','read'))
    return block('permission','原审查的项目配置或权限已变化，未发出 Codex 请求。');
  return null;
}

async function checkSavedReviewFiles(project,record,signal) {
  const expected=record?.savedReviewProof?.workspace;
  if(expected && await savedReviewWorkspaceKey(project,signal)===expected) return null;
  return {ok:false,reason:'saved-review-files',detail:'补测关联的项目文件已变化或无法核对。'};
}

async function reserveSavedReviewQuota(engine,thread,run,step,signal) {
  if(signal.aborted || engine.closing || routing.planFor(run,step) || !step.savedReviewQuota || !isAntigravityQuotaStep(step) ||
      !step.failure.confirmedSavedReviewQuota || (run.recovery && !isProjectScope(run.recovery.scope))) return false;
  return reserveAntigravityQuota(engine,thread,run,step,'quota',signal,undefined,step.savedReviewQuota);
}

function effectiveCodexReserve(engine,thread,run,step) {
  const projectReserve=antigravityQuotaChoice(engine,thread,step)?.codexReservePercent;
  const automationReserve=run.source?.kind==='automation'?run.source.codexReservePercent:undefined;
  const currentAutomationReserve=run.source?.kind==='automation'?engine.automationCodexReserve?.(run.source.id):undefined;
  const values=[projectReserve,automationReserve,currentAutomationReserve].filter(value=>typeof value==='number' && Number.isFinite(value) && value>=0 && value<=100);
  return values.length?Math.max(...values):run.parallel?0:null;
}

function handoffReserve(engine,thread,run,step,savedReview) {
  return effectiveCodexReserve(engine,thread,run,step) ?? (savedReview?0:null);
}

async function checkCodexQuotaForHandoff(engine,thread,signal,reserve,project=thread.project,expectedBinary) {
  if(reserve===null) return null;
  const reader=engine.readAutomationQuota
    ?(sig,pct)=>engine.readAutomationQuota(sig,pct,expectedBinary,project)
    :(engine.adapters?.readCodexRateLimits && engine.readAutomationCodexQuota
      ?(sig,pct)=>engine.readAutomationCodexQuota(project,sig,pct,expectedBinary)
      :null);
  return checkCodexQuota(reader,signal,reserve);
}

function hasHandoffSnapshot(event,step) {
  const snapshot=event.codexHandoff;
  return Boolean(snapshot && typeof snapshot.binary==='string' && path.isAbsolute(snapshot.binary) &&
    typeof snapshot.override==='string' && snapshot.access===step.access &&
    typeof snapshot.model==='string' && snapshot.model && typeof snapshot.effort==='string' && snapshot.effort &&
    (snapshot.reserve===null || (Number.isFinite(snapshot.reserve) && snapshot.reserve>=0 && snapshot.reserve<=100)) &&
    event.to?.provider==='codex' && (!event.savedReview || event.savedReview.codexBinary===snapshot.binary) &&
    (!event.to.model || event.to.model===snapshot.model) && (!event.to.effort || event.to.effort===snapshot.effort) &&
    sameProfile(event.to,requestedProfile(step)));
}

async function resolveCodexHandoff(engine,choice,project,binary,signal) {
  try {
    const catalog=await engine.adapters.listModels({provider:'codex',project,overrides:{codex:binary},profile:choice,signal});
    const model=choice.model || catalog.defaultModel;
    const {model:resolvedModel,effort}=catalog.resolvedProfile || {};
    const available=catalog.models?.find(item=>item.id===model);
    if(model && resolvedModel===model && typeof effort==='string' && effort &&
        (!choice.effort || choice.effort===effort) && available?.efforts?.includes(effort)) return {model,effort};
  } catch { /* Unconfirmed defaults or catalogue availability cannot authorize dispatch. */ }
  return null;
}

function handoffPermissionBlock() {
  return {ok:false,reason:'permission',detail:'项目 Codex 接续设置、模型可用性或职位权限已变化，未发出这次请求。'};
}

function handoffCurrentBlock(engine,thread,run,step,event) {
  if(!hasHandoffSnapshot(event,step)) return handoffPermissionBlock();
  if(event.savedReview) {
    const block=savedReviewQuotaBlock(engine,thread,run,step,event.savedReview,event.attempt-1);
    if(block) return block;
  }
  const {binary,override,reserve}=event.codexHandoff;
  if(!antigravityQuotaPermitted(engine,thread,step,event.to) || (engine.overrides.codex || '')!==override ||
      engine.adapters.findBinary?.('codex',override)!==binary) return handoffPermissionBlock();
  const currentReserve=handoffReserve(engine,thread,run,step,event.savedReview);
  if(currentReserve!==reserve) {
    const detail=currentReserve!==null && (reserve===null || currentReserve>reserve)
      ?`Codex 最低剩余额度保留线已上调至 ${currentReserve}%，未发出这次请求。`
      :'Codex 最低剩余额度保留设置已变化，未发出这次请求。';
    return {ok:false,reason:'codex-quota',detail};
  }
  return null;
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

async function reserveAntigravityQuota(engine,thread,run,step,reason,signal,project,savedReview) {
  if(reason!=='quota' || requestedProfile(step).provider!=='antigravity' || paused(engine,run)) return false;
  if(run.recovery?.events.some(event=>event.stepId===step.id && eventScope(run,event)==='project-quota')) return false;
  if(savedReview) {
    const block=savedReviewQuotaBlock(engine,thread,run,step,savedReview,step.attempt);
    if(block) return recordProjectStop(engine,thread,run,step,block.reason,block.detail);
  }
  const input=antigravityQuotaChoice(engine,thread,step);
  if(!input) return false;
  if(!rolePermitted(engine,step)) {
    return recordProjectStop(engine,thread,run,step,'permission','原职位已停用、移除或不再具有本步骤的权限，未自动切换 Codex。');
  }
  if(step.handoffUnsafe) {
    return recordProjectStop(engine,thread,run,step,'unsafe-handoff','写入步骤在额度受限前存在未完整采集的文件改动，无法确认安全交接，已保守停止。请核对项目改动后再手动继续。');
  }
  if(!toolPermitted(engine,input.provider,step.access)) {
    return recordProjectStop(engine,thread,run,step,'no-fallback','Codex CLI 当前不可用或不支持本步骤的文件权限，未自动切换。');
  }
  const override=engine.overrides.codex || '';
  const binary=engine.adapters.findBinary?.('codex',override);
  if(typeof binary!=='string' || !path.isAbsolute(binary) || (savedReview && binary!==savedReview.codexBinary)) {
    return recordProjectStop(engine,thread,run,step,'no-fallback','无法确认 Codex CLI 的实际路径，未自动切换。');
  }
  const access=step.access,reservePercent=handoffReserve(engine,thread,run,step,savedReview);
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
  const replacement=profileOnly(input);
  const resolved=await resolveCodexHandoff(engine,replacement,project || thread.project,binary,signal);
  if(signal.aborted || engine.closing) return false;
  if(paused(engine,run)) return recordProjectStop(engine,thread,run,step,'paused','自动化已暂停或删除，已停止自动切换。');
  if(!resolved) {
    return recordProjectStop(engine,thread,run,step,'no-fallback','所选 Codex 接续模型当前不可用或思考强度不受支持，未自动切换。');
  }
  if(!antigravityQuotaPermitted(engine,thread,step,replacement) || step.access!==access ||
      (engine.overrides.codex || '')!==override || engine.adapters.findBinary?.('codex',override)!==binary) {
    return recordProjectStop(engine,thread,run,step,'permission','项目 Codex 接续设置、职位权限或 CLI 可用性已变化，未自动切换。');
  }
  if(savedReview) {
    const block=savedReviewQuotaBlock(engine,thread,run,step,savedReview,step.attempt);
    if(block) return recordProjectStop(engine,thread,run,step,block.reason,block.detail);
  }
  if(!run.recovery) run.recovery={scope:'project-quota',used:0,events:[]};
  return reserve(engine,thread,run,step,replacement,reason,'project-quota',branch,savedReview,
    {binary,override,access,reserve:reservePercent,...resolved});
}

function projectReviewUsed(run) {
  return Boolean(run.recovery?.events.some(event=>eventScope(run,event)==='project-review'));
}

async function reserveProjectReview(engine,thread,run,step,reason,signal,project) {
  if(!isProjectReviewFailure(reason) || run.parallel || paused(engine,run)) return false;
  if(run.recovery && (!isProjectScope(run.recovery.scope) || projectReviewUsed(run))) return false;
  const input=projectReviewChoice(engine,thread,step);
  if(run.namedDraft && (input?.provider!=='codex' || !project || project!==run.namedDraft.directory)) return false;
  const replacement=await fallbackFor(engine,thread,step,input,signal,project);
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

function reserve(engine,thread,run,step,replacement,reason,kind,branch,savedReview,codexHandoff,modelDecision) {
  const budget=run.recovery,from=observedProfile(step);
  const scope=kind || budget.scope || 'automation';
  const trigger=scope==='project-review' || scope==='project-quota'?resumedReviewVerification(run,step,step.attempt):null;
  let authorization;
  if(scope==='automation') {
    const next=replacement?{...step,...replacement,role:{...step.role,...replacement}}:step;
    try {
      const reservePercent=automationReserve(engine,run,next);
      authorization={automationBinding:automationBinding(engine,thread,run,next),...(reservePercent!=null?{reservePercent}:{})};
    } catch {return note(run,step,'permission','无法确认接续的原项目和提供方。');}
  }
  requeueStep(step,replacement);
  if(modelDecision) step.modelDecision=modelDecision;
  if(trigger) step.reviewVerificationId=trigger.record.id;
  const event={at:Date.now(),stepId:step.id,roleName:step.roleName,attempt:step.attempt,from,to:requestedProfile(step),reason,status:'reserved',
    ...authorization,
    ...(branch?{branch}:{}),
    ...(savedReview?{savedReview}:{}),
    ...(codexHandoff?{codexHandoff}:{}),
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
  try {return Boolean(await availableModel(engine,thread,event.to,signal,project));}
  catch {return false;}
}

async function recheckReserved(engine,thread,run,step,signal,project) {
  const event=eventFor(run,step);
  if(!event || event.status!=='reserved') return {ok:true};
  const scope=eventScope(run,event);
  if(scope==='model-group') return {ok:Boolean(step.modelDecision?.selected && routing.currentPlan(engine,thread,run,step,project))};
  if(scope==='automation') {
    if(paused(engine,run)) return {ok:false,reason:'paused',detail:'自动化已暂停或删除，未发出这次请求。'};
    if(!validAutomation(engine,thread,run,step,event)) return {ok:false};
    if(event.resumedAt && !await recheckReservedModel(engine,thread,run,step,signal,project)) return {ok:false};
    const quota=await checkCodexQuotaForHandoff(engine,thread,signal,event.reservePercent ?? null,project,
      event.reservePercent!=null?engine.adapters.findBinary?.('codex',engine.overrides.codex):undefined);
    if(quota) return {ok:false,reason:'codex-quota',detail:quota.error};
    return {ok:!signal.aborted && validAutomation(engine,thread,run,step,event)};
  }
  if(scope!=='project-quota') {
    return {ok:!event.resumedAt || await recheckReservedModel(engine,thread,run,step,signal,project)};
  }
  const current=()=>handoffCurrentBlock(engine,thread,run,step,event);
  const block=current();
  if(block) return block;
  if(signal.aborted || engine.closing || paused(engine,run)) return {ok:false};
  const {binary,reserve,model,effort}=event.codexHandoff;
  const quotaBlock=await checkCodexQuotaForHandoff(engine,thread,signal,reserve,project,binary);
  if(quotaBlock) return {ok:false,reason:'codex-quota',detail:quotaBlock.error};
  const quotaConfigBlock=current();
  if(quotaConfigBlock) return quotaConfigBlock;
  if(signal.aborted || engine.closing || paused(engine,run)) return {ok:false};
  const filesBlock=await handoffFilesBlock(engine,thread,run,step,event,signal,project);
  if(filesBlock) return filesBlock;
  const fileConfigBlock=current();
  if(fileConfigBlock) return fileConfigBlock;
  if(signal.aborted || engine.closing || paused(engine,run)) return {ok:false};
  const resolved=await resolveCodexHandoff(engine,event.to,project || thread.project,binary,signal);
  return current() || (resolved?.model===model && resolved.effort===effort?{ok:true}:handoffPermissionBlock());
}

async function handoffFilesBlock(engine,thread,run,step,event,signal,project) {
  if(event.savedReview) {
    const record=resumedReviewVerification(run,step,event.attempt-1)?.record;
    const block=await checkSavedReviewFiles(thread.project,record,signal);
    if(block) return {...block,detail:block.detail+'未发出 Codex 请求。'};
  }
  if(run.parallel) {
    try {
      const cwd=await parallelReservedDirectory(engine,thread,run,step,event,true);
      if(cwd!==project) throw new Error('原职位副本路径已变化。');
    } catch(error) {return parallelWorkspaceStop(error);}
  }
  return null;
}

function stopReserved(engine,thread,run,step,event,result) {
  note(run,step,result.reason,result.detail);
  if(run.parallel || event.savedReview) {event.detail=result.detail;event.stopReason=result.reason;}
  event.status='cancelled';event.finishedAt=Date.now();
  engine.save(thread);
  throw new Error(result.detail);
}

function quotaHandoffOptions(engine,thread,run,step,event,signal,project) {
  const {binary,model,effort}=event.codexHandoff;
  const assertCurrent=()=>{
    signal.throwIfAborted();
    if(engine.closing) throw new Error('工作台正在关闭，未发出 Codex 请求。');
    if(paused(engine,run)) stopReserved(engine,thread,run,step,event,{reason:'paused',detail:'自动化已暂停或删除，未发出这次请求。'});
    const block=handoffCurrentBlock(engine,thread,run,step,event);
    if(block) stopReserved(engine,thread,run,step,event,block);
  };
  return {
    role:{...step.role,access:step.access,model,effort},overrides:{codex:binary},sessionId:undefined,
    quotaHandoff:{
      selection:event.to,assertCurrent,
      profileChanged:()=>stopReserved(engine,thread,run,step,event,handoffPermissionBlock()),
      async verifyFiles() {
        assertCurrent();
        const block=await handoffFilesBlock(engine,thread,run,step,event,signal,project);
        if(block) stopReserved(engine,thread,run,step,event,block);
      },
    },
  };
}

function startReserved(engine,thread,run,step,signal,check=true) {
  const event=eventFor(run,step);
  if(!event || event.status!=='reserved') return;
  const scope=eventScope(run,event);
  const projectReview=scope==='project-review';
  const projectQuota=scope==='project-quota';
  if(signal.aborted || engine.closing) throw new Error('自动重试已停止。');
  const result=(typeof check==='object' && check!==null?check:{ok:Boolean(check)});
  if(result.ok===false && result.reason) {
    stopReserved(engine,thread,run,step,event,result);
  }
  const block=projectQuota && handoffCurrentBlock(engine,thread,run,step,event);
  if(block) stopReserved(engine,thread,run,step,event,block);
  const modelAvailable=result.ok!==false;
  if(paused(engine,run) || !rolePermitted(engine,step) || !toolPermitted(engine,step.provider,step.access) ||
      (scope==='automation' && (!modelAvailable || !validAutomation(engine,thread,run,step,event))) ||
      (projectReview && (!modelAvailable || !projectReviewPermitted(engine,thread,step,event.to))) ||
      ((projectQuota || scope==='model-group') && !modelAvailable)) {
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
  for(const thread of engine.store.threads.loaded?.() || engine.store.threads.values()) for(const run of thread.runs) {
    if(run.goal) continue;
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
      const prior=step?.attemptHistory?.find(item=>item.attempt===event.attempt-1);
      const quotaConfirmed=prior?.state==='failed' && prior.requested?.provider==='antigravity' &&
        isReliableAntigravityQuotaFailure({message:prior.error,providerOutput:prior.rawOutput,
          observedPermissionDenial:prior.failure?.observedPermissionDenial});
      const parallelSafe=!run.parallel || (projectQuota && event.branch?.identity && event.branch.access===step?.access &&
        ['running','interrupted'].includes(run.parallel.state) && run.parallel.prepared && !run.parallel.applied &&
        !run.parallel.pendingManual && !run.steps.some(item=>item.state==='cancelled'));
      // Older versions could save a fallback before the device guard had
      // a chance to reject it. Never revive that pending request on reopen.
      let writable=!run.relayPause && run.source?.kind!=='relay' && run.source?.kind!=='device';
      try {engine.store.relayLock?.assert(thread.project);} catch {writable=false;}
      const safe=writable && step && parallelSafe && event.status==='reserved' && !event.startedAt && ['queued','interrupted','running'].includes(step.state) &&
        ['queued','interrupted','running'].includes(run.state) && thread.runs.at(-1)===run && !engine.closing && !paused(engine,run) &&
        rolePermitted(engine,step) && toolPermitted(engine,step.provider,step.access) &&
        (scope==='automation'?depsDone && validAutomation(engine,thread,run,step,event,true):
          scope==='model-group'?depsDone && routing.validReservation(engine,thread,run,step,event,prior,
          quotaConfirmed && (!prior.output || prior.output===prior.rawOutput)):
          (projectReview || projectQuota) && !routing.planFor(run,step) && !step.modelDecision) &&
        (!projectReview || (projectReviewPermitted(engine,thread,step,event.to) && depsDone)) &&
        (!projectQuota || (quotaConfirmed && hasHandoffSnapshot(event,step) && antigravityQuotaPermitted(engine,thread,step,event.to) && depsDone));
      if(safe) {
        if(projectReview || projectQuota || scope==='automation') event.resumedAt=Date.now();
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

module.exports={initialRecovery,recoverableFailure,isReliableAntigravityQuotaFailure,isProjectReviewFailure,isProjectReviewStep,isAntigravityQuotaStep,originalReviewPermitted,summaryRecoveryPermitted,reserveRetry,reserveSavedReviewQuota,savedReviewQuotaClaim,checkSavedReviewFiles,recheckReserved,startReserved,quotaHandoffOptions,finishEvent,recoverReservations,eventFor,eventScope,parallelReservedDirectory,parallelWorkspaceStop,assertAutomationReservation};
