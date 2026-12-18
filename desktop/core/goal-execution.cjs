'use strict';

const {randomUUID}=require('node:crypto');
const {goalConfig,goalReport,intactGoal,assertGoalProject,reviewBudgetBlock,phases,forbidden,digest}=require('./workflow-goal.cjs');
const {prepareDraft,inspectDraft,applyEdits,testDraft,adoptDraft}=require('./goal-workspace.cjs');
const {captureCriteria,assessCriteria,verificationBinding,verificationSeal}=require('./delivery-criteria.cjs');
const {savedReviewWorkspaceKey}=require('./saved-review-files.cjs');
const {isTestProcessResult}=require('./project-commands.cjs');
const {checkCodexQuota}=require('./codex-provider.cjs');
const {confirmedCost}=require('./efficiency.cjs');
const {jsonReply}=require('./planning.cjs');
const {requeueStep}=require('./step-retry.cjs');
const recovery=require('./run-recovery.cjs');
const plan=require('./goal-plan.cjs');
const {timeState}=require('./goal-clock.cjs');
const metrics=require('./goal-performance.cjs');
const budget=require('./goal-cost.cjs');
const {performance}=require('node:perf_hooks');

const objectSchema=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false});
const writerSchema=objectSchema({summary:{type:'string'},edits:{type:'array',items:objectSchema({path:{type:'string'},content:{type:'string'}})}});
const reviewSchema=objectSchema({approved:{type:'boolean'},detail:{type:'string'}});
const isLive=state=>['queued','running'].includes(state);
const actionKey=(run,action)=>digest([run.goal.binding,run.goal.round,action]);
const draftThread=(thread,run)=>({...thread,project:run.goal.directory});
const inspect=(engine,thread,run)=>inspectDraft(engine.proposals,run.id,thread.project,run.goal.config.allowedPaths,run.goal.baseline);
const inspections=new WeakMap();
const clocks=new WeakMap();
const expired=run=>timeState(run).expired || performance.now()>=(clocks.get(run) ?? Infinity);

function requireTime(run) {
  const timing=timeState(run);
  if(timing.message) throw new Error(timing.message);
  if(timing.expired || performance.now()>=(clocks.get(run) ?? Infinity))
    throw new Error('持续目标已到截止时间。');
}

function prepareGoal(engine,workflow,input) {
  if(input==null) return;
  const config=goalConfig(input,workflow,engine.store.projectTeam(workflow.project));
  if(config.maxRequestCost!==undefined && !engine.adapters.meteredGoals)
    throw new Error('当前来源无法执行单次费用上限，不能启动。');
  if(config.version===2 && engine.goalTrial===false) throw new Error('长期目标尚在隔离验收，请使用原持续目标。');
  if(config.maxCost!=null && typeof engine.adapters.goalChargeBound!=='function')
    throw new Error('当前来源无法计量或预留费用，不能启动带金额上限的目标。');
  const billing=budget.enrollment(engine,workflow,config);
  if(billing) config.billing=billing;
  return config;
}

function save(engine,thread,run,patch) {
  Object.assign(run.goal,patch,{version:run.goal.version+1,lastObserved:Math.max(run.goal.lastObserved || 0,Date.now())});
  engine.save(thread);
}

function assertGoalSettings(engine,run) {
  if(run.source?.kind==='automation') engine.store.assertAutomationsCurrent?.();
  else engine.store.assertDispatchSettingsCurrent?.();
}

function guard(engine,thread,run,signal,step) {
  signal.throwIfAborted();
  const goal=run.goal;
  if(goal.stop || !isLive(goal.state) || engine.closing) throw new Error('目标已停止。');
  if(goal.budgetBreach) throw new Error(goal.budgetBreach);
  requireTime(run);
  if(!intactGoal(run) || (engine.store.projectTeam(thread.project)?.requiredTest || '')!==goal.requiredTest)
    throw new Error('流程、目标约束或项目必跑测试已经变化。');
  engine.assertThreadWritable?.(thread);
  assertGoalSettings(engine,run);
  engine.store.assertProjectAvailable(thread.project);
  assertGoalProject(engine.store,thread,run);
  if(run.source?.kind==='automation' && run.source.trigger!=='manual' && !goal.resumedByUserAt && engine.isAutomationPaused?.(run.source.id))
    throw new Error('关联自动化已暂停。');
  if(run.source?.kind==='automation' && goal.config.billing &&
      (!engine.automationCostGrant?.(run.source,goal.config.billing.version) || run.source.costApproval!==goal.config.billing.version))
    throw new Error('本次自动化的计费授权已变化。');
  if(step) {
    const role=engine.store.projectRoles(thread.project).find(item=>item.id===step.roleId && item.enabled!==false);
    if(!role || step.goalWriter && role.access!=='write') throw new Error('原职位已停用或失去原有写入权限。');
    if(step.access!=='read') throw new Error('持续目标仅向职位派发只读请求。');
  }
}

function charge(engine,thread,run,step,record) {
  const goal=run.goal;
  if(!step || goal.config.maxCost==null) return;
  const bound=engine.adapters.goalChargeBound?.(step.role,goal.config);
  const projected=goal.config.billing?budget.total([goal.spent,bound]):goal.spent+bound;
  if(!Number.isFinite(bound) || bound<0 || !Number.isFinite(projected) || projected>goal.config.maxCost)
    throw new Error('不能确认本次费用在用户授权上限内，派发已暂停。');
  const limit=budget.authorization(engine,goal,step,{id:record.id,costBound:bound},thread.project);
  goal.spent=projected;
  record.costBound=bound;
  if(limit?.version===2) record.chargeVersion=2;
  return limit;
}

