'use strict';

const {randomUUID} = require('node:crypto');
const path = require('node:path');
const {directory} = require('./workspace.cjs');
const {normalizeAcceptance} = require('./delivery-check.cjs');
const {automationDeliveryStatus}=require('./delivery-record.cjs');
const {automationDeliveryPreview}=require('./automation-delivery-preview.cjs');
const {normalizeRecoveryPolicy,overview,preserveUnlinked,queryOverview,automaticReviewStatus,preReviewTestStatus,originalReviewStatus,projectKey} = require('./automation-recovery.cjs');
const {checkCodexQuota}=require('./codex-provider.cjs');

const setting = 'automations.v1';
const minute = 60000;
const historyLimit = 40;
const live = state => state === 'queued' || state === 'running' || state === 'dispatching';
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
  constructor({store,dispatch,resolveCommand,resolveWorkflow,readCodexQuota,getRun,onChange=()=>{},now=Date.now}) {
    this.store=store;
    this.dispatch=dispatch;
    this.resolveCommand=resolveCommand;
    this.resolveWorkflow=resolveWorkflow;
    this.readCodexQuota=readCodexQuota;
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
  get(id) {
    const rule=this.rules.find(item=>item.id===id);
    if (!rule) throw new Error('自动化规则不存在。');
    return rule;
  }
  write(rules) {
    this.store.set(setting,rules);
    this.arm();
    this.onChange();
  }
  put(next) {
    const rules=this.rules;
    this.write(rules.some(rule=>rule.id===next.id)?rules.map(rule=>rule.id===next.id?next:rule):[next,...rules]);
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
    const preview=matched?automationDeliveryPreview(run,delivery):{};
    return {...entry,state:run.state,error:run.error || stepError || (entry.state===run.state?entry.error:'') || '',finishedAt:run.finishedAt || null,
      waitingForProject:run.waitingForProject,...delivery,...preview,autoReview:automaticReviewStatus(run),preReviewTest,
      originalReview:matched?originalReviewStatus(run,{...delivery,...preview}):undefined};
  }
  busy(rule) { return Boolean(rule.pending || rule.history.some(entry=>live(this.actual(entry).state))); }
  present(rule) {
    const {pending,zone,...data}=rule;
    const history=rule.history.map(entry=>this.actual(entry,rule));
    return {...data,history,busy:Boolean(pending || history.some(entry=>live(entry.state)))};
  }
  snapshot({overviewLimit=120}={}) {
    const rules=this.rules.map(rule=>this.present(rule));
    const report=overview(this.store,rules,this.now());
    const total=report.entries.length;
    return {rules,overview:{...report,total,truncated:total>overviewLimit,entries:report.entries.slice(0,overviewLimit)}};
  }
  readOverview(query,options) {
    const rules=this.rules.map(rule=>this.present(rule));
    return queryOverview(overview(this.store,rules,this.now()),query,options);
  }
  hasScheduled() { return this.rules.some(rule=>rule.enabled && rule.schedule.type!=='manual'); }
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
  async save(input) {
    if (!input || typeof input!=='object') throw new Error('请填写自动化规则。');
    const original=input.id?this.get(input.id):null;
    const name=typeof input.name==='string'?input.name.trim():'';
    if (!name || name.length>80) throw new Error('请填写 1 至 80 字的规则名称。');
    const workflow=workflowOf(Object.hasOwn(input,'workflow')?input.workflow:original?.workflow);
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
    let project;
    if (!enabled && original && original.project===input.project) project=original.project;
    else project=await checkedProject(input.project);
    let text=workflow?(original?.text || ''):command && !input.text?'':checkedText(input.text);
    let workflowName=original?.workflowName || '';
    if (enabled || !original) {
      const prepared=await this.resolve({text,roleId:input.roleId,command,workflow,project});
      text=prepared.text;
      if (prepared.workflow) workflowName=prepared.workflow.name;
    }
    const prior=original?this.get(original.id):null;
    if (enabled) this.store.assertProjectAvailable?.(project);
    const stamp=this.now();
    const same=prior && prior.enabled===enabled && JSON.stringify(prior.schedule)===JSON.stringify(schedule);
    let history=prior?.history || [];
    if (prior && prior.project!==project) {
      // Freeze the legacy attribution in the same write that changes the rule project.
      history=history.map(entry=>{
        if (entry.project!=null) return entry;
        const pendingProject=prior.pending?.occurrence===entry.occurrence?prior.pending.project:undefined;
        return {...entry,project:pendingProject ?? prior.project};
      });
    }
    const rule={id:prior?.id || randomUUID(),createdAt:prior?.createdAt || stamp,updatedAt:stamp,name,project,roleId:workflow?'':input.roleId,text,command,acceptance,schedule,enabled,
      ...(deliveryDirectory?{deliveryDirectory}:{}),
      ...(workflow?{workflow,workflowName}:{}),
      ...(recoveryPolicy?{recoveryPolicy}:{}),
      ...(codexReservePercent!==null?{codexReservePercent}:{}),
      zone:Intl.DateTimeFormat().resolvedOptions().timeZone,nextAt:same?prior.nextAt:enabled?nextTime(schedule,stamp):null,
      pending:prior?.pending || null,history};
    this.put(rule);
    return this.present(rule);
  }
  toggle(id,enabled) {
    if (typeof enabled!=='boolean') throw new Error('请选择启用或暂停。');
    const rule=this.get(id);
    if (enabled===rule.enabled) return this.present(rule);
    if (enabled && rule.workflow) {
      return this.resolve(rule).then(() => this.applyToggle(this.get(id), enabled));
    }
    if (enabled) checkRole(this.store,rule.roleId);
    return this.applyToggle(rule,enabled);
  }
  applyToggle(rule,enabled) {
    if (enabled) this.store.assertProjectAvailable?.(rule.project);
    const stamp=this.now();
    const next={...rule,enabled,updatedAt:stamp,zone:Intl.DateTimeFormat().resolvedOptions().timeZone,nextAt:enabled?nextTime(rule.schedule,stamp):null};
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
    const key=projectKey(project);
    const matches=rule=>Boolean(key && projectKey(rule.project)===key);
    if (this.rules.some(rule=>matches(rule) && (this.inFlight.has(rule.id) || this.busy(rule)))) {
      throw new Error('该项目的自动化正在派活或执行，请结束后再删除。');
    }
    const rules=this.pausedRules(matches);
    return rules?[setting,rules]:null;
  }
  remove(id) {
    const rule=this.get(id);
    if (this.busy(rule)) throw new Error('此规则正在派活或执行，请完成或停止关联任务后再删除。');
    preserveUnlinked(this.store,rule,this.now());
    this.write(this.rules.filter(item=>item.id!==id));
    return true;
  }
  append(rule,entry) {
    const history=[{...entry,project:rule.project},...rule.history];
    const tail=history.slice(historyLimit);
    if (tail.length) preserveUnlinked(this.store,rule,this.now(),tail.filter(item=>!live(this.actual(item).state)));
    return [...history.slice(0,historyLimit),...tail.filter(item=>live(this.actual(item).state))];
  }
  findReceipt(id,occurrence) {
    for (const thread of this.store.threads?.values() || []) {
      const run=thread.runs.find(run=>run.source?.kind==='automation' && run.source.id===id && run.source.occurrence===occurrence);
      if (run) return {threadId:thread.id,runId:run.id};
    }
    return null;
  }
  recordResult(id,occurrence,ids,result,state=ids?'queued':'failed') {
    const rule=this.get(id);
    if (rule.pending?.occurrence!==occurrence) return;
    const history=rule.history.map(entry=>entry.occurrence!==occurrence?entry:{...entry,state,
      project:entry.project ?? rule.pending.project ?? rule.project,
      threadId:ids?.threadId || '',runId:ids?.runId || '',error:'',...result});
    this.put({...rule,pending:null,history});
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
  dispatchBlock(id,trigger) {
    if (this.stopping) return '工作台正在退出，本次已跳过，可重试。';
    if (trigger==='schedule' && !this.get(id).enabled) return '规则已暂停，本次已跳过，可重试。';
    return '';
  }
  deliver(id,pending) {
    if (this.inFlight.has(id)) return this.inFlight.get(id);
    const work=Promise.resolve().then(async()=>{
      let ids=this.findReceipt(id,pending.occurrence);
      if (this.rules.find(rule=>rule.id===id)?.pending?.occurrence!==pending.occurrence) return ids;
      const reserve=pending.codexReservePercent;
      if (!ids) {
        try {
          const project=await checkedProject(pending.project);
          const {text,pluginVersion,commandName,workflow,packId,packVersion}=await this.resolve({...pending,project});
          const source={kind:'automation',id,name:pending.name,occurrence:pending.occurrence};
          if (reserve!=null) source.codexReservePercent=reserve;
          if (pending.deliveryDirectory) source.deliveryDirectory=pending.deliveryDirectory;
          if (pending.trigger) Object.assign(source,{trigger:pending.trigger,at:pending.at});
          if (pending.recoveryPolicy) source.recoveryPolicy=pending.recoveryPolicy;
          if (pending.command) Object.assign(source,{pluginId:pending.command.pluginId,commandId:pending.command.commandId,pluginVersion,commandName});
          if (workflow) Object.assign(source,{workflowId:workflow.id,workflowName:workflow.name});
          if (packId) Object.assign(source,{packId,packVersion});
          const acceptance=workflow?workflow.acceptance:pending.acceptance;
          if (acceptance) source.acceptance=acceptance;
          if (reserve!=null) {
            ids=this.findReceipt(id,pending.occurrence);
            if (!ids) {
              const blocked=this.dispatchBlock(id,pending.trigger);
              const quota=blocked?null:await this.quotaSkip(id,reserve);
              ids=this.findReceipt(id,pending.occurrence);
              if (!ids) {
                const skip=quota || {error:blocked || this.dispatchBlock(id,pending.trigger)};
                if (skip.error) {
                  this.recordResult(id,pending.occurrence,null,skip,'skipped');
                  return null;
                }
              }
            }
          }
          ids ??= await this.dispatch({project,text,roleId:pending.roleId,source,...(workflow?{workflow}:{})});
          if (typeof ids?.threadId!=='string' || !ids.threadId || typeof ids?.runId!=='string' || !ids.runId) throw new Error('调度器没有返回任务记录。');
        } catch (error) {
          ids=this.findReceipt(id,pending.occurrence);
          if (!ids) { this.recordResult(id,pending.occurrence,null,{error:message(error)}); throw error; }
        }
      }
      this.recordResult(id,pending.occurrence,ids);
      return ids;
    }).finally(()=>this.inFlight.delete(id));
    this.inFlight.set(id,work);
    return work;
  }
  reserve(rule,trigger,at,occurrence,nextAt=rule.nextAt) {
    const entry={occurrence,at,trigger,state:'dispatching',threadId:'',runId:'',error:''};
    const pending={occurrence,trigger,at,name:rule.name,project:rule.project,roleId:rule.roleId,text:rule.text,command:rule.command,acceptance:rule.acceptance || null,
      ...(rule.deliveryDirectory?{deliveryDirectory:rule.deliveryDirectory}:{}),
      ...(rule.codexReservePercent!=null?{codexReservePercent:rule.codexReservePercent}:{}),
      ...(rule.workflow?{workflow:structuredClone(rule.workflow)}:{}),...(rule.recoveryPolicy?{recoveryPolicy:structuredClone(rule.recoveryPolicy)}:{})};
    // Keep the delivery key and its original inputs durable before the engine can create a thread.
    this.put({...rule,nextAt,pending,history:this.append(rule,entry)});
    return this.deliver(rule.id,pending);
  }
  async run(id) {
    if (this.stopping) throw new Error('工作台正在退出。');
    const rule=this.get(id);
    this.store.assertProjectAvailable?.(rule.project);
    if (this.busy(rule) || this.inFlight.has(id)) throw new Error('这条规则的上一次运行还未结束。');
    return this.reserve(rule,'manual',this.now(),'manual:'+randomUUID());
  }
  async tick() {
    if (this.stopping) return;
    const stamp=this.now();
    const zone=Intl.DateTimeFormat().resolvedOptions().timeZone;
    const work=[];
    for (const stored of this.rules) {
      let rule=this.get(stored.id);
      if (rule.pending && !this.inFlight.has(rule.id)) {
        const {occurrence}=rule.pending;
        const receipt=this.findReceipt(rule.id,occurrence);
        if (receipt) {
          // Reconcile an accepted run before deciding whether it overlaps the new due time.
          this.recordResult(rule.id,occurrence,receipt);
          rule=this.get(rule.id);
        } else if (occurrence.startsWith('schedule:') && rule.enabled && rule.nextAt!=null && rule.nextAt<=stamp) {
          // An old timer was reserved, but never delivered. Only the newest missed slot should run.
          const history=rule.history.map(entry=>entry.occurrence===occurrence?{...entry,
            project:entry.project ?? rule.pending.project ?? rule.project,state:'skipped',error:'已由恢复后的最近一次计划替代。'}:entry);
          rule={...rule,pending:null,history};
          this.put(rule);
        }
      }
      if (rule.pending) work.push(this.deliver(rule.id,rule.pending));
      if (!rule.enabled || rule.schedule.type==='manual') continue;
      if (rule.schedule.type!=='interval' && rule.zone && rule.zone!==zone) {
        rule={...rule,zone,nextAt:nextTime(rule.schedule,stamp)};
        this.put(rule);
      }
      if (!Number.isFinite(rule.nextAt) || rule.nextAt>stamp) continue;
      const due=latestDue(rule.schedule,rule.nextAt,stamp);
      const next=nextTime(rule.schedule,due);
      const occurrence='schedule:'+due;
      if (this.busy(rule) || this.inFlight.has(rule.id)) {
        const skipped={occurrence,at:due,trigger:'schedule',state:'skipped',threadId:'',runId:'',error:'上一轮仍在执行，本次已跳过。'};
        this.put({...rule,nextAt:next,history:this.append(rule,skipped)});
      } else work.push(this.reserve(rule,'schedule',due,occurrence,next));
    }
    await Promise.allSettled(work);
  }
  arm() {
    clearTimeout(this.timer);
    if (!this.started || this.stopping) return;
    const next=this.rules.reduce((min,rule)=>rule.enabled && rule.nextAt?Math.min(min,rule.nextAt):min,Infinity);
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
