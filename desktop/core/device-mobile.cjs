'use strict';

// No free text from a task, checkout, CLI, device or acceptance log crosses
// this interface. Validate at the projection and again at the HTTP boundary.
const list=value=>Array.isArray(value)?value:[];
const choice=(value,allowed,fallback='unknown')=>allowed.includes(value)?value:fallback;
const count=value=>Number.isSafeInteger(value) && value>=0?value:null;
const time=value=>count(value) && value<=8640000000000000?value:null;
const state=value=>choice(value,['running','queued','completed','failed','interrupted','cancelled','skipped']);
const outcome=value=>choice(value,['passed','failed'],'unverified');
const checkTypes=['file','reply','manual','test','browser','performance'];
const stages=['plan','baseline','work','verify','review','proof','rework','done','adopt','cancel'];
const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);

function browserFamily(agent) {
  const text=typeof agent==='string'?agent.slice(0,512):'';
  if(/iPhone/i.test(text)) return 'iPhone';
  if(/iPad/i.test(text)) return 'iPad';
  if(/Android/i.test(text)) return 'Android';
  if(/Windows/i.test(text)) return 'Windows';
  if(/Macintosh/i.test(text)) return 'Mac';
  if(/Linux/i.test(text)) return 'Linux';
  return '其他';
}

function recordedChanges(run) {
  if(run.goal) {
    if(!Array.isArray(run.goal.files) || !run.goal.draftVersion) return null;
    const files=new Set(run.goal.files.filter(name=>typeof name==='string' && name).map(name=>name.toLowerCase()));
    return {scope:time(run.goal.adoptedAt)?'adopted':'draft',files:files.size};
  }
  if(!Array.isArray(run.taskChanges) || run.parallel || run.proposalId || run.namedDraft) return null;
  // taskChanges compares the first and last independently captured hashes.
  // CLI patches can be partial, cumulative or later undone.
  const files=new Map();
  let partial=list(run.steps).some(step=>step.access==='write' &&
    (step.changeEvidence?.captureComplete!==true || step.unverifiedFileChanges?.length));
  for(const change of run.taskChanges) {
    if(typeof change?.file!=='string' || !change.file) {partial=true;continue;}
    const name=change.file.toLowerCase();
    if(change.conflict || files.has(name) || change.before!==null && !hash(change.before) ||
       change.after!==null && !hash(change.after)) {
      files.set(name,'uncertain');
      partial=true;
    } else if(change.before!==change.after) {
      files.set(name,change.before===null?'created':change.after===null?'deleted':'changed');
    }
  }
  const bucket={created:0,changed:0,deleted:0,uncertain:0};
  for(const type of files.values()) bucket[type]++;
  return {scope:'workspace',files:files.size-bucket.uncertain,...bucket,partial};
}

function performanceFor(run) {
  const settings=run.goal.config?.performance;
  if(!settings) return;
  const unknown={state:'unverified'};
  try {
    if(![3,5,7,9].includes(settings.samples) || !Array.isArray(run.verifications)) return unknown;
    const comparison=require('./goal-performance.cjs').compare(run);
    const proof=run.deliveryChecks?.at(-1);
    if(comparison.state==='unverified' || JSON.stringify(proof?.performance)!==JSON.stringify(comparison) ||
        !proof.items.some(item=>item.verificationId===comparison.after.ids.at(-1) && item.state===comparison.state))
      return unknown;
    return {state:comparison.state,samples:settings.samples,baseline:comparison.before.medianMs,
      current:comparison.after.medianMs};
  } catch {return unknown;}
}

function safePerformance(value) {
  if(!value) return;
  const measured=n=>Number.isFinite(n) && n>0 && n<=Number.MAX_SAFE_INTEGER;
  if(!['passed','failed'].includes(value.state) || ![3,5,7,9].includes(value.samples) ||
      !measured(value.baseline) || !measured(value.current)) return {state:'unverified'};
  return {state:value.state,samples:value.samples,baseline:value.baseline,current:value.current};
}