function account(goal,record,value) {
  if(value===undefined || record.actualCost) return;
  const actual=confirmedCost(value);
  if(actual) record.actualCost=actual;
  if(goal.config.maxCost==null) return;
  if(actual) goal.currency??=actual.currency;
  if(!actual || actual.currency!==goal.currency || goal.config.costCurrency && actual.currency!==goal.config.costCurrency ||
      !Number.isFinite(record.costBound) || actual.amount>record.costBound) {
    goal.budgetBreach='模型回报的实际费用超过预留或币种无法核对，已停止后续动作。';
    throw new Error(goal.budgetBreach);
  }
}

function reserveFloor(engine,thread,run,step) {
  if(step.role.provider!=='codex' || step.modelDecision) return null;
  const floors=[run.source?.codexReservePercent,engine.store.projectTeam(thread.project)?.antigravityQuotaFallback?.codexReservePercent];
  if(run.source?.kind==='automation') floors.push(engine.automationCodexReserve?.(run.source.id));
  const configured=floors.filter(value=>value!=null);
  if(configured.some(value=>!Number.isFinite(value) || value<0 || value>100)) throw new Error('额度保留设置无效。');
  return configured.length?Math.max(...configured):null;
}

async function checkQuota(engine,thread,run,step,signal,record) {
  const floor=reserveFloor(engine,thread,run,step);
  if(floor==null) return;
  const binary=engine.adapters.findBinary?.('codex',engine.overrides.codex);
  const block=await checkCodexQuota(async(...args)=>{
    const result=await engine.readAutomationQuota?.(...args,binary,run.goal.directory);
    if(result?.aboveReserve && result?.windows?.some(window=>window.remainingPercent<=floor)) return {...result,aboveReserve:false};
    return result;
  },signal,floor);
  guard(engine,thread,run,signal,step);
  if(block) throw new Error(block.error);
  record.reserveCheckedAt=Date.now();
  record.reservePercent=floor;
}

function dispatchBudget(engine,thread,run,step,record) {
  const floor=reserveFloor(engine,thread,run,step);
  if(floor!=null && (record.reservePercent!==floor || !Number.isFinite(record.reserveCheckedAt) ||
      Date.now()-record.reserveCheckedAt>30000 || Date.now()<record.reserveCheckedAt))
    throw new Error('额度保留已变化或读数已过期，未继续派发。');
}

async function action(engine,thread,run,signal,kind,identity,perform) {
  guard(engine,thread,run,signal);
  const goal=run.goal;
  const id=actionKey(run,identity);
  let record=goal.actions.find(item=>item.id===id);
  if(record) {
    if(!plan.unissued(record) || record.kind!==kind || record.round!==goal.round)
      throw new Error('该动作已有执行记录，不能重复执行。');
    Object.assign(record,{resumedAt:Date.now(),state:'running'});
    delete record.unissued;
    delete record.finishedAt;
    delete record.reason;
    delete record.failure;
    delete record.reserveCheckedAt;
    delete record.reservePercent;
  } else {
    if(goal.remaining<1 || goal.actions.length>=goal.config.maxActions) throw new Error('动作预算已用尽。');
    record={id,kind,round:goal.round,startedAt:Date.now(),state:'running'};
    if(['plan','work','review','rework'].includes(kind)) Object.assign(record,{stepId:identity[0],attempt:identity[1]});
    goal.actions.push(record);
    goal.remaining--;
  }
  save(engine,thread,run,{phase:phases[kind] || kind});
  try {
    const result=await perform(record);
    guard(engine,thread,run,signal);
    record.state=record.failure?'failed':'passed';
    return result;
  } catch(error) {
    record.state='failed';
    record.reason=String(error.message || error).slice(0,400);
    // A manual pause can interrupt the quota query after the action was
    // reserved. Keep that same action ID only when no side effect was issued.
    if(goal.stop==='pause' && !engine.closing && record.stepId && unsent(goal,record)) {
      record.state='interrupted';
      record.unissued=true;
    }
    throw error;
  } finally {
    record.finishedAt=Date.now();
    save(engine,thread,run,{});
  }
}

function unsent(goal,record) {
  return goal.config.version===2 && record.round===goal.round && plan.unsent(record);
}

function pause(engine,thread,run,reason,{resume=false,cancel=false,stage}={}) {
  const goal=run.goal;
  const time=Date.now();
  if(stage) goal.stage=stage;
  if(cancel) goal.stage='cancel';
  const resumable=!cancel && resume && !goal.budgetBreach && plan.hasBudget(goal) && !expired(run);
  const next=cancel?'保留已有草稿，不再派发。':resumable?goal.stage==='proof'?'补齐缺失证据后继续验证。':'核对保留结果后由本机继续。':
    '核对保留结果。需要调整范围或预算时，请重新创建目标。';
  for(const step of run.steps) if(isLive(step.state)) {
    step.state=cancel?'cancelled':'interrupted';
    step.error=reason;
    step.finishedAt=time;
    recovery.finishEvent(run,step);
  }
  run.finishedAt=time;
  run.state=cancel?'cancelled':'interrupted';
  run.error=reason;
  delete goal.stop;
  save(engine,thread,run,{state:cancel?'cancelled':'paused',phase:cancel?phases.cancel:goal.stage==='proof'?phases.proof:phases.pause,
    reason,resumable,next});
  if(run.source?.kind==='automation') {
    try {engine.pauseGoalRule?.(run.source.id);}
    catch(error) {
      // The goal stop has already been persisted. A stale scheduler has
      // halted its own timers and cannot replace the other client's rules.
      if(error.code!=='STALE_AUTOMATIONS') throw error;
    }
  }
}

