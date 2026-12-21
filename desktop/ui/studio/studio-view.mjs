// The sidebar uses the small workspace index. Never fetch a transcript to
// classify a row, including a collapsed automation with several runs.
export function threadStatus(thread) {
  const state=thread.latestRunState ?? thread.runs?.at(-1)?.state;
  const busy=thread.active ?? (['running','queued'].includes(state) ||
    thread.runs?.some(run=>['running','queued'].includes(run.state)));
  if(busy) return state==='queued'?'queued':'running';
  if(thread.latestDeliveryState==='failed') return 'rejected';
  if(thread.latestDeliveryState==='unverified') return 'unverified';
  return state;
}

export function matchesStatus(thread,filter) {
  const state=threadStatus(thread);
  if(filter==='running') return state==='running' || state==='queued';
  if(filter==='attention') return ['failed','interrupted','blocked','rejected','unverified'].includes(state);
  return true;
}

export function statusGroups(groups,filter) {
  if(!filter) return groups;
  const result=[];
  for(const group of groups) {
    const history=[];
    for(const block of group.history) {
      const items=block.items.filter(item=>matchesStatus(item.thread,filter));
      if(items.length) history.push({...block,items});
    }
    if(history.length) result.push({...group,history,historyFiltered:true});
  }
  return result;
}

// Current runs may use a fallback provider or a previous project profile.
// Use the recorded participants there, and the editable profiles on a new draft.
export function teamMembers(roles,overrides,run) {
  const people=new Map();
  const steps=run?.steps || [];
  if(steps.length) {
    for(const step of steps) {
      const key=step.roleId || step.roleName;
      const previous=people.get(key);
      const running=run.state==='running' && step.state==='running';
      if(previous && (previous.running || !running && ['queued','blocked','waiting'].includes(step.state))) continue;
      people.set(key,{id:key,name:step.roleName,provider:step.provider,
        model:step.confirmedModel || step.model,running,state:step.state,stepId:step.id});
    }
  } else {
    for(const role of roles) {
      const profile=overrides?.[role.id] || role;
      people.set(role.id,{id:role.id,name:role.name,provider:profile.provider,model:profile.model});
    }
  }
  const members=[...people.values()];
  // Preserve the order of a normal handoff. If the team is large, bring
  // executing roles into the three available places before collapsing the rest.
  if(members.length>3) members.sort((a,b)=>Number(!!b.running)-Number(!!a.running));
  return members;
}

export function modelFamily(provider,model='') {
  if(/claude/i.test(model) || /claude/i.test(provider)) return 'claude';
  if(/gemini/i.test(model) || /gemini/i.test(provider)) return 'gemini';
  if(provider==='codex' || /^(gpt-|o[134]\b|codex)/i.test(model)) return 'openai';
  if(provider==='antigravity') return 'antigravity';
  return '';
}

export function accountRemaining(reading,path,now) {
  if(!path || path!==reading?.path || !reading.windows?.length) return null;
  const values=[];
  for(const {remainingPercent,resetsAt} of reading.windows) {
    if(!Number.isFinite(remainingPercent) || remainingPercent<0 || remainingPercent>100 ||
        (resetsAt!=null && resetsAt*1000<=now)) return null;
    values.push(remainingPercent);
  }
  return Math.min(...values);
}

export function toolMeterRemaining(tool,reading,roles,now) {
  const overall=accountRemaining(reading,tool?.path,now);
  if(overall==null) return null;
  if(tool?.id!=='antigravity' || !reading.windows.some(w=>w?.group)) return overall;
  const agyRoles=(roles || []).filter(r=>r && r.enabled!==false && r.provider==='antigravity');
  const usesThirdParty=agyRoles.some(r=>/claude|gpt-|o[134]\b|sonnet|opus|haiku/i.test(r.model || ''));
  const usesGemini=!agyRoles.length || agyRoles.some(r=>!r.model || /gemini|neon|carbon|helium|hydrogen|flash|pro/i.test(r.model));
  const matched=reading.windows.filter(w=>{
    const group=String(w?.group || '');
    if(/claude|gpt|third[- ]?party/i.test(group)) return usesThirdParty;
    if(/gemini/i.test(group)) return usesGemini || !usesThirdParty;
    return true;
  });
  if(!matched.length) return overall;
  return Math.min(...matched.map(w=>w.remainingPercent));
}
