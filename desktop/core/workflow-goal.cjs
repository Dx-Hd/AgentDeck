'use strict';

const {createHash}=require('node:crypto');
const {normalizeCriteria,isChecklist}=require('./delivery-criteria.cjs');
const {normalizePaths}=require('./goal-workspace.cjs');
const plan=require('./goal-plan.cjs');
const {timeState}=require('./goal-clock.cjs');
const metrics=require('./goal-performance.cjs');
const budget=require('./goal-cost.cjs');
const {assertAutomationProject}=require('./project-directory.cjs');

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const forbidden=['提交','推送','发布','扩大文件范围或执行权限','删除文件','修改测试及依赖配置'];
const phases={queued:'等待项目',plan:'规划',baseline:'性能基线',measure:'性能复测',work:'执行',verify:'验证',review:'只读复核',proof:'等待补证',rework:'返工',done:'达标',pause:'已暂停',cancel:'已取消',adopt:'已采纳'};

function normalizeGoal(input,now=Date.now()) {
  const extended=input?.version===2;
  const keys=['allowedPaths','prohibited','deadline','maxRounds','maxReworks','maxActions','maxCost','acceptance'];
  if(extended) keys.push('version','durationMinutes','parallelism','decompose','performance','allowMetered','costCurrency','maxRequestCost');
  if(!input || typeof input!=='object' || Array.isArray(input) || Object.keys(input).some(key=>
    !keys.includes(key)))
    throw new Error('持续目标配置无效。');
  const {deadline,maxRounds,maxReworks,maxActions,maxCost,prohibited=[]}=input;
  if(!Number.isSafeInteger(deadline) || deadline<=now || deadline>8640000000000000) throw new Error('持续目标需要未来的截止时间。');
  const cap=extended?[20,5,400]:[3,1,40];
  if(!Number.isInteger(maxRounds) || maxRounds<1 || maxRounds>cap[0] ||
     !Number.isInteger(maxReworks) || maxReworks<0 || maxReworks>cap[1] ||
     !Number.isInteger(maxActions) || maxActions<1 || maxActions>cap[2])
    throw new Error('最多 '+cap[0]+' 轮、同一项最多返工 '+cap[1]+' 次，动作预算为 1 至 '+cap[2]+'。');
  if(maxCost!=null && (!Number.isFinite(maxCost) || maxCost<=0 || maxCost>1000000)) throw new Error('请核对目标费用上限。');
  if((input.allowMetered!==undefined || input.costCurrency!==undefined) &&
      (input.allowMetered!==true || typeof input.costCurrency!=='string' || !/^[A-Z]{3}$/.test(input.costCurrency) ||
      !budget.money(maxCost))) throw new Error('请核对计费授权、币种及费用上限，最多保留 8 位小数。');
  const {maxRequestCost}=input;
  if(maxRequestCost!==undefined && (!input.allowMetered || !budget.money(maxRequestCost) || maxRequestCost>maxCost))
    throw new Error('单次费用上限需要计费授权，最多保留 8 位小数且不得超过总额。');
  if(!Array.isArray(prohibited) || prohibited.length>20 || prohibited.some(item=>typeof item!=='string' || !item.trim() || item.length>200 || /[\x00-\x1f]/.test(item)))
    throw new Error('禁止动作最多 20 条，每条 1 至 200 字。');
  if(!isChecklist(input.acceptance)) throw new Error('请为持续目标设置必需验收项。');
  const acceptance=normalizeCriteria(input.acceptance);
  if(acceptance.items.some(item=>item.kind==='browser')) throw new Error('持续目标不能用原项目网页验证隔离草稿。');
  if(acceptance.items.some(item=>item.id.startsWith('inherited-'))) throw new Error('验收编号与原流程要求冲突。');
  return {allowedPaths:normalizePaths(input.allowedPaths),prohibited:[...new Set(prohibited.map(item=>item.trim()))],
    deadline,maxRounds,maxReworks,maxActions,...(maxCost!=null?{maxCost}:{}),acceptance,...plan.limits(input,acceptance),
    ...(input.allowMetered?{allowMetered:true,costCurrency:input.costCurrency}:{}),
    ...(maxRequestCost!==undefined?{maxRequestCost}:{})};
}

