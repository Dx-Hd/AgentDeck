'use strict';

const {randomUUID}=require('node:crypto');
const {StreamDetail}=require('./stream-detail.cjs');
const {ActivityIndex,activityLog}=require('./team-activity.cjs');
const {EfficiencyIndex}=require('./efficiency.cjs');
const {automaticReviewStatus,preReviewTestStatus,originalReviewStatus,runningProgress}=require('./automation-recovery.cjs');
const {automationDeliveryStatus}=require('./delivery-record.cjs');
const {automationDeliveryPreview}=require('./automation-delivery-preview.cjs');

function requireThreadId(id) {
  if(typeof id!=='string' || !id || id.length>256) throw new Error('请选择要打开的任务对话。');
}

const projectKey=value=>typeof value==='string'?value.replaceAll('/','\\').replace(/\\+$/,'').toLowerCase():'';

// The automation overview changes on execution and recovery transitions. Text
// streaming in a role's answer has no effect on its history row.
function automationStatus(thread) {
  const rows=[];
  for(const run of thread.runs) {
    if(run.source?.kind!=='automation') continue;
    const step=run.steps.find(item=>item.error) || run.steps.at(-1);
    const test=preReviewTestStatus(run);
    const delivery=automationDeliveryStatus(thread,run);
    const preview=automationDeliveryPreview(run,delivery,thread);
    const originalReview=originalReviewStatus(run,{...delivery,...preview});
    rows.push([run.id,run.state,run.error || '',run.finishedAt,step?.roleId,step?.roleName,step?.error || '',
      runningProgress(run,test,originalReview),run.waitingForProject,run.recovery,run.deliveryRecord,automaticReviewStatus(run),test,originalReview,
      Boolean(run.deliveryChecks?.some(check=>check.state==='failed')),
      preview]);
  }
  return rows.length?JSON.stringify(rows):'';
}

class WorkspaceFeed {
  constructor({engine,globals,automations}) {
    this.engine=engine;
    this.globals=globals;
    this.automations=automations;
    this.revision=0;
    this.activity=new Map();
    this.team=new ActivityIndex(engine.store);
    this.efficiency=new EfficiencyIndex(engine.store);
    this.boardRevision=engine.store.threads.revision;
    this.automationStatus=new Map();
    this.selection=null;
  }
  state() {
    return {revision:this.revision,...this.globals(),threads:this.engine.threadIndex()};
  }
  syncBoard(threadId) {
    const revision=this.engine.store.threads.revision;
    if(revision===this.boardRevision) return;
    // An engine notification identifies exactly one changed thread. Direct
    // saves (import/recovery) can bypass it and keep the same updatedAt.
    const last=this.engine.history?.lastSaved;
    if(!threadId || last?.id!==threadId || last.revision!==revision || revision!==this.boardRevision+1) {
      this.team.invalidate();
      this.efficiency.invalidate();
    }
    this.boardRevision=revision;
  }
  teamActivity(query) {this.syncBoard();return this.team.query(query);}
  activityLog(request) {return activityLog(this.engine.store,request);}
  efficiencyReport(query) {this.syncBoard();return this.efficiency.query(query);}
  detail({threadId}={}) {
    requireThreadId(threadId);
    return {revision:this.revision,thread:this.engine.threadDetail(threadId)};
  }
  selectedDetail({threadId,cursor}={}) {
    requireThreadId(threadId);
    const original=this.engine.store.threads.get(threadId),selection=this.selection;
    const next=randomUUID();
    if(selection && original && selection.thread===original && selection.cursor===cursor) {
      const patch=selection.patch(original);
      if(patch) {
        selection.cursor=next;
        return {revision:this.revision,cursor:next,patch};
      }
    }
    const thread=this.engine.threadDetail(threadId);
    this.selection=thread && original?new StreamDetail(original,thread,next):null;
    if(thread) this.activity.set(threadId,thread.runs.some(run=>run.state==='running' || run.state==='queued'));
    return {revision:this.revision,cursor:next,thread};
  }
  globalChange(globals) {
    this.selection=null;
    return {revision:++this.revision,globals};
  }
  change(threadId,refreshProject,streams) {
    if(typeof threadId!=='string') return this.globalChange(this.globals());
    this.syncBoard(threadId);
    const thread=this.engine.threadSummary(threadId),revision=++this.revision;
    if(!thread) {
      if(this.selection?.thread.id===threadId) this.selection=null;
      this.activity.delete(threadId);this.automationStatus.delete(threadId);
      this.team.notices.delete(threadId);
      return {revision,removedThreadId:threadId};
    }
    const event={revision,thread};
    const original=this.engine.store.threads.get(threadId);
    this.team.invalidate(original);
    const previous=this.activity.get(threadId) || false;
    if(refreshProject || previous!==thread.active) event.refreshProject=refreshProject || thread.project;
    this.activity.set(threadId,thread.active);
    const streaming=Array.isArray(streams) && streams.length>0 && streams.every(item=>typeof item?.runId==='string' && typeof item?.stepId==='string');
    const selection=this.selection;
    if(selection) {
      const project=projectKey(event.refreshProject);
      if(project && project===projectKey(selection.thread.project)) this.selection=null;
      else if(selection.thread.id===threadId && (!streaming || !selection.mark(streams))) this.selection=null;
    }
    if(!streaming) {
      this.efficiency.invalidate(original);
      if(previous && !thread.active) {
        const notice=this.team.notice(original);
        if(notice) event.boardNotice=notice;
      }
      const signature=automationStatus(this.engine.store.threads.get(threadId));
      if(signature!==(this.automationStatus.get(threadId) || '')) {
        this.automationStatus.set(threadId,signature);
        event.globals={automations:this.automations()};
      }
    }
    return event;
  }
}

module.exports={WorkspaceFeed};
