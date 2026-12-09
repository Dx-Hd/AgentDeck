'use strict';

const {isDeepStrictEqual}=require('node:util');
const {contextView}=require('./session-context.cjs');
const {requestedProfile}=require('./step-retry.cjs');

const contextKeys=['contextUsage','canCompact','compactSupportKnown','compaction'];
const stepKeys=['output','diff','detail','sessionId','model','effort','confirmedModel','confirmedEffort','files','requestedProfile','supplementSubmissions',...contextKeys];
const stepKey=(runId,stepId)=>JSON.stringify([runId,stepId]);

function values(source,keys) {
  const result={};
  for(const key of keys) if(source[key]!==undefined) {
    const value=source[key];
    result[key]=value && typeof value==='object'?structuredClone(value):value;
  }
  return result;
}

function changes(before,after,keys,allowAppend=false) {
  const result={};
  for(const key of keys) {
    if(isDeepStrictEqual(before[key],after[key])) continue;
    const previous=before[key],value=after[key];
    if(value===undefined) (result.unset ||= []).push(key);
    else if(allowAppend && (key==='output' || key==='diff') && typeof previous==='string' &&
        typeof value==='string' && value.startsWith(previous)) {
      (result.append ||= {})[key]={from:previous.length,text:value.slice(previous.length)};
    } else (result.set ||= {})[key]=value;
  }
  return result;
}

function sessionInfo(key) {
  try {
    const tuple=JSON.parse(key);
    if(Array.isArray(tuple) && tuple.length===3 && tuple.every(v=>typeof v==='string') && tuple[1] && tuple[2]) {
      const [proposalId,provider,sessionId]=tuple;
      return {proposalId,provider,sessionId};
    }
  } catch { /* Unknown archive metadata is not a public CLI session. */ }
  return null;
}

// A single renderer holds a cursor. Retain only live step fields from the
// last response. Completed outputs and diffs stay exclusively in the store.
class StreamDetail {
  constructor(thread,full,cursor) {
    this.thread=thread;
    this.cursor=cursor;
    this.active=new Map();
    this.pending=new Set();
    this.sessions=new Map();
    for(const [ri,run] of full.runs.entries()) {
      if(run.state!=='running') continue;
      for(const [si,step] of run.steps.entries()) {
        if(step.state!=='running') continue;
        this.active.set(stepKey(run.id,step.id),{ri,si,runId:run.id,stepId:step.id,
          attempt:step.attempt || 1,provider:step.provider,proposalId:run.proposalId || '',before:values(step,stepKeys)});
      }
    }
    for(const [key,record] of Object.entries(thread.sessionContexts || {})) {
      if(record) this.sessions.set(key,values(record,contextKeys));
    }
  }

  mark(refs) {
    for(const {runId,stepId} of refs) {
      const key=stepKey(runId,stepId);
      if(!this.active.has(key)) return false;
      this.pending.add(key);
    }
    return true;
  }

  contextChanges() {
    const patches=[],records=this.thread.sessionContexts || {};
    for(const key of new Set([...this.sessions.keys(),...Object.keys(records)])) {
      const before=this.sessions.get(key),after=records[key];
      // Session records are small. Checking all of this selected thread's
      // sessions also catches a role switching sessions twice in one tick.
      if(!before && !after || before && after && contextKeys.every(k=>isDeepStrictEqual(before[k],after[k]))) continue;
      const info=sessionInfo(key);
      if(!info) continue;
      const previous=contextView({sessionContexts:before?{[key]:before}:{}},info,info);
      const next=contextView(this.thread,info,info);
      const diff=changes(previous,next,contextKeys);
      if(Object.keys(diff).length) patches.push({...info,...diff});
      if(after) this.sessions.set(key,values(after,contextKeys)); else this.sessions.delete(key);
    }
    return patches;
  }

  patch(thread) {
    if(this.thread!==thread) return null;
    const entries=[];
    for(const [key,entry] of this.active) {
      const run=thread.runs[entry.ri],step=run?.steps[entry.si];
      if(!step || run.id!==entry.runId || step.id!==entry.stepId || run.state!=='running' ||
        step.state!=='running' || (step.attempt || 1)!==entry.attempt || step.provider!==entry.provider) return null;
      if(!this.pending.has(key)) continue;
      // Do not spread an entire step: original replies and past attempts can
      // be very large. These are the only fields a provider update can change.
      const next=values(step,stepKeys);
      next.requestedProfile=requestedProfile(step);
      Object.assign(next,values(contextView(thread,run,step),contextKeys));
      const diff=changes(entry.before,next,stepKeys,true);
      if(Object.keys(diff).length) entries.push({runId:run.id,stepId:step.id,attempt:entry.attempt,...diff});
      entry.before=next;
    }
    const contexts=this.pending.size?this.contextChanges():[];
    for(const update of contexts) for(const entry of this.active.values()) {
      if(entry.proposalId!==update.proposalId || entry.provider!==update.provider || entry.before.sessionId!==update.sessionId) continue;
      for(const key of update.unset || []) delete entry.before[key];
      Object.assign(entry.before,update.set);
    }
    this.pending.clear();
    return {threadId:thread.id,baseCursor:this.cursor,updatedAt:thread.updatedAt,steps:entries,...(contexts.length?{contexts}:{})};
  }
}

module.exports={StreamDetail};
