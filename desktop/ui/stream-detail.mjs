const contextFields=new Set(['contextUsage','canCompact','compactSupportKnown','compaction']);
const stepFields=new Set(['output','diff','detail','sessionId','model','effort','confirmedModel','confirmedEffort','files','requestedProfile','supplementSubmissions',...contextFields]);
const textFields=new Set(['output','diff','detail','sessionId','model','effort','confirmedModel','confirmedEffort']);
const record=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const contextKey=(proposal,provider,session)=>JSON.stringify([proposal || '',provider,session]);

function operations(change,allowed) {
  const {set={},unset=[],append={}}=change;
  if(!record(set) || !Array.isArray(unset) || !record(append))return null;
  const writes=Object.entries(set),tails=Object.entries(append),seen=new Set();
  for(const key of [...Object.keys(set),...unset,...Object.keys(append)]) {
    if(!allowed.has(key) || seen.has(key))return null;
    seen.add(key);
  }
  for(const [key,value] of writes) {
    if(textFields.has(key) && typeof value!=='string')return null;
    if(key==='files' && (!Array.isArray(value) || !value.every(name=>typeof name==='string')))return null;
  }
  for(const [key,part] of tails) if(!['output','diff'].includes(key) || !record(part) || !Number.isSafeInteger(part.from) || part.from<0 || typeof part.text!=='string')return null;
  return {writes,unset,tails};
}
function updateStep(step,ops) {
  if(!ops.writes.length && !ops.unset.length && !ops.tails.length)return step;
  const next={...step};
  for(const [key,value] of ops.writes)next[key]=value;
  for(const key of ops.unset)delete next[key];
  for(const [key,tail] of ops.tails) {
    const prior=step[key] ?? '';
    if(typeof prior!=='string' || prior.length!==tail.from)return null;
    next[key]=prior+tail.text;
  }
  return next;
}

// Work on private copies until the whole response is valid, including session-wide updates.
export function applyDetailPatch(thread,cursor,response) {
  const patch=response?.patch;
  if(!thread || !cursor || !record(patch) || patch.threadId!==thread.id || cursor!==patch.baseCursor ||
    typeof response.cursor!=='string' || !response.cursor || !Number.isFinite(patch.updatedAt) ||
    !Array.isArray(patch.steps) || patch.contexts!==undefined && !Array.isArray(patch.contexts))return null;
  let runs=thread.runs;
  function assign(runIndex,stepIndex,next) {
    if(next===runs[runIndex].steps[stepIndex])return;
    if(runs===thread.runs)runs=[...runs];
    if(runs[runIndex]===thread.runs[runIndex])runs[runIndex]={...runs[runIndex],steps:[...runs[runIndex].steps]};
    runs[runIndex].steps[stepIndex]=next;
  }
  for(const change of patch.steps) {
    if(!record(change) || !change.runId || !change.stepId || !Number.isSafeInteger(change.attempt) || change.attempt<1)return null;
    const ri=runs.findIndex(run=>run.id===change.runId),si=runs[ri]?.steps.findIndex(step=>step.id===change.stepId) ?? -1;
    if(si<0)return null;
    const step=runs[ri].steps[si],ops=operations(change,stepFields);
    if(!ops || (step.attempt || 1)!==change.attempt)return null;
    const next=updateStep(step,ops);if(!next)return null;
    assign(ri,si,next);
  }
  if(patch.contexts?.length) {
    const bySession=new Map();
    for(const change of patch.contexts) {
      if(!record(change) || typeof change.proposalId!=='string' || typeof change.provider!=='string' || !change.provider ||
        typeof change.sessionId!=='string' || !change.sessionId)return null;
      const ops=operations(change,contextFields);
      if(!ops)return null;
      const key=contextKey(change.proposalId,change.provider,change.sessionId);
      const updates=bySession.get(key) || [];updates.push(ops);bySession.set(key,updates);
    }
    for(let ri=0;ri<runs.length;ri++) {
      const run=runs[ri];
      for(let si=0;si<run.steps.length;si++) {
        let step=run.steps[si];
        if(!step.sessionId)continue;
        const updates=bySession.get(contextKey(run.proposalId,step.provider,step.sessionId));
        if(updates){for(const ops of updates)step=updateStep(step,ops);assign(ri,si,step);}
      }
    }
  }
  return runs===thread.runs && thread.updatedAt===patch.updatedAt?thread:{...thread,updatedAt:patch.updatedAt,runs};
}
