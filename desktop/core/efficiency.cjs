'use strict';

const {createHash}=require('node:crypto');
const {page,projectFilter,matchingThreads}=require('./team-activity.cjs');
const {evidenceRun,firstDeliveryRun,singleReceiptState}=require('./project-evidence-view.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {checklistView}=require('./final-delivery-view.cjs');

function taskType(run) {
  if(run.goal) return '持续目标';
  if(run.parallel) return '并行试改';
  if(run.namedDraft) return '具名草稿';
  if(run.proposalId) return '网页试改';
  if(run.source?.kind==='inbox') return '外部事件';
  if(run.source?.kind==='device') return '设备只读任务';
  if(run.source?.kind==='automation') return '自动化';
  if(run.workflow) return '工作流';
  if(run.reviewOnly) return '只读任务';
  // The manager always plans with read access. Until the plan is populated,
  // use the effective roles it can assign, including the user's named subset.
  // Completed rounds and legacy records still use the actual step accesses.
  if(run.reviewOnly===false && ['queued','running'].includes(run.state) &&
      run.steps?.length===1 && run.steps[0].kind==='plan' && run.roles?.some(role=>
        role.id!=='manager' && role.enabled!==false && role.access==='write' &&
        (!run.mentions?.length || run.mentions.includes(role.id)) && !run.restrictedRoleIds?.includes(role.id)))
    return '普通任务';
  if(run.steps?.length && run.steps.every(step=>step.access==='read')) return '只读任务';
  return '普通任务';
}

function browserConclusion(record) {
  const rows=record.results,steps=record.steps;
  if(!['passed','failed'].includes(record.state) || !record.url || record.url!==record.finalUrl ||
      !Array.isArray(rows) || !Array.isArray(steps) || !steps.length || steps.length!==rows.length ||
      !rows.every((row,index)=>row?.selector && row.selector===steps[index]?.selector && row.action===steps[index].action &&
        row.state===(index===rows.length-1?record.state:'passed'))) return 'unverified';
  const last=rows.at(-1);
  if(last.action==='assertText' && (record.state==='passed' || last.textMismatch)) return record.state;
  if(last.action==='assertCount' && Number.isInteger(last.actualCount) && last.expectedCount===steps.at(-1).value &&
      (last.actualCount===last.expectedCount)===(record.state==='passed')) return record.state;
  return 'unverified';
}

function firstCheck(run,thread,observedAt) {
  const first=run.deliveryChecks?.[0] ?? run.deliveryCheck;
  if(first) {
    const checklist=checklistView({acceptance:run.acceptance || run.source?.acceptance,deliveryChecks:[first]});
    if(checklist) return checklist.items.some(item=>item.condition.required!==false)?checklist.state:'unverified';
    return singleReceiptState(thread,firstDeliveryRun(run),first,observedAt);
  }
  if(run.acceptance || run.source?.acceptance) return 'unverified';
  const verification=run.verifications?.find(item=>item.required || !run.requiredTest || item.scriptId===run.requiredTest);
  if(verification) {
    if(verification.kind==='browser') return browserConclusion(verification);
    if(verification.kind!=='test' || !verification.workbenchTest || !Number.isInteger(verification.exitCode) ||
       (verification.exitCode===0)!==(verification.state==='passed')) return 'unverified';
    return ['passed','failed'].includes(verification.state)?verification.state:'unverified';
  }
  if(run.requiredTest) return 'unverified';
  const review=run.steps?.find(step=>step.kind==='review');
  const verdict=(review?.attemptHistory?.[0] || review)?.verdict;
  return verdict==='pass'?'passed':verdict==='fail'?'failed':'unverified';
}

function confirmedCost(value) {
  if(!value || !Number.isFinite(value.amount) || value.amount<0 || value.amount>1e9 ||
     typeof value.currency!=='string' || !/^[A-Z]{3}$/.test(value.currency)) return null;
  return {amount:value.amount,currency:value.currency};
}

// Round-level evidence matters for both dashboards and model choice. A
// standalone number on a step cannot overrule a disputed charge or binding.
function trustedHistory(run) {
  const {goal}=run;
  if(!goal) return true;
  if(goal.budgetBreach) return false;
  if(goal.config?.version!==2) return !goal.config?.billing && !goal.planSeal;
  return require('./workflow-goal.cjs').intactGoal(run);
}

function median(values) {
  if(!values.length) return null;
  values.sort((left,right)=>left-right);
  const middle=Math.floor(values.length/2);
  return values.length%2?values[middle]:(values[middle-1]+values[middle])/2;
}

// A legacy round may lack outer timestamps. Respect every bound that is
// recorded, and never infer a step duration from its round or its neighbours.
function observedDuration(run,now,span=run,previous,next) {
  const {startedAt,finishedAt}=span;
  const created=run.createdAt ?? 0,start=run.startedAt ?? created,end=run.finishedAt ?? now;
  if(![created,start,end,startedAt,finishedAt].every(Number.isSafeInteger) ||
      created<0 || start<created || startedAt<start || finishedAt<startedAt || finishedAt>end || end>now) return null;
  if(previous?.finishedAt!=null && (!Number.isSafeInteger(previous.finishedAt) || previous.finishedAt>startedAt) ||
      next?.startedAt!=null && (!Number.isSafeInteger(next.startedAt) || next.startedAt<finishedAt)) return null;
  return finishedAt-startedAt;
}

function manualCount(run) {
  const manual=new Set();
  for(const check of run.deliveryChecks || []) for(const item of check.items || []) {
    if(item.manualNote) manual.add(JSON.stringify([item.id,item.checkedAt || check.checkedAt,item.state]));
  }
  for(const entry of run.goal?.interventions || []) manual.add(entry.id);
  let count=manual.size+(run.supplements || []).filter(note=>!note.withdrawnAt).length+(run.deviceReplies?.length || 0);
  for(const step of run.steps || []) {
    count+=step.toolTransfers?.length || 0;
    if(step.deliveryRemediation) count++;
    for(const before of step.attemptHistory || []) {
      const next=(before.attempt || 1)+1;
      if(!run.recovery?.events?.some(event=>event.stepId===step.id && event.attempt===next) &&
        !step.toolTransfers?.some(transfer=>transfer.attempt===next) && !step.originalReviewContinuation) count++;
    }
  }
  return count;
}

function samplesFor(thread,now) {
  const samples=[];
  let refreshAt=Infinity;
  for(const run of thread.runs || []) {
    if(!['completed','failed','interrupted','cancelled'].includes(run.state)) continue;
    const duration=observedDuration(run,now);
    const first=run.deliveryChecks?.[0] ?? run.deliveryCheck;
    for(const at of [run.finishedAt,first?.checkedAt]) {
      if(Number.isSafeInteger(at) && at>now) refreshAt=Math.min(refreshAt,at);
    }
    const trusted=trustedHistory(run);
    const parts=[];
    for(const step of run.steps || []) {
      if(step.localSummary) continue;
      const repair=!!(step.deliveryRemediation || step.repairOfStepId || step.goalRepair);
      for(const attempt of [...(step.attemptHistory || []),step]) {
        if(!attempt.startedAt && ['skipped','queued','cancelled','interrupted'].includes(attempt.state)) continue;
        const model=trusted && typeof attempt.confirmedModel==='string'?attempt.confirmedModel.trim():'';
        const provider=attempt.provider || step.provider || '';
        parts.push({role:step.roleId || '',roleName:step.roleName || step.roleId || '未记录职位',
          model:model?JSON.stringify([provider,model]):'',modelName:model?[provider,model].filter(Boolean).join(' · '):'未确认实际模型',
          repair:repair?step.id:null,cost:trusted?confirmedCost(attempt.confirmedCost):null});
      }
    }
    samples.push({project:thread.project,type:taskType(run),state:trusted?firstCheck(evidenceRun(thread,run),thread,now):'unverified',duration,parts,
      draft:Boolean(run.goal?.directory && !run.goal.adoptedAt),
      cost:trusted?confirmedCost(run.confirmedCost):null,disputed:!trusted,manual:manualCount(run)});
  }
  return {samples,refreshAt,observedAt:now};
}

function grouped(sample,by) {
  if(by==='project' || by==='type') {
    const id=by==='project'?projectTeamKey(sample.project):sample.type;
    return [{id,label:sample[by],parts:sample.parts,cost:sample.cost}];
  }
  const groups=new Map();
  for(const part of sample.parts) {
    const id=part[by] || 'unknown';
    if(!groups.has(id)) groups.set(id,{id,label:part[by+'Name'],parts:[]});
    groups.get(id).parts.push(part);
  }
  if(!groups.size) return [{id:'unknown',label:by==='role'?'未记录职位':'未确认实际模型',parts:[]}];
  return [...groups.values()];
}

function aggregate(bucket,sample,group,by) {
  bucket.samples++;
  if(sample.disputed) bucket.disputed=(bucket.disputed || 0)+1;
  const originalPending=by==='project' && sample.draft && sample.state==='passed';
  if(sample.state==='passed' && !originalPending) bucket.passed++;
  if(sample.state==='unverified' || originalPending) bucket.unverified++;
  if(sample.duration!=null) bucket.times.push(sample.duration);
  bucket.interventions+=sample.manual;
  bucket.repairs+=new Set(group.parts.flatMap(item=>item.repair?[item.repair]:[])).size;
  const charges=group.cost?[group.cost]:group.parts.map(part=>part.cost);
  if(charges.length && charges.every(Boolean)) {
    bucket.costSamples++;
    for(const charge of charges) {
      bucket.currencies.add(charge.currency);
      bucket.amount+=charge.amount;
    }
  }
}

function summarize({times,currencies,amount,...row},by) {
  const known=row.samples-row.unverified;
  const currency=currencies.size===1?[...currencies][0]:null;
  const id=createHash('sha256').update(JSON.stringify([by,row.id])).digest('hex').slice(0,24);
  return {...row,id,known,passRate:known?row.passed/known:null,unverifiedRate:row.samples?row.unverified/row.samples:null,
    medianMs:median(times),durationSamples:times.length,currency,cost:currency?Number(amount.toFixed(8)):null};
}

function reportFor(batches,by) {
  const buckets=new Map();
  let samples=0;
  for(const batch of batches) {
    for(const sample of batch) {
      samples++;
      for(const group of grouped(sample,by)) {
        if(!buckets.has(group.id)) buckets.set(group.id,{id:group.id,label:group.label,samples:0,passed:0,unverified:0,
          repairs:0,interventions:0,times:[],currencies:new Set(),amount:0,costSamples:0});
        aggregate(buckets.get(group.id),sample,group,by);
      }
    }
  }
  const sorted=[...buckets.values()].sort((left,right)=>right.samples-left.samples || left.id.localeCompare(right.id));
  return {by,batches,samples,rows:sorted.map(row=>summarize(row,by))};
}

class EfficiencyIndex {
  constructor(store) {this.store=store;this.cache=new Map();this.report=null;}
  invalidate(thread) {
    if(thread) this.cache.delete(typeof thread==='string'?thread:thread.id);
    else this.cache.clear();
    this.report=null;
  }
  query(query={}) {
    const by=query.groupBy || 'project';
    if(!['project','role','model','type'].includes(by)) throw new Error('请选择有效的效能分组。');
    const filter=projectFilter(this.store,query.project);
    const batches=[],now=Date.now();
    for(const thread of matchingThreads(this.store,filter)) {
      const revision=this.store.journal?.known?.get(thread.id) ?? null;
      let cached=this.cache.get(thread.id);
      if(!cached || cached.revision!==revision || cached.at!==thread.updatedAt || cached.project!==thread.project || cached.length!==thread.runs?.length ||
          now<cached.observedAt || now>=cached.refreshAt) {
        cached={revision,at:thread.updatedAt,project:thread.project,length:thread.runs?.length,...samplesFor(thread,now)};
        if(this.cache.size>=1000 && !this.cache.has(thread.id)) this.cache.delete(this.cache.keys().next().value);
        this.cache.set(thread.id,cached);
      }
      if(cached.samples.length) batches.push(cached.samples);
    }
    if(typeof this.store.threads.has==='function') {
      for(const id of this.cache.keys()) if(!this.store.threads.has(id)) this.cache.delete(id);
    }
    // Recheck project visibility on every page. Only reuse the previous report
    // if every contributing thread still has the same summary, in the same order.
    const previous=this.report;
    if(previous?.by!==by || previous.batches.length!==batches.length ||
       batches.some((batch,index)=>batch!==previous.batches[index])) this.report=reportFor(batches,by);
    const result=page(this.report.rows,query);
    return {...result,samples:this.report.samples,rows:result.rows.map(row=>({...row}))};
  }
}

module.exports={EfficiencyIndex,confirmedCost,firstCheck,taskType,trustedHistory,observedDuration};
