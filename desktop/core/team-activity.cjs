'use strict';

const {createHash}=require('node:crypto');
const {projectTeamKey}=require('./project-team.cjs');
const {taskTitle,checklistView,pendingChecks}=require('./final-delivery-view.cjs');
const {getTaskBoard,inactiveGoalDetail}=require('./task-board.cjs');
const {pauseDeadline}=require('./goal-plan.cjs');
const {evidenceRun}=require('./project-evidence-view.cjs');
const {eventDirectory}=require('./event-policy.cjs');

const compact=(value,max=180)=>typeof value==='string'?value.slice(0,max).replace(/\s+/g,' ').trim():'';
const live=state=>state==='running' || state==='queued';
const phases={plan:'规划',summary:'汇总',review:'只读复核',continue:'接力',work:'执行'};

function page(rows,{offset=0,limit=30}={}) {
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>100)
    throw new Error('看板页码或每页数量无效。');
  return {total:rows.length,rows:rows.slice(offset,offset+limit)};
}

function projectFilter(store,project='') {
  if(typeof project!=='string' || project.length>4096 || project && !projectTeamKey(project)) throw new Error('项目筛选条件无效。');
  const expected=projectTeamKey(project);
  const removed=new Set((store.removedProjects || []).map(projectTeamKey));
  // Long archives often have hundreds of threads in just a few workspaces.
  // Cache each path for this query only, never across permission changes.
  const visible=new Map();
  return thread=>{
    const path=thread.project;
    if(visible.has(path)) return visible.get(path);
    const key=projectTeamKey(path);
    const include=!!key && !removed.has(key) && (!expected || key===expected);
    visible.set(path,include);
    return include;
  };
}

function blockerFor(run,isLatest=true) {
  if(live(run.state) || run.state==='cancelled' || run.state==='skipped') return '';
  const inactive=inactiveGoalDetail(run,isLatest);
  if(inactive) return inactive;
  if(run.goal?.state==='paused') return compact(run.goal.reason) || '持续目标等待处理';
  if(run.goal?.state==='unverified') return '持续目标的证据或授权待核对';
  if(run.goal?.state==='passed' && run.goal.files?.length && !run.goal.adoptedAt && !run.goal.retainedAt) return '等待采纳目标草稿';
  if(run.namedDraft?.state==='ready') return '等待采纳具名草稿';
  if(run.parallel?.state==='ready' && !run.parallel.applied) return '等待采纳并行草稿';
  if(run.deliveryCheckPending) return '等待交付证据';
  const checklist=checklistView(run);
  if(checklist?.blocked) return checklist.detail;
  const receipt=run.deliveryChecks?.at(-1);
  if(receipt && receipt.state!=='passed') return compact(receipt.detail) || '等待核对交付';
  if(['failed','interrupted'].includes(run.state)) return compact(run.error) || '等待处理失败或中断';
  const verification=run.verifications?.length && pendingChecks(run,checklist).at(-1);
  if(verification) return compact(verification.error) || '等待复核验证结果';
  if(!checklist && run.verifications?.at(-1)?.state==='unverified') return '验证缺少证据';
  return '';
}

function workspaceLabel(thread,run,step) {
  if(run.goal) return '目标隔离草稿';
  if(run.parallel) return '并行副本 · '+(step.roleName || step.roleId);
  if(run.namedDraft?.directory) return '具名草稿';
  if(run.proposalId) return '网页试改草稿';
  return '原项目 · '+thread.project;
}

function recordedFileCount(step) {
  const count=step.changeEvidence?.fileCount;
  if(Number.isSafeInteger(count) && count>=0) return count;
  if(Array.isArray(step.files)) return new Set(step.files.filter(file=>typeof file==='string' && file)).size;
  return null;
}

function activityRows(thread) {
  const rows=[];
  for(const run of thread.runs || []) {
    const test=run.verifications?.findLast(entry=>entry.state==='running');
    const blocker=blockerFor(run,thread.runs.at(-1)===run);
    if(!blocker && !test && !live(run.state)) continue;
    const steps=run.steps || [];
    const blocked=steps.filter(step=>['failed','interrupted'].includes(step.state));
    const open=steps.filter(step=>live(step.state));
    const visible=open.length?[...open,...blocked]:blocked.length?blocked:steps.length?[steps.at(-1)]:[];
    const hasActive=open.some(item=>item.state==='running');
    for(const step of visible) {
      const verifying=test && !hasActive;
      const startedAt=(verifying?test.startedAt:step.startedAt) || null;
      const state=verifying?'running':blocker?'blocked':step.state;
      const phase=verifying?'验证':pauseDeadline(run)<=Date.now()?'已截止':step.state==='queued'?'排队中':step.goalRepair || step.deliveryRemediation?'返工':
        run.goal?.phase || phases[step.kind] || '执行';
      const operation=verifying?'运行 '+(test.scriptId || '浏览器验证'):compact(step.detail) || phase;
      rows.push({threadId:thread.id,runId:run.id,stepId:step.id,project:thread.project,title:taskTitle(thread,run),
        roleId:step.roleId,roleName:compact(step.roleName,60) || step.roleId || '未记录职位',state,phase,operation,
        workspace:workspaceLabel(thread,run,step),fileCount:recordedFileCount(step),blocker:compact(step.error) || blocker ||
          (run.waitingForProject?'等待项目释放':step.state==='queued' && step.dependsOn?.some(id=>!steps.some(prior=>prior.id===id && prior.state==='completed'))?'等待前置步骤':''),
        startedAt,finishedAt:verifying?null:step.finishedAt || run.finishedAt || null,
        provider:compact(step.provider,80),model:compact(step.confirmedModel,120)});
    }
  }
  return rows;
}

