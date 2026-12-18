'use strict';

const {createHash}=require('node:crypto');
const reference=({id,version,scope})=>({id,version,scope});
const sameReference=(left,right)=>!!left && !!right && left.id===right.id && left.version===right.version && left.scope===right.scope;

function sameReferences(left=[],right=[]) {
  return Array.isArray(left) && Array.isArray(right) && left.length===right.length &&
    left.every((ref,index)=>sameReference(ref,right[index]));
}

function contextFor(threadId,run) {
  const criteria=Array.isArray(run.acceptance?.items)?run.acceptance.items.map(item=>item.text):[];
  return {threadId,prompt:[run.prompt,...criteria].join('\n')};
}

function captureExperience(store,project,run,threadId) {
  const records=store.projectExperience;
  if(threadId) records?.bindThread?.(project,threadId);
  const groups=records?.confirmedGroups(project,run.roles,contextFor(threadId,run));
  if(groups?.length) run.experiencePlan=Object.fromEntries(groups.map(([roleId,items])=>[roleId,items.map(reference)]));
  if(records?.maskHistory && run.source?.kind==='aside' && run.source.snapshot?.lastReply) {
    const origin=store.threads.get(run.source.threadId);
    if(!origin || origin.project!==project || !records.matchesThread(records.scope(project),origin.id))
      throw new Error('独立提问的原项目已变化。');
    const prior=origin.runs.find(item=>item.id===run.source.runId)?.steps.findLast(item=>item.state==='completed' && item.output);
    if(prior?.experienceRefs?.length) {
      const safe=historyReader(records,project,[])(prior,prior.output);
      run.source.snapshot.lastReply=safe.length>800?safe.slice(0,800).toWellFormed()+'…（节选）':safe;
    }
  }
}

function historyReader(records,project,refs,provided) {
  return (attempt,text)=>{
    if(!text || typeof text!=='string' || !Array.isArray(attempt?.experienceRefs)) return text;
    for(const ref of attempt.experienceRefs) {
      if(refs.some(active=>sameReference(active,ref))) continue;
      text=records?.maskHistory?.(project,ref,text,provided) ?? '[已隐藏无法核对的历史回复]';
    }
    return text;
  };
}

function userProvided(run,value) {
  return !!value && (run.prompt?.includes(value) ||
    run.supplements?.some(item=>item.mode!=='next' && !item.withdrawnAt && item.text.includes(value)) ||
    run.acceptance?.items?.some(item=>item.text?.includes(value)));
}

const digest=text=>createHash('sha256').update(text).digest('hex');

// Only keep the first position of each literal, never another plaintext copy
// of a note. This also establishes when the original text quoted no notes.
function markExperienceText(run,step,field,entries) {
  const key=field+'Experience',text=step[field];
  if(!entries?.length || !text) {delete step[key];return;}
  const matches=[];
  for(const entry of entries) {
    const positions=[];
    for(const quote of [entry.body,entry.topic]) if(quote && !userProvided(run,quote)) {
      for(const value of new Set([quote,JSON.stringify(quote).slice(1,-1)])) {
        const start=text.indexOf(value);
        if(start>=0 && !userProvided(run,value)) positions.push([start,start+value.length]);
      }
    }
    if(positions.length) matches.push({...reference(entry),positions});
  }
  step[key]={digest:digest(text),matches,...(field==='output'?{attempt:step.attempt || 1}:{})};
}

function recordedQuotes(step,field,refs) {
  const mark=step[field+'Experience'],text=step[field];
  if(!mark || !text || mark.attempt && mark.attempt!==(step.attempt || 1) || mark.digest!==digest(text)) return null;
  return mark.matches.filter(item=>!refs.some(active=>sameReference(active,item)))
    .flatMap(item=>item.positions.map(([start,end])=>text.slice(start,end)));
}

