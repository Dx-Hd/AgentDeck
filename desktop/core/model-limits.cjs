'use strict';

const {projectTeamKey}=require('./project-team.cjs');

// Compare catalogue collisions and exclusions only. Positive selection and
// submission still require the exact provider ID and model spelling.
const modelExclusionKey=id=>typeof id==='string'?id.normalize('NFKC').trim().toLowerCase():'';

function modelLimits(entry) {
  const limits={};
  if(!entry || typeof entry!=='object' || Array.isArray(entry)) return limits;
  if(entry.access!==undefined) limits.access=Array.isArray(entry.access)
    ? [...new Set(entry.access.filter(value=>value==='read' || value==='write'))] : [];
  if(entry.paid===true || entry.requiresPayment===true ||
      typeof entry.billing==='string' && entry.billing.trim().toLowerCase()==='paid') limits.paid=true;
  if(entry.quotaExhausted===true || entry.quotaRemaining!=null && entry.quotaRemaining<=0 ||
      entry.remainingPercent!=null && entry.remainingPercent<=0) limits.quotaExhausted=true;
  if(Number.isFinite(entry.remainingPercent) && entry.remainingPercent>=0 && entry.remainingPercent<=100)
    limits.remainingPercent=entry.remainingPercent;
  const root=value=>typeof value==='string' && value.length>0 && value.length<=4096 && !value.includes('\0');
  if(entry.workspace!==undefined) {
    if(root(entry.workspace)) limits.workspace=entry.workspace;
    else limits.workspaceAvailable=false;
  }
  if(entry.workspaces!==undefined) {
    if(Array.isArray(entry.workspaces) && entry.workspaces.length<=64 && entry.workspaces.every(root))
      limits.workspaces=[...entry.workspaces];
    else limits.workspaceAvailable=false;
  }
  for(const key of ['available','connected','workspaceAvailable']) if(entry[key]===false) limits[key]=false;
  return limits;
}

// A model may inherit constraints from the catalogue, a group, a target
// variant and the selected effort. A subsequent row can only narrow them.
function mergeModelLimits(...sources) {
  const merged={};
  for(const source of sources.flatMap(row=>[row,row?.limits])) {
    const limits=modelLimits(source);
    if(limits.paid) merged.paid=true;
    if(limits.quotaExhausted) merged.quotaExhausted=true;
    if(limits.remainingPercent!==undefined)
      merged.remainingPercent=Math.min(merged.remainingPercent ?? 100,limits.remainingPercent);
    for(const key of ['available','connected','workspaceAvailable']) if(limits[key]===false) merged[key]=false;
    if(limits.access) merged.access=merged.access?merged.access.filter(value=>limits.access.includes(value)):limits.access;
    if(limits.workspace) {
      if(merged.workspace && projectTeamKey(merged.workspace)!==projectTeamKey(limits.workspace))
        merged.workspaceAvailable=false;
      else merged.workspace=limits.workspace;
    }
    if(limits.workspaces) {
      if(!merged.workspaces) merged.workspaces=limits.workspaces;
      else {
        const roots=new Set(limits.workspaces.map(projectTeamKey));
        merged.workspaces=merged.workspaces.filter(root=>roots.has(projectTeamKey(root)));
      }
    }
  }
  if(merged.workspaces && (!merged.workspaces.length || merged.workspace &&
      !merged.workspaces.some(root=>projectTeamKey(root)===projectTeamKey(merged.workspace))))
    merged.workspaceAvailable=false;
  return merged;
}

// Some providers expose only the default effort. If its identity is unknown,
// an unrestricted fallback is unsafe in a catalogue with paid variants.
function effortLimits(model,effort) {
  const table=model?.effortLimits;
  if(table==null) return {};
  if(typeof table!=='object' || Array.isArray(table)) return {available:false};
  const rows=Object.entries(table);
  if(rows.some(([,value])=>!value || typeof value!=='object' || Array.isArray(value))) return {available:false};
  if(effort) {
    const matching=rows.filter(([id])=>id.normalize('NFKC').trim().toLowerCase()===effort.normalize('NFKC').trim().toLowerCase());
    if(matching.length) return mergeModelLimits(...matching.map(([,entry])=>entry));
    if(Array.isArray(model.efforts) && model.efforts.includes(effort)) return {};
  }
  return Object.values(table).reduce((result,item)=>mergeModelLimits(result,item),{});
}

module.exports={modelLimits,mergeModelLimits,effortLimits,modelExclusionKey};