function activityLog(store,request) {
  const thread=store.threads.get(request.threadId);
  if(!thread || !projectFilter(store,request.project)(thread)) throw new Error('所选项目中没有该任务。');
  const run=thread.runs.find(item=>item.id===request.runId);
  const step=run?.steps?.find(item=>item.id===request.stepId);
  if(!step) throw new Error('所选任务中没有该步骤。');
  const fields=[step.detail,step.error,step.output || step.rawOutput];
  const receipt=run.verifications?.findLast(item=>item.state==='running' || item.id===step.preReviewVerificationId);
  if(receipt && (step.kind==='review' || step===run.steps.at(-1))) fields.push(receipt.log);
  const max=12000;
  const present=fields.filter(value=>typeof value==='string' && value);
  const joined=present.map(value=>value.slice(-max)).join('\n');
  return {text:joined.slice(-max),truncated:joined.length>max || present.some(value=>value.length>max)};
}

function summaryBoard(thread) {
  // Use the task board's exact state rules, but never parse a complete test
  // transcript just to count work. The individual task still owns its receipt.
  const runs=thread.runs.map(run=>!run.verifications?.length?run:Object.create(run,{verifications:{
    value:run.verifications.map(record=>record && Object.create(record,{log:{value:''}})),
  }}));
  return getTaskBoard([Object.create(thread,{runs:{value:runs}})]).map(row=>({
    threadId:row.threadId,runId:row.runId,stepId:row.stepId,status:row.status,title:row.title,
    reason:compact(row.reason || row.detail),updatedAt:row.updatedAt,
  }));
}

function projectSummary(project) {
  return {id:createHash('sha256').update(projectTeamKey(project)).digest('hex').slice(0,24),
    project,running:0,queued:0,attention:0,review:0,adopt:0,waiting:0,pending:0,high:0,
    roles:new Set(),blocker:null,updatedAt:0};
}

function* matchingThreads(store,selected) {
  const {threads}=store;
  if(!threads.cold) {
    for(const thread of threads.values()) if(selected(thread)) yield thread;
    return;
  }
  for(const id of threads.keys()) {
    const header=threads.cold?.get(id);
    if(header && !selected(header)) continue;
    const thread=header && threads.read?threads.read(id):threads.get(id);
    if(thread && selected(thread)) yield thread;
  }
}

