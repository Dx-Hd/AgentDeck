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

function isRequiredTestId(value) {
  return typeof value==='string' && value.length>0 && value.length<=256 && value.trim()===value && !/[\x00-\x1f\x7f]/.test(value);
}

module.exports={projectTeamKey,projectRolesFor,isRequiredTestId};