function rolePrompt(run,step) {
  const goal=run.goal;
  const scope='\n\n持续目标第 '+goal.round+' 轮，在隔离草稿中只读分析，禁止运行命令、写入或派生任务。禁止动作 '+
    JSON.stringify([...forbidden,...goal.config.prohibited])+'。本轮必需验收 '+JSON.stringify(run.acceptance.items.filter(item=>item.required))+'。';
  if(step.goalReview) return scope+'只读复核工作台证据与本轮要求是否一致，不能修改证据。仅返回 JSON {approved:boolean,detail:string}。证据准确记录失败也可认可该记录，不能把未通过项当达标。证据 '+
    JSON.stringify(run.deliveryChecks.at(-1).items.map(({id,state,detail,sha256,verificationId})=>({id,state,detail,sha256,verificationId})));
  return scope+(step.goalWriter?'仅返回 JSON {summary:string,edits:[{path:string,content:string}]}，content 是整份 UTF-8 文件。仅工作台可应用下列路径的修改 '+
    JSON.stringify(step.goalPaths || goal.config.allowedPaths)+'。没有变更请返回空 edits。':'请只提供本步骤的答复。');
}

async function checkedDraft(engine,thread,run) {
  // The workspace uses an exclusive integrity check. Only the short inspections
  // are serialized. Independent read-only model calls may overlap.
  const last=inspections.get(run);
  const next=(last || Promise.resolve()).then(()=>inspect(engine,thread,run));
  inspections.set(run,next);
  let inspected;
  try {inspected=await next;}
  finally {if(inspections.get(run)===next) inspections.delete(run);}
  if(inspected.directory!==run.goal.directory || run.goal.draftVersion && inspected.version!==run.goal.draftVersion)
    throw new Error('草稿版本已偏移，保留现场等待核对。');
  return inspected;
}

function updateDraft(goal,current) {
  Object.assign(goal,{draftVersion:current.version,files:current.files,reviewKey:current.reviewKey,
    changes:current.changes,contentVersion:current.contentVersion});
}

async function delivered(engine,thread,run,step,response,signal,record) {
  const goal=run.goal;
  guard(engine,thread,run,signal,step);
  await checkedDraft(engine,thread,run);
  guard(engine,thread,run,signal,step);
  if(response.diff || response.files?.length || response.unverifiedFileChanges?.length)
    throw new Error('只读职位返回了非预期的文件变更，已停止。');
  if(step.goalReview) {
    const message=jsonReply(response.text);
    if(typeof message?.approved!=='boolean' || typeof message.detail!=='string' || !message.detail.trim()) throw new Error('只读复核缺少有效结论。');
    step.verdict=message.approved?'pass':'unverified';
    return message.detail.trim().slice(0,2000);
  }
  if(!step.goalWriter) return response.text;
  const payload=jsonReply(response.text);
  if(!payload || typeof payload.summary!=='string' || !payload.summary.trim() || !Array.isArray(payload.edits) ||
      Object.keys(payload).some(key=>!['summary','edits'].includes(key))) throw new Error('目标步骤未提供可核对的结构化修改。');
  if(payload.edits.length) {
    if(step.goalPaths && payload.edits.some(edit=>!step.goalPaths.includes(edit?.path)))
      throw new Error('本次返工超出失败项对应的文件范围。');
    guard(engine,thread,run,signal,step);
    record.applyingAt=Date.now();
    const expectedVersion=goal.draftVersion;
    record.editKey=digest(payload.edits);
    save(engine,thread,run,{});
    guard(engine,thread,run,signal,step);
    const {files,view}=await applyEdits(goal.directory,goal.config.allowedPaths,payload.edits,
      ()=>guard(engine,thread,run,signal,step),expectedVersion);
    updateDraft(goal,view);
    step.files=files;
    step.changeEvidence={source:'workspace',files,fileCount:files.length,captureComplete:true};
    record.appliedAt=Date.now();
    record.fileCount=files.length;
    save(engine,thread,run,{});
  }
  return payload.summary.slice(0,8000);
}

