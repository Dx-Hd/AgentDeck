'use strict';

// Project directories come from realpath before a task or team is saved.
function projectTeamKey(project) {
  if (typeof project !== 'string' || !project) return '';
  if (/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/])/i.test(project)) {
    const key=project.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
    return key.length===2?key+'\\':key;
  }
  return project.replace(/\/+$/, '') || '/';
}

function projectRolesFor(roles, team) {
  if (!team) return roles;
  const members=new Set(team.roleIds);
  return roles.map(role=>{
    const profile=Object.hasOwn(team.profiles,role.id)?team.profiles[role.id]:null;
    return {...role,...profile,enabled:role.id==='manager' || role.enabled!==false && members.has(role.id)};
  });
}

function modelGroupPlan(globalRole,team,runRole,explicit=false) {
  const roleId=globalRole?.id ?? runRole?.id;
  if(!roleId || runRole?.id && runRole.id!==roleId || !Object.hasOwn(team?.modelGroups ?? {},roleId)) return null;
  const group=team.modelGroups[roleId];
  if(group?.enabled!==true || !Array.isArray(group.candidates) || !group.candidates.length) return null;
  const candidates=[],seen=new Set();
  function add(profile,origin) {
    if(!profile?.provider) return;
    const {provider,model='',effort=''}=profile;
    const key=JSON.stringify([provider,model]);
    if(seen.has(key)) return;
    seen.add(key);
    candidates.push({provider,model,effort,origin});
  }
  if(explicit===true) add(runRole,'round');
  if(Object.hasOwn(team.profiles ?? {},roleId)) add(team.profiles[roleId],'project');
  for(const choice of group.candidates) add(choice,'candidate');
  add(globalRole,'global');
  return {...group,candidates};
}

function isRequiredTestId(value) {
  return typeof value==='string' && value.length>0 && value.length<=256 && value.trim()===value && !/[\x00-\x1f\x7f]/.test(value);
}

module.exports={projectTeamKey,projectRolesFor,modelGroupPlan,isRequiredTestId};
