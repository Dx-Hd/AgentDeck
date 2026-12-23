'use strict';
const {diagnoseSession}=require('./session-diagnostic.cjs');

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

const provider='copy-delivery-test';
const requested='board-requested-only';
const confirmed='board-confirmed';
const developerLog='开发日志末尾 BOARD-DEV-ONLY';
const reviewerLog='审查日志末尾 BOARD-REVIEW-ONLY';
const blocked='缺少搜索回执，等待人工确认';
const commit='c'.repeat(40);
const repository='github.com/fixture/sample';

function seedHistory(engine,root) {
  const shop=path.join(root,'board-shop'),docs=path.join(root,'board-docs');
  fs.mkdirSync(shop);
  fs.mkdirSync(docs);
  const now=Date.now();
  function save(id,project,title,runs) {
    engine.save({id,project,title,createdAt:runs[0].createdAt,runs});
  }
  function step(id,state,properties={}) {
    return {id,roleId:'developer',roleName:'开发工程师',kind:'work',state,access:'write',attempt:1,
      provider,model:requested,dependsOn:[],detail:'',output:'',error:'',...properties};
  }
  const history=Array.from({length:50},(entry,index)=>{
    const id='board-history-'+index,startedAt=now-(60-index)*60000,finishedAt=startedAt+12000;
    const run={id,prompt:'商城历史交付 '+index,state:'completed',createdAt:startedAt,startedAt,finishedAt,
      steps:[step(id+'-work','completed',{startedAt,finishedAt,output:'完成商城核对。',
        ...(index<20?{confirmedModel:confirmed}:{})})]};
    if(index<20) {
      run.deliveryChecks=[{state:index<15?'passed':'failed',checkedAt:finishedAt-1000}];
      if(index>=15) {
        run.steps.push(step(id+'-fix','completed',{startedAt:finishedAt-900,finishedAt,confirmedModel:confirmed,
          repairOfStepId:id+'-work',output:'只修正失败项。'}));
        run.deliveryChecks.push({state:'passed',checkedAt:finishedAt});
      }
    } else {
      run.verifications=[{id:id+'-legacy',kind:'test',state:'passed',command:'node --test',exitCode:0}];
    }
    return run;
  });
  save('board-history',shop,'商城历次交付',history);
  for(let index=0;index<20;index++) {
    const id='board-queue-'+index;
    save(id,shop,'等待商城项目 '+index,[{id,prompt:'排队核对商城 '+index,createdAt:now-2000+index,
      state:'queued',waitingForProject:true,steps:[step(id+'-step','queued')]}]);
  }
  save('board-live',shop,'商城并发核对',[{id:'board-live-run',prompt:'同时核对空结果和网络错误',
    createdAt:now-60000,startedAt:now-50000,state:'running',steps:[
      step('board-dev','running',{startedAt:now-40000,confirmedModel:confirmed,detail:'整理搜索文件',
        files:['search.js','view.js'],output:'首段不应传入摘要。'+'日志'.repeat(6500)+developerLog}),
      step('board-review','running',{roleId:'reviewer',roleName:'审查员',access:'read',kind:'review',
        startedAt:now-30000,detail:'核对网络异常',output:reviewerLog}),
    ]}]);
  save('board-blocked',docs,'文档回执阻塞',[{id:'board-blocked-run',prompt:'核对文档交付回执',
    createdAt:now-100000,finishedAt:now-80000,state:'failed',error:blocked,
    steps:[step('board-blocked-step','failed',{error:blocked})]}]);
  save('board-source',docs,'文档提交检查',[{id:'board-pr',prompt:'整理搜索说明文档',createdAt:now-90000,
    finishedAt:now-70000,state:'completed',steps:[step('board-pr-step','completed',{output:'已整理文档。'})],
    gitDelivery:{branch:'agentdeck/'+commit.slice(0,24),baseBranch:'main',baseCommit:'b'.repeat(40),commit,
      remote:'origin',pushedAt:now-80000,pr:{number:7,state:'OPEN',url:'https://'+repository+'/pull/7',
        checkedAt:now-70000,checks:[{jobId:'24',runId:'12',name:'文档测试',state:'FAILURE'}]}}}]);
  const source=engine.store.threads.get('board-source');
  engine.inbox.observe(source,source.runs[0]);
  engine.inbox.observe(source,source.runs[0]);
  return {shop,docs};
}

