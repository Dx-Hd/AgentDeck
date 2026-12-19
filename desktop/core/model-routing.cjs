'use strict';

const {directoryIdentity}=require('./project-directory.cjs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {modelGroupPlan,projectTeamKey}=require('./project-team.cjs');
const {requestedProfile,sameProfile}=require('./step-retry.cjs');
const {isReviewRole}=require('./permission-policy.cjs');
const {taskType}=require('./efficiency.cjs');
const {recommend,projectThreads}=require('./model-strategy-history.cjs');
const {reviewBlock,evidenceRefs,evidencePrompt}=require('./model-strategy-evidence.cjs');
const {previewTypes}=require('./model-strategy.cjs');
const {mergeModelLimits,effortLimits,modelExclusionKey}=require('./model-limits.cjs');

const profile=choice=>({provider:choice.provider,model:choice.model || '',effort:choice.effort || ''});
const sameModel=(left,right)=>left.provider===right.provider && left.model===right.model;
function remaining(run,plan) {
  if(plan.autoFailover===false || run.source?.kind==='automation' && !run.source.recoveryPolicy?.maxRetries) return 0;
  const limit=Math.min(plan.maxRetries,run.recovery?.maxRetries ?? plan.maxRetries);
  return Math.max(0,limit-Math.max(run.recovery?.used || 0,run.recovery?.events.length || 0));
}

function providerBinding(engine,id) {
  const override=engine.overrides[id];
  const adapter=engine.store.settings.get('cliAdaptersV1')?.find(item=>item.id===id);
  const identity=engine.adapters.cliIdentity?.(id,override);
  const binary=identity?.binary ?? engine.adapters.findBinary?.(id,override);
  // A provider ID can survive replacement of an interpreter script or
  // adapter registration. Never put its path or arguments in the decision.
  return createHash('sha256').update(JSON.stringify([id,override,binary,identity?.identity,
    engine.adapters.providerRevision?.(id),adapter])).digest('hex');
}

function captureGroups(store,team,run,overrides,engine,project) {
  if(!team?.modelGroups || run.namedDraft || run.parallel || run.proposalId ||
      (run.source && !['automation','followup','workflow'].includes(run.source.kind))) return;
  const groups=[],bindings=new Map();
  let directory;
  for(const role of run.roles) {
    const global=store.roles.find(item=>item.id===role.id);
    if(!global) continue;
    const explicit=Object.hasOwn(overrides || {},role.id);
    const plan=modelGroupPlan(global,team,role,explicit);
    if(!plan) continue;
    const ids=new Set(plan.candidates.map(candidate=>candidate.provider));
    const identity=[];
    if(engine) for(const id of ids) {
      if(id!==role.provider && !plan.allowCrossProvider || !plan.allowPaid && !['codex','antigravity'].includes(id)) continue;
      if(!bindings.has(id)) bindings.set(id,providerBinding(engine,id));
      identity.push([id,bindings.get(id)]);
    }
    if(project) directory ??=directoryIdentity(project);
    const heldReserve=engine && project?reserveOf(engine,{project},run,plan):null;
    groups.push([role.id,{...plan,explicit,primary:profile(role),...(directory?{directory}:{}),
      ...(heldReserve!=null?{heldReserve}:{}),...(identity.length?{bindings:Object.fromEntries(identity)}:{})}]);
  }
  if(groups.length) run.modelPlans=Object.fromEntries(groups);
}

function planFor(run,step) {
  return Object.hasOwn(run.modelPlans || {},step.roleId)?run.modelPlans[step.roleId]:null;
}

function requiresIndependentReview(run,step) {
  return planFor(run,step)?.independentReview===true && step.access==='read' &&
    (step.kind==='review' || isReviewRole(step.role));
}

function identityConflict(step,selected) {
  return step.provider!==selected.provider ||
    step.confirmedModel && step.confirmedModel!==selected.model ||
    step.confirmedEffort && selected.effort && step.confirmedEffort!==selected.effort;
}

function verifySelection(run,step) {
  const selected=step.modelDecision?.selected;
  if(!selected) return;
  const conflict=identityConflict(step,selected);
  if(conflict || requiresIndependentReview(run,step) && (!step.confirmedModel || reviewBlock(run,step,selected))) {
    const reason=conflict?'工具实际回报与模型组选择不符。':'无法确认使用了独立审查模型。';
    step.modelDecision.blocked=reason;
    throw new Error(reason+'已停止，需人工核对。');
  }
}

function currentPlan(engine,thread,run,step,project,automaticRetry=false) {
  const plan=planFor(run,step);
  const role=engine.store.roles.find(item=>item.id===step.roleId);
  const team=engine.store.projectTeam(thread.project);
  // Pausing a schedule still permits the user's explicit Run now or Resume.
  // Neither gesture grants a later automatic retry while the rule is paused.
  const explicit=run.source?.trigger==='manual' || run.goal?.resumedByUserAt;
  if(!plan || !role || role.enabled===false || !team?.roleIds.includes(role.id) ||
      ((step.access==='write' || step.goalWriter) && role.access!=='write') || projectTeamKey(project)!==projectTeamKey(run.goal?.directory || thread.project) ||
      engine.store.isProjectRemoved(thread.project) || engine.closing ||
      run.source?.kind==='automation' && (automaticRetry || !explicit) && engine.isAutomationPaused?.(run.source.id)) return false;
  try {
    engine.store.assertProjectAvailable?.(thread.project);
    engine.store.assertProjectModelScope?.(thread.project);
    if(plan.directory && directoryIdentity(thread.project)!==plan.directory) return false;
    if(!plan.directory || run.goal?.directory) directoryIdentity(project);
  } catch {return false;}
  const current=modelGroupPlan(role,team,plan.primary,plan.explicit);
  const {bindings,directory,heldReserve,...saved}=plan;
  return current && isDeepStrictEqual(saved,{...current,explicit:plan.explicit,primary:plan.primary});
}

const reasons={
  access:'不支持本步原有权限',workspace:'当前工作区不可用',connection:'未连接或模型目录不可用',
  provider:'未授权跨执行工具',paid:'未授权付费或费用不明的工具',quota:'额度耗尽或未达到保留要求',
  model:'模型或思考强度不可用',tried:'本步已尝试该模型',changed:'项目、职位、授权或模型组已变化',
  duplicate:'与前面的实际模型相同',blocked:'连接或账号权限被拒绝',
  'same-author':'上游交付使用了同一模型，不能独立审查',
  'unknown-author':'上游没有确认实际模型，无法核对独立性',
  metered:'计费适配器需要本次目标明确授权的费用硬上限',
  budget:'无法确认本次费用在目标预算内',identity:'工具程序、适配器或配置已经变化',
};
const skip=(choice,reason)=>({...choice,reason,detail:reasons[reason]});

function capability(source,project,access,allowPaid) {
  if(!source) return '';
  const limits=mergeModelLimits(source);
  if(limits.access && !limits.access.includes(access)) return 'access';
  if(limits.workspaceAvailable===false || limits.workspace && projectTeamKey(limits.workspace)!==projectTeamKey(project) ||
     limits.workspaces && !limits.workspaces.some(root=>projectTeamKey(root)===projectTeamKey(project))) return 'workspace';
  if(limits.available===false || limits.connected===false) return 'connection';
  if(limits.quotaExhausted) return 'quota';
  if(!allowPaid && limits.paid) return 'paid';
  return '';
}

function limitsFor(engine,catalog,choice,actual) {
  const id=choice.model || catalog?.defaultModel;
  if(typeof id!=='string' || !id.trim() || !Array.isArray(catalog?.models)) return null;
  const key=modelExclusionKey(id);
  const matches=catalog.models.filter(entry=>typeof entry?.id==='string' &&
    modelExclusionKey(entry.id)===key);
  const model=matches[0];
  if(matches.length!==1 || model.id!==id || model.hidden || choice.effort &&
      (!Array.isArray(model.efforts) || !model.efforts.includes(choice.effort))) return null;
  const level=actual?actual.effort || choice.effort || '':
    choice.effort || (catalog.defaultModel===id && catalog.defaultEffort) || model.defaultEffort || '';
  if(typeof level!=='string' || actual?.effort && Array.isArray(model.efforts) && model.efforts.length &&
      !model.efforts.includes(actual.effort)) return null;
  // A role reports one effective access string. A provider limits object
  // carries an allowlist. Keep the two meanings separate.
  const reported=typeof actual?.access==='string'?{...actual,access:[actual.access]}:actual;
  const tool=engine.tools.find(item=>item.id===choice.provider);
  const adapter=engine.store.settings.get('cliAdaptersV1')?.find(item=>item.id===choice.provider);
  const limits=mergeModelLimits(tool,adapter,catalog,model,effortLimits(model,level),reported);
  return {id,limits};
}

// A project may allow paid tools, but only an approved goal can issue a
// per-request limit. Check both the registration and the live catalogue.
function meteredGoal(run) {
  const config=run.goal?.config;
  return config?.version===2 && config.allowMetered===true && !!config.billing &&
    Number.isFinite(config.maxCost) && config.maxCost>0;
}

const limitBlock=(source,metered)=>!metered && source?.costControl!=null?'metered':'';

function basicCheck(engine,choice,plan,project,step,primary,metered=false) {
  const id=choice.provider;
  if(id!==primary.provider && !plan.allowCrossProvider) return 'provider';
  if(!engine.store.hasProvider(id)) return 'connection';
  const manifest=engine.store.settings.get('cliAdaptersV1')?.find(item=>item.id===id);
  const tool=engine.tools.find(item=>item.id===id);
  if(!plan.allowPaid && !['codex','antigravity'].includes(id)) return 'paid';
  if(engine.adapters.findBinary && !engine.adapters.findBinary(id,engine.overrides[id])) return 'connection';
  if(plan.bindings?.[id] && plan.bindings[id]!==providerBinding(engine,id)) return 'identity';
  return capability(manifest,project,step.access,plan.allowPaid) || capability(tool,project,step.access,plan.allowPaid) ||
    limitBlock(manifest,metered) || limitBlock(tool,metered);
}

function attemptedModels(step) {
  return [...(step.attemptHistory || []),step].flatMap(attempt=>
    attempt.state==='failed' && attempt.modelDecision?.selected?[attempt.modelDecision.selected]:[]);
}

const matchesReservation=(option,selected)=>option.origin===selected.origin && option.provider===selected.provider &&
  option.effort===selected.effort && (option.model==='' || option.model===selected.model);

function rejectRecovery(step,reason,quotaNotice=false) {
  if(step.explicitRetryModel && reason!=='network') return true;
  if(!['network','model','quota','cli'].includes(reason) || step.failure?.observedPermissionDenial ||
      step.verdict || step.unverifiedFileChanges?.length || step.modelDecision?.blocked ||
      step.modelDecision?.selected && identityConflict(step,step.modelDecision.selected) ||
      step.files?.length || step.diff || step.handoffUnsafe) return true;
  if(!quotaNotice && (step.failure?.sawReplyText || step.output || step.rawOutput)) return true;
  return step.access==='write' && (step.modelDecision?.dispatchedAt || step.modelDecision?.submittedAt ||
    !step.changeEvidence?.captureComplete);
}

// A reserved dispatch is already debited. Restoring it is not a new request to
// choose a replacement. Missing legacy identities require explicit continuation.
function validReservation(engine,thread,run,step,event,prior,notice) {
  const plan=planFor(run,step),budget=run.recovery,decision=step.modelDecision;
  const selected=decision?.selected;
  const automated=run.source?.kind==='automation';
  if(!plan?.directory || plan.autoFailover===false || !selected || !decision.providerIdentity ||
      decision.submittedAt || decision.dispatchedAt || decision.blocked || !event.from || !event.to ||
      prior?.state!=='failed' || prior.access!=='read' || step.access!=='read' ||
      prior.failure?.recoverableKind!==event.reason || rejectRecovery(prior,event.reason,notice) ||
      !prior.modelDecision?.selected || !prior.requested || !sameProfile(prior.modelDecision.selected,prior.requested) ||
      step.explicitRetryModel && (event.reason!=='network' || !sameProfile(prior.modelDecision.selected,selected) ||
        !matchesReservation({...step.explicitRetryModel,origin:'round'},selected)) ||
      !sameProfile(prior,event.from) || !sameProfile(selected,event.to) || !sameProfile(step,event.to) ||
      !sameProfile(requestedProfile(step),event.to) || !Number.isSafeInteger(event.attempt) || event.attempt<2 ||
      step.attemptHistory?.at(-1)!==prior || step.attemptHistory.filter(row=>row.attempt===prior.attempt).length!==1 ||
      !Number.isSafeInteger(budget.maxRetries) || budget.used!==budget.events.length ||
      budget.used>Math.min(budget.maxRetries,plan.maxRetries) || budget.events.at(-1)!==event ||
      budget.events.some(item=>item!==event && (['reserved','running'].includes(item.status) ||
        item.attempt===event.attempt && item.stepId===step.id)) ||
      automated && !(budget.used<=run.source.recoveryPolicy?.maxRetries)) return false;
  try {
    return currentPlan(engine,thread,run,step,thread.project,true) &&
      decision.providerIdentity===providerBinding(engine,selected.provider) &&
      !basicCheck(engine,selected,plan,thread.project,step,step.explicitRetryModel || plan.primary,meteredGoal(run)) &&
      !localQuotaBlock(engine,selected) &&
      !(requiresIndependentReview(run,step) && reviewBlock(run,step,selected));
  } catch {return false;}
}

function reserveOf(engine,thread,run,plan) {
  const floors=[plan.heldReserve,plan.codexReservePercent,run.source?.codexReservePercent,
    engine.store.projectTeam(thread.project)?.antigravityQuotaFallback?.codexReservePercent];
  if(run.source?.kind==='automation') floors.push(engine.automationCodexReserve?.(run.source.id));
  const present=floors.filter(value=>value!=null);
  if(present.some(value=>!Number.isFinite(value) || value<0 || value>100)) throw new Error('额度保留设置无效。');
  return present.length?Math.max(...present):null;
}

async function codexAvailability(engine,project,signal,reserve) {
  if(!engine.readAutomationQuota || !engine.adapters.readCodexRateLimits)
    return {block:reserve==null?'':'quota'};
  const expected=engine.adapters.findBinary?.('codex',engine.overrides.codex);
  const quota=await engine.readAutomationQuota(signal,reserve ?? 0,expected,project);
  signal.throwIfAborted();
  if(quota?.status==='login-required') return {block:'blocked'};
  if(['cancelled','unavailable'].includes(quota?.status)) return {block:'connection'};
  const windows=quota?.windows;
  const known=quota?.status==='ready' && Array.isArray(windows) && windows.length &&
    windows.every(item=>Number.isFinite(item?.remainingPercent) && item.remainingPercent>=0 && item.remainingPercent<=100);
  const remainingPercent=known?Math.min(...windows.map(item=>item.remainingPercent)):null;
  const blocked=quota?.aboveReserve===false || remainingPercent===0 ||
    reserve!=null && (!known || quota.aboveReserve!==true || remainingPercent<=reserve);
  return {block:blocked?'quota':'',remainingPercent};
}

function budgetBlock(engine,run,step,choice) {
  const goal=run.goal;
  if(goal?.config?.maxCost==null) return '';
  const bound=engine.adapters.goalChargeBound?.({...step.role,...profile(choice)},goal.config);
  const projected=goal.config.billing?require('./goal-cost.cjs').total([goal.spent,bound]):goal.spent+bound;
  return !Number.isFinite(bound) || bound<0 || !Number.isFinite(goal.spent) || !Number.isFinite(projected) ||
    projected>goal.config.maxCost?'budget':'';
}

function probeError(error) {
  return /permission|access denied|forbidden|权限|拒绝|\b(?:401|403|EPERM|EACCES)\b/i.test(error?.message)?'blocked':'connection';
}

async function probeCatalog(engine,provider,project,step,plan,signal,reserve,assertPreview) {
  const probe=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  const binding=providerBinding(engine,provider);
  let catalog;
  try {
    catalog=await engine.adapters.listModels({provider,project,overrides:engine.overrides,signal:probe});
    probe.throwIfAborted();
  } catch(error) {
    signal.throwIfAborted();
    return {block:probeError(error)};
  }
  // A revoked preview must stop before the next account request. A stale
  // grant is not a connection error that another candidate could resolve.
  if(provider==='codex') assertPreview?.();
  try {
    let block=capability(catalog,project,step.access,plan.allowPaid);
    if(catalog?.provider && catalog.provider!==provider) block='identity';
    let remainingPercent=null;
    if(!block && provider==='codex') {
      const availability=await codexAvailability(engine,project,probe,reserve);
      block=availability.block;
      remainingPercent=availability.remainingPercent;
    }
    probe.throwIfAborted();
    if(providerBinding(engine,provider)!==binding) block='identity';
    return {catalog,block,remainingPercent,binding};
  } catch(error) {
    signal.throwIfAborted();
    return {block:probeError(error)};
  }
}

function localQuotaBlock(engine,choice) {
  if(choice.provider!=='antigravity') return '';
  const quota=engine.antigravityQuotaStatus();
  return quota.status==='limited' && modelExclusionKey(quota.record?.model)===modelExclusionKey(choice.model)?'quota':'';
}

function explain(decision,retry,repeated) {
  const {selected,skipped,recommendation,autoFailover}=decision;
  if(!selected) return (autoFailover?'无符合当前授权和可用条件的模型。':'自动容灾已关闭，未自动改派。')+
    (decision.independentReview?'独立审查暂停，需人工核对。':'');
  if(repeated) return '网络请求未完成，按剩余次数在同一模型重试一次。';
  const prefix=retry?({quota:'原模型额度不足',model:'原模型不可用',network:'原模型连接异常',cli:'原工具不可用'}[retry] || '原尝试未完成')+'，改用':'';
  if(selected.origin==='round') return prefix+'本轮明确指定的模型。';
  if(recommendation?.selected) return prefix+'通过授权和能力核对的推荐模型。';
  const source={project:'项目职位模型',candidate:'有序候选',global:'全局默认模型'};
  return prefix+(skipped.length?'按顺序检查后可用的':'')+(source[selected.origin] || '指定模型')+'。';
}

async function choose(engine,thread,run,step,project,signal,{retry='',reserved=null,previewType,onCatalog,assertPreview}={}) {
  const plan=planFor(run,step);
  const strategy=plan.strategy || 'fixed',type=previewType || taskType(run);
  const independentReview=requiresIndependentReview(run,step);
  const autoFailover=plan.autoFailover!==false;
  const decision={selected:null,skipped:[],remaining:remaining(run,plan),checkedAt:Date.now(),
    taskType:type,strategy,autoFailover,independentReview};
  const primary=step.explicitRetryModel || plan.primary;
  const tried=attemptedModels(step);
  const last=step.modelDecision?.selected;
  const repeat=retry==='network' && last && tried.filter(item=>sameModel(item,last)).length===1;
  // The retry dialog promises this specific model, including when a
  // delegated step returns. An initial round preference still uses the group.
  const options=step.explicitRetryModel?[{...primary,origin:'round'}]:plan.candidates;
  let candidates=repeat?[last,...options]:options;
  if(reserved) {
    const source=options.find(item=>matchesReservation(item,reserved));
    if(!source) throw new Error('预留的接续模型已不属于本轮候选。');
    candidates=[source];
  } else if(step.explicitRetryModel && retry) candidates=repeat?[last]:[];
  else if(!autoFailover && (strategy==='fixed' || options[0]?.origin==='round')) candidates=options.slice(0,1);
  const reserve=reserveOf(engine,thread,run,plan);
  const seen=[],catalogs=new Map(),eligible=[];
  const valid=()=>currentPlan(engine,thread,run,step,project,Boolean(retry || reserved)) && reserve===reserveOf(engine,thread,run,plan);
  for(const candidate of candidates) {
    signal.throwIfAborted();
    if(!valid()) {decision.skipped.push(skip(candidate,'changed'));eligible.length=0;break;}
    let choice=candidate;
    let reason=basicCheck(engine,choice,plan,project,step,primary,meteredGoal(run));
    const provider=choice.provider;
    if(!reason && !catalogs.has(provider)) {
      catalogs.set(provider,await probeCatalog(engine,provider,project,step,plan,signal,reserve,assertPreview));
      assertPreview?.();
    }
    const {catalog,block,remainingPercent}=catalogs.get(provider) || {};
    reason ||= block || limitBlock(catalog,meteredGoal(run));
    let available=remainingPercent;
    if(!reason) {
      const match=limitsFor(engine,catalog,choice);
      if(!match) reason='model';
      else {
        const {id,limits}=match;
        choice={...choice,model:id};
        if(limits.remainingPercent!==undefined) available=Math.min(limits.remainingPercent,available ?? 100);
        reason=capability(limits,project,step.access,plan.allowPaid) || localQuotaBlock(engine,choice) ||
          (independentReview && reviewBlock(run,step,choice)) || budgetBlock(engine,run,step,choice);
        if(!reason && provider==='codex' && reserve!=null && available!=null && available<=reserve) reason='quota';
        if(!reason && seen.some(item=>sameModel(item,choice))) reason='duplicate';
        seen.push(choice);
        if(!reason && retry && !(repeat && candidate===last) && tried.some(item=>sameModel(item,choice))) reason='tried';
        if(reserved && !sameProfile(reserved,choice)) reason='changed';
      }
    }
    signal.throwIfAborted();
    if(!valid()) reason='changed';
    if(reason) {
      decision.skipped.push(skip(choice,reason));
      if(reason==='changed' || reason==='identity') {eligible.length=0;break;}
      if(reason==='blocked' || !autoFailover && candidate===options[0]) break;
      continue;
    }
    eligible.push({choice,remainingPercent:available});
    if(strategy==='fixed' || reserved || repeat || choice.origin==='round') break;
  }
  const first=eligible[0]?.choice;
  const repeated=Boolean(repeat && first && sameModel(first,last));
  if(!reserved && strategy!=='fixed' && first && first.origin!=='round' && !repeated)
    decision.recommendation=recommend(engine.store,thread.project,step,type,eligible,strategy);
  decision.selected=decision.recommendation?.selected || first || null;
  if(decision.selected) {
    const {provider}=decision.selected;
    const probe=catalogs.get(provider);
    if(probe.binding!==providerBinding(engine,provider) || reserved && step.modelDecision?.providerIdentity &&
        probe.binding!==step.modelDecision.providerIdentity) {
      decision.skipped.push(skip(decision.selected,'identity'));
      decision.selected=null;
    } else {
      decision.providerIdentity=probe.binding;
      onCatalog?.(probe.catalog);
      if(provider==='codex' && reserve!=null) decision.reservePercent=reserve;
    }
  }
  decision.reason=explain(decision,retry,repeated);
  return decision;
}

async function prepare(engine,thread,run,step,project,signal,event,persist=()=>engine.save(thread)) {
  const plan=planFor(run,step);
  if(!plan) return;
  if(event && (event.kind || run.recovery?.scope)!=='model-group')
    throw new Error('其他自动接续不能绕过职位模型组要求。');
  const {access,roleId,kind,attempt,goalWriter}=step;
  const primary=profile(step.explicitRetryModel || plan.primary);
  const assignmentChanged=()=>step.access!==access || step.roleId!==roleId || step.role?.id!==roleId ||
    step.kind!==kind || step.attempt!==attempt || step.goalWriter!==goalWriter ||
    !sameProfile(primary,step.explicitRetryModel || plan.primary) || planFor(run,step)!==plan;
  const prior=step.modelDecision;
  const reserved=event && prior?.selected;
  if(event && (!reserved || !event.to || !sameProfile(reserved,event.to) || !sameProfile(event.to,requestedProfile(step)) ||
      plan.autoFailover===false)) throw new Error('模型组预留的执行身份已变化，未重新派发。');
  // The final check needs the selected model's exact effort limits, not a
  // persistent copy of the provider catalogue or its workspace allowlist.
  let catalog;
  const decision=await choose(engine,thread,run,step,project,signal,{reserved,onCatalog:value=>{catalog=value;}});
  if(assignmentChanged()) throw new Error('本步的执行身份、权限或模型组已变化，未发送任务。');
  if(reserved) {
    decision.skipped.unshift(...prior.skipped);
    if(decision.selected && prior.reason) {
      decision.reason=prior.reason;
      if(prior.recommendation) decision.recommendation=prior.recommendation;
    }
  }
  step.modelDecision=decision;
  if(!decision.selected) {
    persist();
    throw new Error(decision.reason+[...new Set(decision.skipped.map(item=>item.detail))].join('、'));
  }
  const refs=evidenceRefs(run,step,thread);
  if(refs.length) decision.evidenceRefs=refs;
  const selected=profile(decision.selected);
  if(!sameProfile(requestedProfile(step),selected) || decision.independentReview) {
    step.sessionId='';
    step.freshSessionAttempt=step.attempt;
  }
  Object.assign(step,selected,{role:{...step.role,...selected}});
  persist();
  const assertSelected=actual=>{
    signal.throwIfAborted();
    const match=limitsFor(engine,catalog,selected,actual);
    const metered=meteredGoal(run);
    const reason=match?capability(match.limits,project,access,plan.allowPaid) ||
      limitBlock(catalog,metered) || limitBlock(actual,metered) || localQuotaBlock(engine,selected):'model';
    const changed=assignmentChanged() || !sameProfile(requestedProfile(step),selected) ||
       identityConflict(step,selected) ||
       !currentPlan(engine,thread,run,step,project,Boolean(event)) || basicCheck(engine,selected,plan,project,step,primary,metered) ||
       decision.providerIdentity!==providerBinding(engine,selected.provider) ||
       selected.provider==='codex' && (decision.reservePercent ?? null)!==reserveOf(engine,thread,run,plan) ||
       reason || decision.independentReview && reviewBlock(run,step,selected) ||
       decision.reservePercent!=null && match.limits.remainingPercent!=null &&
         match.limits.remainingPercent<=decision.reservePercent ||
       (actual?.provider && actual.provider!==selected.provider) ||
       actual && (actual.model!==selected.model || selected.effort && actual.effort!==selected.effort);
    if(changed) {
      decision.blocked='候选模型、工作区或授权已变化，未发送任务。'+(reason?reasons[reason]+'。':'');
      throw new Error(decision.blocked);
    }
    if(actual) {
      decision.submittedAt=Date.now();
      persist();
    }
  };
  if(selected.provider==='codex' && (decision.reservePercent!=null || engine.readAutomationQuota && engine.adapters.readCodexRateLimits))
    assertSelected.recheck=async()=>{
      assertSelected();
      const probe=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
      const quota=await codexAvailability(engine,project,probe,decision.reservePercent);
      probe.throwIfAborted();
      if(quota.block) {
        decision.blocked='派发前复核未通过。'+reasons[quota.block]+'。';
        throw new Error(decision.blocked);
      }
    };
  return assertSelected;
}

// Explicit checklist extraction has no conversation, session, recovery budget
// or write step. Reuse the manager's live selection without saving a fake run.
async function prepareSuggestion(engine,project,signal) {
  const {store}=engine,thread={project};
  const readManager=()=>store.rolesForRun(undefined,project).find(role=>role.id==='manager');
  const team=store.projectTeam(project),manager=readManager();
  if(!manager) throw new Error('项目经理不可用。');
  const directory=directoryIdentity(project);
  const step={kind:'plan',roleId:manager.id,role:{...manager,access:'read'},access:'read',attempt:1};
  const run={roles:[manager],steps:[step],reviewOnly:true};
  const changed='项目、经理或模型授权已变化，请核对后再提取验收候选。';
  const current=()=>{
    signal.throwIfAborted();
    store.assertDispatchSettingsCurrent();
    store.assertProjectAvailable(project);
    if(engine.closing || engine.busyProjects.has(project.toLowerCase()) || directoryIdentity(project)!==directory ||
        !isDeepStrictEqual(team,store.projectTeam(project)) || !isDeepStrictEqual(manager,readManager())) throw new Error(changed);
  };
  current();
  captureGroups(store,team,run,undefined,engine,project);
  const group=planFor(run,step);
  const check=group?await prepare(engine,thread,run,step,project,signal,null,()=>{}):
    await directModel(engine,thread,step,signal,current);
  current();
  await check.recheck?.();
  const selected=profile(step.role),role={...step.role};
  const assertCurrent=actual=>{
    current();
    store.assertProviderAccess(selected.provider,'read');
    if(role.id!=='manager' || role.access!=='read' || !sameProfile(role,selected) ||
        actual?.access!=null && actual.access!=='read') throw new Error(changed);
    check(actual);
  };
  let checked=false;
  return {role,assertCurrent,beforePrompt(actual) {
    if(checked || !actual) throw new Error(changed);
    assertCurrent(actual);
    checked=true;
  },accept(reply) {
    assertCurrent();
    if(!checked && (group || engine.adapters.runStep.reportsSubmission) ||
        selected.model && reply?.confirmedModel && reply.confirmedModel!==selected.model ||
        selected.effort && reply?.confirmedEffort && reply.confirmedEffort!==selected.effort)
      throw new Error('无法核对经理实际使用的模型，请手动添加验收项。');
  }};
}

// A device grant pins one local profile. It inherits restrictions, never
// the group's permission to spend money or to replace the approved model.
function deviceReserve(engine,project,role) {
  if(role.provider!=='codex') return null;
  const team=engine.store.projectTeam(project);
  const group=modelGroupPlan(engine.store.roles.find(item=>item.id===role.id),team,role);
  return reserveOf(engine,{project},{},group || {});
}

function assertDeviceTool(engine,project,role,tool,adapter) {
  const reason=!['codex','antigravity'].includes(role.provider)?'paid':
    capability(tool,project,role.access,false) || capability(adapter,project,role.access,false);
  if(reason) throw new Error(reasons[reason]);
  return deviceReserve(engine,project,role);
}

// A direct call never selects a fallback. Catalogue and session limits apply
// to the actual working directory. Policy comes from the original project.
async function directModel(engine,thread,step,signal,current,goalCall) {
  const project=goalCall?.directory || thread.project,choice=profile(step.role),{provider}=choice;
  const binding=providerBinding(engine,provider);
  const readReserve=()=>goalCall?goalCall.reserve():deviceReserve(engine,thread.project,step.role);
  const reserve=readReserve();
  const access=step.access;
  const allowPaid=goalCall?.metered===true;
  if(goalCall && !allowPaid && engine.store.settings.get('cliAdaptersV1')?.some(tool=>tool.id===provider && tool.costControl))
    throw new Error('计费适配器需要本次目标明确授权的费用硬上限，未发送。');
  const basic=()=>basicCheck(engine,choice,{allowPaid},project,step,choice,allowPaid) || localQuotaBlock(engine,choice);
  const blocked=basic();
  if(blocked) throw new Error(reasons[blocked]);
  const probe=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  // Live providers advertise submission events and must supply their catalogue.
  // A local runStep-only integration can still answer with the built-in default.
  if(!engine.adapters.listModels && engine.adapters.runStep.reportsSubmission) throw new Error(reasons.connection);
  let catalog;
  if(engine.adapters.listModels) {
    catalog=await engine.adapters.listModels({provider,project,overrides:engine.overrides,signal:probe});
    probe.throwIfAborted();
    current();
    if(!catalog || catalog.provider && catalog.provider!==provider || binding!==providerBinding(engine,provider))
      throw new Error(reasons.identity);
    choice.model ||= catalog.defaultModel;
    step.role.model=choice.model;
  }
  const check=actual=>{
    const match=catalog && limitsFor(engine,catalog,choice,actual);
    if(catalog && !match || binding!==providerBinding(engine,provider) || readReserve()!==reserve ||
       actual?.provider!=null && actual.provider!==provider ||
       actual && (choice.model && actual.model!==choice.model || choice.effort && actual.effort!==choice.effort))
      throw new Error(reasons.identity);
    const reported=typeof actual?.access==='string'?{...actual,access:[actual.access]}:actual;
    const limits=match?.limits || mergeModelLimits(reported);
    const reason=basic() || capability(limits,project,access,allowPaid) ||
      limitBlock(catalog,allowPaid) || limitBlock(actual,allowPaid) ||
      (reserve!=null && limits.remainingPercent<=reserve?'quota':'');
    if(reason) throw new Error(reasons[reason]);
  };
  if(provider==='codex' && (reserve!=null && !goalCall || engine.readAutomationQuota && engine.adapters.readCodexRateLimits)) {
    const verifyQuota=async probe=>{
      current();
      check();
      const quota=await codexAvailability(engine,project,probe,reserve);
      probe.throwIfAborted();
      current();
      if(quota.block) throw new Error(reasons[quota.block]);
      check();
    };
    await verifyQuota(probe);
    // A goal with a reserve records the second reading in the action ledger.
    if(!goalCall || reserve==null) check.recheck=()=>verifyQuota(AbortSignal.any([signal,AbortSignal.timeout(15000)]));
  }
  return check;
}

async function prepareDirectCall(engine,thread,run,step,role,signal,binding,goalCall) {
  const current=()=>{
    binding();
    engine.assertDispatch(thread,run,step,signal);
  };
  current();
  const check=await directModel(engine,thread,{...step,role},signal,current,goalCall);
  current();
  check();
  let submitted;
  return {
    recheck:check.recheck,
    assert(){current();check();},
    beforePrompt(actual) {
      if(submitted || !actual || typeof actual!=='object' || Array.isArray(actual)) throw new Error(reasons.changed);
      binding(actual);
      check(actual);
      submitted={model:actual.model,effort:actual.effort};
    },
    verify(response) {
      if(!submitted && engine.adapters.runStep.reportsSubmission ||
          response?.confirmedModel && submitted?.model && response.confirmedModel!==submitted.model ||
          response?.confirmedEffort && submitted?.effort && response.confirmedEffort!==submitted.effort)
        throw new Error('无法确认实际执行模型与本机授权一致，已停止后续操作。请核对执行回执。');
    },
  };
}

const previewJobs=new WeakMap();
async function preview(engine,input) {
  const {project,roleId,taskType:type,override}=input || {};
  if(!input || typeof input!=='object' || Array.isArray(input) ||
      Object.keys(input).some(name=>!['project','roleId','taskType','override'].includes(name)) ||
      typeof project!=='string' || !path.isAbsolute(project) || typeof roleId!=='string' ||
      !previewTypes.includes(type) || override!==undefined && (!override || typeof override!=='object' ||
        Array.isArray(override) || Object.keys(override).some(key=>!['provider','model','effort'].includes(key))))
    throw new Error('请选择项目、职位和有效的任务类型。');
  const key=projectTeamKey(project),store=engine.store;
  store.assertDispatchSettingsCurrent();
  store.assertProjectAvailable(project);
  if(![engine.project,...store.selectedProjects].some(item=>projectTeamKey(item)===key) &&
     projectThreads(store,project).next().done)
    throw new Error('请先在工作台选择该项目。');
  const overrides=override?{[roleId]:override}:undefined;
  const role=store.rolesForRun(overrides,project).find(role=>role.id===roleId);
  if(!role || engine.closing) throw new Error('当前项目职位不可用。');
  const review=isReviewRole(role) || roleId==='manager' && type==='持续目标';
  const access=review || roleId==='manager' || type==='只读任务' || type==='持续目标'?'read':role.access;
  const step={role,roleId,access,kind:review?'review':roleId==='manager'?'plan':'work',
    goalWriter:type==='持续目标' && role.access==='write' && !review};
  const run={roles:[role],steps:[step]},thread={project},team=store.projectTeam(project);
  captureGroups(store,team,run,overrides,engine,project);
  if(!planFor(run,step)) throw new Error('请先保存并启用这个职位的模型组。');
  if(!previewJobs.has(engine)) previewJobs.set(engine,new Map());
  const jobs=previewJobs.get(engine),jobKey=JSON.stringify([key,roleId]);
  jobs.get(jobKey)?.abort();
  const controller=new AbortController();
  jobs.set(jobKey,controller);
  engine.catalogRequests.add(controller);
  try {
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(30000)]);
    const assertPreview=()=>{
      signal.throwIfAborted();
      store.assertDispatchSettingsCurrent();
      if(!currentPlan(engine,thread,run,step,project) || !isDeepStrictEqual(team,store.projectTeam(project)))
        throw new Error('项目、职位或模型授权已变化，请重新核对后再预览。');
    };
    const decision=await choose(engine,thread,run,step,project,signal,{previewType:type,assertPreview});
    assertPreview();
    return decision;
  } finally {
    engine.catalogRequests.delete(controller);
    if(jobs.get(jobKey)===controller) jobs.delete(jobKey);
  }
}

function checkChatModel(engine,catalog,choice,project,actual) {
  const match=limitsFor(engine,catalog,choice,actual);
  if(!match || actual && actual.model!==choice.model)throw new Error('模型已变化，请重新选择。');
  const adapter=engine.store.settings.get('cliAdaptersV1')?.find(a=>a.id===choice.provider);
  const access=choice.access==='write'?'write':'read';
  const reason=capability(mergeModelLimits(match.limits,actual?.limits),project,access,false)||
    limitBlock(catalog,false)||limitBlock(adapter,false)||limitBlock(actual,false);
  if(reason)throw new Error(reasons[reason]);
}

module.exports={checkChatModel,providerBinding,captureGroups,planFor,currentPlan,prepare,prepareSuggestion,assertDeviceTool,prepareDirectCall,choose,remaining,rejectRecovery,validReservation,profile,
  requiresIndependentReview,verifySelection,evidencePrompt,preview};