function goalConfig(input,workflow,team) {
  const config=normalizeGoal(input);
  if(config.decompose && require('./planning.cjs').noDelegation(workflow.text)) throw new Error('原任务限制委派，不能增加拆解步骤。请关闭自动拆解。');
  const writes=workflow.steps.some(step=>step.access==='write');
  if(writes && !config.allowedPaths.length) throw new Error('写入流程必须明确可改的相对文件路径。');
  if(!writes && config.allowedPaths.length) throw new Error('原流程只有只读权限，不能授权写入文件。');
  if(!writes && config.performance) throw new Error('性能优化需要原流程已有获准修改文件的职位。');
  const items=[...config.acceptance.items],original=workflow.acceptance;
  if(original?.path) items.push({id:'inherited-file',text:'原流程交付文件 · '+original.path,required:true,kind:'file',
    path:original.path,contains:original.contains,freshness:original.freshness});
  if(original?.replyContains) items.push({id:'inherited-reply',text:'原流程答复必须包含指定文字',kind:'reply',required:true,replyContains:original.replyContains});
  if(team?.requiredTest && !items.some(item=>item.kind==='test' && item.required && item.scriptId===team.requiredTest))
    items.push({id:'inherited-test',text:'项目必跑测试 · '+team.requiredTest,kind:'test',required:true,scriptId:team.requiredTest});
  return {...config,acceptance:normalizeCriteria({version:1,items})};
}

function goalKey(run) {
  return digest([run.id,run.prompt,run.workflow,run.acceptance,run.goal.config,run.goal.requiredTest,
    run.steps.filter(step=>step.workflowStepId).map(step=>[step.id,step.roleId,step.kind,step.goal,step.goalWriter,step.dependsOn])]);
}

function intactGoal(run) {
  try {
    return goalKey(run)===run.goal.binding && plan.validPlan(run);
  } catch {
    // A malformed historical row cannot support an action or a metric.
    return false;
  }
}

function createGoal(run,config,makeStep) {
  run.goal={config,version:1,state:'queued',phase:phases.queued,stage:'plan',round:1,remaining:config.maxActions,
    requiredTest:run.requiredTest || '',actions:[],rounds:[],repairs:{},files:[],reason:'',next:'等待工作台调度',spent:0};
  run.acceptance=config.acceptance;
  delete run.deliveryCheckPending;
  for(const step of run.steps) {
    step.goalWriter=step.access==='write';
    step.access='read';
    step.role={...step.role,access:'read'};
  }
  plan.decompose(run,makeStep);
  run.goal.binding=goalKey(run);
  plan.bindPlan(run);
}

// A path alone must never grant an old goal access to a replacement folder.
// This read is deliberately non-binding, including when projecting UI actions.
function assertGoalProject(store,thread,run) {
  const {project,id}=thread;
  budget.assertBillingDirectory(run.goal.config.billing,project);
  if(run.source?.kind==='automation' && Object.hasOwn(run.source,'projectGrant'))
    assertAutomationProject(project,run.source.projectGrant);
  if(!store.projectExperience?.hasMatchingDirectory(project,id))
    throw Object.assign(new Error('无法核对持续目标的原项目目录。请恢复原目录，旧任务缺少目录记录时需重新创建目标。'),
      {code:'GOAL_PROJECT_CHANGED'});
}

// This is only a negative preflight. A lower priced or zero-cost approved
// alternative still has to pass live routing, reservation and submission.
function reviewBudgetBlock(run) {
  const {goal}=run;
  if(!goal.config.billing || !['proof','review'].includes(goal.stage) ||
      run.steps.some(step=>step.goalReview===goal.round && step.state==='completed')) return '';
  const offers=goal.config.billing.participants.find(item=>item.roleId==='manager')?.choices;
  if(!Array.isArray(offers) || !offers.length || !offers.every(choice=>Array.isArray(choice) &&
      budget.money(choice[3]) && budget.total([goal.spent,choice[3]])>goal.config.maxCost)) return '';
  return '剩余费用预算不足以预扣本轮只读复核。请核对保留的结果，如需调整预算请新建目标。';
}