function mockInbox(engine,docs,publicProject=docs) {
  const requests=[],dispatches=[],anonymous=[];
  const held=Promise.withResolvers(),notices=[];
  let updateCheck=false;
  const originalChange=engine.inbox.watch.onChange;
  engine.inbox.watch.onChange=(notice,version)=>{
    if(notice) notices.push({notice,version});
    originalChange(notice,version);
  };
  let limited=false;
  const publicURL='https://'+repository+'/pull/9';
  const author={user:{login:'other',type:'User'},created_at:new Date(Date.now()-1000).toISOString()};
  const comment={...author,id:1001,body:'请分析搜索说明缺少示例的问题。'};
  const issue={...author,id:1002,number:8,state:'open',title:'文档示例缺失',body:'缺少网络错误示例。'};
  const responses=new Map([
    ['user',{login:'myself'}],
    ['repos/fixture/sample/issues/7/comments?per_page=30',[comment,comment]],
    ['repos/fixture/sample/pulls/7/comments?per_page=30',[]],
    ['repos/fixture/sample/issues?state=open&per_page=30',[issue,issue]],
  ]);
  Object.assign(engine.gitDelivery,{
    async command() {assert.fail('收件箱不得执行真实 Git 命令');},
    async repo(project) {assert.equal(project,publicProject);return {root:publicProject};},
    async remotes(project) {assert.equal(project,publicProject);return [{name:'origin',github:true,single:true,repository}];},
    async text(project,args) {
      assert.equal(project,publicProject);
      if(args[0]==='remote') {
        assert.deepEqual(args,['remote','get-url','--all','origin']);
        return 'https://github.com/fixture/sample.git';
      }
      assert.deepEqual(args,['rev-parse','--verify','--quiet','refs/heads/feature/public-ui^{commit}']);
      return commit;
    },
    async ghContext({project}) {
      requests.push('context');
      assert.equal(project,docs);
      return {root:project,repository};
    },
    async findPR(context,receipt) {
      assert.equal(context.root,docs);
      assert.equal(receipt.commit,commit);
      if(updateCheck) {
        await held.promise;
        return {...receipt.pr,checks:receipt.pr.checks.map(check=>({...check,runId:'13',name:'文档新一轮复查'}))};
      }
      return receipt.pr;
    },
    async ghCommand(directory,[method,endpoint]) {
      requests.push(endpoint);
      assert.equal(directory,docs);
      assert.equal(method,'api');
      assert.ok(responses.has(endpoint),endpoint);
      return {stdout:Buffer.from(JSON.stringify(responses.get(endpoint)))};
    },
  });
  const publicRepo={id:9,full_name:'fixture/sample',private:false,visibility:'public'};
  const open={id:90,number:9,state:'open',html_url:publicURL,created_at:'2025-08-01T00:00:00Z',
    head:{ref:'feature/public-ui',repo:publicRepo,sha:commit},base:{ref:'main',repo:publicRepo}};
  const publicRows=new Map([
    ['pulls/9',open],['commits/'+commit+'/check-runs?per_page=100',{total_count:0,check_runs:[]}],
    ['commits/'+commit+'/status?per_page=100',{total_count:0,sha:commit,statuses:[]}],
    ['issues/9/comments?per_page=30',[]],['pulls/9/comments?per_page=30',[]],
    ['issues?state=open&per_page=30',[{...author,id:1199,number:19,user:{...author.user,id:777},state:'open',
      title:'公开样例回归',body:'请核对公开数据。'}]],
  ]);
  engine.inbox.public.request=async(url,options)=>{
    const prefix='https://api.github.com/repos/fixture/sample/';
    const endpoint=url.slice(prefix.length);
    assert.ok(url.startsWith(prefix) && publicRows.has(endpoint),endpoint);
    assert.deepEqual([options.method,options.credentials,options.redirect],['GET','omit','error']);
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
    anonymous.push(endpoint);
    if(limited) return new Response('',{status:429,headers:{'Retry-After':'1800'}});
    return Response.json(publicRows.get(endpoint));
  };
  engine.adapters.runStep=async input=>{
    input.beforePrompt?.(input.role);
    dispatches.push([input.project,input.role.id,input.role.access]);
    assert.deepEqual(dispatches,[[docs,'manager','read']]);
    return {text:'已只读分析搜索说明，建议补充示例。'};
  };
  return {requests,dispatches,anonymous,publicURL,notices,release:held.resolve,limitPublic(){limited=true;},addReview(){
    updateCheck=true;
    responses.set('repos/fixture/sample/pulls/7/comments?per_page=30',
      [{...author,id:1003,body:'请复核行内示例的标点。',commit_id:commit}]);
  },resolveCheck(){
    const thread=engine.store.threads.get('board-source');
    const run=thread.runs[0];
    run.gitDelivery.pr.checks=run.gitDelivery.pr.checks.map(row=>({...row,state:'SUCCESS'}));
    engine.save(thread);
    engine.inbox.observe(thread,run);
  }};
}

