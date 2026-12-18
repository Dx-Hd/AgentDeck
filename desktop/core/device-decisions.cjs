'use strict';

const {getTaskBoard}=require('./task-board.cjs');
const {stepChanges,diffRows,unlabeledDiffFile}=require('./diff-lines.cjs');
const {goalKey,goalReport}=require('./workflow-goal.cjs');
const {endsAt,timeState}=require('./goal-clock.cjs');
const {pendingQueue}=require('./run-supplements.cjs');

const riskLabels=Object.freeze(['待决策','待补证','待本机采纳','验收失败','验证失败','额度不足','预算耗尽','已过截止时间',
  '执行失败','已中断','变更记录不完整']);
const live=state=>state==='running' || state==='queued';

function changesFor(thread,run,risks) {
  const files=new Set();
  let added=0,removed=0;
  for(const step of run.steps || []) {
    const evidence=step.changeEvidence;
    if(evidence?.captureComplete===false || evidence?.excerpt || step.unverifiedFileChanges?.length ||
        evidence?.fileCount>(step.files?.length || 0)) risks.add('变更记录不完整');
    for(const [name,patches] of stepChanges(step,thread.project)) {
      if(name===unlabeledDiffFile) risks.add('变更记录不完整');
      else files.add(name.toLowerCase());
      for(const patch of patches) {
        for(const row of diffRows(patch)) {
          if(row.hunk===undefined) continue;
          if(row.line.startsWith('+')) added++;
          if(row.line.startsWith('-')) removed++;
        }
      }
    }
  }
  for(const entry of run.taskChanges || []) {
    if(entry?.conflict) risks.add('变更记录不完整');
    if(typeof entry?.file==='string' && entry.before!==entry.after) files.add(entry.file.toLowerCase());
  }
  for(const name of run.goal?.files || []) if(typeof name==='string') files.add(name.toLowerCase());
  if(files.size && !added && !removed) risks.add('变更记录不完整');
  return {files:files.size,added,removed};
}

function exhausted(goal) {
  const config=goal.config;
  return !config || !Number.isSafeInteger(goal.remaining) || goal.remaining<1 ||
    !Array.isArray(goal.actions) || !Number.isSafeInteger(config.maxActions) ||
    goal.actions.length+goal.remaining!==config.maxActions || !Number.isSafeInteger(goal.round) ||
    !Number.isSafeInteger(config.maxRounds) || goal.round<1 || goal.round>config.maxRounds ||
    config.maxCost!=null && (!Number.isFinite(config.maxCost) || !Number.isFinite(goal.spent) ||
      goal.spent<0 || goal.spent>=config.maxCost);
}

function deviceSummary(thread,run,checked,now) {
  const steps=run.steps || [];
  const progress={completed:steps.filter(step=>step.state==='completed').length,total:steps.length};
  const status=getTaskBoard([{...thread,runs:[{...run,steps}]}])[0]?.status;
  const risks=new Set();
  if(status==='attention') risks.add('待决策');
  if(status==='review' || checked.unverified && !live(run.state)) risks.add('待补证');
  if(status==='adopt') risks.add('待本机采纳');
  if(checked.failed) risks.add('验收失败');
  if(run.verifications?.at(-1)?.state==='failed') risks.add('验证失败');
  if(steps.some(step=>step.state==='failed' && step.failure?.recoverableKind==='quota')) risks.add('额度不足');
  if(run.goal?.state==='paused') {
    if(exhausted(run.goal)) risks.add('预算耗尽');
    // Match the desktop's durable expiry even after the wall clock moves back.
    if(run.goal.config && timeState(run,now).expired) risks.add('已过截止时间');
  }
  const waitingForEvidence=checked.unverified && !checked.failed && progress.total>0 && progress.completed===progress.total &&
    run.deliveryChecks?.at(-1)?.state==='unverified' && !risks.has('验证失败');
  if(run.state==='failed' && !waitingForEvidence) risks.add('执行失败');
  if(run.state==='interrupted') risks.add('已中断');
  const changes=changesFor(thread,run,risks);
  return {progress,changes,risks:[...risks],status};
}

function canDispatch(engine,thread,run) {
  return !engine.closing && !engine.active.has(run.id) && !engine.commits.has(run.id) &&
    !engine.busyProjects.has(thread.project.toLowerCase()) && !engine.contextJobs.has(thread.id) &&
    !engine.hasActiveProjectVerification?.(thread.project) && !pendingQueue(thread,run).length &&
    !run.namedDraft && !run.parallel && !run.proposalId && !run.requiredTest && !run.autoReviewTest &&
    !run.awaitingQuotaRecheck && !run.recovery && !run.needsVisualRevision && !run.relayPause &&
    !engine.store.projectTeam(thread.project)?.requiredTest;
}

