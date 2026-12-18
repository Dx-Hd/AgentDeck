'use strict';

const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {projectTeamKey}=require('./project-team.cjs');

// A selected folder can be renamed and replaced without changing its path.
// Use the same identity when saving a grant, routing a call and reading history.
function directoryIdentity(project) {
  const root=fs.realpathSync.native(project);
  const stat=fs.statSync(root,{bigint:true});
  if(!stat.isDirectory() || projectTeamKey(root)!==projectTeamKey(project))
    throw new Error('执行目录已变化，请重新选择项目。');
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}

const projectChanged=()=>Object.assign(new Error('自动化项目路径已变化或旧授权缺少目录记录。请编辑规则，重新核对项目文件夹。'),
  {code:'AUTOMATION_PROJECT_CHANGED'});

function automationGrant(project) {
  try {
    return createHash('sha256').update(JSON.stringify([projectTeamKey(project),directoryIdentity(project)])).digest('hex');
  } catch(error) {
    if(error.code==='ENOENT' || error.code==='ENOTDIR') throw new Error('项目文件夹不存在或不可用，请重新选择。');
    if(error.code==='EACCES' || error.code==='EPERM') throw new Error('无法访问此项目文件夹，请检查权限或重新选择。');
    throw projectChanged();
  }
}

function assertAutomationProject(project,grant) {
  if(!grant || automationGrant(project)!==grant) throw projectChanged();
}

// An unavailable report destination must not prevent execution. Never turn
// the absence of a saved identity into an implicit grant when it reappears.
function deliveryGrant(directory) {
  if(!directory) return null;
  try {return automationGrant(directory);}
  catch {return null;}
}

module.exports={directoryIdentity,automationGrant,assertAutomationProject,projectChanged,deliveryGrant};