async function runStep(engine,thread,run,step,signal) {
  const goal=run.goal;
  const kind=budget.modelKind(step);
  do {
    guard(engine,thread,run,signal,step);
    await checkedDraft(engine,thread,run);
    let last;
    await action(engine,thread,run,signal,kind,[step.id,step.attempt],async record=>{
      last=record;
      Object.assign(record,{stepId:step.id,attempt:step.attempt,roleId:step.roleId});
      const options={
        schema:step.goalReview?reviewSchema:step.goalWriter?writerSchema:undefined,tail:rolePrompt(run,step),
        directory:goal.directory,metered:Boolean(goal.config.billing && goal.config.allowMetered),
        current:()=>guard(engine,thread,run,signal,step),
        reserve:()=>reserveFloor(engine,thread,run,step),
        preflight:()=>checkQuota(engine,thread,run,step,signal,record),
        account:(value,unverified=false)=>{
          account(goal,record,value);
          if(unverified || goal.config.billing && value===undefined) {
            goal.budgetBreach='费用回执缺失或无法与本次动作核对，请先查阅适配器记录。';
            throw new Error(goal.budgetBreach);
          }
        },
        assert:actual=>{
          guard(engine,thread,run,signal,step);
          dispatchBudget(engine,thread,run,step,record);
          if(actual && ((actual.paid===true || actual.requiresPayment===true || actual.billing==='paid') &&
              !(goal.config.billing && goal.config.allowMetered && (!run.modelPlans?.[step.roleId] || run.modelPlans[step.roleId].allowPaid)) &&
              run.modelPlans?.[step.roleId]?.allowPaid!==true ||
              actual.provider && actual.provider!==step.role.provider ||
              step.role.model && actual.model!==step.role.model || step.role.effort && actual.effort!==step.role.effort))
            throw new Error('实际模型、思考强度或付费授权与目标不符，未发送。');
          if(goal.config.maxCost!=null) {
            const bound=engine.adapters.goalChargeBound?.({...step.role,model:actual?.model || step.role.model,
              effort:actual?.effort || step.role.effort},goal.config);
            if(!Number.isFinite(bound) || bound<0 || bound>record.costBound)
              throw new Error('派发前费用上界已经变化，未提交。');
            budget.authorization(engine,goal,step,record,thread.project);
          }
        },
        dispatch:()=>{
          guard(engine,thread,run,signal,step);
          dispatchBudget(engine,thread,run,step,record);
          const limit=charge(engine,thread,run,step,record);
          record.dispatchedAt=Date.now();
          save(engine,thread,run,{});
          return limit;
        },
        receive:response=>delivered(engine,thread,run,step,response,signal,record),
      };
      await engine.runOne(thread,run,step,signal,goal.directory,false,undefined,undefined,options);
      if(step.state!=='completed') record.failure=step.error || '职位执行未完成。';
    });
    if(step.state==='completed') {
      if(step.goalReview && step.verdict!=='pass') throw new Error('只读复核未认可当前证据。'+step.output);
      return;
    }
    last.state='failed';
    if(last.applyingAt || goal.budgetBreach || !goal.remaining || !(step.modelDecision || run.source?.recoveryPolicy) || signal.aborted ||
        step.failure?.observedPermissionDenial || step.failure?.sawReplyText ||
        !['network','model','quota'].includes(step.failure?.recoverableKind) ||
        !await recovery.reserveRetry(engine,thread,run,step,signal,goal.directory)) break;
  } while(true);
  throw new Error(step.error || '职位执行未完成。');
}

async function runTest(engine,thread,run,signal,scriptId,actionRecord,sample) {
  const goal=run.goal;
  const reference=draftThread(thread,run);
  await checkedDraft(engine,thread,run);
  const before=await savedReviewWorkspaceKey(goal.directory,signal);
  guard(engine,thread,run,signal);
  const record={kind:'test',id:randomUUID(),scriptId,state:'running',startedAt:Date.now(),goalRound:sample?.round ?? goal.round,
    ...(goal.requiredTest===scriptId?{required:true}:{})};
  Object.assign(actionRecord,{verificationId:record.id,scriptId,...(sample?{sample:sample.index}:{})});
  (run.verifications ||= []).push(record);
  save(engine,thread,run,{});
  try {
    guard(engine,thread,run,signal);
    const result=await testDraft(engine.goalCommands,goal.directory,scriptId,signal,()=>guard(engine,thread,run,signal));
    const trusted=isTestProcessResult(result);
    Object.assign(record,result,{workbenchTest:trusted,caseProof:1});
    if(!trusted || before!==await savedReviewWorkspaceKey(goal.directory,signal)) {
      record.state='unverified';
      record.error='没有同版本的工作台测试进程回执。';
      return record;
    }
    const binding=verificationBinding(reference,run,record,before);
    if(binding) record.criteriaBinding=verificationSeal(binding,record);
    if(sample) metrics.capture(run,record,result,sample.index);
  } catch(error) {
    Object.assign(record,{state:'unverified',error:String(error.message || error).slice(0,800),finishedAt:Date.now()});
    signal.throwIfAborted();
  } finally {
    if(record.state!=='passed') actionRecord.failure=record.error || '本次测试未通过。';
  }
  return record;
}

async function measure(engine,thread,run,signal,baseline) {
  const goal=run.goal,config=goal.config.performance;
  const round=baseline?0:goal.round;
  const phase=baseline?'baseline':'measure';
  const previous=metrics.sampleSet(run,round);
  if(previous.some(record=>record.state!=='passed')) {
    if(!baseline && previous.at(-1).state==='failed') return;
    throw new Error('之前的性能采样没有有效回执，已停止，不能重复运行覆盖它。');
  }
  for(let index=previous.length;index<=config.samples;index++) {
    const result=await action(engine,thread,run,signal,phase,[phase,config.scriptId,index],record=>
      runTest(engine,thread,run,signal,config.scriptId,record,{round,index}));
    if(result.state!=='passed') {
      if(!baseline && result.state==='failed') return;
      throw new Error((baseline?'无法建立可信性能基线。':'性能复测未取得完整回执。')+(result.error || ''));
    }
  }
  const series=metrics.series(run,round);
  if(!series || !baseline && series.key!==metrics.series(run,0)?.key)
    throw new Error('性能样本缺失、环境改变或测试清单不一致，已停止。');
  if(baseline) save(engine,thread,run,{performanceBaseline:series});
}

async function check(engine,thread,run,manual,beforeSave) {
  const goal=run.goal;
  await checkedDraft(engine,thread,run);
  // A previous manual answer can be carried forward when another item is
  // confirmed. Never sign an invalid historical answer into a new receipt.
  const basis=goal.stage==='proof' && run.acceptance.items.some(item=>item.kind==='manual')?
    require('./project-evidence-view.cjs').evidenceRun(thread,run):run;
  const proof=metrics.attach(run,await assessCriteria(draftThread(thread,run),basis,manual));
  if(!proof.workspace) throw new Error('无法确认草稿版本，不能使用本轮回执。');
  if(manual && proof.versionKey!==run.deliveryChecks?.at(-1)?.versionKey) throw new Error('草稿已更新，请重新核对人工验收。');
  for(const item of proof.items) item.workspace='目标隔离草稿 · 第 '+goal.round+' 轮';
  proof.checkedAt=Math.max(Date.now(),(run.deliveryChecks?.at(-1)?.checkedAt || 0)+1);
  beforeSave?.();
  (run.deliveryChecks ||= []).push(proof);
  return proof;
}

