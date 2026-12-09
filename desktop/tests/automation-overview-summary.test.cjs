'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Automations}=require('../core/automations.cjs');
const {automationDeliveryPlan}=require('../core/delivery-record.cjs');
const {saveAutomationOverviewSummary}=require('../core/automation-overview-summary.cjs');
const {reviewWriteVersion}=require('../core/project-verification.cjs');

process.env.TZ='America/Los_Angeles';
const now=Date.parse('2026-12-02T23:15:00.123-08:00');
const cutoff=now-24*60*60*1000;
const project='D:\\项目\\甲';

function run(id,at,state='completed') {
  return {id,state,createdAt:at,finishedAt:at,prompt:'模型原始对话',
    source:{kind:'automation',id:'deleted-rule',name:'晨间归档 '+id,occurrence:'manual:'+id},
    steps:[{id:'result',kind:'summary',state,output:''}]};
}

test('save uses the same fixed-time filters as the pages and exports the full snapshot with receipt locations',async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-overview-summary-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const recent=Array.from({length:132},(_,index)=>run('记录'+index,now-index*1000));
  recent[131].createdAt=cutoff;
  recent[61].source.occurrence='schedule:'+recent[61].createdAt;
  recent[61].steps[0].output='第二页交付预览 <tag>\n\n交付正文不应导出';
  for(const entry of [recent[0],recent[130],recent[131]]) {
    entry.source.deliveryDirectory=root;
    entry.steps[0].output='已完成'+entry.id;
  }
  const thread={id:'archived',project,updatedAt:now,runs:recent};
  const saved=automationDeliveryPlan(thread,recent[131]);
  recent[131].deliveryRecord={state:'saved',filename:saved.filename};
  const archive=path.join(root,saved.filename);
  await fs.writeFile(archive,'交付正文不应导出','utf8');
  const missing=automationDeliveryPlan(thread,recent[130]);
  recent[130].deliveryRecord={state:'saved',filename:missing.filename};
  recent[0].deliveryRecord={state:'saved',filename:'..\\不可定位.md'};
  const outside=run('范围外',cutoff-1),future=run('未来',now+1),foreign=run('另一项目',now);
  foreign.steps[0].output='跨项目正文';
  const failed=run('失败',now,'failed');
  failed.steps[0].error='执行失败\n请重试';
  const retry=run('交付保存失败',now-1);
  retry.source.deliveryDirectory=root;
  retry.steps[0].output='此前交付需要重试归档';
  retry.deliveryRecord={state:'failed',filename:automationDeliveryPlan(thread,retry).filename,error:'目录不可用',retryError:'权限错误'};
  thread.runs.push(outside,future,failed,retry);
  const localSettings=new Map();
  localSettings.set('automations.v1',[{id:'legacy',name:'旧手动规则',project,history:[
    {occurrence:'manual:old',at:cutoff+1,state:'skipped',error:'已有任务在运行'},
  ]}]);
  localSettings.set('automationRetiredHistory.v1',[{key:'removed/timer',ruleId:'removed',ruleName:'已移除的旧定时规则',
    project,state:'skipped',at:cutoff,trigger:'schedule',error:'项目槽位繁忙'}]);
  const store={settings:localSettings,threads:new Map([[thread.id,thread],['other',{id:'other',project:'D:\\项目\\乙',updatedAt:now,runs:[foreign]}]])};
  let clock=now,clockReads=0;
  const automations=new Automations({store,now:()=>{clockReads++;return clock;},dispatch:()=>assert.fail('摘要不应派活')});
  const query={range:'day',project:'d:/项目/甲/',category:'delivered'};
  const pages=[0,60,120].map(offset=>automations.readOverview({...query,offset}));
  assert.deepEqual(pages.map(page=>page.entries.length),[60,60,12]);
  assert.ok(pages.every(page=>page.total===132));
  clockReads=0;
  const output=path.join(root,'摘要.md');
  assert.equal(await saveAutomationOverviewSummary(store,automations,query,options=>{
    assert.deepEqual(options,{title:'保存运行摘要',defaultPath:'自动化运行摘要-2026-12-02.md',filters:[{name:'Markdown',extensions:['md']}]});
    clock+=1000;
    recent[0].source.name='导出期间改名';
    return {canceled:false,filePath:output};
  }),true);
  assert.equal(clockReads,1);
  const bytes=await fs.readFile(output);
  const body=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  assert.match(body,/时区 · America\/Los_Angeles/);
  assert.match(body,/最近 24 小时 · 2026-12-01 23:15:00\.123 UTC-08:00 至 2026-12-02 23:15:00\.123 UTC-08:00/);
  assert.match(body,/生成时间 · 2026-12-02 23:15:00\.123 UTC-08:00/);
  assert.match(body,/匹配记录 · 132 条/);
  assert.deepEqual([...body.matchAll(/^## (.+)$/gm)].map(match=>match[1]),pages.flatMap(page=>page.entries.map(entry=>entry.ruleName)));
  assert.deepEqual([...body.matchAll(/^- 触发方式 · (.+)$/gm)].map(match=>match[1]),
    pages.flatMap(page=>page.entries.map(entry=>entry.trigger==='schedule'?'定时':'手动')));
  assert.match(body,/^## 晨间归档 记录61\n[\s\S]*?^- 时间 · 2026-12-02 23:13:59\.123 UTC-08:00\n- 触发方式 · 定时$/m);
  assert.ok(body.includes('` '+archive+' `'));
  assert.ok(body.includes('` '+missing.filename+' `'));
  assert.equal((body.match(/本机路径/g) || []).length,1);
  assert.deepEqual(body.split('\n').filter(line=>line.startsWith('- 交付预览')),[
    '- 交付预览 · 已完成记录0','- 交付预览 · 第二页交付预览 \\<tag\\>…',
    '- 交付预览 · 已完成记录130','- 交付预览 · 已完成记录131',
  ]);
  assert.doesNotMatch(body,/范围外|未来|另一项目|跨项目正文|执行失败|目录不可用|改名|模型原始对话|交付正文不应导出|不可定位/);

  clock=now;
  for(const [category,expected] of [['skipped',/匹配记录 · 2 条[\s\S]*旧手动规则[\s\S]*触发方式 · 手动\n- 原因 · 已有任务在运行[\s\S]*已移除的旧定时规则[\s\S]*触发方式 · 定时\n- 原因 · 项目槽位繁忙/],
    ['attention',/匹配记录 · 2 条[\s\S]*执行失败 请重试[\s\S]*目录不可用 · 权限错误[\s\S]*交付记录保存失败/]]) {
    assert.equal(await saveAutomationOverviewSummary(store,automations,{...query,category},()=>({filePath:output})),true);
    assert.match(await fs.readFile(output,'utf8'),expected);
  }
  const cancelled=path.join(root,'取消.md');
  assert.equal(await saveAutomationOverviewSummary(store,automations,query,()=>({canceled:true,filePath:cancelled})),false);
  await assert.rejects(fs.stat(cancelled),{code:'ENOENT'});
  await assert.rejects(saveAutomationOverviewSummary(store,automations,{...query,filePath:output},()=>assert.fail()),/筛选条件无效/);

  failed.error='超限'.repeat(200_000);
  await assert.rejects(saveAutomationOverviewSummary(store,automations,{...query,category:'attention'},()=>assert.fail('超限不应打开保存对话框')),/超过 1 MiB/);
});

test('save captures the current overview stage and keeps the existing results',async t=>{
  const current=run('当前轮次',now,'running');
  const developer={id:'writer',access:'write',state:'running'};
  const noStage=run('阶段未知',now-1000,'running');
  noStage.steps=[];
  const completed=run('已结束',now-2000);
  const queued=run('同项目排队',now-3000,'queued');
  queued.waitingForProject=true;
  const thread={id:'own',project,runs:[current,noStage,completed,queued]};
  const store={settings:new Map(),threads:new Map([[thread.id,thread]])};
  const automations=new Automations({store,now:()=>now});
  const query={range:'day',project,category:'all'};
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-overview-stage-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));

  for(const [stage,steps] of [
    ['正在开发',[developer]],
    ['正在汇总',[{...developer,state:'completed'},current.steps[0]]],
    ['正在开发 ×2',[developer,{...developer,id:'writer-2'}]],
  ]) {
    current.steps=steps;
    assert.equal(automations.readOverview(query).entries[0].progress,stage);
    const filePath=path.join(root,stage+'.md');
    assert.equal(await saveAutomationOverviewSummary(store,automations,query,()=>({filePath})),true);
    const body=await fs.readFile(filePath,'utf8');
    assert.deepEqual(body.split('\n').filter(line=>/^- (结果|当前阶段) · /.test(line)),[
      '- 结果 · 执行中','- 当前阶段 · '+stage,
      '- 结果 · 执行中','- 结果 · 已交付','- 结果 · 已派出，等待同项目执行结束',
    ]);
  }
});

test('save includes each automatic review status, including a passed test followed by an unverified review',async t=>{
  const testing=run('补测中',now,'running');
  const resumed=run('已接回',now-1000);
  const unverified=run('复审待验证',now-2000,'failed');
  testing.verifications=[{id:'testing',kind:'test',scriptId:'node:test',state:'running',automaticReview:true,
    reviewContinuation:{state:'pending',stepId:'review',expectedAttempt:1}}];
  for(const [entry,verdict] of [[resumed,'pass'],[unverified,'unverified']]) {
    entry.steps.push({id:'review',kind:'review',access:'read',attempt:2,state:entry.state,verdict});
    entry.verifications=[{id:entry.id,kind:'test',scriptId:'node:test',state:'passed',exitCode:0,automaticReview:true,
      reviewContinuation:{state:'resumed',stepId:'review',expectedAttempt:1}}];
  }
  const thread={id:'own',project,runs:[testing,resumed,unverified]};
  const store={settings:new Map(),threads:new Map([[thread.id,thread]])};
  const automations=new Automations({store,now:()=>now});
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-overview-auto-review-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filePath=path.join(root,'summary.md');
  assert.equal(await saveAutomationOverviewSummary(store,automations,{range:'day',project,category:'all'},()=>({filePath})),true);
  const body=await fs.readFile(filePath,'utf8');
  const rows=body.split(/(?=^## )/m).slice(1);
  assert.deepEqual(rows.map(row=>row.split('\n').filter(line=>/^## |^- .*自动补测/.test(line))),[
    ['## 晨间归档 补测中','- 正在自动补测'],
    ['## 晨间归档 已接回','- 自动补测后已接回原审查'],
    ['## 晨间归档 复审待验证','- 自动补测后仍待验证'],
  ]);
});

test('the overview and rule history follow the final reply and outstanding verification without exposing another project',()=>{
  const delivery=run('current',now);
  const final='已整理本轮交付。'+ '👩🏽‍💻'.repeat(40);
  delivery.steps=[
    {id:'writer',roleId:'developer',state:'completed',output:'中间结果'},
    {id:'review',roleId:'reviewer',kind:'review',state:'completed',verdict:'pass',output:'备用审查通过'},
    {id:'final',roleId:'manager',kind:'summary',state:'completed',output:final},
  ];
  const foreign=run('foreign',now);
  foreign.steps[0].output='其他项目的交付';
  const rule={id:'deleted-rule',project,history:[
    {occurrence:delivery.source.occurrence,at:now,threadId:'own',runId:delivery.id},
    {occurrence:foreign.source.occurrence,at:now,threadId:'other',runId:foreign.id},
  ]};
  const store={settings:new Map([['automations.v1',[rule]]]),threads:new Map([
    ['own',{id:'own',project,runs:[delivery]}],
    ['other',{id:'other',project:'D:\\项目\\乙',runs:[foreign]}],
  ])};
  const automations=new Automations({store,now:()=>now});
  const read=()=>automations.snapshot();
  let snapshot=read();
  const initialRevision=snapshot.overview.revision;
  const preview=snapshot.rules[0].history[0].deliveryPreview;
  assert.equal(preview,snapshot.overview.entries.find(entry=>entry.runId===delivery.id).deliveryPreview);
  assert.match(preview,/^已整理本轮交付。(?:👩🏽‍💻)+…$/u);
  assert.ok(preview.length<=160);
  assert.equal(snapshot.rules[0].history[1].deliveryPreview,undefined);
  assert.deepEqual(automations.readOverview({project}).entries.map(entry=>entry.runId),[delivery.id]);
  const verification={kind:'test',scriptId:'npm:test',state:'failed'};
  delivery.verifications=[verification,{kind:'test',scriptId:'node:test',state:'passed'}];
  snapshot=read();
  assert.notEqual(snapshot.overview.revision,initialRevision);
  const attention=snapshot.overview.entries.find(entry=>entry.runId===delivery.id);
  assert.deepEqual([attention.category,attention.deliveryAttention,attention.deliveryPreview],
    ['attention','项目测试（npm:test）失败',undefined]);
  assert.equal(snapshot.rules[0].history[0].deliveryPreview,undefined);
  delivery.verifications.push({...verification,state:'passed'});
  assert.equal(read().rules[0].history[0].deliveryPreview,preview);
  assert.equal(delivery.steps[2].output,final);
});

test('pre-review summaries follow the current write, preserve original attempt bindings and ignore other runs',async t=>{
  const current=run('reviewed',now-1000,'running');
  Object.assign(current,{autoReviewTiming:'before-review',autoReviewTest:'node:test'});
  const writer={id:'write',access:'write',state:'completed',startedAt:now-900,finishedAt:now-800};
  const review={id:'review',kind:'review',access:'read',state:'failed',startedAt:now-600,verdict:'unverified',
    preReviewVerificationId:'original'};
  current.steps=[writer,review];
  const original={id:'original',kind:'test',scriptId:'node:test',state:'passed',workbenchTest:true,exitCode:0,
    preReview:{writeVersion:reviewWriteVersion(current),lastWriteAt:writer.finishedAt},startedAt:now-750,finishedAt:now-700};
  current.verifications=[original,{...original,id:'manual',preReview:undefined}];
  const other=run('other',now-100);
  other.steps.push({id:'other-write',access:'write',state:'completed',startedAt:now-99,finishedAt:now-98});
  other.verifications=[{...original,id:'other-test'}];
  const rule={id:current.source.id,project,history:[{occurrence:current.source.occurrence,at:current.createdAt,threadId:'own',runId:current.id}]};
  const own={id:'own',project,runs:[current,other]};
  const store={settings:new Map([['automations.v1',[rule]]]),threads:new Map([[own.id,own]])};
  const automations=new Automations({store,now:()=>now});
  function check(recordId,state,details={}) {
    const {overview,rules}=automations.snapshot();
    const expected=recordId?{recordId,state,hasLog:state!=='running',...details}:undefined;
    assert.deepEqual(overview.entries.find(entry=>entry.runId===current.id).preReviewTest,expected);
    assert.deepEqual(rules[0].history[0].preReviewTest,expected);
    return overview.revision;
  }
  check('original','passed');
  Object.assign(review,{state:'queued',startedAt:undefined,preReviewVerificationId:undefined,attemptHistory:[{...review}]});
  check('original','passed');
  Object.assign(writer,{attempt:2,startedAt:now-550,finishedAt:now-500});
  check();
  const latest={id:'latest',kind:'test',scriptId:'node:test',state:'running',startedAt:now-450,
    preReview:{writeVersion:reviewWriteVersion(current),lastWriteAt:writer.finishedAt}};
  current.verifications.push(latest,{...latest,id:'wrong-script',scriptId:'npm:test'});
  const revision=check('latest','running');
  Object.assign(latest,{state:'interrupted',finishedAt:now-400});
  const interrupted={scriptId:'node:test',reason:''};
  assert.notEqual(check('latest','interrupted',interrupted),revision);
  Object.assign(review,{state:'completed',startedAt:now-350,verdict:'pass'});
  check();
  Object.assign(review,{preReviewVerificationId:latest.id});
  check('latest','interrupted',interrupted);
  Object.assign(latest,{state:'failed',workbenchTest:true,exitCode:3});
  current.verifications.push({...latest,id:'unbound',state:'passed',exitCode:0});
  check('latest','failed',{scriptId:'node:test',reason:'退出码 3'});
  current.verifications.pop();
  current.state='completed';
  const attention=automations.readOverview({category:'attention'}).entries[0];
  assert.equal(attention.runId,current.id);
  assert.equal(attention.deliveryAttentionRecordId,latest.id);
  assert.match(attention.deliveryAttention,/node:test/);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-overview-pre-review-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const filePath=path.join(root,'summary.md');
  assert.equal(await saveAutomationOverviewSummary(store,automations,{range:'week',project,category:'attention'},()=>({filePath})),true);
  const body=await fs.readFile(filePath,'utf8');
  assert.deepEqual(body.split('\n').filter(line=>line.startsWith('- 审查前测试')),['- 审查前测试失败 · node\\:test · 退出码 3']);
  assert.doesNotMatch(body,/^- 原因/m);
  Object.assign(latest,{state:'interrupted',error:'停止 <runner>\n[原回执]'});
  assert.equal(await saveAutomationOverviewSummary(store,automations,{range:'week',project,category:'attention'},()=>({filePath})),true);
  const interruptedBody=await fs.readFile(filePath,'utf8');
  assert.deepEqual(interruptedBody.split('\n').filter(line=>line.startsWith('- 审查前测试')),
    ['- 审查前测试中断 · node\\:test · 停止 \\<runner\\> \\[原回执\\]']);
  assert.doesNotMatch(interruptedBody,/^- 原因/m);
  assert.equal(review.verdict,'pass');
  current.verifications=[{...latest,automaticReview:true,reviewContinuation:{state:'skipped'}}];
  check();
  assert.deepEqual(automations.snapshot().rules[0].history[0].autoReview,{state:'unverified',recordId:latest.id});
});

test('original review projections preserve actual send, outcome and recovery boundaries in both automation views',()=>{
  const current=run('original-review',now-1000,'running');
  const first={attempt:1,state:'failed',output:'',sessionId:'same-session',finishedAt:now-800};
  const record={originalAttempt:1,attempt:2,sessionId:first.sessionId,verificationId:'receipt',state:'connecting'};
  const review={id:'original',kind:'review',access:'read',state:'running',attempt:2,attemptHistory:[first],
    sessionId:first.sessionId,originalReviewContinuation:record};
  current.steps=[review];
  const own={id:'own',project,runs:[current]};
  const rule={id:current.source.id,project,history:[{occurrence:current.source.occurrence,at:current.createdAt,threadId:own.id,runId:current.id}]};
  const store={settings:new Map([['automations.v1',[rule]]]),threads:new Map([[own.id,own]])};
  const automations=new Automations({store,now:()=>now});
  const target={stepId:'original',attempt:2};
  function check(category,state,progress,expectedTarget=target) {
    const {overview,rules}=automations.snapshot();
    const entry=overview.entries[0];
    assert.deepEqual([entry.category,entry.originalReview?.state,entry.progress,entry.originalReview?.target],
      [category,state,progress,expectedTarget ?? undefined]);
    assert.deepEqual(rules[0].history[0].originalReview,entry.originalReview);
    return overview.revision;
  }
  check('running','connecting','正在连接原审查会话');
  Object.assign(record,{state:'running',dispatchAt:now-700});
  check('running','connecting','正在连接原审查会话');
  record.submittedAt=now-690;
  check('running','running','正在继续原审查（已发送）');
  current.state=review.state=record.state='failed';
  check('attention','failed');
  for(const verdict of ['fail','unverified']) {
    record.verdict=verdict;
    check('attention',verdict);
  }
  delete record.verdict;
  delete record.submittedAt;
  check('attention','unsent');
  Object.assign(record,{state:'completed',verdict:'pass',submittedAt:now-690,finishedAt:now-600});
  Object.assign(review,{state:'completed',verdict:'pass'});
  check('attention');
  current.state='completed';
  const recoveredRevision=check('recovered','recovered');
  record.finishedAt=now-700;
  check('delivered');
  record.finishedAt=now-600;
  review.sessionId='different-session';
  check('delivered');
  review.sessionId=record.sessionId;
  record.manualContinuationAt=now-500;
  check('delivered');
  delete record.manualContinuationAt;
  current.verifications=[{id:'manual',kind:'test',required:true,manualRecheck:true,state:'passed',finishedAt:now-500}];
  check('delivered');
  delete current.verifications;
  current.deliveryCheckPending=true;
  check('delivered');
  delete current.deliveryCheckPending;
  assert.equal(check('recovered','recovered'),recoveredRevision);

  review.attemptHistory.push({attempt:2,state:'failed',finishedAt:now-600,sessionId:record.sessionId});
  review.attempt=3;
  current.recovery={scope:'project-review',used:1,events:[{stepId:review.id,attempt:3,at:now-550,status:'completed'}]};
  check('recovered');
  current.state=review.state='running';
  current.recovery.events[0].status='running';
  current.recovery.events[0].startedAt=now-500;
  check('running',undefined,'正在审查（备用）');
  current.state=review.state='completed';
  current.recovery.events[0].status='completed';
  current.recovery.manualContinuationAt=now-450;
  const historicalRevision=check('delivered');
  review.attemptHistory.pop();
  assert.notEqual(check('delivered',undefined,undefined,null),historicalRevision);
  delete review.originalReviewContinuation;
  assert.equal(automations.snapshot().overview.entries[0].originalReview,undefined);
  store.threads.delete(own.id);
  const stale=automations.snapshot().rules[0].history[0];
  assert.equal(stale.originalReview,undefined);
  assert.equal(stale.state,'interrupted');
});
