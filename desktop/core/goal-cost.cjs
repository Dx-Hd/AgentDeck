'use strict';

const {createHash}=require('node:crypto');
const {projectTeamKey,modelGroupPlan}=require('./project-team.cjs');
const {directoryIdentity}=require('./project-directory.cjs');
const {mergeModelLimits,effortLimits}=require('./model-limits.cjs');

// Up to 10^6 currency units × 10^8 ticks is below MAX_SAFE_INTEGER.
const scale=1e8;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const format=/^[A-Z]{3}$/;
const invalid=()=>new Error('无法确认适配器的单次费用硬上限、币种或执行身份。');
function money(value) {
  if(!Number.isFinite(value) || value<0 || value>1e6) return false;
  return Math.round(value*scale)/scale===value;
}
const representable=(value,version)=>money(value) && (version===2 || version===1 && Math.round(value*1e6)/1e6===value);
const fits=(config,amount)=>money(amount) && amount<=config.maxCost &&
  (config.maxRequestCost===undefined || money(config.maxRequestCost) && config.maxRequestCost<=config.maxCost && amount<=config.maxRequestCost);
function decimal(value) {
  return money(value)?value.toFixed(8).replace(/\.?0+$/,''):String(value);
}
// Inspect the wire literal before JSON conversion can erase sub-tick charges
// (including underflow to zero). Allow scientific notation from JSON.stringify.
function exactAmount(value,raw) {
  if(!money(value) || !raw || raw.length>96) return false;
  const match=/^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(raw);
  if(!match) return false;
  const [,whole,fraction='',exponent='0']=match;
  const digits=(whole+fraction).replace(/^0+/,'');
  if(!digits) return value===0;
  const shift=8+Number(exponent)-fraction.length;
  if(shift>14 || shift < -digits.length) return false;
  const ticks=BigInt(Math.round(value*scale));
  return shift>=0?BigInt(digits)*10n**BigInt(shift)===ticks:BigInt(digits)===ticks*10n**BigInt(-shift);
}
function total(values) {
  let units=0;
  for(const amount of values) {
    if(!money(amount)) return NaN;
    units+=Math.round(amount*scale);
    if(!Number.isSafeInteger(units)) return NaN;
  }
  return Number.isSafeInteger(units)?units/scale:NaN;
}

// The limit must be enforced by the registered adapter before incurring a
// charge. A price estimate or a bill returned only after execution is insufficient.
function control(input) {
  if(input===undefined) return;
  const scoped=input?.version===2 && input.scope==='request';
  if(!input || typeof input!=='object' || Array.isArray(input) || !(input.version===1 || scoped) ||
     input.enforcement!=='hard' || !format.test(input.currency) || typeof input.currency!=='string' ||
     !representable(input.maxPerRequest,input.version) || Object.keys(input).some(key=>
       !(scoped && key==='scope') && !['version','enforcement','currency','maxPerRequest'].includes(key)))
    throw invalid();
  return {version:input.version,...(scoped?{scope:'request'}:{}),enforcement:'hard',currency:input.currency,maxPerRequest:input.maxPerRequest};
}

function bound(registered,config) {
  let cap;
  try {cap=control(registered?.costControl);} catch {return NaN;}
  if(!cap || config?.version!==2 || !config.allowMetered || !config.costCurrency ||
     cap.currency!==config.costCurrency || !fits(config,cap.maxPerRequest)) return NaN;
  return cap.maxPerRequest;
}

const changedDirectory=()=>new Error('计费授权对应的项目目录已变化，请重新核对。');
function directorySeal(project) {
  try {return digest([projectTeamKey(project),directoryIdentity(project)]);}
  catch {throw changedDirectory();}
}

function enrollment(engine,workflow,config) {
  if(!engine.adapters.meteredGoals || config.maxCost==null) return;
  if(!money(config.maxCost) || !config.allowMetered || !format.test(config.costCurrency))
    throw new Error('当前来源无法计量或预留费用。请先核对币种、单次硬上限及本次目标的计费授权。');
  const project=workflow.project,directory=directorySeal(project);
  const team=engine.store.projectTeam(project);
  const ids=new Set(['manager',...workflow.steps.map(step=>step.roleId)]);
  const roles=engine.store.rolesForRun(undefined,project);
  const participants=[],bindings=new Map();
  for(const id of ids) {
    const role=roles.find(item=>item.id===id);
    if(!role) throw invalid();
    const original=engine.store.roles.find(item=>item.id===id);
    const plan=modelGroupPlan(original,team,role,false);
    const choices=plan?plan.candidates:[role];
    const eligible=[];
    for(const item of choices) {
      if(plan && (!plan.allowPaid || role.provider!==item.provider && !plan.allowCrossProvider)) continue;
      const price=engine.adapters.goalChargeBound(item,config);
      if(!item.model || !fits(config,price)) continue;
      if(!bindings.has(item.provider)) bindings.set(item.provider,engine.dispatchProfile(item.provider));
      const choice=[item.provider,item.model,item.effort || '',price];
      const registration=engine.store.settings.get('cliAdaptersV1')?.find(entry=>entry.id===item.provider);
      if(registration?.costControl?.version===2) choice.push(2);
      eligible.push(choice);
    }
    if(!eligible.length) throw new Error('「'+role.name+'」没有可确认硬上限和币种的明确模型，请核对单次费用上限及总预算。');
    participants.push({roleId:id,name:role.name,choices:eligible,grant:digest([role,plan])});
  }
  if(directorySeal(project)!==directory) throw changedDirectory();
  const version=digest([projectTeamKey(project),directory,workflow.id,workflow.name,workflow.text,workflow.steps,workflow.acceptance,
    config,participants,[...bindings],roles.filter(role=>ids.has(role.id)),team?.modelGroups]);
  return {version,projectKey:projectTeamKey(project),directory,participants,bindings:Object.fromEntries([...bindings].map(([id,value])=>[id,digest(value)]))};
}