const requiredRows=(run,proof)=>proof.items.filter((entry,index)=>run.acceptance.items[index].required);
const signature=(goal,rows)=>digest([goal.contentVersion || goal.draftVersion,
  rows.map(row=>[row.id,row.state,row.sha256,row.replySHA256,row.manualNote])]);

async function verify(engine,thread,run,signal) {
  const goal=run.goal;
  const scripts=new Set(run.acceptance.items.filter(item=>item.kind==='test').map(item=>item.scriptId));
  for(const scriptId of scripts) {
    if(goal.config.performance?.scriptId===scriptId) {
      await measure(engine,thread,run,signal,false);
      continue;
    }
    const previous=run.verifications?.findLast(item=>item.goalRound===goal.round && item.scriptId===scriptId);
    if(previous?.workbenchTest && ['passed','failed'].includes(previous.state)) continue;
    await action(engine,thread,run,signal,'verify',['test',scriptId,previous?.id],record=>runTest(engine,thread,run,signal,scriptId,record));
  }
  const proof=await check(engine,thread,run);
  guard(engine,thread,run,signal);
  const rows=requiredRows(run,proof);
  const result={number:goal.round,detail:proof.detail,state:proof.state,durationMs:Date.now()-goal.roundStartedAt,
    signature:signature(goal,rows),failed:rows.filter(row=>row.state==='failed').map(row=>row.id),
    missing:rows.filter(row=>row.state==='unverified').map(row=>row.id),files:goal.files.slice(),
    ...(proof.performance?{performance:proof.performance}:{})};
  if(goal.rounds.at(-1)?.number===goal.round) goal.rounds.pop();
  goal.rounds.push(result);
  if(rows.some(row=>row.state==='unverified')) {
    const missing=run.verifications?.findLast(record=>record.goalRound===goal.round && record.state==='unverified');
    pause(engine,thread,run,missing?.error || '仍有必需项缺少证据，未派发返工。',{resume:true,stage:'proof'});
    return;
  }
  save(engine,thread,run,{stage:'review'});
}

function planCorrection(engine,thread,run,makeStep) {
  const goal=run.goal;
  const last=goal.rounds.at(-1);
  if(last.signature===goal.rounds.at(-2)?.signature) throw new Error('连续两轮失败项和证据没有变化，已暂停。');
  if(goal.rounds.slice(0,-1).some(item=>item.signature===last.signature)) throw new Error('工作结果回到了此前失败的版本，已停止重复返工。');
  if(goal.round>=goal.config.maxRounds) throw new Error('目标轮次预算已用尽。');
  if(last.failed.some(id=>(Object.hasOwn(goal.repairs,id)?goal.repairs[id]:0)>=goal.config.maxReworks))
    throw new Error('同一失败项的返工次数已用尽。');
  if(goal.remaining<1) throw new Error('动作预算已用尽。');
  const items=run.acceptance.items.filter(item=>last.failed.includes(item.id));
  const groups=plan.changesFor(run,items);
  if(!groups.length) throw new Error('没有可定位的失败项，需人工决定。');
  const corrections=[];
  for(const {target,reply,items:assigned} of groups) {
    const requirements=assigned.map(item=>({requirement:item,evidence:run.deliveryChecks.at(-1).items.find(row=>row.id===item.id)?.detail}));
    const role=run.roles.find(item=>item.id===target.roleId);
    const correction=makeStep({...role,access:'read'},'work','仅返工以下已失败项，保留已通过的结果。'+JSON.stringify(requirements),
      [target.id,...corrections.map(step=>step.id)],true);
    correction.goalRepair=true;
    correction.goalWriter=Boolean(target.goalWriter && !reply);
    correction.goalTargets=assigned.map(item=>item.id);
    if(goal.config.version===2 && correction.goalWriter) {
      const affected=new Set(assigned.filter(item=>item.kind==='file').map(item=>item.path));
      const proof=run.deliveryChecks.at(-1);
      const keep=new Set(run.acceptance.items.filter(item=>item.kind==='file' &&
        proof.items.find(row=>row.id===item.id)?.state==='passed').map(item=>item.path));
      correction.goalPaths=goal.config.allowedPaths.filter(file=>affected.has(file) ||
        !keep.has(file) && assigned.some(item=>item.kind==='test'));
      if(!correction.goalPaths.length) throw new Error('失败项不在本次允许修改的文件中，需人工决定。');
    }
    corrections.push(correction);
  }
  for(const id of last.failed) Object.defineProperty(goal.repairs,id,{value:(Object.hasOwn(goal.repairs,id)?goal.repairs[id]:0)+1,enumerable:true,configurable:true});
  run.steps.push(...corrections);
  for(const original of run.steps.filter(step=>step.workflowStepId && step.kind==='review')) {
    const reviewer=run.roles.find(item=>item.id===original.roleId);
    const review=makeStep({...reviewer,access:'read'},'review',original.goal,corrections.map(step=>step.id),true);
    review.goalCheckOf=original.id;
    run.steps.push(review);
  }
  plan.bindPlan(run);
  save(engine,thread,run,{stage:'work',phase:phases.rework,round:goal.round+1,roundStartedAt:Date.now()});
}

