'use strict';

const {projectThreads}=require('./project-threads.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const {directoryIdentity}=require('./project-directory.cjs');
const {taskType,firstCheck,confirmedCost,trustedHistory,observedDuration}=require('./efficiency.cjs');
const {minimumSamples}=require('./model-strategy.cjs');
const {validRecord,checklistRefs}=require('./model-strategy-evidence.cjs');
const {firstDeliveryRun}=require('./project-evidence-view.cjs');

const key=({provider,model})=>JSON.stringify([provider,model]);
// Decomposition uses read-only work steps so the planner cannot change the
// workflow. For history, only exclude them as authors after trustedHistory()
// has checked the sealed plan and the recorded action agrees with the step.
function goalPlan(step,run) {
  if(step.kind!=='work' || step.roleId!=='manager' || step.access!=='read' || step.goalWriter ||
      step.workflowStepId || !Array.isArray(step.goalAnalysis) || !step.goalAnalysis.length) return false;
  if(!run) return true; // The current planning request has no result yet.
  const {goal}=run;
  if(goal?.config?.version!==2 || goal.config.decompose!==true || step.state!=='completed' ||
      step.files?.length || step.diff || step.unverifiedFileChanges?.length) return false;
  const actions=goal.actions.filter(item=>item.stepId===step.id && item.attempt===step.attempt);
  const action=actions[0];
  return actions.length===1 && action.kind==='plan' && action.roleId===step.roleId && action.state==='passed' &&
    action.round===1 && action.startedAt<=action.dispatchedAt && action.dispatchedAt<=action.finishedAt &&
    action.id===require('./workflow-goal.cjs').digest([goal.binding,action.round,[step.id,step.attempt]]);
}

function phase(step,run) {
  if(step.kind==='review') return 'review';
  if(step.kind==='plan' || goalPlan(step,run)) return 'plan';
  if(step.kind==='summary') return 'summary';
  return step.access==='write' || step.goalWriter?'write':'read';
}

function median(values) {
  if(!values.length) return null;
  values.sort((a,b)=>a-b);
  const middle=Math.floor(values.length/2);
  return values.length%2?values[middle]:(values[middle-1]+values[middle])/2;
}

// A review verdict assesses the delivered work, not the reviewer or planner.
// An ambiguous group result never becomes a pass for each participating model.
function attributableCheck(thread,run,step,now) {
  if(!['read','write'].includes(phase(step,run)) || step.attemptHistory?.length || (step.attempt ?? 1)!==1 ||
      step.state!=='completed' || run.deliveryCheckPending || !Number.isFinite(step.finishedAt) ||
      !Number.isFinite(step.startedAt) || step.finishedAt<step.startedAt) return 'unverified';
  const authors=run.steps.filter(item=>['read','write'].includes(phase(item,run)) &&
    !item.repairOfStepId && !item.deliveryRemediation && !item.goalRepair && item.state!=='skipped');
  if(authors.length!==1 || authors[0]!==step) return 'unverified';
  const receipt=run.deliveryChecks?.[0] ?? run.deliveryCheck;
  if(receipt) {
    if(receipt.runId!=null && receipt.runId!==run.id || receipt.replyStepId && receipt.replyStepId!==step.id ||
       !Number.isFinite(receipt.checkedAt) || receipt.checkedAt<step.finishedAt ||
       receipt.checkedAt>now) return 'unverified';
    const acceptance=run.acceptance || run.source?.acceptance;
    if(!acceptance || acceptance.replyContains && receipt.replyStepId!==step.id ||
       !Array.isArray(acceptance.items) && ![acceptance.path,acceptance.replyContains].some(value=>typeof value==='string' && value.trim()))
      return 'unverified';
    if(Array.isArray(acceptance.items)) {
      const refs=checklistRefs(thread,firstDeliveryRun(run),receipt,step.finishedAt,now);
      const required=acceptance.items.filter(item=>item.required!==false);
      if(!required.length || required.some(item=>!refs.some(ref=>ref.id===item.id))) return 'unverified';
      // A required answer may be supplied by the summary rather than by
      // the sole file writer. Its owner is stored on the checklist item.
      if(required.some(item=>item.kind==='reply' &&
          receipt.items.find(row=>row.id===item.id)?.replyStepId!==step.id)) return 'unverified';
    } else if(acceptance.path && (receipt.path!==acceptance.path || receipt.state==='passed' &&
        (receipt.fileState!=='passed' || !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
         acceptance.freshness==='changed' && !['created','changed'].includes(receipt.freshness)))) return 'unverified';
  } else if(run.verifications?.length) {
    const record=run.verifications.find(item=>item.required || !run.requiredTest || item.scriptId===run.requiredTest);
    if(!validRecord(run,record,step.finishedAt,thread,undefined,now) || run.requiredTest && record.scriptId!==run.requiredTest) return 'unverified';
  } else {
    const review=run.steps.find(item=>item.kind==='review');
    const initial=review?.attemptHistory?.[0] || review;
    if(!review?.dependsOn?.includes(step.id) || review.access!=='read' ||
       !Number.isFinite(initial.startedAt) || initial.startedAt<step.finishedAt) return 'unverified';
  }
  return firstCheck(run,thread,now);
}

function currentDirectory(project) {
  try {return directoryIdentity(project);} catch {return '';}
}

// The path alone may now name another checkout. All model groups in a
// conversation share its original project, even if the sampled role never
// had a group. Old unbound archives remain readable without binding them.
function sameDirectory(records,scope,thread) {
  if(records?.matchesThread && !records.matchesThread(scope,thread.id)) return false;
  return thread.runs.every(({modelPlans})=>{
    if(modelPlans===undefined) return true;
    return modelPlans && typeof modelPlans==='object' && !Array.isArray(modelPlans) &&
      Object.values(modelPlans).every(plan=>plan && typeof plan==='object' && !Array.isArray(plan) &&
        (!Object.hasOwn(plan,'directory') || scope.identity && plan.directory===scope.identity));
  });
}

// Only store the numeric observations and outcome for the last query per
// unopened conversation. A loaded conversation may change between saves.
const observations=new WeakMap();

function measured(thread,roleId,type,kind,now,buckets) {
  const samples=[];
  for(const run of thread.runs) {
    if(!['completed','failed'].includes(run.state) || !Array.isArray(run.steps) || taskType(run)!==type || !trustedHistory(run)) continue;
    const used=new Map();
    for(const step of run.steps) {
      if(step.roleId!==roleId || phase(step,run)!==kind ||
          step.deliveryRemediation || step.goalRepair || step.repairOfStepId) continue;
      const attempts=[...(step.attemptHistory || []),step];
      for(const [i,attempt] of attempts.entries()) {
        if(!['completed','failed'].includes(attempt.state) || typeof attempt.confirmedModel!=='string' ||
            !attempt.confirmedModel.trim() || !attempt.provider || attempt.modelDecision?.blocked) continue;
        const model=key({provider:attempt.provider,model:attempt.confirmedModel.trim()});
        const prior=used.get(model);
        if(!buckets.has(model) || prior?.completed || prior && attempt.state==='failed') continue;
        // A completed retry can supply duration and cost, never a first pass.
        const sample=prior || {model,state:attempt===step?attributableCheck(thread,run,step,now):'unverified'};
        if(!prior) {used.set(model,sample);samples.push(sample);}
        if(attempt.state!=='completed') continue;
        sample.completed=true;
        sample.duration=observedDuration(run,now,attempt,attempts[i-1],attempts[i+1]);
        sample.charge=confirmedCost(attempt.confirmedCost);
      }
    }
  }
  return samples;
}

// Later clock readings can change the validity of nested receipts or retries.
// Avoid caching any such record, including timestamps in legacy formats.
function settledTimes(thread,now) {
  const stack=[thread];
  while(stack.length) {
    const item=stack.pop();
    for(const field of Object.keys(item)) {
      const value=item[field];
      if(typeof value==='number' && value>now) return false;
      if(value && typeof value==='object') stack.push(value);
    }
  }
  return true;
}

function historyRows(store,project,scope,roleId,type,currentStep,choices) {
  const now=Date.now(),kind=phase(currentStep);
  const buckets=new Map(choices.map(({choice,remainingPercent})=>[key(choice),{
    ...choice,remainingPercent,samples:0,known:0,passed:0,times:[],amounts:[],currencies:new Set(),
  }]));
  const query=JSON.stringify([scope.key,scope.identity,roleId,type,kind,...buckets.keys()]);
  for(const row of projectThreads(store,project,true)) {
    const cold=store.threads.cold?.get(row.id)===row;
    const cached=cold && observations.get(row);
    let samples;
    if(cached && cached.query===query && now>=cached.at && store.journal.sameArchive(row.id,cached.revision)) {
      if(store.projectExperience?.matchesThread && !store.projectExperience.matchesThread(scope,row.id)) continue;
      samples=cached.samples;
    }
    if(!samples) {
      const thread=cold?store.threads.read(row.id):row;
      if(!sameDirectory(store.projectExperience,scope,thread)) continue;
      samples=measured(thread,roleId,type,kind,now,buckets);
      const revision=cold && store.journal?.versions?.get(thread)?.revision;
      if(revision && scope.identity && store.journal.sameArchive && samples.length<=128 && settledTimes(thread,now))
        observations.set(row,{query,revision,at:now,samples});
    }
    for(const {model,state,duration,charge} of samples) {
      const bucket=buckets.get(model);
      bucket.samples++;
      if(state==='passed') bucket.passed++;
      if(state==='passed' || state==='failed') bucket.known++;
      if(duration!=null) bucket.times.push(duration);
      if(charge) {bucket.amounts.push(charge.amount);bucket.currencies.add(charge.currency);}
    }
  }
  return [...buckets.values()].map(({times,amounts,currencies,...row})=>({
    ...row,unverified:row.samples-row.known,durationSamples:times.length,medianMs:median(times),
    costSamples:amounts.length,mixedCurrencies:currencies.size>1,currency:currencies.size===1?[...currencies][0]:null,
    medianCost:currencies.size===1?median(amounts):null,
  }));
}

const dimensions={
  quality:{label:'首验通过率',count:'known',value:row=>-row.passed/row.known},
  speed:{label:'耗时中位数',count:'durationSamples',value:row=>row.medianMs},
  economy:{label:'费用中位数',count:'costSamples',value:row=>row.medianCost},
};
const metrics=Object.keys(dimensions);
const balancedGroups=[metrics,...metrics.flatMap((first,i)=>metrics.slice(i+1).map(second=>[first,second]))];
const labels=names=>names.map(name=>dimensions[name].label).join('、');
const available=(row,name)=>row[dimensions[name].count]>=minimumSamples &&
  (name!=='economy' || row.currency!==null);

function balancedGaps(rows,usable,mixed) {
  return rows.map(row=>{
    const missing=metrics.filter(name=>!(mixed && name==='economy') && !available(row,name));
    if(!missing.length) return '';
    const model=rows.some(other=>other!==row && other.model===row.model)?row.provider+' · '+row.model:row.model;
    return model+' 的'+labels(missing)+'有效样本不足 '+minimumSamples+' 轮'+
      (usable.length && !usable.includes(row)?'，未参与排序':'')+'。';
  }).join('');
}

function recommend(store,project,step,type,choices,strategy) {
  const scope={key:projectTeamKey(project),identity:currentDirectory(project)};
  const rows=historyRows(store,project,scope,step.roleId,type,step,choices);
  if(!scope.identity) return {rows,selected:null,reason:'当前项目目录无法核对，未按历史记录排序。'};
  if(currentDirectory(project)!==scope.identity)
    return {rows:[],selected:null,reason:'读取历史记录时项目目录已变化，未使用这些样本。'};
  const balanced=strategy==='balanced';
  const mixed=rows.some(row=>row.mixedCurrencies) || new Set(rows.map(row=>row.currency).filter(Boolean)).size>1;
  // Choose on coverage alone. Try all three metrics before pairs, keeping
  // declaration order when equally many candidates support a pair.
  let relevant=[],usable=[];
  for(const names of balanced?balancedGroups:[[strategy]]) {
    if(names.length<relevant.length) break;
    if(mixed && names.includes('economy')) continue;
    const group=rows.filter(row=>names.every(name=>available(row,name)));
    if(group.length>=2 && group.length>usable.length) {relevant=names;usable=group;}
  }
  const detail=(balanced || strategy==='economy') && mixed?'币种不一致，未比较费用。':'';
  const gaps=balanced?balancedGaps(rows,usable,mixed):'';
  if(!usable.length) {
    const minimum=balanced?'均衡模式要求至少两个候选在相同的两项指标上各有 ':'每项指标至少需要两个候选各有 ';
    return {rows,selected:null,reason:detail+'可比样本不足，沿用候选顺序。'+minimum+minimumSamples+' 轮有效记录。'+gaps};
  }
  // Ordinal ranks avoid converting money into time or inventing a quality
  // score. Equal ranks retain the user's order, with known quota as tie-break.
  const rank=row=>relevant.reduce((sum,name)=>{
    const {value}=dimensions[name];
    return sum+usable.filter(other=>value(other)<value(row)).length;
  },0);
  const quotas=usable.every(row=>Number.isFinite(row.remainingPercent));
  const best=usable.slice().sort((a,b)=>rank(a)-rank(b) || (quotas?b.remainingPercent-a.remainingPercent:0))[0];
  const selected=choices.find(item=>key(item.choice)===key(best)).choice;
  const missing=!balanced && usable.length<rows.length?'样本不足的候选未参与排序。':'';
  return {rows,selected,reason:detail+missing+'同项目、职位和任务类型下，比较 '+usable.length+' 个候选的'+labels(relevant)+
    (relevant.length>1?'，将各项名次相加':'')+(quotas?'，并列时优先剩余额度较高者':'')+'。'+gaps};
}

module.exports={recommend,projectThreads};
