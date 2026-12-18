'use strict';

const {createHash,createHmac}=require('node:crypto');
const {projectTeamKey}=require('./project-team.cjs');
const {checklistView,taskTitle}=require('./final-delivery-view.cjs');
const {firstCheck}=require('./efficiency.cjs');
const {available}=require('./device-routing.cjs');
const {deviceSummary,decisionActions}=require('./device-decisions.cjs');
const {taskDetails}=require('./device-mobile.cjs');
const {evidenceRun}=require('./project-evidence-view.cjs');

const originalModes=['pause','reply','approve','route'];
const controls=['resume','rework','cancel','decision'];
const modes=[...originalModes,...controls];
const states=new Set(['running','queued','completed','failed','interrupted','cancelled']);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sign=(session,value)=>createHmac('sha256',session.key).update(JSON.stringify(value)).digest('hex');
const stale='设备操作不在本次授权内或版本已变化，请重新核对。';
const record=value=>value && typeof value==='object' && !Array.isArray(value);

function permissionsFor(value={},mobileTrial=false) {
  if(!record(value) || Object.entries(value).some(([key,enabled])=>
    (!modes.includes(key) && !(mobileTrial && key==='details')) || typeof enabled!=='boolean'))
    throw new Error('请选择明确的设备权限。');
  const keys=controls.some(key=>Object.hasOwn(value,key))?modes:originalModes;
  const permissions=Object.fromEntries(keys.map(key=>[key,Object.hasOwn(value,key) && value[key]===true]));
  if(mobileTrial && Object.hasOwn(value,'details') && value.details===true) permissions.details=true;
  return permissions;
}

function actionBody(input) {
  if(!record(input) || !modes.includes(input.action) || !/^[a-f0-9]{64}$/.test(String(input.id)) ||
      !/^[a-f0-9]{16}$/.test(String(input.ref)) || !/^[a-f0-9]{64}$/.test(String(input.version)) ||
      !['id','ref','version','action'].every(key=>typeof input[key]==='string')) throw new Error(stale);
  const {id,ref,version,action}=input;
  const fields=['id','ref','version','action'];
  const withText=['reply','approve','route','decision'].includes(action);
  if(withText) fields.push('text');
  if(Object.keys(input).length!==fields.length || !fields.every(key=>Object.hasOwn(input,key))) throw new Error(stale);
  const text=withText && typeof input.text==='string'?input.text.trim():'';
  if(withText && (!text || !input.text.isWellFormed() || input.text.length>(action==='route'?1000:500) ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text))) throw new Error(stale);
  return {id,ref,version,action,text};
}

function reference(session,thread,run) {
  return sign(session,['run',session.projectKey,thread.id,run.id]).slice(0,16);
}

function revision(session,thread,run) {
  const last=run.deliveryChecks?.at(-1);
  return sign(session,['version',thread.id,thread.updatedAt,thread.runs.length,thread.runs.at(-1)?.id,run.id,run.state,
    run.prompt,run.acceptance,run.startedAt,run.finishedAt,run.goal?.version,run.goal?.stop,run.deliveryCheckPending,
    last?.checkedAt,last?.revision,last?.versionKey,last?.state,last?.workspace,last?.items,run.deviceReplies?.length,run.supplements,
    run.goal?.state,run.goal?.stage,run.goal?.binding,run.goal?.remaining,run.goal?.spent,run.goal?.draftVersion,
    run.source?.kind,run.requiredTest,run.reviewOnly,run.noDelegation,run.verifications?.at(-1)?.state,run.error,
    (run.steps || []).map(step=>[step.id,step.attempt,step.state,step.startedAt,step.finishedAt,step.verdict,
      step.roleId,step.access,step.role,step.goal,step.failure?.kind,step.failure?.recoverableKind,step.error])]);
}

function kind(run) {
  if(run.goal) return '持续目标';
  if(run.source?.kind==='device') return '设备只读任务';
  if(run.source?.kind==='automation') return '自动化';
  if(run.parallel || run.proposalId || run.namedDraft) return '隔离草稿';
  if(run.workflow) return '工作流';
  return run.reviewOnly?'只读任务':'项目任务';
}