async function runReady(engine,thread,run,signal) {
  for(;;) {
    guard(engine,thread,run,signal);
    const batch=plan.ready(run);
    if(!batch.length) return;
    if(batch.length===1) {
      await runStep(engine,thread,run,batch[0],signal);
      continue;
    }
    const controller=new AbortController();
    const group=AbortSignal.any([signal,controller.signal]);
    const results=await Promise.allSettled(batch.map(async step=>{
      try {await runStep(engine,thread,run,step,group);}
      catch(error) {controller.abort(error);throw error;}
    }));
    if(results.some(item=>item.status==='rejected')) throw controller.signal.reason;
  }
}

async function executeGoal(engine,thread,run,outer,makeStep) {
  const goal=run.goal;
  const deadline=new AbortController();
  let timeout;
  clocks.set(run,performance.now()+Math.max(0,timeState(run).left));
  function scheduleDeadline() {
    const left=Math.min(timeState(run).left,clocks.get(run)-performance.now());
    if(left<=0) deadline.abort();
    else timeout=setTimeout(scheduleDeadline,Math.min(30000,Math.ceil(left)));
  }
  scheduleDeadline();
  const signal=AbortSignal.any([outer,deadline.signal]);
  run.startedAt??=Date.now();
  run.state='running';
  save(engine,thread,run,{state:'running',phase:phases[goal.stage],resumable:false,reason:'',next:'正在按原要求核验。'});
  try {
    guard(engine,thread,run,signal);
    if(run.source?.codexReservePercent!=null) {
      const block=await checkCodexQuota(engine.readAutomationQuota,signal,run.source.codexReservePercent);
      if(block) throw new Error(block.error);
      delete run.awaitingQuotaRecheck;
    }
    if(goal.stage==='plan') {
      const verify=()=>guard(engine,thread,run,signal);
      verify();
      const draft=await prepareDraft(engine.proposals,run.id,thread.project,goal.config.allowedPaths,verify);
      verify();
      Object.assign(goal,draft,{roundStartedAt:Date.now()});
      updateDraft(goal,await checkedDraft(engine,thread,run));
      goal.originContent=goal.contentVersion;
      goal.originVersion=goal.draftVersion;
      run.deliveryBaseline=await captureCriteria(draftThread(thread,run),run);
      guard(engine,thread,run,signal);
      save(engine,thread,run,{stage:goal.config.performance?'baseline':'work'});
    }
    if(goal.stage==='baseline') {
      await measure(engine,thread,run,signal,true);
      save(engine,thread,run,{stage:'work'});
    }
    while(isLive(goal.state)) {
      guard(engine,thread,run,signal);
      if(goal.stage==='work') {
        await runReady(engine,thread,run,signal);
        save(engine,thread,run,{phase:phases.verify,stage:'verify'});
      }
      if(goal.stage==='proof' || goal.stage==='verify') {
        await verify(engine,thread,run,signal);
        if(!isLive(goal.state)) break;
      }
      if(goal.stage!=='review') throw new Error('持续目标状态未知，未派发。');
      const manager=run.roles.find(role=>role.id==='manager');
      if(!manager) throw new Error('缺少只读复核职位。');
      const blocked=reviewBudgetBlock(run);
      if(blocked) throw new Error(blocked);
      let review=run.steps.find(step=>step.goalReview===goal.round);
      if(!review) {
        review=makeStep({...manager,access:'read'},'review','核对持续目标验收记录，指出缺漏和自相矛盾之处。',run.steps.filter(step=>!step.goalReview).map(step=>step.id),true);
        review.goalReview=goal.round;
        run.steps.push(review);
        plan.bindPlan(run);
      }
      if(review.state!=='completed') await runStep(engine,thread,run,review,signal);
      if(review.verdict!=='pass') throw new Error('当前证据尚未通过独立复核。');
      const latest=run.deliveryChecks.at(-1);
      const proof=metrics.attach(run,await assessCriteria(draftThread(thread,run),run));
      if(latest.revision!==proof.revision) throw new Error('复核期间交付物或验收结果已变化，已暂停。');
      guard(engine,thread,run,signal);
      if(latest.state!=='passed') {planCorrection(engine,thread,run,makeStep);continue;}
      run.state='completed';run.finishedAt=Date.now();run.error='';
      save(engine,thread,run,{state:'passed',stage:'done',phase:phases.done,reason:'',next:goal.files.length?'请在本机核对后采纳草稿。':'所有必需项已通过。'});
      if(run.source?.kind==='automation' && goal.config.billing) engine.pauseGoalRule?.(run.source.id);
    }
  } catch(error) {
    const cancelled=goal.stop==='cancel';
    const manual=goal.stop==='pause';
    const reason=goal.budgetBreach || (cancelled?'用户已取消目标。':manual?'用户手动暂停。':deadline.signal.aborted?'持续目标已到截止时间。':
      engine.closing?'工作台已停止，请核对上一次动作。':String(error.message || error).slice(0,900));
    const uncertain=goal.actions.some(item=>item.applyingAt && (!item.appliedAt || item.state!=='passed'));
    const beforeStart=error.code==='GOAL_PROJECT_CHANGED' && goal.stage==='plan' && !goal.directory && !goal.actions.length;
    pause(engine,thread,run,reason,{cancel:cancelled,resume:(manual || beforeStart) && !uncertain});
  } finally {clearTimeout(timeout);clocks.delete(run);}
}

