'use strict';

const {projectTeamKey}=require('./project-team.cjs');
const {scopes,topicKey,matchTask,safeText}=require('./experience-policy.cjs');

// Keep the original project/role identity and uniqueness constraint. An older
// client cannot mistake a task or a promoted item for a project-wide note.
const table='project_experience_v1';
const taskTable='task_experience_v1';
const globalTable='global_experience_v1';
const sourceTable='global_experience_sources_v1';
const scopesTable='project_experience_scopes_v1';
const threadTable='project_experience_threads_v1';
const limit=8;

function installLayers(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS ${taskTable} (
    id TEXT PRIMARY KEY, projectKey TEXT NOT NULL, roleId TEXT NOT NULL CHECK(roleId=''),
    topic TEXT NOT NULL, body TEXT NOT NULL, threadId TEXT NOT NULL, runId TEXT NOT NULL,
    confirmedAt INTEGER NOT NULL, version INTEGER NOT NULL, expiresAt INTEGER, retiredAt INTEGER, sourceRevision TEXT NOT NULL,
    relatedOnly INTEGER NOT NULL DEFAULT 0, candidateId TEXT, directoryIdentity TEXT, UNIQUE(projectKey,threadId,topic));
    CREATE TABLE IF NOT EXISTS ${globalTable} (
    id TEXT PRIMARY KEY, originId TEXT NOT NULL UNIQUE, originVersion INTEGER NOT NULL,
    topic TEXT NOT NULL, topicKey TEXT NOT NULL UNIQUE, body TEXT NOT NULL,
    confirmedAt INTEGER NOT NULL, version INTEGER NOT NULL, expiresAt INTEGER, retiredAt INTEGER, relatedOnly INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS ${sourceTable} (
    globalId TEXT NOT NULL, version INTEGER NOT NULL, originVersion INTEGER NOT NULL, PRIMARY KEY(globalId,version));
    CREATE TRIGGER IF NOT EXISTS experience_source_changed_v1 AFTER UPDATE OF originVersion ON ${globalTable}
    WHEN OLD.originVersion<>NEW.originVersion BEGIN
      INSERT INTO ${sourceTable}(globalId,version,originVersion) VALUES(OLD.id,OLD.version,OLD.originVersion);
    END;
    CREATE TRIGGER IF NOT EXISTS experience_source_removed_v1 AFTER DELETE ON ${globalTable} BEGIN
      DELETE FROM ${sourceTable} WHERE globalId=OLD.id;
    END;
    CREATE TABLE IF NOT EXISTS ${scopesTable} (
    projectKey TEXT NOT NULL, scope TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY(projectKey,scope));
    CREATE TABLE IF NOT EXISTS ${threadTable} (
    threadId TEXT PRIMARY KEY, projectKey TEXT NOT NULL, directoryIdentity TEXT NOT NULL);`);
  for(const name of [table,taskTable]) {
    const columns=new Set(db.prepare(`PRAGMA table_info(${name})`).all().map(column=>column.name));
    if(!columns.has('relatedOnly')) db.exec(`ALTER TABLE ${name} ADD COLUMN relatedOnly INTEGER NOT NULL DEFAULT 0`);
    if(!columns.has('candidateId')) db.exec(`ALTER TABLE ${name} ADD COLUMN candidateId TEXT`);
    if(!columns.has('directoryIdentity')) db.exec(`ALTER TABLE ${name} ADD COLUMN directoryIdentity TEXT`);
    db.exec(`CREATE INDEX IF NOT EXISTS ${name}_origin ON ${name}(threadId)`);
  }
}

function scopeSettings(db,key) {
  const disabled=new Set(db.prepare('SELECT scope FROM '+scopesTable+' WHERE projectKey=? AND enabled=0')
    .all(key).map(row=>row.scope));
  return Object.fromEntries(scopes.map(scope=>[scope,!disabled.has(scope)]));
}

function setScope(db,key,{scope,enabled,expectedEnabled}) {
  if(!scopes.includes(scope) || typeof enabled!=='boolean' || expectedEnabled!==scopeSettings(db,key)[scope])
    throw new Error('经验范围开关已更新，请刷新后重试。');
  db.prepare('INSERT INTO '+scopesTable+' (projectKey,scope,enabled) VALUES(?,?,?) '+
    'ON CONFLICT(projectKey,scope) DO UPDATE SET enabled=excluded.enabled').run(key,scope,Number(enabled));
}

function localScope(row) {
  return row.scope==='task'?'task':row.roleId?'role':'project';
}

function available(row,expiry,now=Date.now()) {
  return !!row && row.retiredAt===null && !expiry.expired(row,now) &&
    (row.expiresAt===null || Number.isSafeInteger(row.expiresAt) && row.expiresAt<=8640000000000000) &&
    Number.isSafeInteger(row.version) && row.version>0 && [0,1].includes(row.relatedOnly);
}

function safeItem(row) {
  const generic=row.scope==='global';
  return safeText(row.topic,{generic}) && row.topic.length<=60 && safeText(row.body,{generic}) && row.body.length<=400;
}

function experienceItem(row) {
  if(row.scope==='global') {
    // Never project the origin identifier, its version, or its project into
    // another workspace, including the settings IPC.
    const {id,topic,body,version,confirmedAt,expiresAt,retiredAt}=row;
    return {id,topic,body,version,confirmedAt,expiresAt,retiredAt,scope:'global',...(row.expired?{expired:true}:{})};
  }
  const {sourceRevision,directoryIdentity,relatedOnly,candidateId,...item}=row;
  return {...item,scope:localScope(row)};
}

// On a source change only the last public version using the previous source
// is recorded. The original local id never changes. No old text is retained.
function promotionFor(db,row) {
  const {id,version,originVersion}=row;
  const history=version===1?[]:db.prepare(`SELECT version,originVersion FROM ${sourceTable}
    WHERE globalId=? ORDER BY version DESC`).all(id).map(entry=>({...entry}));
  return {id,version,originVersion,history};
}

function selectGroups(rows,groups,settings,{threadId,prompt}={},checkSource,expiry) {
  const rank=matchTask(prompt);
  const candidates=[];
  const now=Date.now();
  for(const row of rows) {
    if(row.scope!==undefined && !scopes.includes(row.scope)) continue;
    const scope=row.scope==='global'?'global':localScope(row);
    // Older local notes remain editable, but they cannot prove that a new
    // provider call is using the same folder and delivery as their author.
    if(prompt!==undefined && scope!=='global' && (!row.sourceRevision || !row.directoryIdentity)) continue;
    if(!settings[scope] || !available(row,expiry,now) || !safeItem(row) ||
        scope==='task' && (!threadId || row.threadId!==threadId) ||
        scope==='role' && !groups.has(row.roleId)) continue;
    const score=rank(row);
    if(row.relatedOnly && prompt!==undefined && !score) continue;
    candidates.push({row,scope,score});
  }
  candidates.sort((a,b)=>scopes.indexOf(a.scope)-scopes.indexOf(b.scope) ||
    b.score-a.score || b.row.confirmedAt-a.row.confirmedAt || a.row.id.localeCompare(b.row.id));
  const seen=new Map([...groups.keys()].map(id=>[id,new Set()]));
  const origins=new WeakMap();
  for(const {row,scope} of candidates) {
    const topic=topicKey(row.topic);
    let valid;
    for(const [id,items] of groups) {
      if(items.length===limit || scope==='role' && row.roleId!==id || seen.get(id).has(topic)) continue;
      valid??=checkSource(row,origins);
      if(!valid || expiry.expired(row)) break;
      seen.get(id).add(topic);
      items.push(row);
    }
  }
  // Later source lookups can cross an earlier grant's deadline. Check all
  // winners at one cutoff, including the private source behind a promotion.
  // Never attach that source to a row returned to the consuming project.
  const cutoff=Date.now();
  const active=row=>{
    const ended=expiry.expired(row,cutoff);
    const origin=origins.get(row);
    return !(origin && expiry.expired(origin,cutoff)) && !ended;
  };
  return [...groups].map(([id,items])=>[id,items.filter(active).map(experienceItem)])
    .filter(([,items])=>items.length);
}

// Derive counts from immutable attempt references on demand. There is no
// second counter to double-charge on a retry or lose on an unexpected exit.
function usageFor(store,key,items,visible=()=>true) {
  const usage=new Map(items.map(item=>[item.id,{count:0,current:0,version:item.version,scope:item.scope}]));
  if(!usage.size) return usage;
  for(const id of store.threads.keys()) {
    const header=store.threads.cold?.get(id);
    if(header && projectTeamKey(header.project)!==key) continue;
    const thread=header && store.threads.read?store.threads.read(id):store.threads.get(id);
    if(thread?.id!==id || projectTeamKey(thread.project)!==key) continue;
    let allowed;
    for(const run of thread.runs || []) for(const step of run.steps || []) {
      for(const attempt of [...(step.attemptHistory || []),step]) {
        if(!Array.isArray(attempt.experienceRefs)) continue;
        const seen=new Set();
        for(const ref of attempt.experienceRefs) {
          const item=usage.get(ref?.id);
          if(!item || ref.dispatched===false || item.scope!==ref.scope || seen.has(ref.id) || !Number.isSafeInteger(ref.version) ||
             ref.version<1 || ref.version>item.version) continue;
          allowed??=visible(id);
          if(!allowed) continue;
          seen.add(ref.id);
          item.count++;
          if(ref.version===item.version) item.current++;
          const at=attempt.startedAt || run.startedAt || run.createdAt || 0;
          if(!item.last || at>=item.last.at) item.last={at,threadId:thread.id,runId:run.id,stepId:step.id,
            roleId:step.roleId,attempt:attempt.attempt || 1,version:ref.version};
        }
      }
    }
  }
  return usage;
}

module.exports={table,taskTable,globalTable,threadTable,installLayers,scopeSettings,setScope,localScope,promotionFor,
  available,safeItem,experienceItem,selectGroups,usageFor};