function recentRounds(value,project,alreadyTruncated=false) {
  const rows=list(value),limit=8;
  // The HTTP projection may receive an already shortened list. Neither the
  // current round nor the configured limit counts recorded results.
  const truncated=rows.length>limit || rows.length===limit && alreadyTruncated===true;
  return {...(truncated?{roundsTruncated:true}:{}),rounds:rows.slice(-limit).map(project)};
}

function reportFor(run) {
  const goal=run.goal;
  if(!goal && run.source?.kind!=='automation') return null;
  const scheduled=run.source?.kind==='automation' && run.source.trigger==='schedule';
  if(!goal) return {type:'automation',scheduled};
  return {type:'goal',scheduled,state:goal.state,stage:goal.stage,round:goal.round,totalRounds:goal.config?.maxRounds,
    actions:Array.isArray(goal.actions)?goal.actions.length:null,remaining:goal.remaining,total:goal.config?.maxActions,
    deadline:goal.config?require('./goal-plan.cjs').endsAt(run):null,performance:performanceFor(run),
    interventions:list(goal.interventions).length,adoptedAt:goal.adoptedAt,
    ...(goal.retainedAt?{retainedAt:goal.retainedAt}:{}),
    ...recentRounds(goal.rounds,item=>({number:item?.number,state:item?.state,
      durationMs:item?.durationMs,failed:Array.isArray(item?.failed)?item.failed.length:null}))};
}

function safeReport(report) {
  if(!report || !['goal','automation'].includes(report.type)) return null;
  const basic={type:report.type,scheduled:report.scheduled===true};
  if(report.type==='automation') return basic;
  return {...basic,state:choice(report.state,['queued','running','paused','passed','cancelled','failed','unverified']),
    stage:choice(report.stage,stages),round:count(report.round),totalRounds:count(report.totalRounds),
    actions:count(report.actions),remaining:count(report.remaining),total:count(report.total),
    ...(report.performance?{performance:safePerformance(report.performance)}:{}),
    deadline:time(report.deadline),interventions:count(report.interventions),adoptedAt:time(report.adoptedAt),
    ...(report.state==='passed' && !report.adoptedAt && time(report.retainedAt)?{retainedAt:time(report.retainedAt)}:{}),
    ...recentRounds(report.rounds,row=>({number:count(row?.number),state:outcome(row?.state),
      durationMs:count(row?.durationMs),failed:count(row?.failed)}),report.roundsTruncated)};
}

function safeChanges(value) {
  if(!value || count(value.files)===null) return null;
  if(['draft','adopted'].includes(value.scope)) return {scope:value.scope,files:value.files};
  if(value.scope!=='workspace') return null;
  return {scope:'workspace',files:value.files,created:count(value.created),changed:count(value.changed),
    deleted:count(value.deleted),uncertain:count(value.uncertain),partial:value.partial===true};
}

function safeDetails(value) {
  if(!value || typeof value!=='object') return null;
  return {startedAt:time(value.startedAt),finishedAt:time(value.finishedAt),
    changes:safeChanges(value.changes),report:safeReport(value.report),
    steps:list(value.steps).slice(-8).map(step=>({number:count(step?.number),
      role:choice(step?.role,['manager','developer','reviewer','designer'],'custom'),
      kind:choice(step?.kind,['plan','work','review','summary']),state:state(step?.state),
      access:choice(step?.access,['read','write']),attempt:count(step?.attempt)})),
    checks:list(value.checks).slice(0,20).map(item=>({kind:choice(item?.kind,checkTypes),state:outcome(item?.state),
      required:item?.required!==false}))};
}

function taskDetails(run,view) {
  const steps=list(run.steps);
  const start=Math.max(0,steps.length-8);
  return safeDetails({startedAt:run.startedAt,finishedAt:run.finishedAt,changes:recordedChanges(run),report:reportFor(run),
    steps:steps.slice(start).map((step,index)=>({number:start+index+1,role:step.roleId,kind:step.kind,
      state:step.state,access:step.access,attempt:step.attempt})),
    checks:list(view?.items).map(({condition,state})=>({kind:condition.kind,required:condition.required,
      state:run.deliveryCheckPending?'unverified':state}))});
}

module.exports={browserFamily,safeDetails,taskDetails};