function counts(run,view) {
  const checked={passed:0,failed:0,unverified:0};
  if(view) {
    for(const item of view.items) checked[run.deliveryCheckPending?'unverified':item.state]++;
  } else {
    const result=run.deliveryChecks?.at(-1);
    if(result || run.acceptance || run.source?.acceptance) {
      const state=!run.deliveryCheckPending && ['passed','failed'].includes(result?.state)?result.state:'unverified';
      checked[state]++;
    } else if(run.verifications?.length) {
      const latest=run.requiredTest?run.verifications.findLast(item=>item.kind==='test' &&
        item.required && item.scriptId===run.requiredTest):run.verifications.at(-1);
      checked[latest?firstCheck({verifications:[latest]}):'unverified']++;
    } else if(run.requiredTest) checked.unverified++;
  }
  return checked;
}

function latestTasks(engine,session) {
  const rows=[];
  const {threads}=engine.store;
  for(const id of threads.keys()) {
    const header=threads.cold?.get(id);
    const row=header || threads.get(id);
    if(projectTeamKey(row?.project)!==session.projectKey) continue;
    if(!states.has(header?header.latestRunState:row.runs?.at(-1)?.state)) continue;
    rows.push({id,updatedAt:row.updatedAt || 0});
  }
  rows.sort((left,right)=>right.updatedAt-left.updatedAt || left.id.localeCompare(right.id));
  return rows.slice(0,30).flatMap(({id})=>{
    const thread=threads.get(id),run=thread?.runs?.at(-1);
    return run?.id && states.has(run.state) && projectTeamKey(thread.project)===session.projectKey?[{thread,run}]:[];
  });
}

function pendingManual(run,view) {
  const receipt=run.deliveryChecks?.at(-1);
  if(!view || run.deliveryCheckPending || run.goal || run.namedDraft || run.parallel || run.proposalId || run.workflow ||
      run.source && run.source.kind!=='followup' || !receipt?.workspace || !receipt.versionKey || !receipt.revision ||
      !['completed','failed'].includes(run.state)) return [];
  return view.items.flatMap(({condition,state,evidence},index)=>condition.kind==='manual' && state==='unverified' &&
    evidence?.state==='unverified' && !evidence.invalidEvidence?[{id:condition.id,index:index+1}]:[]);
}

function approvalKey(thread,run,conditionId) {
  const receipt=run.deliveryChecks?.at(-1);
  return digest([thread.id,run.id,conditionId,run.acceptance,receipt?.versionKey]);
}

function captureApprovals(engine,session) {
  const allowed=new Set();
  if(session.permissions.approve) for(const {thread,run} of latestTasks(engine,session)) {
    for(const item of pendingManual(run,checklistView(run))) allowed.add(approvalKey(thread,run,item.id));
  }
  return allowed;
}

function localTasks(engine,session) {
  return latestTasks(engine,session).map(({thread,run})=>({
    ref:reference(session,thread,run),threadId:thread.id,runId:run.id,title:taskTitle(thread,run),
    manual:session.permissions.approve?pendingManual(run,checklistView(run))
      .filter(item=>session.approvals.has(approvalKey(thread,run,item.id))).map(item=>item.index):[],
  }));
}

function taskEntry(engine,session,deviceId,thread,run) {
  const projected=evidenceRun(thread,run);
  const view=checklistView(projected),ref=reference(session,thread,run),version=revision(session,thread,run);
  const actions=[];
  const add=(action,item)=>{
    const id=sign(session,['action',deviceId,ref,version,action,item?.id]);
    actions.push({id,action,...(item?{item:item.index}:{})});
  };
  const allowed=session.permissions;
  if(allowed.pause && ['running','queued'].includes(run.goal?.state) && !run.goal.stop) add('pause');
  if(allowed.reply && (run.deviceReplies?.length || 0)<16) add('reply');
  if(allowed.approve && view && engine.deliveryActions(thread,run).canRecheck) {
    for(const item of pendingManual(run,view)) if(session.approvals.has(approvalKey(thread,run,item.id))) add('approve',item);
  }
  const checked=counts(projected,view);
  const {progress,changes,risks,status}=deviceSummary(thread,projected,checked,session.now?.() ?? Date.now());
  for(const {action,item} of decisionActions(engine,session,thread,run,status)) {
    if(item && view?.items[item.index-1]?.evidence?.invalidEvidence) continue;
    add(action,item);
  }
  return {ref,version,state:run.state,round:thread.runs.length,kind:kind(run),checked,progress,changes,risks,actions,
    ...(allowed.details?{details:taskDetails(projected,view)}:{})};
}

