'use strict';

const {projectTeamKey}=require('./project-team.cjs');
const invalid=()=>new Error('请选择有效的目标日期、状态和页码。');
const live=state=>state==='running' || state==='queued';

function windowFor(period,date,now) {
  if(period==='all') return null;
  if(period==='recent') return {start:now-86400000,end:now+1};
  if(period==='night') {
    const start=new Date(now);
    if(start.getHours()<20) start.setDate(start.getDate()-1);
    start.setHours(20,0,0,0);
    const end=new Date(start);
    end.setDate(end.getDate()+1);
    end.setHours(8,0,0,0);
    return {start:+start,end:+end};
  }
  if(period!=='date' || typeof date!=='string' || !/^\d{4}-\d\d-\d\d$/.test(date)) throw invalid();
  const [year,month,day]=date.split('-').map(Number);
  const start=new Date(year,month-1,day);
  if(start.getFullYear()!==year || start.getMonth()!==month-1 || start.getDate()!==day) throw invalid();
  return {start:+start,end:+new Date(year,month-1,day+1)};
}

function intersects(run,span,now) {
  if(!span) return true;
  const start=run.startedAt || run.createdAt;
  const finish=live(run.goal.state)?now:run.finishedAt || start;
  return Number.isFinite(start) && Number.isFinite(finish) && start<=now && start<span.end && finish>=span.start;
}

function matches(state,run,report) {
  if(state==='all') return true;
  if(require('./goal-plan.cjs').incompleteHistory(run)) return state==='pending';
  const goal=run.goal;
  if(state==='active') return live(goal.state);
  if(live(goal.state)) return false;
  let pending=goal.state!=='cancelled';
  // A recorded pass may still need adoption or have lost its verification
  // evidence. Never use a display label as permission to resume or adopt.
  if(goal.state==='passed' && (goal.adoptedAt || goal.retainedAt || !goal.files?.length))
    pending=report().state!=='passed';
  return state==='pending'?pending:!pending;
}

function reports(engine,project,query,makeReport,now=Date.now()) {
  const {offset=0,limit=5,period='all',state='all',date}=query || {};
  const paged=query && ['offset','limit','period','state','date'].some(key=>Object.hasOwn(query,key));
  if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(limit) || limit<1 || limit>20 ||
      !['all','active','pending','finished'].includes(state) || (date!=null && period!=='date')) throw invalid();
  const span=windowFor(period,date,now);
  // A stationary page can change with no new task event. Use local calendar
  // time for nights and an elapsed 24 h for recent work, including DST.
  let refreshAt=Infinity;
  if(period==='night') refreshAt=new Date(span.end).setHours(20,0,0,0);
  if(period==='date' && span.start>now) refreshAt=span.start;
  if(period==='recent') refreshAt=now+60000;
  const key=projectTeamKey(project),items=[];
  if(key && !engine.store.isProjectRemoved(project)) {
    const {threads}=engine.store;
    // Closed headers exclude goal runs. Select the page before computing
    // expensive checklists, action histories and performance evidence.
    for(const thread of threads.loaded?.() || threads.values()) {
      if(projectTeamKey(thread.project)!==key) continue;
      for(const run of thread.runs) {
        if(!run.goal || !intersects(run,span,now)) continue;
        let cached;
        const report=()=>cached??=makeReport(thread,run);
        if(!matches(state,run,report)) continue;
        const start=run.startedAt || run.createdAt;
        if(period==='recent' && !live(run.goal.state)) {
          // An off-page item still affects the count and current page limit.
          const expiry=(run.finishedAt || start)+86400000+1;
          if(Number.isSafeInteger(expiry) && expiry>now) refreshAt=Math.min(refreshAt,expiry);
        }
        items.push({start,report});
      }
    }
  }
  items.sort((a,b)=>b.start-a.start);
  if(!paged) return items.map(item=>item.report());
  return {rows:items.slice(offset,offset+limit).map(item=>item.report()),offset,limit,total:items.length,
    ...(span?{span}:{}),...(Number.isSafeInteger(refreshAt)?{refreshAt}:{})};
}
module.exports={reports,windowFor,intersects};