// The approval fixes a price per role and model. Neither the running total
// nor the action list alone is sufficient when restoring a saved goal.
function offerVersion(billing,roleId,profile,amount) {
  const person=billing.participants.find(row=>row.roleId===roleId);
  const choice=profile && person?.choices.find(([provider,model,effort,price])=>
    provider===profile.provider && model===profile.model && effort===(profile.effort || '') && price===amount);
  return choice?.length===4?1:choice?.length===5 && choice[4]===2?2:0;
}

function modelKind(step) {
  return step.goalReview?'review':step.goalRepair?'rework':step.goalAnalysis?'plan':'work';
}

const modelKinds=new Set(['review','rework','plan','work']);
const validCost=(cost,version)=>!!cost && Object.keys(cost).every(k=>k==='amount'||k==='currency') &&
  typeof cost.currency==='string' && format.test(cost.currency) && representable(cost.amount,version);
const sameCost=(a,b)=>a?.amount===b?.amount && a?.currency===b?.currency;
const key=(step,attempt)=>JSON.stringify([step,attempt]);
const actionId=(goal,entry)=>digest([goal.binding,entry.round,[entry.stepId,entry.attempt]]);

function validLedger(run) {
  const {goal}=run,{billing,costCurrency,maxCost,allowMetered}=goal.config;
  if(!billing) return true;
  if(!allowMetered || !money(maxCost) || typeof costCurrency!=='string' || !format.test(costCurrency) ||
      !Array.isArray(billing.participants)) return false;
  const attempts=new Map();
  for(const step of run.steps) {
    if(step.attemptHistory && !Array.isArray(step.attemptHistory)) return false;
    for(const attempt of [...step.attemptHistory || [],step]) {
      if(!Number.isSafeInteger(attempt?.attempt) || attempt.attempt<1) return false;
      const id=key(step.id,attempt.attempt);
      if(attempts.has(id)) return false;
      attempts.set(id,{step,attempt});
    }
  }
  for(const item of goal.actions) {
    if(!modelKinds.has(item.kind)) {
      if(item.costBound!=null || item.actualCost || item.dispatchedAt || item.stepId || item.attempt) return false;
      continue;
    }
    const match=attempts.get(key(item.stepId,item.attempt));
    if(!match || match.action || !Number.isSafeInteger(item.round) || item.round<1 || item.round>goal.round ||
        item.id!==actionId(goal,item)) return false;
    match.action=item;
    const {step,attempt}=match;
    if(item.kind!==modelKind(step) || item.roleId!=null && step.roleId!==item.roleId) return false;
    if(item.costBound==null) {
      if(item.dispatchedAt || item.actualCost || attempt.confirmedCost || item.state==='passed') return false;
      continue;
    }
    const profile=attempt===step?step.role:attempt.requested;
    const version=offerVersion(billing,item.roleId,profile,item.costBound);
    if(!fits(goal.config,item.costBound) || !representable(item.costBound,version) || !Number.isSafeInteger(item.dispatchedAt) || item.dispatchedAt<=0 ||
        item.roleId!==step.roleId || (item.chargeVersion??1)!==version ||
        attempt.provider!==profile.provider || attempt.confirmedModel && attempt.confirmedModel!==profile.model ||
        profile.effort && attempt.confirmedEffort && attempt.confirmedEffort!==profile.effort) return false;
    if(!item.actualCost && !attempt.confirmedCost) {
      // A live, reserved request may still await a receipt. Once interrupted
      // it cannot turn back into an undispatched action and release its cap.
      if(item.state==='running' && goal.state==='running' && attempt.state==='running') continue;
      return false;
    }
    if(!validCost(item.actualCost,version) || !sameCost(item.actualCost,attempt.confirmedCost) ||
        item.actualCost.currency!==costCurrency || item.actualCost.amount>item.costBound) return false;
  }
  for(const {attempt,action} of attempts.values()) {
    if((attempt.confirmedCost || attempt.state==='completed') && !action?.actualCost) return false;
  }
  return true;
}

