'use strict';

// Released Electron + IPC, seeded history in a fresh %TEMP%/agentdeck-recovery-pages-<32 hex>/profile.
const {app,BrowserWindow,dialog,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const rulesReopened=app.commandLine.hasSwitch('agentdeck-rules-reopened');
const reopened=rulesReopened || app.commandLine.hasSwitch('agentdeck-overview-reopened');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-recovery-pages-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))!==reopened) {
  console.error('隔离测试目录与启动阶段不匹配。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const first=path.join(root,'近期项目'),older=path.join(root,'较早项目');
const moveFrom=path.join(root,'归属项目甲'),moveTo=path.join(root,'归属项目乙');
for(const dir of [first,older,profile,moveFrom,moveTo]) fs.mkdirSync(dir,{recursive:true});
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const {Automations}=require(path.join(bundle,'desktop/core/automations.cjs'));
const {Engine}=require(path.join(bundle,'desktop/core/engine.cjs'));
const {automationDeliveryPlan}=require(path.join(bundle,'desktop/core/delivery-record.cjs'));
const {reviewWriteVersion}=require(path.join(bundle,'desktop/core/project-verification.cjs'));
const summaryFile=path.join(root,'运行摘要.md'),cancelledFile=path.join(root,'取消摘要.md');
const skippedSummaryFile=path.join(root,'定时跳过摘要.md');
const scheduledSkipKey='removed-timer/scheduled-skip';
const scheduledSkipReason='上一轮仍在执行，本次已跳过。';
const logId='second-page-test',logText='第二页自动补测回执';
const preLogId='second-page-pre-review-current',preLogText='第二页返工后的审查前测试回执';
const originalReviewLink='overview-original-review-recent-66-open';
const originalReviewDetail='detail-original-review-continuation-s-recent-66';
const preview='本轮已完成第二页交付。',replyTail='完整原回复中保留的第二段。',foreignPreview='其他项目最终回复。';
const singleFailure='项目测试（npm:test）失败',singleReply='单职位原交付正文。',singleLog='单职位项目测试的失败日志';
let deliveryFile,saveChoice;
function run(id,time,state) {
  const error=state==='failed'?'本轮交付需要处理。':'';
  return {id,createdAt:time,finishedAt:time,updatedAt:time,state,prompt:'本地回归 '+id,error,
    source:{kind:'automation',id:'removed',name:'已删除的规则',occurrence:'manual:'+id},
    steps:[{id:'s-'+id,roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state,goal:'只读核对',error,output:'核对完成。'}]};
}
if(!reopened) {
  const store=new Store(path.join(profile,'workspace.sqlite')),at=Date.now();
  const yesterday=new Date(at);yesterday.setDate(yesterday.getDate()-1);yesterday.setHours(9,0,0,0);
  try {
    store.set('project',first);
    store.set('tools',{codex:path.join(root,'unavailable-codex.exe'),antigravity:path.join(root,'unavailable-agy.exe')});
    const recent=Array.from({length:145},(_,i)=>run('recent-'+i,Math.max(new Date(at).setHours(0,0,0,0),at-i),'completed'));
    recent[63].steps[0].output='';
    Object.assign(recent[64].steps[0],{verdict:'pass',output:preview+'\n\n'+replyTail});
    recent[140].steps.push({id:'prior-delivery',kind:'summary',roleId:'manager',roleName:'项目经理',
      state:'completed',output:'此前交付需要重新验证。'});
    recent[140].verifications=[
      {id:'failed-check',kind:'test',scriptId:'npm:test',state:'failed',finishedAt:at-150},
      {id:'other-check',kind:'test',scriptId:'node:test',state:'passed',finishedAt:at-140},
    ];
    recent[65].verifications=[{id:logId,kind:'test',scriptId:'node:test',state:'passed',exitCode:0,log:logText,
      startedAt:at-100,finishedAt:at-65,automaticReview:true,
      reviewContinuation:{state:'resumed',stepId:'s-recent-65',expectedAttempt:1}}];
    const reviewed=recent[66],review=reviewed.steps[0];
    const writer={id:'reviewed-writer',kind:'work',roleId:'developer',roleName:'开发工程师',access:'write',state:'completed',
      startedAt:at-100,finishedAt:at-94};
    reviewed.steps.unshift(writer);
    Object.assign(reviewed,{autoReviewTiming:'before-review',autoReviewTest:'node:test'});
    Object.assign(review,{attempt:2,verdict:'pass',startedAt:at-70,preReviewVerificationId:preLogId,
      attemptHistory:[{attempt:1,state:'failed',verdict:'fail',startedAt:at-86,finishedAt:at-84,preReviewVerificationId:'before-rework'}]});
    const firstVersion={writeVersion:reviewWriteVersion(reviewed),lastWriteAt:writer.finishedAt};
    Object.assign(writer,{attempt:2,startedAt:at-82,finishedAt:at-79});
    const currentVersion={writeVersion:reviewWriteVersion(reviewed),lastWriteAt:writer.finishedAt};
    reviewed.verifications=[
      {id:'before-rework',kind:'test',scriptId:'node:test',state:'failed',exitCode:1,workbenchTest:true,
        preReview:firstVersion,startedAt:at-93,finishedAt:at-87,log:'返工前的测试回执'},
      {id:preLogId,kind:'test',scriptId:'node:test',state:'passed',exitCode:0,workbenchTest:true,
        preReview:currentVersion,startedAt:at-78,finishedAt:at-71,log:preLogText},
      {id:'unbound-test',kind:'test',scriptId:'node:test',state:'passed',exitCode:0,workbenchTest:true,
        preReview:currentVersion,startedAt:at-65,finishedAt:at-64,log:'未绑定审查尝试的回执'},
    ];
    // A subsequent manual action keeps the round in 已交付 while preserving the original continuation evidence.
    const sessionId='original-session';
    review.attemptHistory.push({attempt:2,state:'failed',provider:'antigravity',model:'review-model',sessionId,
      startedAt:at-70,finishedAt:at-68,output:'',error:'观察到权限拒绝，未返回最终答复。',preReviewVerificationId:preLogId});
    Object.assign(review,{attempt:3,provider:'antigravity',model:'review-model',sessionId,startedAt:at-67,
      originalReviewContinuation:{state:'completed',verdict:'pass',originalAttempt:2,attempt:3,sessionId,
        model:'review-model',verificationId:preLogId,submittedAt:at-66,finishedAt:at-65,manualContinuationAt:at-64}});
    const history=[reviewed,recent[65],recent[63]].map(entry=>{
      Object.assign(entry.source,{id:'review-rule',name:'审查测试历史'});
      return {occurrence:entry.source.occurrence,at:entry.createdAt,state:entry.state,trigger:'manual',threadId:'recent',runId:entry.id};
    });
    Object.assign(recent[64].source,{id:'review-rule',name:'审查测试历史',occurrence:'schedule:'+recent[64].createdAt});
    const removable=recent[67];
    Object.assign(removable.source,{id:'removable-rule',name:'可删除的分页规则'});
    store.set('automations.v1',[{id:'review-rule',name:'审查测试历史',project:first,roleId:'reviewer',enabled:true,
      schedule:{type:'interval',minutes:1440},nextAt:at+86400000,text:'核对本轮实际回执。',history},
    {id:'removable-rule',name:'可删除的分页规则',project:first,roleId:'reviewer',enabled:true,schedule:{type:'manual'},text:'验证删除回退。',
      history:[{occurrence:removable.source.occurrence,at:removable.createdAt,state:removable.state,trigger:'manual',threadId:'recent',runId:removable.id}]}]);
    const archived=recent[143];
    archived.source.name='分页后的归档规则';
    archived.source.deliveryDirectory=fs.realpathSync(first);
    archived.steps[0].verdict='pass';
    const delivery=automationDeliveryPlan({id:'recent'},archived);
    archived.deliveryRecord={state:'saved',filename:delivery.filename};
    deliveryFile=path.join(delivery.directory,delivery.filename);
    fs.writeFileSync(deliveryFile,'交付全文只在原文件中。','utf8');
    const foreign=run('older-delivered',+yesterday-2,'completed');
    Object.assign(foreign.steps[0],{verdict:'pass',output:foreignPreview});
    const single=run('older-attention',+yesterday-1,'completed');
    Object.assign(single.steps[0],{verdict:'pass',output:singleReply});
    single.verifications=[
      {id:'single-failed-check',kind:'test',scriptId:'npm:test',state:'failed',exitCode:1,log:singleLog},
      {id:'single-other-check',kind:'test',scriptId:'node:test',state:'passed',exitCode:0},
    ];
    const previous=[run('older-skipped',+yesterday,'cancelled'),single,foreign];
    store.set('automationRetiredHistory.v1',[{key:scheduledSkipKey,ruleId:'removed-timer',ruleName:'已移除的定时规则',
      project:older,at:+yesterday+1,trigger:'schedule',state:'skipped',error:scheduledSkipReason}]);
    for(const [id,project,runs,updatedAt] of [['recent',first,recent,at],['older',older,previous,+yesterday],['landing',first,[],at+1000]]) {
      store.save({id,project,runs,title:id,createdAt:updatedAt,updatedAt});
    }
  } finally {store.close();}
}

const original=ipcMain.handle.bind(ipcMain);
const readOverview=Automations.prototype.readOverview;
let liveStore;
let liveEngine;
let liveAutomations;
const threadIndex=Engine.prototype.threadIndex;
Engine.prototype.threadIndex=function(...args) {
  liveEngine=this;
  return threadIndex.apply(this,args);
};
Automations.prototype.readOverview=function(...args) {
  liveAutomations=this;
  liveStore=this.store;
  return readOverview.apply(this,args);
};
let holdNextDelivered=false,releaseOlderRequest=null;
let failNextOverview=false,rejectOverview=null;
const requests=[];
const summaryRequests=[];
dialog.showSaveDialog=async(_parent,options)=>{
  assert.equal(options.title,'保存运行摘要');
  assert.match(options.defaultPath,/^自动化运行摘要-\d{4}-\d{2}-\d{2}\.md$/);
  assert.deepEqual(options.filters,[{name:'Markdown',extensions:['md']}]);
  assert.ok(saveChoice);
  return saveChoice;
};
ipcMain.handle=(channel,listener)=>{
  if(channel==='deck:saveAutomationOverviewSummary') return original(channel,(event,filters)=>{
    summaryRequests.push(filters);
    return listener(event,filters);
  });
  if(channel!=='deck:automationOverview') return original(channel,listener);
  original(channel,async(event,query)=>{
    requests.push({...query});
    if(failNextOverview && query.category==='recovered') {
      failNextOverview=false;
      await new Promise((_resolve,reject)=>{rejectOverview=()=>reject(new Error('本轮回归模拟读取失败'));});
    }
    const result=await listener(event,query);
    if(holdNextDelivered && query.category==='delivered'){
      holdNextDelivered=false;await new Promise(resolve=>{releaseOlderRequest=resolve;});
    }
    return result;
  });
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(name,read) {
  const end=Date.now()+11000;
  while(Date.now()<end) {const result=await read();if(result)return result;await delay(40);}
  throw new Error('等待超时：'+name);
}
async function verify() {
  await app.whenReady();
  const win=await wait('真实窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const read=(id,prop='textContent')=>dom((id,prop)=>document.querySelector('[data-testid="'+id+'"]')?.[prop],id,prop);
  const focused=()=>dom(()=>document.activeElement?.dataset.testid);
  const select=(id,value)=>dom((id,value)=>{
    const field=document.querySelector('[data-testid="'+id+'"]');field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));
  },id,value);
  const savedPreferences=()=>dom(()=>localStorage.getItem('agentdeck:automation-overview-filters'));
  const remember=()=>savedPreferences().then(saved=>JSON.parse(saved)?.area);
  const enterAutomations=async(area)=>{
    await wait('自动化入口',()=>read('nav-automations'));
    await click('nav-automations');
    await wait('主导航进入自动化 '+area,async()=>(await read('automation-'+area+'-tab','ariaSelected'))==='true');
  };
  async function checkAllRecent(paged) {
    const reset='automation-overview-all-recent',range='automation-overview-range',project='automation-overview-project';
    const all='automation-overview-all',task='automation-entry-task-recent-0';
    const area=await remember(),previous=await savedPreferences();
    const requestStart=requests.length;
    const checkFirstPage=async()=>{
      await wait('恢复最近七天第一页',()=>read(task));
      assert.equal(await read(range,'value'),'week');
      assert.equal(await read(project,'value'),'');
      assert.equal(await read(all,'ariaPressed'),'true');
      assert.equal(await read(reset),undefined);
      assert.equal(await read('automation-overview-page'),paged?'1–60 / 149':undefined);
      assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),paged?60:40);
      assert.deepEqual(JSON.parse(await savedPreferences()),{range:'week',project:'',category:'all',area});
    };
    const resetFrom=async name=>{
      await wait(name,()=>read(reset));
      assert.equal(await read(reset),'查看最近 7 天的全部运行');
      const before=requests.length;
      await click(reset);
      await checkFirstPage();
      if(paged) assert.deepEqual(requests.slice(before),[{range:'week',project:'',category:'all',offset:0,limit:60}]);
    };
    await click(all);
    await select(range,'week');
    await wait('较早项目可选',()=>dom((id,folder)=>Array.from(document.querySelector('[data-testid="'+id+'"]').options)
      .some(option=>option.value===folder),project,older));
    await select(project,older);
    await wait('较早项目在近七天有记录',()=>read('automation-entry-older-delivered'));
    await select(range,'today');
    await wait('时间范围缩窄后无匹配',()=>read(reset));
    await click('nav-chat');
    await enterAutomations(area);
    assert.equal(await read(project,'value'),older);
    await resetFrom('重进总览仍恢复无匹配的筛选');

    await click('automation-overview-skipped');
    await wait('全部项目有跳过记录',()=>read('automation-entry-older-skipped'));
    await select(project,first);
    await resetFrom('项目缩窄后无匹配');

    await click('automation-overview-more');
    await wait('切换处理状态前已翻页或展开',async()=>paged?(await read('automation-overview-page'))==='61–120 / 149':
      (await dom(()=>document.querySelectorAll('.overview-list > li').length))===80);
    failNextOverview=paged;
    await click('automation-overview-recovered');
    if(paged) {
      await wait('读取新筛选时展示加载提示',async()=>rejectOverview && (await dom(()=>document.querySelector('.overview-empty[role=status]')?.textContent))==='正在读取运行记录…');
      assert.equal(await read(reset),undefined);
      rejectOverview();
      await wait('读取失败沿用原提示',()=>dom(()=>document.querySelector('.overview-empty[role=alert]')?.textContent.includes('本轮回归模拟读取失败')));
      assert.equal(await read(reset),undefined);
      await dom(()=>document.querySelector('.overview-empty[role=alert] button').click());
    }
    await resetFrom('处理状态缩窄后无匹配');
    await click(task);
    await wait('打开恢复后列表里的原任务',()=>read('run-recent-0'));
    await click('return-automation-overview');
    await checkFirstPage();
    await wait('返回焦点落在同一条运行',async()=>(await focused())===task);
    if(!paged) assert.equal(requests.length,requestStart);

    await click('nav-chat');
    await enterAutomations(area);
    await checkFirstPage();
    await click('nav-chat');
    await dom(value=>localStorage.setItem('agentdeck:automation-overview-filters',value),previous);
    await enterAutomations(area);
    console.log(`PASS · ${paged?'149 条分页历史':'本地列表'}的时间、项目、处理状态无匹配均可一键恢复最近 7 天全部运行，打开原任务返回和主导航重进恢复同一筛选，页签偏好保留。`);
  }
  async function checkSavedFilters() {
    await wait('恢复筛选后的任务',async()=>
      (await read('automation-entry-recent-140')) && !(await read('automation-entry-older-attention')));
    assert.equal(await read('automation-overview-range','value'),'day');
    assert.equal(await read('automation-overview-project','value'),first);
    assert.equal(await dom(()=>document.querySelector('[data-testid="automation-overview-attention"]').getAttribute('aria-pressed')),'true');
    assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),1);
    assert.ok(requests.some(query=>query.range==='day' && query.project===first && query.category==='attention' && query.offset===0));
  }
  const moveEvidence=path.join(root,'project-move.json');
  const projectFilter='automation-overview-project';
  const moveTitle='归属变更回归规则',failureReason='归属变更回归派发前失败';
  const linkedRun='project-move-linked';
  const sourceProject=fs.realpathSync(moveFrom),targetProject=fs.realpathSync(moveTo);
  async function selectOverviewProject(folder) {
    await wait('总览出现项目选项 '+folder,()=>dom((id,folder)=>{
      const field=document.querySelector('[data-testid="'+id+'"]');
      return Array.from(field?.options || []).some(option=>option.value===folder);
    },projectFilter,folder));
    await select(projectFilter,folder);
    assert.equal(await read(projectFilter,'value'),folder);
  }
  async function runQuotaSkip(id,remaining) {
    const readQuota=liveAutomations.readCodexQuota;
    liveAutomations.readCodexQuota=async()=>({status:'ready',aboveReserve:false,
      windows:[{remainingPercent:remaining}],minimumRemainingPercentText:String(remaining)});
    try {assert.equal(await liveAutomations.run(id),null);}
    finally {liveAutomations.readCodexQuota=readQuota;}
  }
  async function readMoveRow(ruleId,entry,category) {
    const id='automation-entry-'+ruleId+'/'+entry.occurrence;
    await click('automation-overview-'+category);
    await wait('原项目筛选显示历史 '+category,()=>read(id));
    return dom(id=>{
      const rows=document.querySelectorAll('.overview-list > li');
      const row=Array.from(rows).find(item=>item.dataset.testid===id);
      return {count:rows.length,time:row.querySelector('time').title,reason:row.querySelector('.overview-error').textContent};
    },id);
  }
  async function prepareProjectMove() {
    const previous=await savedPreferences();
    const rule=await liveAutomations.save({name:moveTitle,project:sourceProject,roleId:'reviewer',text:'核对运行归属。',
      schedule:{type:'manual'},codexReservePercent:60});
    await runQuotaSkip(rule.id,15);
    const resolve=liveAutomations.resolve;
    liveAutomations.resolve=async()=>{throw new Error(failureReason);};
    try {await assert.rejects(liveAutomations.run(rule.id),new RegExp(failureReason));}
    finally {liveAutomations.resolve=resolve;}

    const saved=liveAutomations.get(rule.id),[failed,skipped]=saved.history;
    const {project:legacyProject,...legacyFailed}=failed;
    assert.equal(legacyProject,sourceProject);
    const linked=run(linkedRun,Date.now()-2*86400000,'completed');
    Object.assign(linked.source,{id:rule.id,name:rule.name});
    liveStore.save({id:'project-move-thread',project:sourceProject,title:'原项目任务',createdAt:linked.createdAt,updatedAt:linked.updatedAt,runs:[linked]});
    liveAutomations.put({...saved,history:[legacyFailed,skipped,{occurrence:linked.source.occurrence,at:linked.createdAt,
      state:'completed',trigger:'manual',threadId:'project-move-thread',runId:linkedRun}]});
    await selectOverviewProject(sourceProject);
    const originalSkip=await readMoveRow(rule.id,skipped,'skipped');
    const originalFailure=await readMoveRow(rule.id,failed,'attention');
    assert.deepEqual([originalSkip.count,originalFailure.count],[1,1]);
    assert.deepEqual([originalSkip.reason,originalFailure.reason],[skipped.error,failed.error]);

    await click('automation-rules-tab');
    await click('automation-rule-'+rule.id);
    await wait('可以编辑原项目规则',()=>read('automation-edit-'+rule.id));
    await click('automation-edit-'+rule.id);
    await dom(folder=>{
      const input=document.querySelector('[data-testid="automation-project"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,folder);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },targetProject);
    await click('automation-save');
    await wait('界面保存的新项目已写入',async()=>liveAutomations.get(rule.id).project===targetProject && await read('automation-editor')===undefined);
    fs.writeFileSync(moveEvidence,JSON.stringify({ruleId:rule.id,skipped,failed,originalSkip,originalFailure}));
    await click('nav-chat');
    await dom(value=>localStorage.setItem('agentdeck:automation-overview-filters',value),previous);
  }
  async function verifyProjectMoveAfterRestart() {
    const {ruleId,skipped,failed,originalSkip,originalFailure}=JSON.parse(fs.readFileSync(moveEvidence,'utf8'));
    assert.equal(liveAutomations.get(ruleId).project,targetProject);
    await selectOverviewProject(sourceProject);
    assert.deepEqual(await readMoveRow(ruleId,skipped,'skipped'),originalSkip);
    assert.deepEqual(await readMoveRow(ruleId,failed,'attention'),originalFailure);
    await selectOverviewProject(targetProject);
    for (const [category,label] of [['skipped','已跳过'],['attention','需要处理']]) {
      await click('automation-overview-'+category);
      await wait('项目乙首次运行前的空列表 '+label,()=>dom(label=>
        document.querySelector('.overview-empty [role=status]')?.textContent===`当前范围内没有「${label}」的运行。`,label));
      assert.equal(await read('automation-overview-skipped'),'已跳过0');
      assert.equal(await read('automation-overview-attention'),'需要处理0');
      assert.equal(await read(projectFilter,'value'),targetProject);
    }
    await runQuotaSkip(ruleId,25);
    const [newSkip]=liveAutomations.get(ruleId).history;
    assert.equal(newSkip.project,targetProject);
    const displayed=await readMoveRow(ruleId,newSkip,'skipped');
    assert.equal(displayed.count,1);
    assert.match(displayed.reason,/最低剩余额度 25%/);

    await click('automation-overview-all');
    for (const [folder,filename,count,included,excluded] of [
      [targetProject,'项目乙摘要.md',1,['剩余额度 25%'],['剩余额度 15%',failureReason]],
      [sourceProject,'项目甲摘要.md',2,['剩余额度 15%',failureReason],['剩余额度 25%']],
    ]) {
      await selectOverviewProject(folder);
      const filePath=path.join(root,filename);
      saveChoice={canceled:false,filePath};
      await click('automation-overview-save-summary');
      await wait('保存项目筛选摘要',()=>fs.existsSync(filePath) && read('automation-overview-summary-status'));
      assert.deepEqual(summaryRequests.at(-1),{range:'day',project:folder,category:'all'});
      const markdown=fs.readFileSync(filePath,'utf8').replaceAll('\\%','%');
      assert.ok(markdown.includes(`匹配记录 · ${count} 条`));
      for (const reason of included) assert.ok(markdown.includes(reason),reason);
      for (const reason of excluded) assert.ok(!markdown.includes(reason),reason);
    }
    await selectOverviewProject(sourceProject);
    await select('automation-overview-range','week');
    await click('automation-overview-delivered');
    await wait('原项目仍可打开任务',()=>read('automation-entry-task-'+linkedRun));
    await click('automation-entry-task-'+linkedRun);
    await wait('打开更换项目前的原对话',()=>read('run-'+linkedRun));
    await click('return-automation-overview');
    await wait('回到原项目总览',()=>read('automation-entry-task-'+linkedRun));
    await select('automation-overview-range','day');
    await selectOverviewProject(first);
    await click('automation-overview-attention');
    await checkSavedFilters();
    console.log('PASS · 规则改项目并重开后，原项目各保留一条跳过和失败，时间及原因一致。新项目在首次运行前可选，两项均为零，触发后只显示新增跳过。两份摘要各自匹配项目，原对话仍可打开。');
  }
  if(rulesReopened) {
    await enterAutomations('rules');
    assert.equal(await remember(),'rules');
    await click('automation-overview-tab');
    await checkSavedFilters();
    console.log('PASS · 第二次重开同一档案，主导航直接恢复规则，切回总览仍保留三个筛选。');
    return;
  }
  if(reopened) {
    await enterAutomations('overview');
    await checkSavedFilters();
    win.showInactive();
    await wait('重开的工作台窗口可见',()=>win.isVisible());
    await verifyProjectMoveAfterRestart();
    await dom(()=>{
      const tab=document.querySelector('#automation-overview-tab');
      tab.focus();
      tab.dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
    });
    await wait('键盘切换到规则',async()=>(await read('automation-rules-tab','ariaSelected'))==='true' && (await focused())==='automation-rules-tab');
    assert.equal(await remember(),'rules');
    console.log('PASS · 首次重开同一档案，主导航直接恢复运行总览及三个筛选，键盘切换规则保存成功。');
    return;
  }
  const summary=await wait('已截断的快照',()=>dom(async()=>{const snapshot=await window.agentDeck.snapshot();return snapshot.automations?.overview?.truncated?snapshot.automations.overview:false;}));
  assert.equal(summary.entries.length,120);assert.equal(summary.total,149);
  await enterAutomations('rules');
  assert.equal(await savedPreferences(),null);
  await click('nav-chat');
  await dom(()=>localStorage.setItem('agentdeck:automation-overview-filters','{'));
  await enterAutomations('rules');
  assert.equal(await savedPreferences(),'{');
  await click('nav-chat');
  await dom(()=>localStorage.setItem('agentdeck:automation-overview-filters',JSON.stringify({range:'day',project:'',category:'all'})));
  await enterAutomations('rules');
  await wait('待处理快捷入口',()=>read('automation-attention-shortcut'));
  await click('automation-overview-tab');
  assert.equal(await read('automation-overview-range','value'),'day');
  await checkAllRecent(true);
  await select('automation-overview-range','today');
  console.log('PASS · 新档案、损坏数据和仅含旧筛选的档案默认进入规则，旧筛选仍可恢复。');
  await wait('第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-more');
  await wait('第二页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  const originalThread=structuredClone(liveStore.threads.get('recent'));
  const row='overview-state-recent-70',page='automation-overview-page';
  const updateProgress=(state,steps,details)=>liveEngine.save(Object.assign(liveStore.threads.get('recent'),{
    runs:originalThread.runs.map(item=>item.id==='recent-70'?
    {...item,...details,state,steps:[...steps,{id:'next-summary',kind:'summary',roleName:'项目经理',state:'queued'}]}:item)}));
  const writerStep={id:'active-write',kind:'work',access:'write',state:'running'};
  const reviewStep={id:'active-review',kind:'review',access:'read',state:'running'};
  updateProgress('queued',[{...writerStep,state:'queued'}]);
  await wait('第二页等待执行状态推送',async()=>(await read(row))==='等待执行');
  updateProgress('running',[writerStep,reviewStep]);
  await wait('第二页并行进度状态推送',async()=>(await read(row))==='正在开发 · 正在审查');
  const startedAt=Date.now()-20,finishedWrite={...writerStep,state:'completed',startedAt:startedAt-10,finishedAt:startedAt-1};
  const testSteps=[finishedWrite,{...reviewStep,state:'queued'}];
  const progressTest={id:'live-page-test',scriptId:'node:test',kind:'test',state:'running',startedAt,
    preReview:{lastWriteAt:finishedWrite.finishedAt,writeVersion:reviewWriteVersion({steps:testSteps})}};
  const showTest=verification=>updateProgress('running',testSteps,{autoReviewTiming:'before-review',autoReviewTest:'node:test',verifications:[verification]});
  const testStatus='overview-pre-review-test-recent-70';
  showTest(progressTest);
  await wait('第二页标题显示审查前正在测试',async()=>(await read(row))==='审查前正在测试');
  assert.equal(await read(testStatus),undefined);
  showTest({...progressTest,log:'可查看的测试日志'});
  await wait('第二页测试详情只显示日志入口',async()=>(await read(testStatus))==='查看测试日志');
  showTest({...progressTest,state:'failed',finishedAt:Date.now(),exitCode:1,log:'测试退出'});
  await wait('第二页保留已结束的测试结果',async()=>/^审查前测试失败/.test(await read(testStatus)));
  assert.equal(await read(page),'61–120 / 145');
  const activeReview={...reviewStep,attempt:2,attemptHistory:[{attempt:1,state:'failed',output:''}]};
  const continuation={state:'running',attempt:2,originalAttempt:1,dispatchAt:Date.now(),verificationId:progressTest.id};
  const showOriginalReview=record=>updateProgress('running',[finishedWrite,{...activeReview,originalReviewContinuation:record}]);
  showOriginalReview(continuation);
  await wait('尚未确认发送时显示连接状态',async()=>(await read(row))==='正在连接原审查会话');
  showOriginalReview({...continuation,submittedAt:Date.now()});
  await wait('确认发送后显示原审查续审入口',async()=>(await read(row))==='正在继续原审查（已发送）' &&
    (await read('overview-original-review-recent-70-open'))==='查看原审查记录');
  await click('overview-original-review-recent-70-open');
  await wait('运行中打开仍在执行的原审查步骤',async()=>/已发送/.test(await read('detail-original-review-continuation-active-review')));
  await click('return-automation-overview');
  await wait('运行中返回第二页并恢复入口焦点',async()=>(await read(page))==='61–120 / 145' &&
    (await focused())==='overview-original-review-recent-70-open');
  updateProgress('failed',[finishedWrite,{...activeReview,state:'failed',
    originalReviewContinuation:{...continuation,state:'failed',submittedAt:Date.now()}}]);
  await wait('失败后保留已发送的原审查记录入口',async()=>/^原审查续审失败/.test(await read('overview-original-review-recent-70')));
  await click('overview-original-review-recent-70-open');
  await wait('失败时仍打开产生续审记录的步骤',async()=>/继续后未完成审查/.test(await read('detail-original-review-continuation-active-review')));
  await click('return-automation-overview');
  await wait('失败时返回第二页并恢复入口焦点',async()=>(await read(page))==='61–120 / 145' &&
    (await focused())==='overview-original-review-recent-70-open');
  liveEngine.save(Object.assign(liveStore.threads.get('recent'),originalThread));
  assert.deepEqual(liveStore.readArchivedThread('recent').runs,originalThread.runs);
  await wait('第二页恢复真实档案的原记录',async()=>(await read(row))==='已交付');
  console.log('PASS · 分页总览在第二页收到等待、并行和完成状态推送，页码保持不变。');
  await click('automation-overview-more');
  await wait('第三页',async()=>(await read('automation-overview-page'))==='121–145 / 145');
  assert.ok(await read('automation-entry-recent-140'));
  await click('automation-overview-prev');
  await wait('返回上页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  await select('automation-overview-range','week');
  await wait('近七日的全部项目',()=>dom(path=>Array.from(document.querySelector('[data-testid="automation-overview-project"]').options).some(opt=>opt.value===path),older));
  await select('automation-overview-project',older);
  await wait('前 120 条外的旧项目',()=>read('automation-entry-older-attention'));
  assert.equal(await read('overview-delivery-preview-older-delivered'),foreignPreview);
  await click('automation-overview-skipped');
  await wait('已停止归类为跳过',()=>read('automation-entry-older-skipped'));
  assert.equal(await read('automation-entry-older-attention'),undefined);
  assert.equal(await read('automation-entry-rule-older-skipped','disabled'),true);
  assert.match(await read('automation-entry-'+scheduledSkipKey),/定时[\s\S]*上一轮仍在执行，本次已跳过。/);
  assert.equal(await read('automation-entry-task-'+scheduledSkipKey),undefined);
  saveChoice={canceled:false,filePath:skippedSummaryFile};
  await click('automation-overview-save-summary');
  await wait('定时跳过摘要写入成功',async()=>fs.existsSync(skippedSummaryFile) &&
    (await read('automation-overview-summary-status'))==='运行摘要已保存。');
  const skippedMarkdown=fs.readFileSync(skippedSummaryFile,'utf8');
  assert.match(skippedMarkdown,/匹配记录 · 2 条/);
  assert.match(skippedMarkdown,/^## 已移除的定时规则\n\n- 项目 · .+\n- 结果 · 已跳过\n- 时间 · .+ UTC[+-]\d{2}:\d{2}\n- 触发方式 · 定时\n- 原因 · 上一轮仍在执行，本次已跳过。$/m);
  assert.deepEqual(summaryRequests.shift(),{range:'week',project:older,category:'skipped'});
  await select('automation-overview-project',first);
  holdNextDelivered=true;
  await click('automation-overview-delivered');
  await wait('正在途中的旧查询',()=>releaseOlderRequest);
  await click('automation-overview-attention');
  await wait('新查询先返回',()=>read('automation-entry-recent-140'));
  releaseOlderRequest();await delay(130);
  assert.ok(await read('automation-entry-recent-140'));
  assert.match(await read('automation-entry-recent-140'),/需要处理[\s\S]*项目测试（npm:test）失败/);
  assert.equal(await read('overview-delivery-preview-recent-140'),undefined);
  assert.equal(await read('automation-entry-recent-1'),undefined);
  assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),1);
  win.setContentSize(790,570);
  await wait('窄窗的筛选控件无横向溢出',()=>dom(()=>{const pane=document.querySelector('.automation-page');return pane.scrollWidth<=pane.clientWidth+1;}));
  await click('automation-overview-all');
  await wait('切回全部状态后的第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-more');
  await wait('修改时间范围前的第二页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  await select('automation-overview-range','day');
  await wait('最近 24 小时回到第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-delivered');
  await wait('已交付第一页',async()=>(await read('automation-overview-page'))==='1–60 / 144');
  await click('automation-overview-more');
  await wait('已交付第二页',async()=>(await read('automation-overview-page'))==='61–120 / 144');
  assert.equal(await read('automation-entry-recent-143'),undefined);
  assert.equal(await read('overview-delivery-preview-recent-64'),preview+'…');
  assert.equal(await read('overview-delivery-preview-recent-63'),undefined);
  assert.equal(await read('overview-delivery-preview-older-delivered'),undefined);
  const filtersBefore=await dom(()=>localStorage.getItem('agentdeck:automation-overview-filters'));
  saveChoice={canceled:true,filePath:cancelledFile};
  await click('automation-overview-save-summary');
  await wait('取消摘要保存',async()=>(await read('automation-overview-summary-status'))==='已取消保存运行摘要。');
  assert.equal(fs.existsSync(cancelledFile),false);
  saveChoice={canceled:false,filePath:summaryFile};
  await click('automation-overview-save-summary');
  await wait('摘要写入成功',async()=>(await read('automation-overview-summary-status'))==='运行摘要已保存。');
  const body=new TextDecoder('utf-8',{fatal:true}).decode(fs.readFileSync(summaryFile));
  assert.match(body,/时间范围 · 最近 24 小时/);
  assert.match(body,/匹配记录 · 144 条/);
  const deliveredFilters={range:'day',project:first,category:'delivered'};
  const pages=[0,60,120].map(offset=>liveAutomations.readOverview({...deliveredFilters,offset}));
  assert.deepEqual(pages.map(page=>page.entries.length),[60,60,24]);
  const entries=pages.flatMap(page=>page.entries);
  const exported=[...body.matchAll(/^## (.+)\n\n- 项目 · .+\n- 结果 · .+\n- 时间 · (\d{4}-\d{2}-\d{2}) ([\d:.]+) UTC([+-]\d{2}:\d{2})\n- 触发方式 · (手动|定时)$/gm)]
    .map(([,name,date,clock,zone,trigger])=>({name,at:Date.parse(date+'T'+clock+zone),trigger}));
  assert.deepEqual(exported,entries.map(entry=>({name:entry.ruleName,at:entry.at,trigger:entry.trigger==='schedule'?'定时':'手动'})));
  const manualIndex=entries.findIndex(entry=>entry.runId==='recent-63');
  const scheduledIndex=entries.findIndex(entry=>entry.runId==='recent-64');
  assert.ok(manualIndex>=60 && manualIndex<120 && scheduledIndex>=60 && scheduledIndex<120);
  assert.deepEqual([exported[manualIndex].name,exported[manualIndex].trigger,exported[scheduledIndex].name,exported[scheduledIndex].trigger],
    ['审查测试历史','手动','审查测试历史','定时']);
  assert.ok(body.includes('## 分页后的归档规则'));
  assert.ok(body.includes('` '+path.basename(deliveryFile)+' `'));
  assert.ok(body.includes('` '+deliveryFile+' `'));
  assert.equal(body.split(preview).length-1,1);
  assert.deepEqual(body.split('\n').filter(line=>line.startsWith('- 审查前测试')),['- 审查前测试通过']);
  const rows=body.split(/(?=^## )/m).slice(1);
  const autoReviewIndex=entries.findIndex(entry=>entry.runId==='recent-65');
  const preReviewIndex=entries.findIndex(entry=>entry.runId==='recent-66');
  assert.ok(autoReviewIndex>=60 && autoReviewIndex<120 && preReviewIndex>=60 && preReviewIndex<120);
  assert.match(await read('overview-auto-review-recent-65'),/^自动补测后已接回原审查/);
  assert.match(rows[autoReviewIndex],/^- 自动补测后已接回原审查$/m);
  assert.match(rows[preReviewIndex],/^- 审查前测试通过$/m);
  assert.doesNotMatch(rows[preReviewIndex],/自动补测/);
  assert.ok(!body.includes(preLogText));
  assert.doesNotMatch(body,/较早项目|其他项目最终回复|此前交付需要重新验证|完整原回复中保留|交付全文只在原文件中/);
  assert.deepEqual(summaryRequests,[deliveredFilters,deliveredFilters]);
  assert.equal(await read('automation-overview-page'),'61–120 / 144');
  assert.equal(await dom(()=>localStorage.getItem('agentdeck:automation-overview-filters')),filtersBefore);

  win.showInactive();
  assert.equal(win.isVisible(),true);
  const back='return-automation-overview',task='automation-entry-task-recent-64',log='overview-auto-review-recent-65-log';
  const preTest='overview-pre-review-test-recent-66',preLog=preTest+'-log';
  const ruleLink='automation-entry-rule-recent-64',removableLink='automation-entry-rule-recent-67';
  async function checkDeliveredFilters() {
    assert.equal(await read('automation-overview-range','value'),'day');
    assert.equal(await read('automation-overview-project','value'),first);
    assert.equal(await dom(()=>document.querySelector('[data-testid="automation-overview-delivered"]').getAttribute('aria-pressed')),'true');
    assert.equal(await dom(()=>localStorage.getItem('agentdeck:automation-overview-filters')),filtersBefore);
  }
  async function checkSecondPageReturn(launchButton) {
    await click(back);
    await wait('直接回到已交付第二页',async()=>(await read('automation-overview-page'))==='61–120 / 144');
    await wait('焦点回到原操作 '+launchButton,async()=>(await focused())===launchButton);
    assert.equal(await read('automation-overview-tab','ariaSelected'),'true');
    assert.equal(await read(back),undefined);
    await checkDeliveredFilters();
  }
  async function checkOriginalReview(entry) {
    await click(entry);
    await wait('展开并定位到同轮的原审查步骤',async()=>(await read('step-s-recent-66','ariaExpanded'))==='true' &&
      (await read('panel-tab-run','ariaSelected'))==='true' && (await focused())===originalReviewDetail);
    assert.equal(await read('step-s-recent-144'),undefined);
    assert.equal(await read('detail-attempt-history-s-recent-66','open'),true);
    assert.match(await read('detail-attempt-history-s-recent-66'),/观察到权限拒绝，未返回最终答复/);
    const detail=await read(originalReviewDetail);
    assert.match(detail,/第 2 次观察到权限拒绝并以空正文结束/);
    assert.match(detail,/第 3 次.*已发送/);
    assert.ok(await dom(id=>{
      const button=document.querySelector('.project-panel [data-testid="'+id+'"]');
      if(!button) return false;
      const box=button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
    },entry===originalReviewLink?back:'panel-close'));
    await dom(id=>document.querySelector('[data-testid="'+id+'"] button').click(),originalReviewDetail);
    await wait('原步骤打开直接绑定的回执日志',async()=>(await read('verification-log-'+preLogId))===preLogText);
    assert.equal(await read('verification-log-unbound-test'),undefined);
  }
  await click(task);
  await wait('窄窗打开第二页任务并保留完整原文',async()=>String(await read('run-recent-64')).includes(replyTail));
  await wait('任务返回入口获得焦点',async()=>(await focused())===back);
  await checkSecondPageReturn(task);

  await click(log);
  await wait('打开第二页测试日志',async()=>(await read('verification-log-'+logId))===logText);
  await wait('窄窗日志面板内可直接点击返回',()=>dom(id=>{
    const button=document.querySelector('.project-panel [data-testid="'+id+'"]');
    if(!button) return false;
    const box=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  },back));
  await checkSecondPageReturn(log);

  assert.match(await read(preTest),/^审查前测试通过/);
  assert.equal(await read('overview-auto-review-recent-66'),undefined);
  await click(preLog);
  await wait('打开返工后绑定的审查前日志',async()=>(await read('verification-log-'+preLogId))===preLogText);
  assert.equal(await read('verification-log-before-rework'),undefined);
  assert.equal(await read('verification-log-unbound-test'),undefined);
  await checkSecondPageReturn(preLog);

  assert.equal(await read('overview-original-review-recent-63-open'),undefined);
  await checkOriginalReview(originalReviewLink);
  await checkSecondPageReturn(originalReviewLink);
  const intactThread=structuredClone(liveStore.threads.get('recent'));
  liveStore.save(Object.assign(liveStore.threads.get('recent'),{runs:intactThread.runs.map(item=>item.id!=='recent-66'?item:{
    ...item,steps:item.steps.map(step=>({...step,originalReviewContinuation:undefined})),
  })}));
  await click(originalReviewLink);
  await wait('失效的步骤定位只显示已不可用提示',()=>read('original-review-unavailable'));
  assert.equal(await read('step-s-recent-66','ariaExpanded'),'false');
  assert.equal(await read(originalReviewDetail),undefined);
  liveEngine.save(liveStore.threads.get('recent'));
  await checkSecondPageReturn('automation-entry-task-recent-66');
  liveEngine.save(Object.assign(liveStore.threads.get('recent'),intactThread));
  assert.deepEqual(liveStore.readArchivedThread('recent').runs,intactThread.runs);
  await wait('恢复原审查记录后入口重新可用',()=>read(originalReviewLink));

  await click(log);
  await wait('再打开第二页测试日志',async()=>(await read('verification-log-'+logId))===logText);
  await click('panel-close');
  await wait('关闭日志面板后仍可从任务返回',()=>dom(id=>document.querySelector('.topbar [data-testid="'+id+'"]')?.checkVisibility(),back));
  await checkSecondPageReturn(log);

  await dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    button.scrollIntoView({block:'center'});
    button.focus();
    button.click();
  },ruleLink);
  await wait('第二页打开原规则',async()=>(await read('automation-rule-review-rule','ariaCurrent'))==='true');
  await wait('窄窗规则返回按钮可见并获得焦点',()=>dom(id=>{
    const button=document.activeElement;
    if(button.dataset.testid!==id) return false;
    const box=button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(box.x+box.width/2,box.y+box.height/2));
  },back));
  await checkSecondPageReturn(ruleLink);

  await click('automation-entry-task-recent-67');
  await wait('任务提供指定规则入口',()=>dom(()=>Boolean(document.querySelector('[data-testid="run-recent-67"] [data-testid="source-automation"]'))));
  await dom(()=>document.querySelector('[data-testid="run-recent-67"] [data-testid="source-automation"]').click());
  await wait('任务直接打开指定规则',async()=>(await read('automation-rule-removable-rule','ariaCurrent'))==='true');
  assert.equal(await read('automation-rules-tab','ariaSelected'),'true');
  assert.equal(await read(back),undefined);
  assert.equal(await remember(),'overview');
  await enterAutomations('overview');
  await wait('主导航重新进入总览第一页',async()=>(await read('automation-overview-page'))==='1–60 / 144');
  await click('automation-overview-more');
  await wait('回到总览第二页',()=>read(removableLink));
  await checkDeliveredFilters();
  console.log('PASS · 从任务直达指定规则，重新点主导航仍打开记忆中的运行总览。');

  await click(removableLink);
  await wait('打开可删除规则',async()=>(await read('automation-rule-removable-rule','ariaCurrent'))==='true');
  await click('automation-remove-removable-rule');
  await click('automation-confirm-remove');
  await wait('删除规则成功',async()=>(await read('automation-rule-removable-rule'))===undefined);
  await checkSecondPageReturn('automation-entry-task-recent-67');
  assert.equal(await read(removableLink,'disabled'),true);
  console.log('PASS · 窄窗第二页查看规则后恢复三个筛选、页码和原按钮焦点。删除规则后焦点回到同记录的打开任务。');

  await click(ruleLink);
  await wait('打开即将失去原记录的规则',()=>read(back));
  const recentThread=liveStore.threads.get('recent');
  const recentRuns=structuredClone(recentThread.runs);
  recentThread.runs=recentRuns.filter(item=>item.id!=='recent-64').map((item,index)=>
    index<59 || item.id==='recent-140' || item.state!=='completed'?item:{...item,state:'cancelled'});
  liveStore.save(recentThread);
  const afterChange=requests.length;
  await click(back);
  await wait('原页越界时查询第一页',()=>read('automation-entry-recent-0'));
  assert.deepEqual(requests.slice(afterChange).map(query=>query.offset),[60,0]);
  assert.equal(await read('automation-overview-page'),undefined);
  assert.equal(await read('automation-entry-recent-64'),undefined);
  assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),59);
  await wait('已删除记录的焦点落在总览标签',async()=>(await focused())==='automation-overview-tab');
  await checkDeliveredFilters();
  console.log('PASS · 第二页任务和测试日志返回保留三个筛选、页码以及焦点。规则的原记录删除且原页越界后，返回有效第一页并聚焦总览标签。');

  await click('automation-overview-attention');
  await wait('组合筛选的待处理任务',()=>read('automation-entry-recent-140'));
  await click('automation-entry-task-recent-140');
  await wait('待处理总览打开原任务并显示相同验证原因',async()=>/项目测试（npm:test）失败/.test(await read('run-attention-recent-140')));
  await click('thread-recent');
  assert.equal(await read(back),undefined);
  await enterAutomations('overview');
  await checkSavedFilters();
  await click('automation-rules-tab');
  const savedRules=await savedPreferences();
  assert.equal(await remember(),'rules');
  await click('automation-attention-shortcut');
  await wait('需要处理快捷入口包含另一项目',()=>read('automation-entry-older-attention'));
  assert.equal(await read('automation-overview-range','value'),'week');
  assert.equal(await read('automation-overview-project','value'),'');
  assert.ok((await read('automation-entry-older-attention')).includes(singleFailure));
  assert.equal(await read('overview-delivery-preview-older-attention'),undefined);
  await click('automation-entry-task-older-attention');
  const singleTop='run-attention-older-attention',singleCheck='open-verification-older-attention-single-failed-check';
  await wait('单职位原任务顶部显示同一待处理原因',async()=>(await read(singleTop))==='需要处理'+singleFailure);
  assert.ok(await dom((id,reply)=>{
    const top=document.querySelector('[data-testid="'+id+'"]');
    const original=document.querySelector('[data-testid="reply-s-older-attention"]');
    return top?.querySelector('h3')?.textContent==='需要处理' &&
      original?.textContent.includes(reply) && Boolean(top.compareDocumentPosition(original)&Node.DOCUMENT_POSITION_FOLLOWING);
  },singleTop,singleReply));
  await click(singleCheck);
  await wait('从单职位任务顶部打开原失败日志',async()=>(await read('verification-log-single-failed-check'))===singleLog);
  await click(back);
  await wait('返回单职位待处理记录',()=>read('automation-entry-older-attention'));
  assert.equal(await savedPreferences(),savedRules);
  await enterAutomations('rules');
  await click('automation-overview-tab');
  await checkSavedFilters();
  assert.ok(requests.some(query=>query.offset===120) && requests.some(query=>query.project===older && query.category==='skipped'));
  await click('automation-rules-tab');
  await wait('规则历史显示本轮审查前测试通过',async()=>/^审查前测试通过/.test(await read('automation-history-pre-review-test-recent-66')));
  assert.equal(await read('automation-history-pre-review-test-recent-63'),undefined);
  assert.equal(await read('automation-history-pre-review-test-recent-65'),undefined);
  assert.match(await read('automation-history-auto-review-recent-65'),/^自动补测后已接回原审查/);
  await click('automation-history-auto-review-recent-65-log');
  await wait('旧规则历史仍能打开原自动补测日志',async()=>(await read('verification-log-'+logId))===logText);
  await click('nav-automations');
  await wait('返回规则历史',()=>read('automation-history-pre-review-test-recent-66-log'));
  assert.equal(await read(back),undefined);
  await click('automation-edit-review-rule');
  await wait('普通规则入口可编辑',async()=>(await read('automation-name','value'))==='审查测试历史');
  await dom(()=>document.querySelector('[data-testid="automation-editor"] .dialog-actions button').click());
  assert.equal(await read('automation-editor'),undefined);
  assert.equal(await read(back),undefined);
  await click('automation-history-pre-review-test-recent-66-log');
  await wait('规则历史打开同一份审查前测试回执',async()=>(await read('verification-log-'+preLogId))===preLogText);
  assert.equal(await read(back),undefined);
  await enterAutomations('rules');
  await wait('规则历史提供同一个续审定位',()=>read('automation-history-original-review-recent-66-open'));
  assert.equal(await read('automation-history-original-review-recent-63-open'),undefined);
  await checkOriginalReview('automation-history-original-review-recent-66-open');
  assert.equal(await read(back),undefined);

  await click('nav-automations');
  await wait('普通主导航返回规则页',async()=>(await read('automation-rules-tab','ariaSelected'))==='true');
  assert.equal(await read(back),undefined);
  recentThread.runs=recentRuns.filter((item,index)=>index<85 || item.id==='recent-140');
  liveStore.save(recentThread);
  await click('automation-toggle-review-rule');
  await wait('普通规则可暂停',async()=>(await read('automation-toggle-review-rule'))==='启用');
  // This fixture predates physical folder grants. It must stay readable
  // and pauseable without silently authorizing the current path.
  assert.equal(await read('automation-toggle-review-rule','disabled'),true);
  assert.equal(await read('automation-run-review-rule','disabled'),true);
  const legacyHistory=structuredClone(liveAutomations.get('review-rule').history);
  await click('automation-edit-review-rule');
  await wait('旧库规则要求核对原项目',async()=>await read('automation-project-confirm','checked')===false);
  assert.equal(await read('automation-project','value'),first);
  assert.equal(await read('automation-save','disabled'),true);
  await click('automation-project-confirm');
  await wait('确认后可保存',async()=>await read('automation-save','disabled')===false);
  await click('automation-save');
  await wait('旧库目录确认完成且仍暂停',async()=>!await read('automation-editor','tagName') &&
    await read('automation-toggle-review-rule','disabled')===false && await read('automation-toggle-review-rule')==='启用');
  assert.deepEqual(liveAutomations.get('review-rule').history,legacyHistory);
  assert.equal(liveAutomations.get('review-rule').enabled,false);
  await click('automation-toggle-review-rule');
  await wait('普通规则可重新启用',async()=>(await read('automation-toggle-review-rule'))==='暂停');
  assert.deepEqual(liveAutomations.get('review-rule').history,legacyHistory);
  console.log('PASS 旧库分页规则先暂停、核对真实目录并保存，再明确启用，全程保留原历史。');
  await click('automation-overview-tab');
  await checkSavedFilters();
  await click('automation-overview-delivered');
  const visibleCount=()=>dom(()=>document.querySelectorAll('.overview-list > li').length);
  await wait('非分页总览初始显示 40 条',async()=>(await visibleCount())===40);
  await click('automation-overview-more');
  await wait('展开到 80 条',async()=>(await visibleCount())===80);
  await checkOriginalReview(originalReviewLink);
  await click(back);
  await wait('打开原审查记录后恢复展开条数与入口焦点',async()=>(await visibleCount())===80 &&
    (await focused())===originalReviewLink);
  await click(ruleLink);
  await wait('从展开列表查看规则',()=>read(back));
  await click(back);
  await wait('展开条数与焦点恢复',async()=>(await visibleCount())===80 && (await focused())===ruleLink);
  assert.equal(await read('automation-overview-page'),undefined);
  assert.equal(await read('automation-overview-range','value'),'day');
  assert.equal(await read('automation-overview-project','value'),first);
  assert.equal(await dom(()=>document.querySelector('[data-testid="automation-overview-delivered"]').getAttribute('aria-pressed')),'true');
  await click('automation-overview-attention');
  await checkSavedFilters();
  await checkAllRecent(false);
  await checkSavedFilters();
  const originalClock=liveAutomations.now;
  try {
    liveAutomations.now=()=>Date.now()+8*86400000;
    await dom(()=>window.agentDeck.toggleAutomation({id:'review-rule',enabled:false}));
    await wait('没有运行历史时保持原空态',async()=>
      (await dom(()=>document.querySelector('.overview-empty [role=status]')?.textContent))==='当前范围内没有「需要处理」的运行。' &&
      (await read('automation-entry-recent-140'))===undefined);
    assert.equal(await read('automation-overview-all-recent'),undefined);
  } finally {
    liveAutomations.now=originalClock;
    await dom(()=>window.agentDeck.toggleAutomation({id:'review-rule',enabled:true}));
  }
  await checkSavedFilters();
  await click('automation-rules-tab');
  await wait('规则页中的待处理入口',()=>read('automation-attention-shortcut'));
  await click('automation-attention-shortcut');
  await wait('快捷入口进入近七天待处理列表',()=>read('automation-entry-older-attention'));
  await select('automation-overview-project',older);
  await select('automation-overview-range','today');
  await wait('快捷入口缩窄后可以恢复',()=>read('automation-overview-all-recent'));
  await click('automation-overview-all-recent');
  const resetTask='automation-entry-task-recent-0';
  await wait('从待处理入口恢复最近七天的全部运行',()=>read(resetTask));
  const resetWithRules={range:'week',project:'',category:'all',area:'rules'};
  assert.deepEqual(JSON.parse(await savedPreferences()),resetWithRules);
  await click(resetTask);
  await wait('从恢复后的待处理入口打开原任务',()=>read('run-recent-0'));
  await click(back);
  await wait('返回刚恢复的第一页',async()=>(await read(resetTask)) && (await focused())===resetTask);
  assert.equal(await read('automation-overview-range','value'),'week');
  assert.equal(await read('automation-overview-project','value'),'');
  assert.equal(await read('automation-overview-all','ariaPressed'),'true');
  assert.deepEqual(JSON.parse(await savedPreferences()),resetWithRules);
  await enterAutomations('rules');
  await click('automation-overview-tab');
  await select('automation-overview-range','day');
  await select('automation-overview-project',first);
  await click('automation-overview-attention');
  await checkSavedFilters();
  recentThread.runs=recentRuns;
  liveStore.save(recentThread);
  assert.deepEqual(liveStore.readArchivedThread('recent').runs,recentRuns);
  await dom(()=>window.agentDeck.toggleAutomation({id:'review-rule',enabled:false}));
  await click('automation-overview-delivered');
  await wait('恢复分页后可读取第二页',async()=>(await read('automation-overview-page'))==='1–60 / 144');
  await click('automation-overview-more');
  await wait('删除任务前保留第二页入口',()=>read(originalReviewLink));
  liveStore.threads.delete('recent');
  try {
    await click(originalReviewLink);
    await wait('任务被删除时显示找不到原对话',async()=>/找不到这条对话/.test(await read('chat-history-loading')));
    assert.equal(await read(originalReviewDetail),undefined);
    await click(back);
    await wait('任务删除后可回到有效总览并聚焦总览标签',async()=>(await focused())==='automation-overview-tab' &&
      (await dom(()=>document.querySelector('.overview-empty [role=status]')?.textContent))==='当前范围内没有「已交付」的运行。');
    assert.equal(await read(originalReviewLink),undefined);
  } finally {
    liveEngine.save(recentThread);
    await dom(()=>window.agentDeck.toggleAutomation({id:'review-rule',enabled:true}));
  }
  await click('automation-overview-attention');
  await checkSavedFilters();
  console.log('PASS · 双入口定位至同一轮的实际原审查步骤与回执，窄窗可返回，分页和展开状态及入口焦点恢复，失效步骤和被删任务安全回退。');
  console.log('PASS · 加载中、读取失败和无运行历史均沿用原提示，三个状态下不显示快捷入口。');
  console.log('PASS · 从待处理入口恢复全部运行、打开原任务并返回，主导航仍恢复用户偏好的规则页签。');
  console.log('PASS · 普通规则可编辑、暂停、启用和打开历史日志，通过主导航返回规则页。非分页总览从规则返回仍显示展开的 80 条，焦点回到原按钮。');
  console.log('PASS · 总览及规则历史打开返工后绑定的审查前日志，返回总览恢复筛选、页码和焦点，旧规则历史保留原呈现。');
  console.log('PASS · 149 条历史、120 条快照、分项目预览、旧记录无正文、待处理与原任务一致、窄窗打开完整回复并返回。');
  console.log('PASS · 单职位任务顶部显示与总览一致的待处理原因，可打开原失败日志，原回复保留在提示下方。');
  console.log('PASS · 第二页保存当前筛选的全部 144 条，第二页预览只写一次，保留第三页交付路径，取消未写入，分页与筛选保持原值。');
  await prepareProjectMove();
}
verify().then(()=>app.quit(),error=>{releaseOlderRequest?.();rejectOverview?.();console.error(error);app.exit(1);});
