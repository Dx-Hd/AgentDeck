'use strict';

const {randomUUID,createHash} = require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const path = require('node:path');
const {directory} = require('./workspace.cjs');
const {automationGrant,assertAutomationProject,projectChanged,deliveryGrant}=require('./project-directory.cjs');
const {normalizeAcceptance} = require('./delivery-check.cjs');
const {normalizeGoal}=require('./workflow-goal.cjs');
const {automationDeliveryStatus}=require('./delivery-record.cjs');
const {automationDeliveryPreview}=require('./automation-delivery-preview.cjs');
const {normalizeRecoveryPolicy,overview,unlinkedSetting,queryOverview,automaticReviewStatus,preReviewTestStatus,originalReviewStatus,projectKey} = require('./automation-recovery.cjs');
const {checkCodexQuota}=require('./codex-provider.cjs');

const setting = 'automations.v1';
const minute = 60000;
const historyLimit = 40;
const live = state => state === 'queued' || state === 'running' || state === 'dispatching';
const scheduled = pending => pending?.trigger==='schedule' || pending?.occurrence?.startsWith('schedule:');
const expiredGoal=(goal,at)=>goal!=null && (!Number.isSafeInteger(goal.deadline) || goal.deadline<=at);
const expiredMessage='持续目标已到截止时间，未派发。请重新核对目标和截止时间。';
const futureSlot=(goal,next)=>next!=null && !expiredGoal(goal,next)?next:null;
const overlapMessage='上一轮仍在执行，本次已跳过。';
const routingMessage='连续两次 Codex 工作区路由连接失败且任务没有进展，本次已跳过。最近一次失败 15 分钟后按计划重试，也可手动运行。';

// Use only completed, linked attempts. Never infer a connection outage from
// arbitrary CLI prose, a partial write snapshot or an ambiguous tool result.
function routingFailure(run) {
  if(run?.state!=='failed' || run.steps?.length!==1 || run.taskChanges?.length ||
      run.verifications?.length || run.supplements?.length || run.namedDraft || run.recovery?.events?.length) return false;
  const step=run.steps[0],failure=step?.failure;
  if(step?.state!=='failed' || step.provider!=='codex' || step.attempt!==1 || step.modelDecision ||
      step.error!==run.error || !/^(?:Error running remote compact task: )?workspace routing discovery (?:failed|timed out)$/i.test(step.error) ||
      !['network','other'].includes(failure?.kind) || failure.unverifiedTurn || failure.sawReplyText ||
      failure.observedPermissionDenial || step.output || step.rawOutput || step.diff || step.files?.length ||
      step.unverifiedFileChanges || step.handoffUnsafe || step.attemptHistory?.length) return false;
  const evidence=step.changeEvidence;
  return step.access==='read' || (step.access==='write' && evidence?.captureComplete===true &&
    evidence.source==='none' && evidence.fileCount===0);
}

function routingCooldown(store,rule,pending,now) {
  if(pending.trigger!=='schedule' || rule.schedule.type!=='interval' || rule.schedule.minutes>=15 ||
      rule.goal || rule.command || rule.workflow || !rule.projectGrant) return false;
  let latest;
  for(const entry of rule.history) {
    if(entry.occurrence===pending.occurrence) continue;
    if(entry.trigger!=='schedule' || entry.project!==rule.project || entry.at<=rule.updatedAt) return false;
    if(entry.state==='skipped' && [overlapMessage,routingMessage].includes(entry.error)) continue;
    if(!entry.threadId || !entry.runId || !Number.isSafeInteger(entry.at)) return false;
    const threads=store.threads;
    const thread=threads?.cold?.has(entry.threadId)?threads.read(entry.threadId):threads?.get(entry.threadId);
    const run=thread?.runs?.[0],source=run?.source;
    if(thread?.id!==entry.threadId || thread.project!==rule.project || thread.runs?.length!==1 || run?.id!==entry.runId ||
        source?.kind!=='automation' || source.id!==rule.id || source.occurrence!==entry.occurrence ||
        source.trigger!=='schedule' || source.projectGrant!==rule.projectGrant || run.prompt!==rule.text ||
        !routingFailure(run) || !Number.isSafeInteger(run.createdAt) || !Number.isSafeInteger(run.finishedAt) ||
        run.finishedAt<run.createdAt || run.finishedAt>now) return false;
    const step=run.steps[0];
    if(step.roleId!==rule.roleId || !step.role) return false;
    if(latest) {
      return latest.id!==run.id && run.finishedAt<=latest.createdAt &&
        latest.finishedAt-run.finishedAt<15*minute && isDeepStrictEqual(latest.steps[0].role,step.role) &&
        isDeepStrictEqual(store.projectRoles?.(rule.project).find(role=>role.id===rule.roleId),step.role);
    }
    if(now-run.finishedAt>=15*minute) return false;
    latest=run;
  }
  return false;
}
function checkGoalWindow(goal,now,nextAt) {
  if(expiredGoal(goal,now)) throw new Error(expiredMessage);
  if(nextAt!=null && expiredGoal(goal,nextAt)) throw new Error('下次运行须早于持续目标的截止时间。');
}
function editVersion(rule) {
  // Timer progress does not invalidate an editor. A pause, new commitment
  // or a different assignment does, including edits in the same millisecond.
  const {pending,history,updatedAt,nextAt,zone,...configuration}=rule;
  return createHash('sha256').update(JSON.stringify(configuration)).digest('hex');
}
function reviewVersion(rule,grant,purpose='project') {
  return createHash('sha256').update(JSON.stringify([rule.id,editVersion(rule),purpose,grant])).digest('hex');
}
const deliveryChanged=()=>new Error('交付记录保存目录已变化，请关闭编辑器并重新核对保存位置。');
function deliveryPermission(input,original,directory) {
  if(!input.deliveryReview) return original.deliveryGrant ?? null;
  const current=deliveryGrant(directory);
  if(!current || input.deliveryReview.confirmed!==true || input.editVersion!==editVersion(original) ||
      input.deliveryReview.version!==reviewVersion(original,current,'delivery'))
    throw deliveryChanged();
  return current;
}
function assignmentChanged(before,after) {
  // Names, the next slot and history do not authorize a different job.
  // A manually requested delivery already owns its original output path.
  // Changing the rule's default folder must not redirect that delivery.
  const fields=['project','projectGrant','roleId','text','workflow','command','acceptance','goal','costApproval',
    'codexReservePercent','recoveryPolicy'];
  if(scheduled(before.pending)) fields.push('deliveryDirectory','deliveryGrant','schedule');
  return fields.some(key=>!isDeepStrictEqual(before[key] ?? null,after[key] ?? null));
}
const message = error => String(error?.message || error || '自动化执行失败。').slice(0,2000);