// Keep well-formed receipts visible even when a model reported the wrong
// currency or exceeded the cap. Never add conflicting copies of one bill.
function reportedCosts(goal) {
  const amounts=new Map(),claims=new Map();
  for(const entry of goal.actions) {
    const cost=entry?.actualCost;
    if(!cost) continue;
    if(goal.config.billing) {
      if(!validCost(cost,entry.chargeVersion??1) || entry.id!==actionId(goal,entry)) continue;
      if(claims.has(entry.id) && !sameCost(claims.get(entry.id),cost)) {
        claims.set(entry.id,null);
        continue;
      }
    } else if(typeof cost.currency!=='string' || !format.test(cost.currency) ||
        !Number.isFinite(cost.amount) || cost.amount<0 || cost.amount>1e9) continue;
    claims.set(goal.config.billing?entry.id:entry,cost);
  }
  for(const cost of claims.values()) {
    if(!cost) continue;
    if(!amounts.has(cost.currency)) amounts.set(cost.currency,[]);
    amounts.get(cost.currency).push(cost.amount);
  }
  return Array.from(amounts,([currency,values])=>({currency,
    amount:values.every(money)?total(values):values.reduce((sum,value)=>sum+value,0)})).filter(item=>Number.isFinite(item.amount));
}

function assertBillingDirectory(billing,project) {
  if(!billing) return;
  // A legacy ledger remains readable, but a path alone cannot authorize a
  // new charge. The approval is bound to the source project, not its draft.
  if(billing.projectKey!==projectTeamKey(project) || !billing.directory || billing.directory!==directorySeal(project))
    throw changedDirectory();
}

function authorization(engine,goal,step,record,project) {
  const config=goal.config,billing=config.billing;
  if(!billing) return;
  assertBillingDirectory(billing,project);
  const {provider}=step.role;
  const participant=billing.participants.find(item=>item.roleId===step.roleId);
  const live=engine.store.rolesForRun(undefined,billing.projectKey).find(role=>role.id===step.roleId);
  const group=modelGroupPlan(engine.store.roles.find(item=>item.id===step.roleId),
    engine.store.projectTeam(billing.projectKey),live,false);
  if(!live || participant?.grant!==digest([live,group]) || group &&
    (!group.allowPaid || live.provider!==provider && !group.allowCrossProvider)) throw invalid();
  const permitted=offerVersion(billing,step.roleId,step.role,record.costBound);
  if(!permitted || billing.bindings[provider]!==digest(engine.dispatchProfile(provider)) || !config.allowMetered ||
     !fits(config,record.costBound) || !representable(record.costBound,permitted) || !format.test(config.costCurrency)) throw invalid();
  return {version:permitted,id:record.id,maximum:record.costBound,currency:config.costCurrency};
}

async function beforeSubmission(def,request,role,project,read) {
  const registered=control(def.costControl);
  if(!request || !registered || request.version!==registered.version || !/^[a-f0-9]{64}$/.test(request.id) ||
      request.maximum!==registered.maxPerRequest || request.currency!==registered.currency || !role.model) throw invalid();
  const catalog=await read();
  const current=control(catalog.costControl);
  const model=catalog.models.find(item=>item.id===role.model);
  if(!current || current.version!==registered.version || current.currency!==registered.currency || current.maxPerRequest!==request.maximum || !model ||
      role.effort && !model.efforts?.includes(role.effort)) throw invalid();
  const effort=role.effort || model.defaultEffort || '';
  const limits=mergeModelLimits(catalog,model,effortLimits(model,effort));
  if(limits.available===false || limits.quotaExhausted || limits.connected===false || limits.workspaceAvailable===false ||
      limits.access && !limits.access.includes(role.access) || limits.workspace && projectTeamKey(limits.workspace)!==projectTeamKey(project) ||
      limits.workspaces && !limits.workspaces.some(item=>projectTeamKey(item)===projectTeamKey(project))) throw invalid();
  return {limits,effort,paid:limits.paid || current.maxPerRequest>0};
}

function confirmSettlement(limit,result,grant) {
  const cost=result.confirmedCost;
  const identified=result.chargeId===limit.id && validCost(cost,limit.version) &&
    (limit.version!==2 || grant?.requestHash && result.requestHash===grant.requestHash && result.settlement==='confirmed');
  if(!identified || limit.currency!==cost.currency || cost.amount>limit.maximum)
    throw Object.assign(new Error('适配器的费用回执缺失、超出硬上限或不属于本次动作，已停止。'),
      {settlementUnverified:true,...(identified?{confirmedCost:{amount:cost.amount,currency:cost.currency}}:{})});
}

module.exports={money,total,decimal,exactAmount,control,bound,enrollment,authorization,assertBillingDirectory,beforeSubmission,confirmSettlement,validLedger,reportedCosts,modelKind};