function goalReport(thread,run,engine) {
  if(plan.incompleteHistory(run)) {
    const reason='持续目标记录不完整，请保留原始资料并核对本机历史。';
    return {threadId:thread.id,runId:run.id,project:thread.project,version:run.goal.version,
      startedAt:run.startedAt || run.createdAt,finishedAt:run.finishedAt,incomplete:true,state:'unverified',
      canAdopt:false,canResume:false,canResumeNow:false,canConfirm:false,costReview:!!run.goal.config?.billing,
      name:typeof run.workflow?.name==='string'?run.workflow.name:'持续目标',reason,todo:[reason]};
  }
  run=require('./project-evidence-view.cjs').evidenceRun(thread,run);
  const goal=run.goal;
  const proof=run.deliveryChecks?.at(-1);
  const items=run.acceptance.items.map(({id,text,kind,required})=>{
    const evidence=proof?.items.find(entry=>entry.id===id);
    return {id,text,kind,required,state:evidence?.state || 'unverified',
      detail:evidence?.invalidEvidence?'当前版本的回执无法核对，请重新验证。':evidence?.detail || '等待本轮证据',
      ...(evidence?.verificationId?{verificationId:evidence.verificationId}:{}),
      ...(evidence?.sha256?{sha256:evidence.sha256}:{})};
  });
  const performance=goal.config.performance?metrics.compare(run):undefined;
  if(performance) for(const [i,item] of items.entries()) {
    if(item.state==='passed' && run.acceptance.items[i].scriptId===performance.scriptId &&
        (performance.state!=='passed' || performance.after?.ids.at(-1)!==item.verificationId ||
         digest(proof?.performance ?? null)!==digest(performance))) {
      item.state='unverified';
      item.detail='无法复核当前版本的性能证据。';
    }
  }
  const intact=intactGoal(run);
  const tasks=run.steps.map(step=>({id:step.id,roleName:step.roleName,state:step.state,dependsOn:step.dependsOn,
    kind:step.goalAnalysis?'plan':step.goalRepair?'rework':step.goalReview || step.kind==='review'?'review':'work',
    targets:step.goalAnalysis || step.goalTargets || [],attempt:step.attempt || 1,
    ...(step.goalWriter?{writer:true}:{}),...(step.verdict?{verdict:step.verdict}:{})}));
  const checks=(run.verifications || []).filter(record=>Number.isSafeInteger(record.goalRound)).map(record=>({
    id:record.id,scriptId:record.scriptId,round:record.goalRound,state:record.state,exitCode:record.exitCode,
    trusted:record.workbenchTest===true,startedAt:record.startedAt,finishedAt:record.finishedAt,
    ...(record.goalSample?{sample:record.goalSample.index,elapsedMs:record.goalSample.elapsedMs}:{})}));
  const startedAt=run.startedAt || run.createdAt;
  const live=goal.state==='running' || goal.state==='queued';
  const latest=thread.runs?.at(-1)?.id;
  const older=!!latest && run.id!==latest;
  const now=Date.now(),endsAt=plan.endsAt(run);
  if(intact) engine?.store?.goalClock?.track(run);
  const timing=timeState(run,now);
  let canResume=!older && goal.state==='paused' && !!goal.resumable && !timing.expired && !timing.message && endsAt>now &&
    plan.hasBudget(goal) && intact;
  // A pause stores the original stop reason. Re-evaluate the effective limit
  // when reading the report without mutating that evidence or its version.
  const expired=intact && goal.state==='paused' && Number.isSafeInteger(endsAt) && timing.expired;
  const pending=items.filter(item=>item.required && item.state!=='passed').map(item=>item.text);
  const canRetain=goal.state==='passed' && !pending.length && intact && goal.files.length>0 &&
    !goal.retainedAt && !goal.adoptedAt && !goal.adoptingAt;
  let canAdopt=canRetain && !older,blocked='';
  if(intact && goal.state==='paused' && timing.message) blocked=timing.message;
  if(engine && (canResume || canAdopt)) {
    try {assertGoalProject(engine.store,thread,run);}
    catch(error) {
      canResume=canAdopt=false;
      blocked=error.code==='GOAL_PROJECT_CHANGED'?error.message:'未核实原项目目录和执行权限，请在本机重新核对。';
    }
    if(goal.config.version===2 && engine.goalTrial===false) {
      canResume=canAdopt=false;
      blocked=canRetain?'本机未开启长期目标，可查看差异或保留草稿，不会写回原项目。':
        '本机未开启长期目标，可查看或取消原目标。';
    }
  }
  // canResume also gates manual checks. The resume button has an additional
  // prerequisite: no required manual decision may still be outstanding.
  const proofPause=goal.state==='paused' && goal.stage==='proof';
  const missingManual=items.filter(item=>item.kind==='manual' && item.state==='unverified');
  const canConfirm=proofPause && canResume && missingManual.length>0;
  const reviewLimit=canResume && reviewBudgetBlock(run);
  if(reviewLimit) {canResume=false;blocked=reviewLimit;}
  const canResumeNow=canResume && !(proofPause && missingManual.some(item=>item.required));
  const todo=live || goal.state==='cancelled'?[]:expired?pending.map(text=>'截止时待核对 · '+text):[...pending];
  if(blocked) todo.unshift(blocked);
  if(canAdopt) todo.push('在本机核对差异并决定是否采纳。');
  const costReview=!!goal.config.billing && !intact;
  if(!intact) todo.unshift(costReview?'核对目标授权、逐笔预留和原始费用回执，当前记录不能作为继续执行或采纳的依据。':
    '核对目标授权和动作记录，原计划已经变化。');
  if(expired) todo.unshift((older?'旧轮次':'本轮')+'已截止，请核对保留的结果。');
  if(!todo.length && proofPause && canResumeNow) todo.push('恢复目标，继续验证并完成只读复核。');
  if(!todo.length && goal.state==='paused') todo.push(goal.reason || '检查最近一次执行和审查，决定如何继续。');
  if(!todo.length && goal.state==='unverified') todo.push('核对本轮原始验收、审查结论和动作记录。');
  const historical=older && (goal.state==='paused' || canRetain);
  if(historical && !expired) todo.unshift(canRetain?'查看旧轮次差异并决定是否保留草稿。':'核对旧轮次记录，可取消已暂停的目标。');
  const next=!intact?'在原任务中核对授权和动作记录。':goal.state==='unverified'?'在原任务中核对本轮验收和审查证据。':
    expired?(older?'此对话已有后续轮次。':'')+'本轮已截止，不能补证或恢复执行。'+
      (now<endsAt?'工作台已记录截止，调整系统时间不会恢复执行权。':'')+'可取消此目标，如需继续请新建目标。':
    historical?'此对话已有后续轮次。可查看旧记录，不能恢复执行或写回原项目。':
    proofPause && canResume?(canResumeNow?'请恢复目标，按原要求继续验证。':'请先提交必需的人工验收结论，再恢复目标。'):goal.next;
  const source=run.source;
  const origin=source?.kind==='automation'?{
    kind:source.trigger==='schedule'?'schedule':'manual',
    ruleName:typeof source.name==='string'?source.name.slice(0,80):'',
    ...(Number.isSafeInteger(source.at) && source.at>0?{at:source.at}:{}),
  }:{kind:'workflow'};
  const names=new Map(items.map(item=>[item.id,item.text]));
  const targets=ids=>Array.isArray(ids)?ids.map(id=>names.get(id) || '无法定位原验收项'):[];
  const rounds=goal.rounds.map(row=>{
    // A manual decision appends a receipt before the next verification runs.
    // Keep the original execution signature and first-check history intact.
    if(row.number===goal.round && (proofPause || goal.stage==='cancel') && proof &&
        goal.interventions?.some(item=>item.action==='confirm')) {
      const required=items.filter(item=>item.required);
      const failed=required.filter(item=>item.state==='failed').map(item=>item.id);
      const missing=required.filter(item=>item.state==='unverified').map(item=>item.id);
      const state=failed.length?'failed':missing.length || proof.state!=='passed'?'unverified':'passed';
      const detail='必需 '+required.length+' 项，已通过 '+(required.length-failed.length-missing.length)+
        ' 项，失败 '+failed.length+' 项，未验证 '+missing.length+' 项。';
      row={...row,state,detail,failed,missing};
    }
    return {...row,failedItems:targets(row.failed),missingItems:targets(row.missing)};
  });
  const reportedCosts=budget.reportedCosts(goal);
  return {threadId:thread.id,runId:run.id,name:run.workflow.name,prompt:run.prompt,project:thread.project,origin,
    version:goal.version,state:goal.state,phase:goal.state==='unverified'?'证据待核对':expired?'已截止':goal.phase,reason:goal.reason,round:goal.round,remaining:goal.remaining,
    startedAt,finishedAt:run.finishedAt,elapsedMs:Math.max(0,(run.finishedAt || now)-startedAt),items,
    config:goal.config,files:goal.files,canResume,canAdopt,canRetain,...(goal.retainedAt?{retainedAt:goal.retainedAt}:{}),
    endsAt,queuedAt:run.createdAt,changes:goal.changes || [],tasks,checks,todo,
    interventions:goal.interventions || [],reportedCosts,...(costReview?{costReview}:{}),
    ...(performance?{performance}:{}),
    adoptedAt:goal.adoptedAt,next:blocked || next,rounds,actions:goal.actions.filter(Boolean),spent:goal.config.maxCost?goal.spent:null,
    canResumeNow,canConfirm,...(reviewLimit?{reviewBudgetBlocked:true}:{})};
}