function scheduleOf(value) {
  if (value?.type === 'manual') return {type:'manual'};
  if (value?.type === 'interval') {
    if (!Number.isInteger(value.minutes) || value.minutes < 1 || value.minutes > 43200) throw new Error('请输入 1 到 43200 之间的整数分钟。');
    return {type:'interval',minutes:value.minutes};
  }
  if (value?.type !== 'daily' && value?.type !== 'weekly') throw new Error('请选择触发方式。');
  if (typeof value.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)) throw new Error('请选择有效的本地时间。');
  if (value.type === 'daily') return {type:'daily',time:value.time};
  if (!Number.isInteger(value.weekday) || value.weekday < 0 || value.weekday > 6) throw new Error('请选择每周执行的星期。');
  return {type:'weekly',time:value.time,weekday:value.weekday};
}

function calendarTime(schedule, stamp, offset) {
  const date = new Date(stamp);
  const [hour,minuteOfHour] = schedule.time.split(':').map(Number);
  return new Date(date.getFullYear(),date.getMonth(),date.getDate()+offset,hour,minuteOfHour);
}

function nextTime(schedule, after) {
  if (schedule.type === 'manual') return null;
  if (schedule.type === 'interval') return after + schedule.minutes * minute;
  for (let day=0; day<=7; day++) {
    const when = calendarTime(schedule,after,day);
    if (when.getTime() > after && (schedule.type === 'daily' || when.getDay() === schedule.weekday)) return when.getTime();
  }
  throw new Error('无法计算下次运行时间。');
}

function latestDue(schedule, first, now) {
  if (schedule.type === 'interval') {
    const period = schedule.minutes * minute;
    return first + Math.floor((now-first)/period) * period;
  }
  for (let day=0; day>=-7; day--) {
    const when = calendarTime(schedule,now,day);
    if (+when <= now && (schedule.type === 'daily' || when.getDay() === schedule.weekday)) return Math.max(first,+when);
  }
  return first;
}

function checkRole(store, id) {
  const role = store.roles.find(item=>item.id === id);
  if (!role) throw new Error('负责此规则的职位已不存在，请重新选择。');
  if (role.enabled === false) throw new Error('职位「'+role.name+'」已停用，请更换或启用该职位。');
}

async function checkedProject(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('请选择此自动化使用的项目文件夹。');
  try { return await directory(value); }
  catch (error) {
    if (error.code === 'EACCES' || error.code === 'EPERM') throw new Error('无法访问此项目文件夹，请检查权限或重新选择。');
    throw new Error('项目文件夹不存在或不可用，请重新选择。');
  }
}

function commandOf(value) {
  if (!value) return null;
  if (typeof value !== 'object' || typeof value.pluginId !== 'string' || !value.pluginId ||
      typeof value.commandId !== 'string' || !value.commandId || value.pluginId.length>120 || value.commandId.length>120) throw new Error('插件指令无效。');
  const values=value.values ?? {};
  if (!values || typeof values!=='object' || Array.isArray(values) || Object.keys(values).length>64 ||
      Object.values(values).some(value=>!['string','number','boolean'].includes(typeof value)) || JSON.stringify(values).length>48000) {
    throw new Error('插件指令的输入无效。');
  }
  return {pluginId:value.pluginId,commandId:value.commandId,values:{...values}};
}

function checkedText(text) {
  if (typeof text !== 'string' || !text.trim() || text.trim().length>24000) throw new Error('请填写 1 至 24000 字的任务内容。');
  return text.trim();
}