function stopGoal(engine,thread,run,mode) {
  const goal=run.goal;
  if(!isLive(goal.state) || goal.stop) throw new Error('目标已停止或正在停止。');
  if(!engine.closing) (goal.interventions ||= []).push({id:randomUUID(),action:mode,at:Date.now()});
  const controller=engine.active.get(run.id);
  if(controller) {
    save(engine,thread,run,{stop:mode,phase:'停止中'});
    controller.abort();
    return;
  }
  engine.pending=engine.pending.filter(item=>item.run.id!==run.id);
  engine.armGoalQueue?.();
  delete run.waitingForProject;
  pause(engine,thread,run,mode==='cancel'?'用户已取消目标。':'用户手动暂停。',{resume:true,cancel:mode==='cancel'});
}

function expireQueuedGoal(engine,thread,run) {
  if(run.state!=='queued' || run.goal?.state!=='queued' || engine.active.has(run.id) ||
      engine.pending.some(item=>item.run.id===run.id)) return;
  delete run.waitingForProject;
  pause(engine,thread,run,timeState(run).message || '持续目标已到截止时间。');
}

function assertCanAppend(thread) {
  const last=thread?.runs?.at(-1),goal=last?.goal;
  if(!goal || goal.adoptedAt || goal.retainedAt) return;
  if(plan.pauseDeadline(last)<=Date.now())
    throw new Error('持续目标已截止，可核对记录后取消该目标，也可以另建任务。');
  if(goal.state==='paused')
    throw new Error('持续目标已暂停，请先恢复或取消目标，也可以打开新任务继续讨论。');
  if(goal.state==='passed' && goal.files?.length)
    throw new Error('持续目标有待处理的草稿。请先在自动化中采纳或保留草稿，或打开新任务继续讨论。');
}

function recoverGoal(engine,thread,run) {
  const goal=run.goal;
  if(plan.incompleteHistory(run)) return;
  if(goal.adoptingAt && !goal.adoptedAt) {
    delete goal.adoptingAt;
    pause(engine,thread,run,'采纳过程中工作台中断，原项目可能已变化。请先在本机核对，不自动重试。');
    return;
  }
  if(!isLive(goal.state) || engine.active.has(run.id)) return;
  const pending=goal.actions.filter(item=>item.state==='running');
  for(const item of pending) {
    item.state='interrupted';
    item.finishedAt=Date.now();
    if(unsent(goal,item)) item.unissued=true;
  }
  const uncertain=pending.some(item=>item.applyingAt || item.dispatchedAt || item.verificationId);
  pause(engine,thread,run,uncertain?'上次动作已送出，缺少可确认的完成回执，不自动重发。':'工作台重启，已保留原动作与剩余预算。',
    {cancel:goal.stop==='cancel',resume:!uncertain && intactGoal(run)});
}