function overview(engine,project,query) {
  return require('./goal-report-page.cjs').reports(engine,project,query,(thread,run)=>goalReport(thread,run,engine));
}

const statusName={passed:'通过',completed:'已完成',failed:'失败',unverified:'未验证',interrupted:'已中断',paused:'已暂停',queued:'等待',running:'进行中',cancelled:'已取消'};
const compact=value=>String(value || '').replace(/\s+/g,' ').replace(/[<>|`]/g,' ').trim();
const stamp=value=>Number.isFinite(value)?new Date(value).toLocaleString('zh-CN',{hour12:false}):'未记录';
const labels={...phases,resume:'恢复',confirm:'确认',diff:'查看变更',retain:'保留草稿并结束'};

function goalMarkdown(thread,run,engine) {
  const record=goalReport(thread,run,engine);
  if(record.incomplete) throw new Error(record.reason);
  const {origin}=record;
  const source=origin.kind==='workflow'?'工作流':(origin.kind==='schedule'?'定时运行':'手动触发')+
    ' · '+compact(origin.ruleName)+(origin.at?' · '+stamp(origin.at):'');
  return ['## 持续目标报告','','流程 · '+compact(record.name)+' · 运行号 '+record.runId,
    '来源 · '+source,'',compact(record.prompt),'',
    '状态 · '+statusName[record.state]+' · 第 '+record.round+' / '+record.config.maxRounds+' 轮 · 用时 '+record.elapsedMs+' 毫秒 · 剩余 '+record.remaining+' / '+record.config.maxActions+' 次动作',
    '本机时间 · 排队 '+stamp(record.queuedAt)+' · 开始 '+stamp(run.startedAt)+' · 截止 '+stamp(record.endsAt)+' · 结束 '+stamp(record.finishedAt),
    '位置 · '+(record.adoptedAt?'已由本机采纳':record.retainedAt?'已保留草稿，未采纳':'隔离草稿')+' · 修改 '+(record.files.map(compact).join('、') || '无'),
    '费用 · '+(record.costReview?'预扣记录待核对，请核实逐笔费用和授权。':record.spent===null?'未设费用预算':
      '按授权上限预扣 '+budget.decimal(record.spent)+' / '+budget.decimal(record.config.maxCost)+' '+(record.config.costCurrency || '')+
      (record.config.maxRequestCost!=null?'，单次费用上限 '+budget.decimal(record.config.maxRequestCost)+' '+record.config.costCurrency:'')+'，实际结算待核对'),
    ...record.reportedCosts.map(cost=>'模型已报告的费用合计 · '+budget.decimal(cost.amount)+' '+cost.currency),
    ...record.changes.map(item=>'- '+(item.action==='added'?'新增':'修改')+' '+compact(item.path)+' · SHA-256 '+(item.before || '无')+' → '+item.after),
    '','### 验收和复核','',
    ...record.items.map(item=>'- '+(item.required?'必需':'选填')+' · '+compact(item.text)+' · '+statusName[item.state]+' · '+compact(item.detail)+
      (item.verificationId?' · 回执 '+item.verificationId:'')),
    ...(record.performance?['','### 性能测试','',compact(record.performance.detail),
      ...['before','after'].flatMap((field,index)=>{
        const series=record.performance[field];
        return series?['- '+(index?'复测':'基线')+' · 预热 '+series.warmupMs.toFixed(2)+' ms · 样本 '+series.times.map(time=>time.toFixed(2)).join(' / ')+
          ' ms · P95 '+series.p95Ms.toFixed(2)+' ms · 环境及清单 '+series.key]:[];
      })]:[]),
    '',...record.rounds.flatMap(round=>[
      '第 '+round.number+' 轮 · '+(statusName[round.state] || '未验证')+' · '+compact(round.detail)+' · '+round.durationMs+' 毫秒',
      ...(round.failedItems.length?['- 失败项 · '+round.failedItems.map(compact).join('、')]:[]),
      ...(round.missingItems.length?['- 缺证项 · '+round.missingItems.map(compact).join('、')]:[]),
    ]),
    '','### 过程与回执','',
    ...record.tasks.map(step=>'- '+compact(step.roleName)+' · '+labels[step.kind]+' · '+statusName[step.state]+' · '+step.id+
      (step.dependsOn.length?' · 依赖 '+step.dependsOn.join('、'):'')+(step.targets.length?' · 验收 '+step.targets.join('、'):'')),
    ...record.actions.map(action=>'- '+stamp(action.startedAt)+' · 第 '+action.round+' 轮 '+(labels[action.kind] || action.kind)+
      ' · '+statusName[action.state]+' · '+(action.stepId || action.verificationId || action.id)+
      (action.costBound!=null?' · 预留 '+budget.decimal(action.costBound):'')+(action.failure || action.reason?' · '+compact(action.failure || action.reason):'')),
    ...record.checks.map(row=>'- 第 '+row.round+' 轮 · '+compact(row.scriptId)+' · '+row.id+' · '+(row.trusted?'进程退出码 '+row.exitCode:'未获得进程回执')+' · '+statusName[row.state]),
    ...record.interventions.map(row=>'- '+stamp(row.at)+' · 人工操作 · '+(labels[row.action] || compact(row.action))+
      (row.action==='confirm' && row.itemId?' · '+compact(record.items.find(item=>item.id===row.itemId)?.text || row.itemId)+
        ' · '+(statusName[row.state] || '未验证'):'')),
    '','### 待处理','',...(record.todo.length?record.todo.map(text=>'- '+compact(text)):['无待核对的必需项。']),
    '',...(record.reason?['停止原因 · '+compact(record.reason)]:[]),'下一步 · '+compact(record.next)].join('\n');
}

module.exports={normalizeGoal,goalConfig,createGoal,goalKey,intactGoal,assertGoalProject,reviewBudgetBlock,goalReport,goalMarkdown,overview,phases,forbidden,digest};