function workflowOf(value) {
  if (value == null) return null;
  if (typeof value !== 'object' || !/^[\w.-]{1,120}$/.test(typeof value.id === 'string' ? value.id : '')) {
    throw new Error('请选择已保存的流程。');
  }
  const values = value.values ?? {};
  if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 64 ||
      Object.values(values).some(item => typeof item !== 'string') || JSON.stringify(values).length > 48000) {
    throw new Error('流程参数无效，请重新填写。');
  }
  return { id: value.id, values: { ...values } };
}

function codexReserveOf(value) {
  if (value == null) return null;
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('请输入 0 至 100 之间的 Codex 保留百分比。');
  return value;
}

class Automations {
  constructor({store,dispatch,resolveCommand,resolveWorkflow,readCodexQuota,approveCost,consumeCost,getRun,onChange=()=>{},now=Date.now}) {
    this.store=store;
    this.dispatch=dispatch;
    this.resolveCommand=resolveCommand;
    this.resolveWorkflow=resolveWorkflow;
    this.readCodexQuota=readCodexQuota;
    this.approveCost=approveCost;
    this.consumeCost=consumeCost;
    this.getRun=getRun || ((threadId,runId)=>store.threads?.get(threadId)?.runs.find(run=>run.id===runId));
    this.onChange=onChange;
    this.now=()=>Number(now());
    this.inFlight=new Map();
    this.quotaReads=new Map();
    this.started=false;
    this.stopping=false;
    this.timer=null;
  }
  get rules() { return this.store.settings.get(setting) || []; }
  conflict(error) {
    if(error?.code!=='STALE_AUTOMATIONS') return false;
    if(!this.stale) {
      this.stale=error;
      clearTimeout(this.timer);
      for(const controller of this.quotaReads.values()) controller.abort();
      this.onChange();
    }
    return true;
  }
  assertFresh() {
    if(this.stale) throw this.stale;
    try {this.store.assertAutomationsCurrent?.();}
    catch(error) {this.conflict(error);throw error;}
  }
  get(id) {
    const rule=this.rules.find(item=>item.id===id);
    if (!rule) throw new Error('自动化规则不存在。');
    return rule;
  }
  write(rules,archive) {
    // A later re-enable starts with the next slot. Persist revocation alongside
    // the pause so a previous, still resolving occurrence cannot be revived.
    if(this.stale) throw this.stale;
    try {
      const updated=rules.map(rule=>!rule.enabled && scheduled(rule.pending) && !rule.pending.revoked
        ? {...rule,pending:{...rule.pending,revoked:true}}:rule);
      if(archive) this.store.setMany([archive,[setting,updated]]);
      else this.store.set(setting,updated);
    } catch(error) {this.conflict(error);throw error;}
    this.arm();
    this.onChange();
  }
  put(next,archive) {
    const rules=this.rules;
    this.write(rules.some(rule=>rule.id===next.id)?rules.map(rule=>rule.id===next.id?next:rule):[next,...rules],archive);
  }
  actual(entry,rule) {
    if (!entry.runId) return entry;
    const run=this.getRun(entry.threadId,entry.runId);
    if (!run) return {...entry,state:'interrupted',error:'关联的任务记录已不可用。',originalReview:undefined};
    const stepError=['failed','interrupted','cancelled'].includes(run.state)?run.steps?.find(step=>step.error)?.error:'';
    const delivery=automationDeliveryStatus({id:entry.threadId},run);
    const thread=this.store.threads?.get(entry.threadId);
    const source=run.source;
    const linked=rule && source?.kind==='automation' && source.id===rule.id && source.occurrence===entry.occurrence;
    const matched=linked && thread?.project && projectKey(thread.project)===projectKey(rule.project);
    const preReviewTest=linked?preReviewTestStatus(run):undefined;
    const preview=matched?automationDeliveryPreview(run,delivery,thread):{};
    return {...entry,state:run.state,error:run.error || stepError || (entry.state===run.state?entry.error:'') || '',finishedAt:run.finishedAt || null,
      waitingForProject:run.waitingForProject,...delivery,...preview,autoReview:automaticReviewStatus(run),preReviewTest,
      originalReview:matched?originalReviewStatus(run,{...delivery,...preview}):undefined};
  }
  busy(rule) { return Boolean(rule.pending || rule.history.some(entry=>live(this.actual(entry).state))); }
  present(rule) {
    const {pending,zone,projectGrant,deliveryGrant:grant,...data}=rule;
    if(!projectGrant) data.projectReviewRequired=true;
    const history=rule.history.map(entry=>this.actual(entry,rule));
    if(rule.goal) {
      if(expiredGoal(rule.goal,this.now())) data.goalWindow='expired';
      else if(rule.enabled && rule.schedule.type!=='manual' && !rule.costClaim && futureSlot(rule.goal,rule.nextAt)==null)
        data.goalWindow='last';
      if(data.goalWindow) data.nextAt=null;
    }
    return {...data,history,busy:Boolean(pending || history.some(entry=>live(entry.state)))};
  }
  snapshot({overviewLimit=120}={}) {
    // Only an editor opened from a window snapshot establishes this baseline.
    // A programmatic save result is still a receipt, not an editable snapshot.
    const rules=this.rules.map(rule=>({...this.present(rule),editVersion:editVersion(rule)}));
    const report=overview(this.store,rules,this.now());
    const total=report.entries.length;
    const stale=this.stale || this.store.automationConflict;
    return {rules,...(stale?{conflict:stale.message}:{}),
      overview:{...report,total,truncated:total>overviewLimit,entries:report.entries.slice(0,overviewLimit)}};
  }
  readOverview(query,options) {
    const rules=this.rules.map(rule=>this.present(rule));
    return queryOverview(overview(this.store,rules,this.now()),query,options);
  }
  hasScheduled() {
    if(this.stale || this.store.automationConflict) return false;
    return this.rules.some(rule=>rule.enabled && rule.schedule.type!=='manual' && (rule.pending ||
      !rule.costClaim && (!rule.goal || !expiredGoal(rule.goal,this.now()) && futureSlot(rule.goal,rule.nextAt)!=null)));
  }
  async resolve(rule) {
    if (rule.workflow) {
      if (!this.resolveWorkflow) throw new Error('当前无法读取流程。');
      const workflow = await this.resolveWorkflow(rule.workflow, {project: rule.project, at: rule.at ?? this.now()});
      return {text: checkedText(workflow.text), workflow};
    }
    checkRole(this.store,rule.roleId);
    if (!rule.command) return {text:checkedText(rule.text)};
    if (!this.resolveCommand) throw new Error('插件指令服务不可用。');
    const command=await this.resolveCommand({...rule.command,roleId:rule.roleId});
    return {text:checkedText(command?.text),pluginVersion:command.pluginVersion,commandName:command.name,packId:command.packId,packVersion:command.packVersion};
  }
  reviewProject({id,editVersion:version,purpose}) {
    this.assertFresh();
    const rule=this.get(id);
    if(!version || version!==editVersion(rule)) throw new Error('规则已变化，请重新打开后核对。');
    if(purpose==='delivery') {
      const current=deliveryGrant(rule.deliveryDirectory);
      if(!current) throw new Error('原交付记录保存目录不可用。可选择其他目录，或保留原设置，稍后再核对。');
      if(current===rule.deliveryGrant) return {needsReview:false};
      return {needsReview:true,version:reviewVersion(rule,current,'delivery')};
    }
    const grant=automationGrant(rule.project);
    if(rule.projectGrant===grant && !rule.projectReviewRequired) return {needsReview:false};
    return {needsReview:true,version:reviewVersion(rule,grant)};
  }
  async save(input) {
    if(this.stopping) throw new Error('工作台正在退出，未保存规则。');
    this.assertFresh();
    if (!input || typeof input!=='object') throw new Error('请填写自动化规则。');
    const original=input.id?this.get(input.id):null;
    if(original && input.editVersion!==undefined && input.editVersion!==editVersion(original))
      throw new Error('规则已变化，未覆盖新设置。请保留需要的修改，关闭编辑器后重新打开规则核对。');
    const name=typeof input.name==='string'?input.name.trim():'';
    if (!name || name.length>80) throw new Error('请填写 1 至 80 字的规则名称。');
    const workflow=workflowOf(Object.hasOwn(input,'workflow')?input.workflow:original?.workflow);
    const goalInput=Object.hasOwn(input,'goal')?input.goal:original?.goal;
    if(goalInput!=null && !workflow) throw new Error('持续目标需要绑定工作流。');
    const goal=goalInput==null?null:normalizeGoal(goalInput,!input.enabled && original?0:this.now());
    let costApproval;
    if(goal?.maxCost!=null) {
      if(!goal.allowMetered || goal.version!==2 || typeof this.approveCost!=='function' || typeof this.consumeCost!=='function')
        throw new Error('自动化来源不能确认金额上限，请使用动作预算。');
      if(original?.costClaim) throw new Error('本次计费授权已经占用，请重新核对目标创建新规则。');
    }
    const codexReservePercent=codexReserveOf(Object.hasOwn(input,'codexReservePercent')?input.codexReservePercent:original?.codexReservePercent);
    const recoveryPolicy=normalizeRecoveryPolicy(Object.hasOwn(input,'recoveryPolicy')?input.recoveryPolicy:original?.recoveryPolicy,
      id=>this.store.hasProvider(id));
    if (!workflow && (typeof input.roleId!=='string' || !input.roleId)) throw new Error('请选择负责职位。');
    if (input.enabled!==undefined && typeof input.enabled!=='boolean') throw new Error('请选择规则状态。');
    const enabled=input.enabled ?? original?.enabled ?? true;
    const schedule=scheduleOf(input.schedule);
    const command=commandOf(input.command);
    if (workflow && command) throw new Error('一条规则只能绑定一种任务来源。');
    const acceptance=workflow?null:normalizeAcceptance(Object.hasOwn(input,'acceptance')?input.acceptance:original?.acceptance);
    const deliveryDirectory=Object.hasOwn(input,'deliveryDirectory')?input.deliveryDirectory:original?.deliveryDirectory;
    if(deliveryDirectory!=null && (typeof deliveryDirectory!=='string' || !path.isAbsolute(deliveryDirectory) ||
      deliveryDirectory.includes('\0') || process.platform==='win32' && !/^[a-z]:[\\/]/i.test(deliveryDirectory))) {
      throw new Error('请选择交付记录的本机保存目录。');
    }
    const sameOutput=deliveryDirectory && projectKey(original?.deliveryDirectory)===projectKey(deliveryDirectory);
    const selectedGrant=sameOutput?null:deliveryGrant(deliveryDirectory);
    // A paused rule can be renamed while its disk is offline. Never rebind
    // it implicitly by editing a label or resolving a newly redirected path.
    const keep=!enabled && original && original.project===input.project && !input.projectReview;
    const project=keep?original.project:await checkedProject(input.project);
    const projectGrant=keep?original.projectGrant:automationGrant(project);
    if(!keep && original) {
      const samePath=projectKey(original.project)===projectKey(project);
      if(!samePath && projectKey(original.project)===projectKey(input.project)) throw projectChanged();
      if(samePath && (original.projectGrant!==projectGrant || original.projectReviewRequired)) {
        if(input.projectReview?.confirmed!==true || input.editVersion!==editVersion(original) ||
            input.projectReview.version!==reviewVersion(original,projectGrant)) throw projectChanged();
      }
    }
    const outputGrant=sameOutput?deliveryPermission(input,original,deliveryDirectory):selectedGrant;
    let text=workflow?(original?.text || ''):command && !input.text?'':checkedText(input.text);
    let workflowName=original?.workflowName || '';
    if (enabled || !original || goal?.maxCost!=null) {
      const prepared=await this.resolve({text,roleId:input.roleId,command,workflow,project});
      text=prepared.text;
      if (prepared.workflow) workflowName=prepared.workflow.name;
      if(goal?.maxCost!=null) {
        costApproval=this.approveCost(prepared.workflow,goal);
        if(typeof costApproval!=='string' || !/^[a-f0-9]{64}$/.test(costApproval) || costApproval!==input.costApproval)
          throw new Error('无法确认本次计费授权，请重新预览模型、费用与目标。');
      }
    }
    const prior=original?this.get(original.id):null;
    if(this.stopping) throw new Error('工作台正在退出，未保存规则。');
    if(prior?.costClaim || costApproval && prior!==original) throw new Error('计费授权已变化或占用，请重新核对。');
    if(prior!==original) throw new Error('规则已变化，请刷新后重新核对。');
    if(!keep) assertAutomationProject(project,projectGrant);
    if(input.deliveryReview && outputGrant!==deliveryGrant(deliveryDirectory))
      throw deliveryChanged();
    if (enabled) this.store.assertProjectAvailable?.(project);
    const stamp=this.now();
    const same=prior && prior.enabled===enabled && JSON.stringify(prior.schedule)===JSON.stringify(schedule);
    const nextAt=enabled?(same && prior.nextAt!=null?prior.nextAt:nextTime(schedule,stamp)):null;
    if(enabled) checkGoalWindow(goal,stamp,nextAt);
    let history=prior?.history || [];
    if (prior && prior.project!==project) {
      // Freeze the legacy attribution in the same write that changes the rule project.
      history=history.map(entry=>{
        if (entry.project!=null) return entry;
        const pendingProject=prior.pending?.occurrence===entry.occurrence?prior.pending.project:undefined;
        return {...entry,project:pendingProject ?? prior.project};
      });
    }
    const rule={id:prior?.id || randomUUID(),createdAt:prior?.createdAt || stamp,updatedAt:stamp,name,project,projectGrant,roleId:workflow?'':input.roleId,text,command,acceptance,schedule,enabled,
      ...(keep && original.projectReviewRequired?{projectReviewRequired:true}:{}),
      ...(deliveryDirectory?{deliveryDirectory,deliveryGrant:outputGrant}:{}),
      ...(workflow?{workflow,workflowName}:{}),
      ...(goal?{goal}:{}),...(costApproval?{costApproval}:{}),
      ...(recoveryPolicy?{recoveryPolicy}:{}),
      ...(codexReservePercent!==null?{codexReservePercent}:{}),
      zone:Intl.DateTimeFormat().resolvedOptions().timeZone,nextAt,
      pending:prior?.pending || null,history};
    if(rule.pending && assignmentChanged(prior,rule)) rule.pending={...rule.pending,superseded:true};
    if(costApproval && prior?.costApproval!==costApproval) this.consumeCost(costApproval,input.costTicket);
    this.put(rule);
    return this.present(rule);
  }
  toggle(id,enabled) {
    this.assertFresh();
    if (typeof enabled!=='boolean') throw new Error('请选择启用或暂停。');
    const rule=this.get(id);
    if (enabled===rule.enabled) return this.present(rule);
    if(enabled && rule.projectReviewRequired) throw projectChanged();
    if(enabled) assertAutomationProject(rule.project,rule.projectGrant);
    if (enabled && rule.workflow) {
      return this.resolve(rule).then(() => {
        if(this.get(id)!==rule) throw new Error('规则已变化，请刷新后重新核对。');
        return this.applyToggle(rule,enabled);
      });
    }
    if (enabled) checkRole(this.store,rule.roleId);
    return this.applyToggle(rule,enabled);
  }
  applyToggle(rule,enabled) {
    if(enabled && this.stopping) throw new Error('工作台正在退出，未启用规则。');
    if(enabled && rule.costClaim) throw new Error('本次计费授权已使用，不能再次启用。');
    if(enabled) {
      if(rule.projectReviewRequired) throw projectChanged();
      assertAutomationProject(rule.project,rule.projectGrant);
      this.store.assertProjectAvailable?.(rule.project);
    }
    const stamp=this.now();
    const next={...rule,enabled,updatedAt:stamp,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,nextAt:enabled?nextTime(rule.schedule,stamp):null};
    if(enabled) checkGoalWindow(rule.goal,stamp,next.nextAt);
    this.put(next);
    return this.present(next);
  }
  pauseWorkflow(id) {
    this.pauseMatching(rule=>rule.workflow?.id===id);
  }
  pausePackEntries(pack) {
    const plugins=new Set(pack.pluginIds),flows=new Set(pack.workflowIds);
    this.pauseMatching(rule=>plugins.has(rule.command?.pluginId) || flows.has(rule.workflow?.id));
  }
  pauseMatching(matches) {
    const rules=this.pausedRules(matches);
    if (rules) this.write(rules);
  }
  pausedRules(matches) {
    const affected=this.rules.filter(rule=>rule.enabled && matches(rule));
    if (!affected.length) return null;
    const paused=new Set(affected.map(rule=>rule.id)),stamp=this.now();
    return this.rules.map(rule=>paused.has(rule.id)?{...rule,enabled:false,nextAt:null,updatedAt:stamp}:rule);
  }
  projectRemovalSettings(project) {
    this.assertFresh();
    const key=projectKey(project);
    const matches=rule=>Boolean(key && projectKey(rule.project)===key);
    if (this.rules.some(rule=>matches(rule) && (this.inFlight.has(rule.id) || this.busy(rule)))) {
      throw new Error('该项目的自动化正在派活或执行，请结束后再删除。');
    }
    const rules=this.pausedRules(matches);
    return rules?[setting,rules]:null;
  }
  remove(id) {
    this.assertFresh();
    const rule=this.get(id);
    if (this.busy(rule)) throw new Error('此规则正在派活或执行，请完成或停止关联任务后再删除。');
    this.write(this.rules.filter(item=>item.id!==id),unlinkedSetting(this.store,rule,this.now()));
    return true;
  }
  append(rule,entry) {
    const history=[{...entry,project:rule.project},...rule.history];
    const tail=history.slice(historyLimit);
    const retained=history.slice(0,historyLimit),retired=[];
    for(const item of tail) (live(this.actual(item).state)?retained:retired).push(item);
    return {history:retained,archive:retired.length?unlinkedSetting(this.store,rule,this.now(),retired):undefined};
  }
  findReceipt(id,occurrence) {
    for (const thread of this.store.threads?.loaded?.() || this.store.threads?.values() || []) {
      const run=thread.runs.find(run=>run.source?.kind==='automation' && run.source.id===id && run.source.occurrence===occurrence);
      if (run) return {threadId:thread.id,runId:run.id};
    }
    return null;
  }
  recordResult(id,occurrence,ids,result,state=ids?'queued':'failed',directoryChanged=false) {
    const rule=this.get(id);
    if (rule.pending?.occurrence!==occurrence) return;
    const history=rule.history.map(entry=>entry.occurrence!==occurrence?entry:{...entry,state,
      project:entry.project ?? rule.pending.project ?? rule.project,
      threadId:ids?.threadId || '',runId:ids?.runId || '',error:'',...result});
    this.put({...rule,pending:null,history,...(directoryChanged?{enabled:false,nextAt:null,projectReviewRequired:true}:{})});
  }
  async quotaSkip(id,reserve) {
    const controller=new AbortController();
    this.quotaReads.set(id,controller);
    try {
      return await checkCodexQuota(this.readCodexQuota,controller.signal,reserve);
    } finally {
      this.quotaReads.delete(id);
    }
  }
  dispatchBlock(id,pending) {
    this.assertFresh();
    if (this.stopping) return '工作台正在退出，本次已跳过，可重试。';
    const rule=this.get(id);
    if (rule.pending?.occurrence!==pending.occurrence) return '触发记录已变化，未再次派发。';
    if (rule.pending.superseded) return '规则的计划、项目、任务或授权已变化，本次已跳过。';
    if(expiredGoal(pending.goal,this.now()) || expiredGoal(rule.goal,this.now())) return expiredMessage;
    if(pending.goal?.maxCost!=null && (!rule.costApproval || rule.costApproval!==pending.costApproval ||
        rule.costClaim!==pending.occurrence)) return '本次计费授权不匹配，未派发。';
    if (scheduled(pending) && (!rule.enabled || rule.pending.revoked)) return '规则已暂停，本次已跳过，可重试。';
    return '';
  }
  deliver(id,pending) {
    if (this.inFlight.has(id)) return this.inFlight.get(id);
    const work=Promise.resolve().then(async()=>{
      let ids=this.findReceipt(id,pending.occurrence);
      if (this.rules.find(rule=>rule.id===id)?.pending?.occurrence!==pending.occurrence) return ids;
      const reserve=pending.codexReservePercent;
      if (!ids) {
        const assertDispatch=resolvedProject=>{
          const blocked=this.dispatchBlock(id,pending);
          if(blocked) throw new Error(blocked);
          if(resolvedProject!==undefined && projectKey(resolvedProject)!==projectKey(pending.project)) throw projectChanged();
          const rule=this.get(id);
          if(rule.projectReviewRequired || rule.projectGrant!==pending.projectGrant) throw projectChanged();
          assertAutomationProject(pending.project,pending.projectGrant);
        };
        try {
          assertDispatch();
          const project=await checkedProject(pending.project);
          assertDispatch(project);
          const {text,pluginVersion,commandName,workflow,packId,packVersion}=await this.resolve({...pending,project});
          const source={kind:'automation',id,name:pending.name,occurrence:pending.occurrence,projectGrant:pending.projectGrant};
          if(pending.costApproval) source.costApproval=pending.costApproval;
          if (reserve!=null) source.codexReservePercent=reserve;
          if (pending.deliveryDirectory) Object.assign(source,{
            deliveryDirectory:pending.deliveryDirectory,deliveryGrant:pending.deliveryGrant ?? null});
          if (pending.trigger) Object.assign(source,{trigger:pending.trigger,at:pending.at});
          if (pending.recoveryPolicy) source.recoveryPolicy=pending.recoveryPolicy;
          if (pending.command) Object.assign(source,{pluginId:pending.command.pluginId,commandId:pending.command.commandId,pluginVersion,commandName});
          if (workflow) Object.assign(source,{workflowId:workflow.id,workflowName:workflow.name});
          if (packId) Object.assign(source,{packId,packVersion});
          const acceptance=workflow?workflow.acceptance:pending.acceptance;
          if (acceptance) source.acceptance=acceptance;
          ids=this.findReceipt(id,pending.occurrence);
          if (!ids && reserve!=null) {
            assertDispatch();
            const quota=await this.quotaSkip(id,reserve);
            ids=this.findReceipt(id,pending.occurrence);
            if (!ids && quota) {
              // An aborted quota read already has its own precise receipt.
              // There is no dispatch to authorize during shutdown.
              if(!this.stopping) assertDispatch();
              this.recordResult(id,pending.occurrence,null,quota,'skipped');
              return null;
            }
          }
          if (!ids) {
            assertDispatch();
            // Keep project and quota checks, manual requests and durable receipts
            // ahead of the cooldown. The existing timer owns the next probe.
            let cooling=false;
            try {cooling=routingCooldown(this.store,this.get(id),pending,this.now());}
            catch { /* Stale or unreadable history is not evidence to skip a scheduled task. */ }
            if(cooling) {
              this.recordResult(id,pending.occurrence,null,{error:routingMessage},'skipped');
              return null;
            }
            // The engine also checks after its asynchronous project lookup,
            // before recording the new run. This function is never persisted.
            ids=await this.dispatch({project,text,roleId:pending.roleId,source,assertDispatch,
              ...(workflow?{workflow}:{}),...(pending.goal?{goal:pending.goal}:{})});
          }
          if (typeof ids?.threadId!=='string' || !ids.threadId || typeof ids?.runId!=='string' || !ids.runId) throw new Error('调度器没有返回任务记录。');
        } catch (error) {
          if(this.conflict(error)) throw error;
          ids=this.findReceipt(id,pending.occurrence);
          if (!ids) {
            const blocked=this.dispatchBlock(id,pending);
            if(blocked) {
              this.recordResult(id,pending.occurrence,null,{error:blocked},'skipped');
              return null;
            }
            this.recordResult(id,pending.occurrence,null,{error:message(error)},'failed',error.code==='AUTOMATION_PROJECT_CHANGED');
            throw error;
          }
        }
      }
      this.recordResult(id,pending.occurrence,ids);
      return ids;
    }).finally(()=>this.inFlight.delete(id));
    this.inFlight.set(id,work);
    return work;
  }
  reserve(rule,trigger,at,occurrence,nextAt=rule.nextAt) {
    checkGoalWindow(rule.goal,this.now(),at);
    nextAt=futureSlot(rule.goal,nextAt);
    if(rule.costClaim || rule.goal?.maxCost!=null && (!rule.costApproval || !rule.goal.allowMetered))
      throw new Error('目标计费授权已使用或缺失，不能再次运行。');
    const entry={occurrence,at,trigger,state:'dispatching',threadId:'',runId:'',error:''};
    const pending={occurrence,trigger,at,name:rule.name,project:rule.project,projectGrant:rule.projectGrant,roleId:rule.roleId,text:rule.text,command:rule.command,acceptance:rule.acceptance || null,
      ...(rule.costApproval?{costApproval:rule.costApproval}:{}),
      ...(rule.deliveryDirectory?{deliveryDirectory:rule.deliveryDirectory,deliveryGrant:rule.deliveryGrant ?? null}:{}),
      ...(rule.codexReservePercent!=null?{codexReservePercent:rule.codexReservePercent}:{}),
      ...(rule.workflow?{workflow:structuredClone(rule.workflow)}:{}),...(rule.goal?{goal:structuredClone(rule.goal)}:{}),
      ...(rule.recoveryPolicy?{recoveryPolicy:structuredClone(rule.recoveryPolicy)}:{})};
    // Keep the delivery key and its original inputs durable before the engine can create a thread.
    const {history,archive}=this.append(rule,entry);
    this.put({...rule,nextAt,pending,history,...(rule.costApproval?{costClaim:occurrence,nextAt:null}:{})},archive);
    return this.deliver(rule.id,pending);
  }
  async run(id) {
    if (this.stopping) throw new Error('工作台正在退出。');
    this.assertFresh();
    const rule=this.get(id);
    if(rule.projectReviewRequired) throw projectChanged();
    this.store.assertProjectAvailable?.(rule.project);
    if (this.busy(rule) || this.inFlight.has(id)) throw new Error('这条规则的上一次运行还未结束。');
    return this.reserve(rule,'manual',this.now(),'manual:'+randomUUID());
  }
  async tick() {
    if (this.stopping || this.stale) return;
    try {
      this.assertFresh();
      await this.pollRules();
    } catch(error) {
      if(!this.conflict(error)) throw error;
    }
  }
  async pollRules() {
    const work=[];
    // A later reservation can fail synchronously after an earlier one was
    // scheduled. Still observe and drain every task from this tick.
    try {this.collectDue(work);}
    finally {await Promise.allSettled(work);}
  }
  collectDue(work) {
    const stamp=this.now();
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    for (const stored of this.rules) {
      let rule=this.get(stored.id);
      if (rule.pending && !this.inFlight.has(rule.id)) {
        const {occurrence}=rule.pending;
        const receipt=this.findReceipt(rule.id,occurrence);
        if (receipt) {
          // Reconcile an accepted run before deciding whether it overlaps the new due time.
          this.recordResult(rule.id,occurrence,receipt);
          rule=this.get(rule.id);
        } else if (expiredGoal(rule.pending.goal,stamp) || expiredGoal(rule.goal,stamp)) {
          this.recordResult(rule.id,occurrence,null,{error:expiredMessage},'skipped');
          rule=this.get(rule.id);
        } else if (occurrence.startsWith('schedule:') && rule.enabled && rule.nextAt!=null && rule.nextAt<=stamp) {
          // An old timer was reserved, but never delivered. Only the newest missed slot should run.
          const history=rule.history.map(entry=>entry.occurrence===occurrence?{...entry,
            project:entry.project ?? rule.pending.project ?? rule.project,state:'skipped',error:'已由恢复后的最近一次计划替代。'}:entry);
          rule={...rule,pending:null,history};
          this.put(rule);
        }
      }
      if(expiredGoal(rule.goal,stamp)) {
        if(rule.enabled) {
          // Reconcile a durable receipt first. When offline across several
          // slots, show at most the last eligible missed occurrence. Never
          // invent an occurrence at or after the user's absolute deadline.
          let history=rule.history,archive;
          if(!rule.pending && rule.schedule.type!=='manual' && Number.isSafeInteger(rule.nextAt) &&
              !expiredGoal(rule.goal,rule.nextAt)) {
            const at=latestDue(rule.schedule,rule.nextAt,rule.goal.deadline-1);
            const occurrence='schedule:'+at;
            if(!history.some(item=>item.occurrence===occurrence))
              ({history,archive}=this.append(rule,{occurrence,at,trigger:'schedule',state:'skipped',threadId:'',runId:'',error:expiredMessage}));
          }
          this.put({...rule,enabled:false,nextAt:null,updatedAt:stamp,history},archive);
        }
        continue;
      }
      if (rule.pending) work.push(this.deliver(rule.id,rule.pending));
      if (!rule.enabled || rule.schedule.type==='manual' || rule.costClaim) continue;
      if (rule.schedule.type!=='interval' && rule.zone && rule.zone!==zone) {
        rule={...rule,zone,nextAt:futureSlot(rule.goal,nextTime(rule.schedule,stamp))};
        this.put(rule);
      }
      if (!Number.isFinite(rule.nextAt) || rule.nextAt>stamp) continue;
      const due=latestDue(rule.schedule,rule.nextAt,stamp);
      const next=futureSlot(rule.goal,nextTime(rule.schedule,due));
      const occurrence='schedule:'+due;
      if (this.busy(rule) || this.inFlight.has(rule.id)) {
        const skipped={occurrence,at:due,trigger:'schedule',state:'skipped',threadId:'',runId:'',error:overlapMessage};
        const {history,archive}=this.append(rule,skipped);
        this.put({...rule,nextAt:next,history},archive);
      } else work.push(this.reserve(rule,'schedule',due,occurrence,next));
    }
  }
  arm() {
    clearTimeout(this.timer);
    if (!this.started || this.stopping || this.stale) return;
    const next=this.rules.reduce((min,rule)=>{
      if(!rule.enabled) return min;
      const deadline=rule.goal?(Number.isSafeInteger(rule.goal.deadline)?rule.goal.deadline:this.now()):Infinity;
      return Math.min(min,rule.nextAt || Infinity,deadline);
    },Infinity);
    if (!Number.isFinite(next)) return;
    // Periodic recalculation handles a clock adjustment while the app is in the tray.
    this.timer=setTimeout(()=>this.backgroundTick(),Math.max(50,Math.min(minute,next-this.now())));
    this.timer.unref?.();
  }
  backgroundTick() {
    this.tick().catch(error=>console.error('自动化调度失败',message(error))).finally(()=>this.arm());
  }
  start() {
    if (this.started) return;
    this.started=true;
    this.stopping=false;
    this.backgroundTick();
  }
  async stop() {
    this.started=false;
    this.stopping=true;
    clearTimeout(this.timer);
    for (const controller of this.quotaReads.values()) controller.abort();
    await Promise.allSettled([...this.inFlight.values()]);
  }
}

module.exports={Automations};