function restrictedGoal(records,thread,run,step,refs=[],candidate) {
  if(run.workflow || step.repairOfStepId || step.deliveryRemediation) return false;
  if(step.relation==='return') step=run.steps.find(item=>item.id===step.originStepId) || step;
  const quotes=recordedQuotes(step,'goal',refs);
  if(quotes) return quotes.some(quote=>candidate===undefined || candidate.includes(quote));
  // Legacy generated goals have no per-goal references. Check the actual
  // generator's history without mutating archived text or authored requests.
  if(!['work','review'].includes(step.kind) || userProvided(run,step.goal)) return false;
  const author=step.parentStepId?run.steps?.find(item=>item.id===step.parentStepId):run.steps?.find(item=>item.kind==='plan');
  if(!author?.experienceRefs?.length) return false;
  const text=candidate ?? step.goal;
  const masked=historyReader(records,thread.project,refs,value=>userProvided(run,value))(author,text);
  return masked!==text && (candidate===undefined || masked!=='[已隐藏无法核对的历史回复]');
}

function relayText(records,thread,run,step,text,field) {
  const quotes=recordedQuotes(step,field,[]);
  if(!quotes) return historyReader(records,thread.project,[],value=>userProvided(run,value))(step,text);
  for(const quote of new Set(quotes.sort((a,b)=>b.length-a.length))) text=text.replaceAll(quote,'[已隐藏历史经验]');
  return text;
}

function resolveExperience(store,thread,run,step) {
  const planned=run.experiencePlan?.[step.roleId];
  if(!Array.isArray(planned) || !planned.length) return [];
  return store.projectExperience.confirmedFor(thread.project,step.roleId,contextFor(thread.id,run))
    .filter(item=>planned.some(ref=>sameReference(ref,item)));
}

// Compaction sends the provider's existing session, which can span several
// attempts. A later step with no references cannot clear an earlier grant.
function assertSessionExperience(store,thread,run,step) {
  const invalid=()=>new Error('该会话引用的经验已变化或已失效，不能压缩旧上下文。请使用新的会话。');
  for(const prior of thread.runs) {
    if((prior.proposalId || '')!==(run.proposalId || '')) continue;
    for(const item of prior.steps) {
      let current;
      for(const attempt of [item,...(item.attemptHistory || [])]) {
        if(attempt.sessionId!==step.sessionId || attempt.provider!==step.provider || attempt.experienceRefs==null) continue;
        if(!Array.isArray(attempt.experienceRefs)) throw invalid();
        for(const ref of attempt.experienceRefs) {
          if(ref?.dispatched===false) continue;
          if(!current) {
            if(!store.projectExperience?.hasMatchingDirectory(thread.project,thread.id)) throw invalid();
            current=resolveExperience(store,thread,prior,item);
          }
          if(!current.some(entry=>sameReference(ref,entry))) throw invalid();
        }
      }
    }
  }
}

function bindExperience(store,thread,run,step,continuation) {
  const directory=store.projectExperience?.bindThread?.(thread.project,thread.id);
  const resolve=()=>resolveExperience(store,thread,run,step);
  const entries=resolve();
  const refs=entries.map(reference);
  const historyText=historyReader(store.projectExperience,thread.project,refs);
  const previous=step.attemptHistory?.at(-1)?.experienceRefs ?? step.experienceRefs;
  const resetSession=()=>{
    delete step.experienceRefs;
    step.sessionId='';
    step.freshSessionAttempt=step.attempt || 1;
  };
  if(restrictedGoal(store.projectExperience,thread,run,step,refs)) {
    resetSession();
    throw new Error('分工引用的经验已变化或不适用于当前职位，未下发。请按原始要求重新分工。');
  }
  if((step.attempt>1 || continuation || previous) && !sameReferences(previous,refs)) {
    resetSession();
    if(continuation) throw new Error('原审查引用的经验已变化，请重新发起审查。');
  }
  if(!entries.length && !directory) return {entries,refs,historyText};
  const assertCurrent=()=>{
    try {directory?.();} catch(error) {resetSession();throw error;}
    let current;
    try {current=resolve();} catch {resetSession();throw new Error('经验来源无法复核，请刷新后重试。');}
    if(!sameReferences(refs,current)) {
      resetSession();
      throw new Error('引用的经验已变化，请重试当前步骤。');
    }
  };
  const assertSteer=()=>{
    // The original request was already sent. Keep its session and reference
    // receipts intact even when a later instruction must be declined.
    directory?.();
    if(!sameReferences(refs,resolve()))
      throw new Error('该会话引用的经验已变化，不能即时补充。请把要求放到下一轮。');
  };
  return {entries,refs,historyText,assertCurrent,assertSteer};
}

module.exports={captureExperience,bindExperience,assertSessionExperience,sameReferences,markExperienceText,restrictedGoal,relayText};
