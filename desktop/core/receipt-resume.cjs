'use strict';
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash,randomUUID}=require('node:crypto');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');
const {within}=require('./workspace.cjs');
const {recoverCompletion}=require('./handoff.cjs');

// Local one-shot request for a prior application version. No scanning of old
// failures, no executable instructions or provider overrides in this file.
const filename='pending-receipt-resume.json';
function signature(thread,run) {
  return createHash('sha256').update(JSON.stringify([thread.id,thread.project,run])).digest('hex');
}
async function prepare(engine,ids,root) {
  const {thread,run,step}=engine.retryTarget(ids);
  const project=await fs.realpath(thread.project);
  const scope=await fs.realpath(root);
  if(!within(project,scope) || !recoverCompletion(step.output,step) || step.state!=='failed' ||
    step.attempt!==ids.expectedAttempt) throw new Error('没有匹配的完成回执。');
  const workspace=await savedReviewWorkspaceKey(scope);
  if(!workspace) throw new Error('无法确认源码版本。');
  return {ids,project,scope,workspace,signature:signature(thread,run),expires:Date.now()+7*86400000};
}
async function resumeOnce(engine,dir) {
  const file=path.join(dir,filename),claim=path.join(dir,'receipt-'+randomUUID()+'.json');
  try {await fs.rename(file,claim);} catch(e) {if(e.code==='ENOENT')return false;throw e;}
  const raw=JSON.parse(await fs.readFile(claim,'utf8'));
  if(!Number.isSafeInteger(raw?.expires)||raw.expires<Date.now()) return false;
  const {threadId,runId,stepId,expectedAttempt}=raw.ids;
  const ids={threadId,runId,stepId,expectedAttempt};
  const current=await prepare(engine,ids,raw.scope);
  if(!['scope','project','signature','workspace'].every(k=>current[k]===raw[k])) return false;
  const {thread,run}=engine.retryTarget(ids);
  if(signature(thread,run)!==current.signature || engine.busyProjects.has(thread.project.toLowerCase()) || thread.archivedAt) return false;
  return engine.recoverReceipt(ids);
}
module.exports={prepare,resumeOnce,filename};