class ActivityIndex {
  constructor(store) {
    this.store=store;
    this.cache=new Map();
    this.notices=new Map();
  }
  invalidate(thread) {
    if(thread) this.cache.delete(typeof thread==='string'?thread:thread.id);
    else this.cache.clear();
    this.metrics?.invalidate(thread);
  }
  entry(thread) {
    const revision=this.store.journal?.known?.get(thread.id) ?? null;
    let entry=this.cache.get(thread.id);
    const now=Date.now();
    // A paused worker emits no revision at its deadline. Keep the cached
    // presentation only while the clock stays between the same two deadlines.
    if(!entry || entry.revision!==revision || entry.at!==thread.updatedAt || entry.project!==thread.project || entry.length!==thread.runs?.length ||
        now<entry.from || now>=entry.until) {
      const runs=thread.runs.map(run=>evidenceRun(thread,run));
      const view=Object.create(thread,{runs:{value:runs}});
      let from=-Infinity,until=Infinity;
      for(const run of runs) {
        const deadline=pauseDeadline(run);
        if(deadline<=now) from=Math.max(from,deadline);
        else until=Math.min(until,deadline);
      }
      entry={revision,at:thread.updatedAt,project:thread.project,length:thread.runs.length,rows:activityRows(view),view,from,until};
      if(this.cache.size>=1000 && !this.cache.has(thread.id)) this.cache.delete(this.cache.keys().next().value);
      this.cache.set(thread.id,entry);
    }
    return entry;
  }
  projects(query,selected) {
    const grouped=new Map(),threads=[];
    const ensure=project=>{
      const key=projectTeamKey(project);
      if(!grouped.has(key)) grouped.set(key,projectSummary(project));
      return grouped.get(key);
    };
    for(const project of this.store.selectedProjects || []) if(selected({project})) ensure(project);
    for(const thread of matchingThreads(this.store,selected)) {
      threads.push(thread);
      const group=ensure(thread.project),entry=this.entry(thread);
      group.updatedAt=Math.max(group.updatedAt,thread.updatedAt || 0);
      entry.board??=summaryBoard(entry.view);
      for(const row of entry.board) {
        group[row.status]++;
        if(!live(row.status) && (!group.blocker || row.updatedAt>group.blocker.updatedAt)) group.blocker=row;
      }
      const waiting=new Set();
      for(const row of entry.rows) {
        if(row.state==='running' && row.roleId) group.roles.add(row.roleId);
        if(live(row.state) && row.blocker) waiting.add(row.runId);
      }
      group.waiting+=waiting.size;
    }
    if(this.store.db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='event_inbox_v1'").get()) {
      const columns=new Set(this.store.db.prepare("PRAGMA table_info(event_inbox_v1)").all().map(row=>row.name));
      const high=columns.has('priority')?"priority='high'":"rule='failed-check'";
      const directory=columns.has('directory')?',directory':'';
      const pending=this.store.db.prepare(`SELECT projectKey${directory},COUNT(*) AS pending,SUM(${high}) AS high
        FROM event_inbox_v1 WHERE state='pending' AND projectKey IN (SELECT value FROM json_each(?)) GROUP BY projectKey${directory}`);
      for(const row of pending.all(JSON.stringify([...grouped.keys()]))) {
        const group=grouped.get(row.projectKey);
        if(directory && (!row.directory || eventDirectory(group.project,row.projectKey)!==row.directory)) continue;
        group.pending=row.pending;
        group.high=row.high;
      }
    }
    const items=[...grouped.values()];
    for(const row of items) {
      row.todo=row.attention+row.review+row.adopt+row.pending;
      row.roles=row.roles.size;
    }
    items.sort((a,b)=>b.high-a.high || b.todo-a.todo || b.waiting-a.waiting ||
      b.running-a.running || b.updatedAt-a.updatedAt || a.id.localeCompare(b.id));
    const result=page(items,query);
    const visible=new Set(result.rows.map(row=>projectTeamKey(row.project)));
    const pageThreads=threads.filter(thread=>visible.has(projectTeamKey(thread.project)));
    // Efficiency imports page/projectFilter from this module. Instantiate it
    // lazily and share its exact evidence, duration and cost accounting rules.
    this.metrics??=new (require('./efficiency.cjs').EfficiencyIndex)({removedProjects:[]});
    this.metrics.store.threads=pageThreads;
    const report=this.metrics.query({groupBy:'project',limit:100});
    this.metrics.store.threads=[];
    const byProject=new Map(report.rows.map(row=>[projectTeamKey(row.label),row]));
    for(const row of result.rows) row.metrics=byProject.get(projectTeamKey(row.project)) || null;
    return result;
  }
  query(query={},now=Date.now()) {
    const selected=projectFilter(this.store,query.project);
    if(query.view==='projects') return this.projects(query,selected);
    const rows=[];
    for(const thread of matchingThreads(this.store,selected)) {
      const entry=this.entry(thread);
      for(const row of entry.rows) rows.push(row);
    }
    rows.sort((left,right)=>Number(Boolean(right.blocker))-Number(Boolean(left.blocker)) ||
      (right.startedAt || 0)-(left.startedAt || 0) || String(left.stepId).localeCompare(String(right.stepId)));
    const selectedPage=page(rows,query);
    selectedPage.rows=selectedPage.rows.map(({finishedAt,...row})=>({...row,
      elapsedMs:row.startedAt && (finishedAt || row.state==='running')?Math.max(0,(finishedAt || now)-row.startedAt):null}));
    return selectedPage;
  }
  notice(thread) {
    const run=thread?.runs?.at(-1);
    if(!run || !projectFilter(this.store)(thread)) return;
    const reason=blockerFor(evidenceRun(thread,run));
    if(!reason) {
      if(!live(run.state)) this.notices.delete(thread.id);
      return;
    }
    const key=JSON.stringify([run.id,reason]);
    if(this.notices.get(thread.id)===key) return;
    this.notices.set(thread.id,key);
    return {threadId:thread.id,runId:run.id,project:thread.project,title:taskTitle(thread,run),reason};
  }
}

module.exports={page,projectFilter,matchingThreads,activityRows,activityLog,ActivityIndex,blockerFor};