async function changeGoal(engine,request,validate) {
  const {thread,run}=engine.resolve(request);
  const goal=run.goal;
  const current=goal && goalReport(thread,run,engine);
  if(current?.incomplete && !(engine.active.has(run.id) && ['pause','cancel'].includes(request.action)))
    throw new Error(current.reason);
  if(!goal || request.version!==goal.version || engine.closing) throw new Error('目标已更新，请刷新后核对。');
  engine.assertThreadWritable?.(thread);
  validate?.();
  const {action:operation,manual}=request;
  if(goal.adoptedAt) throw new Error('该目标已采纳，不允许再次操作。');
  if(goal.retainedAt && operation!=='diff') throw new Error('已保留草稿并结束目标，只能查看差异。');
  if(operation==='pause' || operation==='cancel') {
    if(operation==='cancel' && goal.state==='paused') {
      (goal.interventions ||= []).push({id:randomUUID(),action:operation,at:Date.now()});
      pause(engine,thread,run,'用户已取消目标。',{cancel:true});
    }
    else stopGoal(engine,thread,run,operation);
    return goalReport(thread,run,engine);
  }
  engine.store.assertProjectAvailable(thread.project);
  const verifyOrigin=()=>assertGoalProject(engine.store,thread,run);
  if(['resume','adopt','confirm'].includes(operation)) verifyOrigin();
  if(operation!=='diff') assertGoalSettings(engine,run);
  if(goal.config.version===2 && engine.goalTrial===false && !['diff','retain'].includes(operation))
    throw new Error('长期目标仍在隔离验收。可查看或保留已有草稿。');
  if(operation==='resume' && current.reviewBudgetBlocked) throw new Error(current.next);
  if(operation==='resume' || operation==='confirm') requireTime(run);
  const historical=thread.runs.at(-1)!==run;
  if(engine.active.has(run.id) || engine.busyProjects.has(thread.project.toLowerCase()) || engine.hasActiveProjectVerification?.(thread.project) ||
      historical && !['diff','retain'].includes(operation) || engine.commits.has(run.id)) throw new Error('项目正在使用或已有更新的任务。');
  if(!intactGoal(run)) throw new Error('持续目标约束已变化。');
  engine.setProjectBusy(thread,true);
  const update=async()=>{
    if(goal.directory) await checkedDraft(engine,thread,run);
    validate?.();
    if(engine.closing || request.version!==goal.version || !intactGoal(run)) throw new Error('目标已更新。');
    if(operation==='resume' || operation==='confirm') requireTime(run);
    if(operation==='diff' && goal.directory && !isLive(goal.state)) {
      const {diff,files}=await engine.proposals.diff(run.id,thread.project);
      await checkedDraft(engine,thread,run);
      return {diff,files};
    }
    if(operation==='retain' && current.canRetain) {
      if(request.confirmed!==true) throw new Error('请确认保留草稿并结束目标。');
      assertGoalSettings(engine,run);
      engine.assertThreadWritable?.(thread);
      engine.store.assertProjectAvailable(thread.project);
      const at=Date.now();
      (goal.interventions ||= []).push({id:randomUUID(),action:operation,at});
      save(engine,thread,run,{retainedAt:at,phase:'已保留草稿，未采纳',next:'可查看隔离草稿和报告，原项目未写入。'});
    } else if(operation==='adopt' && current.canAdopt) {
      const revision=run.deliveryChecks.at(-1)?.revision;
      const review=run.steps.findLast(step=>step.goalReview===goal.round);
      const checkAdoption=()=>{
        engine.assertThreadWritable?.(thread);
        assertGoalSettings(engine,run);
        engine.store.assertProjectAvailable(thread.project);
        verifyOrigin();
        validate?.();
        if(engine.closing || engine.stopped || !intactGoal(run) || goal.budgetBreach ||
           thread.runs.at(-1)!==run || goal.state!=='passed' || goal.adoptedAt || !revision ||
           run.deliveryChecks.at(-1)?.revision!==revision || review?.state!=='completed' || review?.verdict!=='pass' ||
           require('./project-evidence-view.cjs').evidenceRun(thread,run).goal.state!=='passed' ||
           (engine.store.projectTeam(thread.project)?.requiredTest || '')!==goal.requiredTest ||
           run.steps.some(step=>step.goalWriter && !engine.store.projectRoles(thread.project).some(role=>
             role.id===step.roleId && role.enabled!==false && role.access==='write')))
          throw new Error('目标授权、验收、项目必跑测试或职位写入权限已变化。');
      };
      checkAdoption();
      const proof=metrics.attach(run,await assessCriteria(draftThread(thread,run),run));
      checkAdoption();
      if(proof.state!=='passed' || proof.revision!==run.deliveryChecks.at(-1)?.revision ||
         run.steps.findLast(step=>step.goalReview===goal.round)?.verdict!=='pass')
        throw new Error('草稿缺少当前版本的验收和只读复核。');
      save(engine,thread,run,{adoptingAt:Date.now()});
      let files;
      try {files=await adoptDraft(engine.proposals,run.id,thread.project,goal.config.allowedPaths,goal.baseline,goal.reviewKey,checkAdoption);}
      catch(error) {
        delete goal.adoptingAt;
        save(engine,thread,run,{reason:'采纳未完成，请核对项目和草稿。'});
        throw error;
      }
      (goal.interventions ||= []).push({id:randomUUID(),action:operation,at:Date.now()});
      save(engine,thread,run,{files,adoptedAt:Date.now(),phase:phases.adopt,next:'文件已在本机采纳，可在原项目核对。'});
    } else if(operation==='confirm' && current.canConfirm) {
      const item=run.acceptance.items.find(entry=>entry.id===manual?.itemId && entry.kind==='manual');
      if(!item || !['passed','failed'].includes(manual.state)) throw new Error('请选择待人工核验的条目。');
      await check(engine,thread,run,manual,()=>{
        engine.assertThreadWritable?.(thread);
        assertGoalSettings(engine,run);
        engine.store.assertProjectAvailable(thread.project);
        verifyOrigin();
        validate?.();
        requireTime(run);
        if(engine.closing || engine.stopped || request.version!==goal.version || goal.state!=='paused' || goal.stage!=='proof' ||
            !intactGoal(run))
          throw new Error('目标已更新或到达截止时间，请核对目标状态。');
      });
      (goal.interventions ||= []).push({id:randomUUID(),action:operation,at:Date.now(),itemId:item.id,state:manual.state});
      save(engine,thread,run,{reason:'人工验收已保存。',next:'核对证据后继续验证。'});
    } else if(operation==='resume' && current.canResume) {
      if(goal.stage==='proof' && (!current.canResumeNow || requiredRows(run,run.deliveryChecks.at(-1)).some(item=>item.state==='unverified' &&
          run.acceptance.items.find(entry=>entry.id===item.id)?.kind==='manual')))
        throw new Error('仍有待人工确认的必需项。');
      validate?.();
      assertGoalSettings(engine,run);
      verifyOrigin();
      if(run.source?.kind==='automation') goal.resumedByUserAt=Date.now();
      (goal.interventions ||= []).push({id:randomUUID(),action:operation,at:Date.now()});
      for(const step of run.steps) {
        if(!['interrupted','cancelled'].includes(step.state)) continue;
        if(goal.actions.some(item=>plan.unissued(item) && item.stepId===step.id && item.attempt===step.attempt))
          Object.assign(step,{state:'queued',error:'',startedAt:undefined,finishedAt:undefined});
        else if(step.startedAt) {
          const requested=run.roles.find(role=>role.id===step.roleId);
          requeueStep(step,requested && goal.config.version===2?{provider:requested.provider,model:requested.model,effort:requested.effort}:null);
        }
        else Object.assign(step,{state:'queued',error:'',finishedAt:undefined});
      }
      run.state='queued';run.error='';delete run.finishedAt;
      save(engine,thread,run,{state:'queued',resumable:false,phase:phases.queued,reason:''});
      engine.enqueue(thread,run);
    } else throw new Error('当前目标不允许此操作，请核对状态、截止时间和预算。');
    return goalReport(thread,run,engine);
  };
  const job=update().finally(()=>{engine.commits.delete(run.id);engine.setProjectBusy(thread,false);engine.pump();});
  engine.commits.set(run.id,job);
  return job;
}

module.exports={prepareGoal,executeGoal,stopGoal,expireQueuedGoal,assertCanAppend,recoverGoal,changeGoal};