function targetEntry(engine,session,deviceId) {
  const target=session.target;
  if(!session.permissions.route) return;
  const ready=available(engine,session.project,target);
  const id=sign(session,['target',session.projectKey]).slice(0,16);
  const version=sign(session,['new',id,deviceId,target?.baseline,target?.profile,session.sequence.get(deviceId) || 0]);
  const existing=[...session.requests.values()].some(row=>row.deviceId===deviceId);
  const actionId=ready && deviceId && !existing?sign(session,['action',deviceId,id,version,'route']):undefined;
  return {id,version,baseline:target?.baseline?.slice(0,16) || '',available:ready,...(actionId?{actionId}:{})};
}

class DeviceLedger {
  constructor(db,now) {
    this.db=db;
    this.now=now;
    db.exec(`CREATE TABLE IF NOT EXISTS device_action_v1 (
      actionHash TEXT PRIMARY KEY, projectHash TEXT NOT NULL, deviceId TEXT NOT NULL,
      ref TEXT NOT NULL, version TEXT NOT NULL, action TEXT NOT NULL, payloadTag TEXT NOT NULL,
      at INTEGER NOT NULL, state TEXT NOT NULL, threadId TEXT, runId TEXT, itemId TEXT
    );
    CREATE INDEX IF NOT EXISTS device_project_time ON device_action_v1(projectHash,at DESC);
    UPDATE device_action_v1 SET state='uncertain' WHERE state='pending'`);
    const columns=new Set(db.prepare('PRAGMA table_info(device_action_v1)').all().map(column=>column.name));
    for(const field of ['threadId','runId','itemId']) {
      if(!columns.has(field)) db.exec('ALTER TABLE device_action_v1 ADD COLUMN '+field+' TEXT');
    }
  }
  activity(projectKey) {
    return this.db.prepare(`SELECT deviceId,at,ref,action,state,threadId,runId,itemId FROM device_action_v1
      WHERE projectHash=? ORDER BY at DESC,rowid DESC LIMIT 40`).all(digest(projectKey));
  }
  lookup(session,deviceId,body) {
    const row=this.db.prepare('SELECT * FROM device_action_v1 WHERE actionHash=?').get(digest(body.id));
    if(!row) return;
    if(row.deviceId!==deviceId || row.projectHash!==digest(session.projectKey) ||
        row.payloadTag!==sign(session,body) || !['applied','pending'].includes(row.state)) throw new Error(stale);
    return {state:row.state,duplicate:true};
  }
  claim(session,deviceId,body,{threadId=null,runId=null,itemId=null}={}) {
    const result=this.db.prepare(`INSERT OR IGNORE INTO device_action_v1
      (actionHash,projectHash,deviceId,ref,version,action,payloadTag,at,state,threadId,runId,itemId)
      VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?)`)
      .run(digest(body.id),digest(session.projectKey),deviceId,body.ref,body.version,body.action,sign(session,body),this.now(),
        threadId,runId,itemId);
    if(!result.changes) throw new Error(stale);
  }
  finish(id,state,{threadId=null,runId=null}={}) {
    this.db.prepare(`UPDATE device_action_v1 SET state=?,threadId=COALESCE(threadId,?),runId=COALESCE(runId,?)
      WHERE actionHash=? AND state='pending'`).run(state,threadId,runId,digest(id));
  }
}

module.exports={digest,sign,stale,permissionsFor,actionBody,reference,revision,latestTasks,captureApprovals,
  localTasks,taskEntry,targetEntry,DeviceLedger};