function installBoardInsights({bundle,ipcMain}) {
  // The delivery harness validates its unused temp profile before loading us.
  const profile=process.env.AGENTDECK_DATA_DIR;
  assert.equal(path.basename(profile),'profile');
  assert.match(path.basename(path.dirname(profile)),/^agentdeck-delivery-ui-[a-f\d]{32}$/);
  process.env.AGENTDECK_RELAY_TRIAL='1';
  const core=require(path.join(bundle,'desktop/core/engine.cjs'));
  const {GitDelivery}=require(path.join(bundle,'desktop/core/git-delivery.cjs'));
  const {projectTeamKey}=require(path.join(bundle,'desktop/core/project-team.cjs'));
  const {Engine}=core,register=ipcMain.handle,ghCommand=GitDelivery.prototype.ghCommand;
  const calls=[],policyGate={};
  let engine;
  core.Engine=class extends Engine {
    constructor(...args) {
      super(...args);
      engine=this;
    }
  };
  GitDelivery.prototype.ghCommand=async()=>assert.fail('窗口回归禁止调用真实 gh');
  ipcMain.handle=function(channel,handler) {
    if(!/^deck:(teamActivity|activityLog|efficiency|eventInbox|refreshInbox|decideInbox|eventPolicy)$/.test(channel))
      return register.call(this,channel,handler);
    return register.call(this,channel,async(event,input)=>{
      const call={method:channel.slice(5),input};
      calls.push(call);
      call.result=await handler(event,input);
      if(policyGate.release && call.method==='eventInbox' && !call.result.policy?.enabled &&
          call.result.policy?.repositories.length && call.input.project===policyGate.project) {
        policyGate.held=true;
        await policyGate.release.promise;
      }
      return call.result;
    });
  };
  return async options=>{
    core.Engine=Engine;
    ipcMain.handle=register;
    try {
      const projects=seedHistory(engine,options.root);
      const inbox=mockInbox(engine,projects.docs,projects.shop);
      await exerciseBoardInsights({...options,...projects,...inbox,projectTeamKey,calls,policyGate});
    } finally {
      GitDelivery.prototype.ghCommand=ghCommand;
    }
  };
}

