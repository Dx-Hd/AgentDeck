'use strict';

const {isDeepStrictEqual}=require('node:util');
const {historyProjectKey}=require('./history-project-key.cjs');

function summarize(thread) {
  const {id,title,project,createdAt,updatedAt,runs}=thread;
  const first=runs[0];
  const firstRun=first?{id:first.id,createdAt:first.createdAt,state:first.state}:null;
  if(first?.source?.kind==='automation') {
    firstRun.source={kind:'automation',id:first.source.id,name:first.source.name};
  }
  return {id,title,project,searchProjectKey:historyProjectKey(project),createdAt,updatedAt,runCount:runs.length,
    active:runs.some(run=>run.state==='running' || run.state==='queued'),firstRun,
    latestRunState:runs.at(-1)?.state ?? null};
}

class HistoryProjection {
  constructor(store) {
    this.store=store;
    this.rows=new Map();
    this.sorted=null;
    this.loaded=false;
    this.knownWrites=0;
    this.stamp=0;
    // Store.save is also used directly by importers and recovery. Detect those
    // writes without reading bodies or touching every thread on an index hit.
    this.counter=Number.isSafeInteger(store.threads?.revision)?null:store.db?.prepare('SELECT total_changes() AS stamp');
  }
  remember(thread) {
    const previous=this.rows.get(thread.id),next=summarize(thread);
    if(previous && isDeepStrictEqual(next,previous)) return previous;
    this.rows.set(thread.id,next);
    this.sorted=null;
    return next;
  }
  saved(thread) {
    this.knownWrites++;
    this.remember(thread);
  }
  summary(id) {
    const thread=this.store.threads.get(id);
    if(thread) return this.remember(thread);
    if(this.rows.delete(id)) this.sorted=null;
    return null;
  }
  index() {
    const threads=this.store.threads,stamp=threads.revision ?? this.counter?.get().stamp;
    if(!this.loaded || this.rows.size!==threads.size || stamp!==this.stamp+this.knownWrites) {
      for(const id of this.rows.keys()) if(!threads.has(id)) {this.rows.delete(id);this.sorted=null;}
      for(const thread of threads.values()) this.remember(thread);
      this.loaded=true;
    }
    this.stamp=stamp ?? 0;
    this.knownWrites=0;
    if(!this.sorted) {
      // Starting in store order retains the original sidebar order for ties.
      this.sorted=Array.from(threads.keys(),id=>this.rows.get(id))
        .sort((a,b)=>(b.updatedAt ?? b.createdAt ?? 0)-(a.updatedAt ?? a.createdAt ?? 0));
    }
    return this.sorted;
  }
}

module.exports={HistoryProjection};