function readable(engine,thread,role) {
  const current=engine.store.projectRoles(thread.project).find(entry=>entry.id===role?.id && entry.enabled!==false);
  if(!current || current.provider!==role.provider || !engine.tools.some(tool=>tool.id===role.provider &&
      tool.available && (!tool.access || tool.access.includes('read')))) return false;
  try {engine.store.assertProviderAccess(role.provider,'read');}
  catch {return false;}
  return true;
}

function canResumeGoal(engine,thread,run,now) {
  const goal=run.goal;
  if(run.source?.kind!=='workflow' || !run.workflow || goal.state!=='paused' || goal.stop || goal.adoptingAt ||
      goal.adoptedAt || exhausted(goal) || !(endsAt(run)>now) || !goal.resumable || goal.requiredTest ||
      goal.config.maxCost!=null && typeof engine.adapters.goalChargeBound!=='function' ||
      !Array.isArray(run.acceptance?.items) || goal.binding!==goalKey(run) ||
      run.acceptance.items.some(item=>!['file','reply','manual'].includes(item.kind)) ||
      goal.actions.some(item=>item.state==='running') || !canDispatch(engine,thread,run)) return false;
  const report=goalReport(thread,run,engine);
  if(!report.canResume || report.items.some(item=>item.kind==='manual' && item.required && item.state==='unverified' &&
      goal.stage==='proof')) return false;
  const roles=engine.store.projectRoles(thread.project);
  return readable(engine,thread,run.roles?.find(role=>role.id==='manager')) &&
    run.steps.every(step=>step.access==='read' && step.role?.id===step.roleId && readable(engine,thread,step.role) &&
      (!step.goalWriter || roles.some(role=>role.id===step.roleId && role.access==='write' && role.enabled!==false)));
}

function reworkTargets(engine,thread,run) {
  if(!['failed','completed'].includes(run.state) || run.acceptance?.version!==1 || run.deliveryCheckPending ||
      !run.deliveryChecks?.at(-1)?.revision || !canDispatch(engine,thread,run)) return [];
  const {canRemediate,targets}=engine.deliveryActions(thread,run);
  if(!canRemediate) return [];
  return targets.flatMap(target=>{
    const index=run.acceptance.items.findIndex(item=>item.id===target.itemId && item.kind==='reply');
    const step=run.steps.find(entry=>entry.id===target.stepId);
    if(index<0 || target.access!=='read' || target.scopes.length!==1 || target.scopes[0]!=='reply' ||
        !step || step.role?.id!==step.roleId || !readable(engine,thread,step.role) ||
        run.steps.some(entry=>entry.deliveryRemediation?.itemId===target.itemId)) return [];
    return [{action:'rework',item:{id:target.itemId,index:index+1},stepId:step.id}];
  });
}

function decisionActions(engine,session,thread,run,status) {
  const allowed=session.permissions,actions=[];
  if(allowed.decision && status==='attention' && (run.deviceReplies?.length || 0)<16 &&
      !run.deviceReplies?.some(reply=>reply.kind==='decision' && reply.finishedAt===run.finishedAt))
    actions.push({action:'decision'});
  if(allowed.cancel && !run.goal?.stop && !run.goal?.adoptingAt && !run.goal?.adoptedAt &&
      (run.goal?live(run.goal.state) || run.goal.state==='paused':live(run.state) &&
        !engine.active.get(run.id)?.signal.aborted)) actions.push({action:'cancel'});
  if(run.goal) {
    if(allowed.resume && canResumeGoal(engine,thread,run,session.now?.() ?? Date.now())) actions.push({action:'resume'});
  } else if(!run.workflow && (!run.source || run.source.kind==='followup')) {
    const step=run.steps?.[0];
    if(allowed.resume && run.state==='interrupted' && run.steps?.length===1 && run.reviewOnly && run.noDelegation &&
        step.kind==='work' && step.access==='read' && step.role?.id===step.roleId && step.state==='interrupted' && step.attempt===1 &&
        !step.failure && !step.output && !step.rawOutput && !step.deliveryRemediation &&
        canDispatch(engine,thread,run) && readable(engine,thread,step.role))
      actions.push({action:'resume'});
    if(allowed.rework) actions.push(...reworkTargets(engine,thread,run));
  }
  return actions;
}

module.exports={riskLabels,deviceSummary,decisionActions};