async function exerciseBoardInsights({dom,wait,read,click,shop,docs,requests,dispatches,projectTeamKey,calls,addReview,anonymous,publicURL,limitPublic,release,notices,resolveCheck,policyGate}) {
  const present=control=>wait(control,()=>read(control,'tagName'));
  const count=method=>calls.filter(call=>call.method===method).length;
  const visibleText=control=>dom(id=>document.querySelector('[data-testid="'+CSS.escape(id)+'"]')?.innerText,control);
  const focused=()=>dom(()=>document.activeElement?.dataset.testid);
  const projectSelect='task-board-project';
  async function press(control) {
    await wait(control+' 可用',async()=>await read(control,'disabled')===false);
    await dom(id=>{
      const button=document.querySelector('[data-testid="'+id+'"]');
      button.scrollIntoView({block:'nearest'});
      button.click();
    },control);
  }
  async function select(control,value) {
    await wait(control+' 包含 '+value,()=>dom((id,value)=>{
      const field=document.querySelector('[data-testid="'+id+'"]');
      return field && !field.disabled && Array.from(field.options).some(option=>option.value===value);
    },control,value));
    await dom((id,value)=>{
      const field=document.querySelector('[data-testid="'+id+'"]');
      field.value=value;
      field.dispatchEvent(new Event('change',{bubbles:true}));
    },control,value);
    await wait(control+' 已切换',async()=>await read(control,'value')===value);
  }
  const choose=project=>select(projectSelect,projectTeamKey(project));
  async function response(method,input,after=0) {
    const call=await wait(method+' '+JSON.stringify(input),async()=>{
      const error=await read('board-insights-error');
      assert.ok(!error,error);
      return calls.slice(after).findLast(entry=>entry.method===method && entry.result!==undefined &&
        Object.entries(input).every(([key,value])=>entry.input[key]===value));
    });
    return call.result;
  }
  async function view(name) {
    await wait(name+' 视图选中',async()=>await read('board-view-'+name,'ariaPressed')==='true');
  }
  async function roundTrip(button,runId,project,name,stepId) {
    await press(button);
    await present('run-'+runId);
    if(stepId) await present('step-model-'+stepId);
    await click('nav-board');
    await view(name);
    await wait('返回定位 '+button,async()=>await focused()===button);
    assert.equal(await read(projectSelect,'value'),projectTeamKey(project));
  }

  await click('nav-board');
  await view('tasks');
  await present('task-board-row-board-live-run');
  assert.deepEqual(calls,[],'默认看板不请求扩展视图或外部事件');
  await choose(shop);
  await press('board-view-activity');
  await view('activity');
  const first=await response('teamActivity',{project:shop,offset:0,limit:20});
  assert.equal(first.total,22);
  assert.equal(first.rows.length,20);
  assert.ok(first.rows.every(row=>row.project===shop && row.state==='queued' && row.blocker));
  await present('board-activity-row-'+first.rows[0].runId+'-'+first.rows[0].stepId);
  await press('board-insights-next');
  const second=await response('teamActivity',{project:shop,offset:20,limit:20});
  const live='board-live-run-',developer=live+'board-dev',reviewer=live+'board-review';
  assert.ok(second.rows.every(row=>row.state==='running' && !row.blocker));
  assert.deepEqual(second.rows.map(row=>[row.stepId,row.fileCount]).sort(),[['board-dev',2],['board-review',null]]);
  assert.ok(!JSON.stringify(second).includes(developerLog) && !JSON.stringify(second).includes(reviewerLog));
  await present('board-activity-row-'+developer);
  const page=await read('board-insights-page');
  const work=await visibleText('board-activity-row-'+developer);
  for(const value of ['开发工程师','整理搜索文件',confirmed,'原项目','2 个']) assert.ok(work.includes(value),work);
  assert.ok((await visibleText('board-activity-row-'+reviewer)).includes('核对网络异常'));
  assert.equal(count('activityLog'),0);
  const detail='board-activity-detail-'+developer;
  assert.equal(await read(detail,'tagName'),undefined);
  await press('board-activity-log-'+developer);
  const log=await response('activityLog',{project:shop,threadId:'board-live',runId:'board-live-run',stepId:'board-dev'});
  assert.equal(log.truncated,true);
  await wait('只读取所选步骤日志',async()=>(await read(detail))?.includes(developerLog));
  assert.match(await read(detail),/截断/);
  assert.ok(!(await read(detail)).includes(reviewerLog));
  await press('board-activity-log-'+developer);
  await wait('收起开发日志',async()=>!await read(detail,'tagName'));
  assert.equal(count('activityLog'),1);
  await roundTrip('board-activity-open-'+reviewer,'board-live-run',shop,'activity','board-review');
  assert.equal(await read('board-insights-page'),page);
  assert.equal(await read('board-insights-next','disabled'),true);
  await choose(docs);
  const blockedPage=await response('teamActivity',{project:docs,offset:0,limit:20});
  assert.deepEqual(blockedPage.rows.map(row=>row.runId),['board-blocked-run']);
  const stopped='board-activity-row-board-blocked-run-board-blocked-step';
  await present(stopped);
  assert.ok((await visibleText(stopped)).includes(blocked));
  assert.equal(await read('board-activity-row-'+developer,'tagName'),undefined);
  assert.equal(count('activityLog'),1);
  console.log('PASS 默认看板按需切换团队现场，排队分页、并发职位、单步日志、任务定位与返回焦点、切换项目查看阻塞。');

  await press('board-view-efficiency');
  await view('efficiency');
  const legacy=await response('efficiency',{project:docs,groupBy:'project',offset:0});
  assert.equal(legacy.samples,2);
  const [unknown]=legacy.rows;
  assert.deepEqual([unknown.known,unknown.passRate,unknown.medianMs,unknown.cost],[0,null,null,null]);
  const efficiencyText=row=>wait('效能分组 '+row.label,()=>visibleText('board-efficiency-row-'+row.id));
  const oldText=await efficiencyText(unknown);
  assert.match(oldText,/未知/);
  assert.match(oldText,/无可确认金额/);
  await choose(shop);
  const metrics=await response('efficiency',{project:shop,groupBy:'project',offset:0});
  assert.equal(metrics.samples,50);
  const [summary]=metrics.rows;
  assert.deepEqual([summary.samples,summary.known,summary.passed,summary.unverified,summary.repairs,summary.medianMs],
    [50,20,15,30,5,12000]);
  assert.deepEqual([summary.passRate,summary.unverifiedRate],[0.75,0.6]);
  const values=await efficiencyText(summary);
  assert.match(await read('board-efficiency-samples'),/50/);
  assert.match(values,/75(?:\.0+)?%/);
  assert.match(values,/60(?:\.0+)?%/);
  for(const groupBy of ['type','role','model']) {
    await select('board-efficiency-group',groupBy);
    const result=await response('efficiency',{project:shop,groupBy,offset:0});
    assert.equal(result.samples,50);
    const labels=await Promise.all(result.rows.map(efficiencyText));
    if(groupBy==='model') {
      assert.deepEqual(result.rows.map(row=>row.samples).sort(),[20,30]);
      assert.ok(labels.some(label=>label.includes(confirmed)));
      assert.ok(labels.every(label=>!label.includes(requested)));
    } else {
      assert.equal(result.total,1);
      assert.ok(labels[0].includes(groupBy==='type'?'普通任务':'开发工程师'),labels[0]);
    }
  }
  console.log('PASS 效能按项目、类型、职位及实际模型统计全部 50 个已结束轮次，首验通过率 75%，未验证率 60%，旧回执不冒充已验证样本。');

  const syncButton='board-inbox-refresh';
  async function sync(added) {
    const before=calls.length;
    await press(syncButton);
    const synced=await diagnoseSession('看板手动同步，预期新增 '+added,
      ()=>response('refreshInbox',{project:docs,version:local.policy.version},before));
    assert.equal(synced.added,added);
    const inbox=await response('eventInbox',{project:docs,offset:0},before);
    assert.equal(inbox.total,3);
    assert.deepEqual(inbox.rows.map(row=>row.kind).sort(),['check','comment','issue']);
    for(const row of inbox.rows) {
      assert.deepEqual([row.project,row.repository,row.commit,row.threadId,row.runId],
        [docs,repository,commit,'board-source','board-pr']);
      const card='board-inbox-row-'+row.id;
      await present(card);
      const content=await visibleText(card);
      for(const detail of [row.title,row.excerpt,commit.slice(0,12)]) assert.ok(content.includes(detail),content);
    }
    return inbox.rows;
  }
  await press('board-view-inbox');
  await view('inbox');
  assert.equal((await response('eventInbox',{project:shop})).total,0);
  await choose('');
  await response('eventInbox',{project:''});
  assert.equal(await read(syncButton,'disabled'),true);
  await choose(docs);
  const local=await response('eventInbox',{project:docs});
  assert.deepEqual(local.rows.map(row=>row.kind),['check']);
  const beforeRefresh=calls.length;
  await press('board-insights-refresh');
  await response('eventInbox',{project:docs},beforeRefresh);
  assert.equal(count('refreshInbox'),0);
  assert.deepEqual(requests,[]);
  await wait('手动同步明确说明账号来源',async()=>await read(syncButton,'innerText')==='用本机账号同步' &&
    (await visibleText('board-sync-description'))?.includes('本机 gh 当前账号'));
  const events=await sync(2);
  assert.ok(events.every(event=>event.state==='pending' && !event.task));
  assert.deepEqual(await sync(0),events);
  assert.deepEqual(dispatches,[]);
  const comment=events.find(event=>event.kind==='comment');
  const issue=events.find(event=>event.kind==='issue');
  await roundTrip('board-inbox-open-'+comment.id,comment.runId,docs,'inbox');
  const confirm='board-inbox-confirm-'+comment.id;
  await wait('可确认评论',async()=>await read(confirm,'disabled')===false);
  assert.equal(comment.policyVersion,local.policy.version);
  assert.match(await visibleText('board-inbox-source-'+comment.id),/本机账号/);
  await dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    button.click();
    button.click();
  },confirm);
  const task=await response('decideInbox',{project:docs,id:comment.id,version:comment.version,action:'confirm',
    policyVersion:comment.policyVersion});
  assert.ok(task?.threadId && task.runId && task.threadId!==comment.threadId);
  const open='board-inbox-task-'+comment.id;
  await present(open);
  assert.equal(count('decideInbox'),1);
  assert.equal(await read(confirm,'tagName'),undefined);
  const analysis=await wait('新项目经理只读任务结束',async()=>{
    const {thread}=await dom(threadId=>window.agentDeck.threadDetail({threadId}),task.threadId);
    const run=thread?.runs.find(entry=>entry.id===task.runId);
    return run?.finishedAt && !thread.projectBusy && thread;
  });
  assert.equal(analysis.project,docs);
  assert.equal(analysis.runs.length,1);
  const [run]=analysis.runs;
  assert.equal(run.state,'completed',run.error);
  assert.deepEqual([run.source.kind,run.source.eventId,run.reviewOnly,run.noDelegation],['inbox',comment.id,true,true]);
  assert.deepEqual(run.steps.map(step=>[step.roleId,step.access]),[['manager','read']]);
  assert.ok(run.prompt.includes(comment.excerpt));
  await roundTrip(open,task.runId,docs,'inbox');
  await press('board-inbox-dismiss-'+issue.id);
  await response('decideInbox',{project:docs,id:issue.id,version:issue.version,action:'dismiss'});
  await wait('忽略事件不创建任务',async()=>(await read('board-inbox-row-'+issue.id))?.includes('已忽略'));
  const again=await sync(0);
  assert.equal(again.find(event=>event.id===issue.id).state,'dismissed');
  const processed=again.find(event=>event.id===comment.id);
  assert.equal(processed.state,'confirmed');
  assert.deepEqual(processed.task,task);
  assert.equal(count('refreshInbox'),3);
  assert.deepEqual(dispatches,[[docs,'manager','read']]);
  await press('board-view-tasks');
  await view('tasks');
  await present('task-board-row-board-blocked-run');
  assert.equal(await read(projectSelect,'value'),projectTeamKey(docs));
  console.log('PASS 收件箱只在明确项目手动同步，重复检查、评论和 Issue 去重，连点确认仅派发一次全新只读经理任务，忽略与再次同步不重派。');

  const beforeProjects=calls.length;
  await press('board-view-projects');
  await view('projects');
  await response('teamActivity',{view:'projects',project:docs},beforeProjects);
  await choose('');
  const projects=await response('teamActivity',{view:'projects',project:'',offset:0,limit:20},beforeProjects);
  const shopProject=projects.rows.find(row=>row.project===shop);
  const docsProject=projects.rows.find(row=>row.project===docs);
  assert.deepEqual([shopProject.running,shopProject.roles,shopProject.queued,shopProject.waiting],[1,2,20,20]);
  assert.deepEqual([docsProject.blocker.runId,docsProject.pending,docsProject.high],['board-blocked-run',1,1]);
  assert.equal(count('activityLog'),1);
  const shopCard='board-project-'+shopProject.id;
  await present(shopCard);
  const shopText=await visibleText(shopCard);
  for(const value of [shop,'15 通过','5 失败','30 未验证']) assert.ok(shopText.includes(value),shopText);
  await press('board-project-inbox-'+docsProject.id);
  await view('inbox');
  const pending=await response('eventInbox',{project:docs,state:'pending'},beforeProjects);
  assert.deepEqual(pending.rows.map(row=>row.kind),['check']);
  assert.equal(pending.policy.enabled,false);
  assert.equal(await read(projectSelect,'value'),projectTeamKey(docs));
  assert.equal(await read('board-inbox-filter-state','value'),'pending');
  console.log('PASS 项目总览按目录比较队列、待办、首验失败与缺证，切入原项目只看待确认事件，未预读日志。');

  const beforePreview=requests.length;
  await press('board-policy-edit');
  await select('board-policy-interval','30');
  await select('board-policy-notify','high');
  await press('board-policy-preview');
  const preview=await response('eventPolicy',{operation:'preview',project:docs});
  assert.deepEqual([preview.repositories,preview.matched,preview.high],[[repository],1,1]);
  assert.equal(requests.length,beforePreview);
  await present('board-policy-result');
  assert.ok((await visibleText('board-policy-result')).includes(repository));
  addReview();
  await press('board-policy-save');
  const saved=await response('eventPolicy',{operation:'save',project:docs,confirmed:true});
  assert.equal(saved.enabled,true);
  assert.deepEqual([saved.filters.interval,saved.filters.notify],[30,'high']);
  const painted=()=>dom(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
  const reminder='github-event-reminder';
  try {
    await press('board-view-tasks');
    await view('tasks');
    await choose(shop);
  } finally {release();}
  await wait('文档项目收到优先提醒',()=>notices.some(item=>item.notice.project===docs && item.version===saved.version));
  await painted();
  assert.equal(await read(reminder,'tagName'),undefined);
  const reads=requests.length;
  await choose(docs);
  await present(reminder);
  await painted();
  assert.equal(await visibleText(reminder),'GitHub 有 1 条新事件，优先处理 1 条。请查看任务看板的事件收件箱。');
  await choose(shop);
  await painted();
  assert.equal(await read(reminder,'tagName'),undefined);
  const consumed=count('eventInbox');
  await choose(docs);
  await painted();
  assert.equal(await read(reminder,'tagName'),undefined);
  assert.equal(count('eventInbox'),consumed,'已展示过的提醒不再次核对或弹出');
  assert.equal(requests.length,reads,'切换看板项目只在本机检查提示');
  console.log('PASS 优先提醒送达时正在看另一项目，回到对应项目的任务页仅显示一次，切出即隐藏，无额外外部读取。');
  await press('board-view-inbox');
  await view('inbox');
  await select('board-inbox-filter-state','pending');
  const readOnly=await wait('自动只读同步并刷新原项目列表',async()=>{
    const failure=await read('board-policy-error') || await read('board-insights-error');
    assert.ok(!failure,failure);
    return calls.findLast(item=>item.method==='eventInbox' && item.input.project===docs && item.input.state==='pending' && item.result?.policy?.lastAt &&
      item.result.rows.some(row=>row.rule==='review-comment'))?.result;
  });
  assert.deepEqual(readOnly.rows.map(row=>row.rule),['failed-check','review-comment']);
  assert.equal(count('refreshInbox'),3);
  await select('board-inbox-filter-rule','review-comment');
  const filtered=await response('eventInbox',{project:docs,state:'pending',rule:'review-comment'});
  assert.equal(filtered.total,1);
  await present('board-inbox-row-'+filtered.rows[0].id);
  assert.equal(await read('board-inbox-row-'+pending.rows[0].id,'tagName'),undefined);
  policyGate.project=docs;
  policyGate.release=Promise.withResolvers();
  try {
    await press('board-policy-pause');
    const paused=await response('eventPolicy',{project:docs,operation:'pause'});
    assert.equal(paused.enabled,false);
    await wait('等待暂停后的异步列表',()=>policyGate.held);
    await wait('保留设置并停用轮询',async()=>(await read('board-policy-state'))?.includes('已暂停'));
    await press('board-policy-disable');
    const reset=await response('eventPolicy',{project:docs,operation:'disable'});
    assert.deepEqual(reset.repositories,[]);
    assert.equal(reset.version,paused.version+1);
    assert.equal(calls.findLast(call=>call.method==='eventPolicy' && call.input.operation==='disable').input.version,paused.version);
    await wait('不依赖旧列表返回即可关闭授权',async()=>(await read('board-policy-state'))?.includes('未启用'));
  } finally {
    policyGate.release.resolve();
    policyGate.release=null;
  }
  await wait('收到重置后的新列表',()=>calls.some(call=>call.method==='eventInbox' && call.input.project===docs &&
    call.result?.policy?.version>=3 && !call.result.policy.repositories.length));
  await wait('关闭自动同步',async()=>(await read('board-policy-state'))?.includes('未启用'));
  assert.equal(await read('board-policy-error','tagName'),undefined);
  console.log('PASS 暂停后列表仍在读取时可立即关闭并重置，旧响应不能恢复过期版本。');
  const accountCalls=requests.length;
  // A separate local project with no workbench push record. Editing the
  // former project's filters must not follow us across the project change.
  await press('board-policy-edit');
  await select('board-policy-source','public');
  await choose(shop);
  await wait('新项目不继承来源编辑器',async()=>!await read('board-policy-source','tagName'));
  await press('board-policy-edit');
  assert.equal(await read('board-policy-source','value'),'delivery');
  await select('board-policy-interval','5');
  await select('board-policy-source','public');
  await present('board-policy-public-url');
  assert.equal(await read('board-policy-interval','value'),'15');
  const enterURL=value=>dom(value=>{
    const el=document.querySelector('[data-testid="board-policy-public-url"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);
    el.dispatchEvent(new InputEvent('input',{bubbles:true}));
  },value);
  await enterURL('https://github.com/other/other/pull/7');
  await press('board-policy-preview');
  await present('board-policy-error');
  assert.equal(await read('board-policy-save','tagName'),undefined);
  await enterURL(publicURL);
  const base=calls.length;
  await press('board-policy-preview');
  const publicPreview=await response('eventPolicy',{operation:'preview',project:shop,publicURL},base);
  assert.equal(publicPreview.publicURL,publicURL);
  await present('board-policy-save');
  await enterURL(publicURL+'0');
  await wait('改动链接后不可沿用旧授权',async()=>!(await read('board-policy-save','tagName')));
  await enterURL(publicURL);
  await press('board-policy-preview');
  await present('board-policy-save');
  assert.deepEqual(anonymous,[]);
  await press('board-policy-save');
  const active=await response('eventPolicy',{operation:'save',project:shop,confirmed:true},base);
  assert.equal(active.publicPull.url,publicURL);
  const untilAllowed=active.nextAt-Date.now();
  assert.ok(untilAllowed<=15000,'首轮公开读取只能等待前一项目结束后的工作台轮询间隔');
  if(untilAllowed>0) await require('node:timers/promises').setTimeout(untilAllowed);
  try {
    await wait('公开 PR 只读回调已完成',async()=>calls.slice(base).find(item=>item.method==='eventInbox' &&
      item.result?.policy?.publicPull?.url===publicURL && item.result.policy.lastAt));
  } catch(error) {
    console.error('公开 PR 模拟回调',anonymous,await visibleText('board-inbox-policy'));
    throw error;
  }
  assert.ok((await visibleText('board-inbox-policy')).includes('公开 PR #9'));
  assert.equal(anonymous.length,8);
  assert.equal(requests.length,accountCalls);
  await painted();
  assert.equal(await read(reminder,'tagName'),undefined);
  assert.equal(await read('board-inbox-filter-state','value'),'');
  await select('board-inbox-filter-state','pending');
  await select('board-inbox-filter-rule','issue');
  const issues=await response('eventInbox',{project:shop,state:'pending',rule:'issue'},base);
  assert.ok(issues.rows.some(item=>item.rule==='issue' && item.title.includes('公开样例回归')));
  assert.equal(await read(syncButton,'innerText'),'同步公开 PR');
  assert.match(await visibleText('board-sync-description'),/匿名读取/);
  limitPublic();
  await press(syncButton);
  await present('public-retry-at');
  assert.match(await visibleText('public-retry-at'),/公开读取额度暂不可用.*最早在.*重新读取/);
  assert.equal(anonymous.length,9);
  const beforeRetry=count('eventInbox');
  await press(syncButton);
  await wait('限流时刷新仅重读本地事件',async()=>count('eventInbox')>beforeRetry);
  assert.equal(anonymous.length,9);
  assert.equal(requests.length,accountCalls);
  assert.ok((await visibleText('board-inbox-policy')).includes('公开 PR #9'));
  console.log('PASS 实窗呈现公开读取最早重试时间，模拟 429 后再次刷新未发出请求，未切换账号。');
  assert.equal(calls.findLast(call=>call.method==='refreshInbox').input.version,active.version);
  await press('board-policy-pause');
  const pausedPublic=await response('eventPolicy',{operation:'pause',project:shop},base);
  assert.equal(pausedPublic.enabled,false);
  assert.equal(pausedPublic.publicPull.url,publicURL);
  await wait('已暂停的公开订阅不能切账号刷新',async()=>await read(syncButton,'disabled')===true &&
    /已暂停.*重新/.test(await visibleText('board-inbox-sync-scope')));
  const requestSync=async input=>dom(async input=>{
    try {await window.agentDeck.refreshInbox(input);return 'unexpected success';}
    catch(error) {return String(error.message);}
  },input);
  assert.match(await requestSync({project:shop,version:pausedPublic.version}),/已暂停.*重新/);
  assert.equal(anonymous.length,9);
  assert.equal(requests.length,accountCalls);
  await press('board-policy-disable');
  const cleared=await response('eventPolicy',{operation:'disable',project:shop},base);
  assert.ok(!cleared.enabled && !cleared.publicPull && !cleared.repositories.length);
  assert.equal(cleared.version,pausedPublic.version+1);
  await wait('重置后下一次手动同步明确说明来源变化',async()=>await read(syncButton,'disabled')===false &&
    await read(syncButton,'innerText')==='用本机账号同步' && (await visibleText('board-sync-description'))?.includes('本机 gh 当前账号'));
  for(const request of [{project:shop,version:active.version},{project:shop}])
    assert.match(await requestSync(request),/同步设置.*刷新/);
  assert.equal(anonymous.length,9);
  assert.equal(requests.length,accountCalls);
  console.log('PASS 暂停的公开订阅无同步入口，重置后旧页面和缺版本请求均拒绝，账号与匿名请求数不变。');
  const oldIssue=issues.rows.find(item=>item.rule==='issue' && item.title.includes('公开样例回归'));
  assert.equal(oldIssue.policyVersion,active.version);
  assert.match(await visibleText('board-inbox-source-'+oldIssue.id),/匿名读取/);
  await wait('停用后不能继续确认此前公开待办',async()=>
    await read('board-inbox-confirm-'+oldIssue.id,'disabled')===true &&
    await read('board-inbox-dismiss-'+oldIssue.id,'disabled')===false &&
    (await read('board-inbox-scope-'+oldIssue.id,'innerText'))?.includes('重新确认'));
  assert.equal(anonymous.length,9);
  assert.equal(requests.length,accountCalls);
  resolveCheck();
  await choose(docs);
  await select('board-inbox-filter-state','dismissed');
  await wait('区分已失效检查和主动忽略的事件',async()=>
    (await visibleText('board-inbox-row-'+pending.rows[0].id))?.includes('远端已失效') &&
    (await visibleText('board-inbox-row-'+issue.id))?.includes('已忽略'));
  assert.ok((await visibleText('board-inbox-filter-state')).includes('已忽略或失效'));
  console.log('PASS 公开 PR 同仓校验，预览未联网、改链撤销确认，模拟 8 次匿名读取，Issue 入箱，无真实账号访问。');
  assert.equal(count('decideInbox'),2);
  assert.deepEqual(dispatches,[[docs,'manager','read']]);
  await press('board-view-tasks');
  await view('tasks');
  await present('task-board-row-board-blocked-run');
  console.log('PASS 显式启用 GitHub 模拟只读同步，本地预览不联网，新增行内评论自动入箱，过滤、暂停和关闭不派发任务。');
}

module.exports={installBoardInsights,seedHistory,mockInbox};
