'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {EventInbox}=require('../core/event-inbox.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const repository='github.com/fixture/sample';
const commit='a'.repeat(40);
const comments='repos/fixture/sample/issues/7/comments?per_page=30';
const reviews='repos/fixture/sample/pulls/7/comments?per_page=30';
const issues='repos/fixture/sample/issues?state=open&per_page=30';
const decision=(row,action='confirm')=>({project:row.project,id:row.id,version:row.version,action});

function fixture(context) {
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-inbox-'));
  const project=path.join(directory,'docs'),other=path.join(directory,'shop');
  const database=path.join(directory,'isolated.sqlite');
  fs.mkdirSync(project);
  fs.mkdirSync(other);
  const store=new Store(database),requests=[],dispatches=[];
  const now=Date.now();
  const author={user:{login:'other',type:'User'},created_at:new Date(now-1000).toISOString()};
  const comment={...author,id:1001,body:'请分析搜索说明缺少示例的问题。'};
  const issue={...author,id:1002,number:8,state:'open',title:'文档示例缺失',body:'缺少网络错误示例。'};
  const responses=new Map([['user',{login:'myself'}],[comments,[comment,comment]],[reviews,[]],[issues,[issue,issue]]]);
  const pr={number:7,state:'OPEN',url:'https://'+repository+'/pull/7',checkedAt:now-70000,
    checks:[{jobId:'24',runId:'12',name:'文档测试',state:'FAILURE'}]};
  const run={id:'board-pr',state:'completed',steps:[],gitDelivery:{branch:'agentdeck/'+commit.slice(0,24),
    baseBranch:'main',baseCommit:'b'.repeat(40),commit,remote:'origin',pushedAt:now-80000,pr}};
  const thread={id:'board-source',project,title:'文档提交检查',runs:[run]};
  const remote={pr:structuredClone(pr),repository};
  store.save(thread);
  store.set('selectedProjectsV1',[project,other]);
  const engine={store,gitDelivery:{
    async ghContext(input) {
      requests.push('context');
      assert.equal(input.project,project);
      assert.equal(input.remote,'origin');
      assert.equal(input.receipt.commit,commit);
      return {root:project,repository:remote.repository};
    },
    async findPR(input,receipt) {
      requests.push('pr');
      assert.equal(input.root,project);
      assert.equal(receipt.commit,commit);
      return remote.pr;
    },
    async ghCommand(root,[method,endpoint]) {
      requests.push(endpoint);
      assert.equal(root,project);
      assert.equal(method,'api');
      assert.ok(responses.has(endpoint),endpoint);
      const data=responses.get(endpoint);
      if(data instanceof Error) throw data;
      return {stdout:Buffer.from(JSON.stringify(data))};
    },
  },async dispatchInbox(entry) {
    dispatches.push(entry);
    const task={threadId:'analysis-'+entry.id,runId:'run-'+entry.id};
    engine.store.save({id:task.threadId,project:entry.project,runs:[{id:task.runId,state:'completed',
      steps:[],source:{kind:'inbox',eventId:entry.id}}]});
    return task;
  }};
  context.after(()=>{
    engine.store.close();
    fs.rmSync(directory,{recursive:true,force:true,maxRetries:3});
  });
  const reopen=()=>{
    engine.store.close();
    engine.store=new Store(database);
    return new EventInbox(engine);
  };
  const inbox=new EventInbox(engine);
  const find=kind=>inbox.list({project}).rows.find(row=>row.kind===kind);
  return {project,other,thread,run,pr,remote,engine,store,inbox,reopen,requests,dispatches,responses,comment,issue,find};
}

test('本地检查同步入箱，主动刷新合并重复事件，确认只传已存内容，重开后不重复派发',async context=>{
  const {project,thread,run,inbox,requests,dispatches,find,reopen}=fixture(context);
  assert.equal(inbox.observe(thread,run),1);
  assert.equal(inbox.observe(thread,run),0);
  assert.equal(inbox.list({project:''}).total,1);
  await assert.rejects(inbox.refresh({project:''}),/明确/);
  assert.deepEqual(requests,[]);
  assert.deepEqual(await inbox.refresh({project}),{added:2});
  assert.deepEqual(requests,['context','pr','user',comments,reviews,issues]);
  const first=inbox.list({project});
  assert.deepEqual(first.rows.map(row=>row.kind).sort(),['check','comment','issue']);
  assert.ok(first.rows.every(row=>row.state==='pending' && row.version===1 && row.repository===repository &&
    row.project===project && row.commit===commit && row.threadId===thread.id && row.runId===run.id && !row.task));
  assert.deepEqual(await inbox.refresh({project}),{added:0});
  assert.deepEqual(inbox.list({project}),first);
  const comment=find('comment'),issue=find('issue');
  const confirm={...decision(comment),excerpt:'伪造外部输入',access:'write'};
  requests.length=0;
  const results=await Promise.allSettled([inbox.decide(confirm),inbox.decide(confirm)]);
  assert.deepEqual(results.map(result=>result.status),['fulfilled','rejected']);
  assert.deepEqual(requests,['context','pr','user',comments]);
  assert.deepEqual(dispatches,[comment]);
  assert.deepEqual(find('comment').task,results[0].value);
  assert.equal(find('comment').state,'confirmed');
  assert.equal(await inbox.decide(decision(issue,'dismiss')),null);
  assert.equal(find('issue').state,'dismissed');
  assert.deepEqual(requests,['context','pr','user',comments]);
  const before=inbox.list({project}),restored=reopen();
  assert.deepEqual(restored.list({project}),before);
  await assert.rejects(restored.decide(confirm),/版本/);
  await assert.rejects(restored.decide(decision(issue)),/版本/);
  assert.deepEqual(await restored.refresh({project}),{added:0});
  assert.deepEqual(restored.list({project}),before);
  assert.equal(dispatches.length,1);
});

test('同仓库同提交按项目隔离，分页不漏项，移除项目不再显示或派发',async context=>{
  const {project,other,thread,run,store,pr,inbox,requests}=fixture(context);
  pr.checks=Array.from({length:45},(_,index)=>({jobId:String(index+1),name:'任务'+index,state:'FAILURE'}));
  const copy={...structuredClone(thread),project:other,id:'shop-source'};
  store.save(copy);
  assert.equal(inbox.observe(thread,run),45);
  assert.equal(inbox.observe(copy,copy.runs[0]),45);
  const first=inbox.list({project,limit:40});
  const last=inbox.list({project,offset:40,limit:40});
  assert.equal(first.total,45);
  assert.equal(last.rows.length,5);
  assert.equal(new Set([...first.rows,...last.rows].map(row=>row.id)).size,45);
  assert.equal(inbox.list({project:'',limit:100}).total,90);
  const row=first.rows[0];
  await assert.rejects(inbox.decide({...decision(row),project:other}),/版本/);
  await assert.rejects(inbox.decide({...decision(row),version:'1'}),/无效/);
  await assert.rejects(inbox.decide(decision(row,'write')),/无效/);
  store.set('removedProjectsV1',[projectTeamKey(project)]);
  assert.equal(inbox.list({project}).total,0);
  assert.equal(inbox.list({project:''}).total,45);
  await assert.rejects(inbox.decide(decision(row)),/删除/);
  await assert.rejects(inbox.refresh({project}),/删除/);
  assert.deepEqual(requests,[]);
});

test('远端 PR 已关闭、已合并、已换提交或仓库漂移时确认失败，检查转绿后不再派发',async context=>{
  const {project,thread,run,inbox,remote,find,requests,dispatches}=fixture(context);
  inbox.observe(thread,run);
  const check=find('check'),original=remote.pr;
  for(const invalid of [null,{...original,state:'CLOSED'},{...original,state:'MERGED'},
    {...original,headRefOid:'c'.repeat(40)},{...original,number:8},{...original,url:'https://github.com/fixture/other/pull/7'},
    {...original,checks:[{...original.checks[0],state:'SUCCESS'}]}]) {
    remote.pr=invalid;
    await assert.rejects(inbox.decide(decision(check)),/远端事件/);
  }
  remote.repository='github.com/fixture/other';
  await assert.rejects(inbox.decide(decision(check)),/读取 GitHub/);
  assert.ok(requests.every(entry=>['context','pr'].includes(entry)));
  remote.repository=repository;
  remote.pr={...original,state:'CLOSED'};
  assert.deepEqual(await inbox.refresh({project}),{added:0});
  assert.equal(find('check').state,'dismissed');
  await assert.rejects(inbox.decide(decision(check)),/版本/);
  assert.deepEqual(dispatches,[]);
});

test('复查完整评论、更新时间和作者，旧版、删除及身份变化全部拒绝',async context=>{
  const {inbox,project,comment,find,responses,dispatches}=fixture(context);
  const body='说明'.repeat(400);
  responses.set(comments,[{...comment,body}]);
  await inbox.refresh({project});
  const original=find('comment');
  assert.equal(original.excerpt.length,600);
  for(const entries of [[],[{...comment,body:body+'末尾新增'}],[{...comment,body,updated_at:new Date().toISOString()}],
    [{...comment,body,user:{login:'myself'}}],[{...comment,body,user:{login:'someone'}}]]) {
    responses.set(comments,entries);
    await assert.rejects(inbox.decide(decision(original)),/远端事件/);
  }
  const edited={...comment,body:body+'仅在摘要外更新'};
  responses.set(comments,[edited,edited]);
  assert.deepEqual(await inbox.refresh({project}),{added:0});
  const latest=find('comment');
  assert.equal(latest.version,original.version+1);
  assert.equal(latest.excerpt,original.excerpt);
  await assert.rejects(inbox.decide(decision(original)),/版本/);
  assert.deepEqual(dispatches,[]);
  await inbox.decide(decision(latest));
  assert.deepEqual(dispatches,[latest]);
});

test('Issue 关闭、变成 PR 或内容变化不能确认，读失败不泄露原始错误',async context=>{
  const {inbox,project,issue,find,responses,requests,dispatches}=fixture(context);
  await inbox.refresh({project});
  const original=find('issue');
  requests.length=0;
  for(const changed of [{state:'closed'},{title:'已修改'},{body:'已修改'},{pull_request:{}}]) {
    responses.set(issues,[{...issue,...changed}]);
    await assert.rejects(inbox.decide(decision(original)),/远端事件/);
  }
  responses.set(issues,new Error('token=not-for-display'));
  await assert.rejects(inbox.decide(decision(original)),error=>/读取 GitHub/.test(error.message) && !error.message.includes('not-for-display'));
  assert.ok(requests.every(entry=>['context','pr','user',issues].includes(entry)));
  responses.set(issues,[]);
  await inbox.refresh({project});
  assert.equal(find('issue').state,'dismissed');
  assert.deepEqual(dispatches,[]);
});

test('过滤本人、机器人、应用回写、跨仓库和旧提交，摘要入库前脱敏，行内评论独立复查',async context=>{
  const {project,thread,run,inbox,store,find,responses,comment,issue,requests,dispatches}=fixture(context);
  const sensitive='请分析 \x1b[31m失败\x1b[0m \u202eghp_123456abcdef\npassword=hunter2\nAuthorization: Bearer secret-example';
  const rejected=[{user:{login:'MySelf'}},{user:{login:'helper[bot]'}},{user:{login:'ci',type:'Bot'}},
    {user:{login:'agentdeck'}},{performed_via_github_app:{id:4}},{body:'来自 AgentDeck 的任务交付。'},
    {body:'<!-- AgentDeck: auto --> 本机工作台'},{created_at:new Date(1000).toISOString()},
    {issue_url:'https://api.github.com/repos/other/project/issues/7'},{commit_id:'d'.repeat(40)}];
  responses.set(comments,rejected.map((entry,index)=>({...comment,id:index+1,...entry})));
  const inline={...comment,body:sensitive,commit_id:commit};
  responses.set(reviews,[inline,inline,{...inline,id:10,commit_id:'d'.repeat(40)},
    {...inline,id:11,outdated:true},{...inline,id:12,position:null},{...inline,id:13,original_commit_id:'d'.repeat(40)}]);
  responses.set(issues,[{...issue,user:{login:'myself'}},{...issue,id:45,via_app:true},
    {...issue,id:46,repository_url:'https://api.github.com/repos/other/project'}]);
  run.gitDelivery.failure={jobId:'24',commit,excerpt:sensitive};
  inbox.observe(thread,run);
  assert.deepEqual(await inbox.refresh({project}),{added:1});
  assert.equal(inbox.list().total,2);
  const stored=store.db.prepare('SELECT * FROM event_inbox_v1').all();
  assert.ok(stored.every(row=>row.excerpt.includes('失败') && row.excerpt.includes('已隐藏')));
  assert.doesNotMatch(JSON.stringify(stored),/123456abcdef|hunter2|secret-example|\\u001b|\u202e/);
  requests.length=0;
  const row=find('comment');
  responses.set(reviews,[{...inline,commit_id:'b'.repeat(40)}]);
  await assert.rejects(inbox.decide(decision(row)),/远端事件/);
  responses.set(reviews,[inline]);
  await inbox.decide(decision(row));
  assert.deepEqual(requests,['context','pr','user',reviews,'context','pr','user',reviews]);
  assert.deepEqual(dispatches,[row]);
});

test('本地旧回执、收件箱任务的回写、失效来源和复查期间的换提交都不派发',async context=>{
  const {project,thread,run,inbox,engine,requests,dispatches,find,store}=fixture(context);
  const feedback={...structuredClone(run),id:'feedback',source:{kind:'inbox',eventId:'prior'}};
  thread.runs.push(feedback);
  store.save(thread);
  assert.equal(inbox.observe(thread,feedback),0);
  inbox.observe(thread,run);
  const check=find('check');
  run.gitDelivery.commit='c'.repeat(40);
  await assert.rejects(inbox.decide(decision(check)),/最新交付/);
  assert.deepEqual(requests,[]);
  run.gitDelivery.commit=commit;
  const original=engine.gitDelivery.findPR;
  engine.gitDelivery.findPR=async(...args)=>{
    const result=await original(...args);
    run.gitDelivery.commit='c'.repeat(40);
    store.save(thread);
    return result;
  };
  await assert.rejects(inbox.decide(decision(check)),/最新交付/);
  assert.deepEqual(requests,['context','pr']);
  const old={...run,gitDelivery:{...run.gitDelivery,commit}};
  assert.equal(inbox.observe(thread,old),0);
  run.gitDelivery.pr.state='CLOSED';
  inbox.observe(thread,run);
  assert.equal(inbox.list({project}).rows[0].state,'dismissed');
  assert.deepEqual(dispatches,[]);
});

test('无 PR 的已推送分支只取开放 Issue，确认时分支已移动则拒绝',async context=>{
  const {project,run,inbox,requests,responses,dispatches,find}=fixture(context);
  const ref='repos/fixture/sample/git/ref/heads/'+run.gitDelivery.branch;
  run.gitDelivery.pr=null;
  run.gitDelivery.remotes=[{name:'origin',repository,single:true,github:true}];
  responses.set(ref,{object:{sha:commit}});
  assert.deepEqual(await inbox.refresh({project}),{added:1});
  assert.deepEqual(requests,['context',ref,'user',issues]);
  responses.set(ref,{object:{sha:'b'.repeat(40)}});
  await assert.rejects(inbox.decide(decision(find('issue'))),/远端事件/);
  assert.deepEqual(dispatches,[]);
});

test('刷新受并发、频率、页长和响应大小约束，发生错误不写入半批事件',async context=>{
  const {project,inbox,requests,responses,comment,issue}=fixture(context);
  responses.set(comments,Array.from({length:47},(_,index)=>({...comment,id:index+1})));
  responses.set(issues,[{...issue,body:'超'.repeat(360000)}]);
  const first=inbox.refresh({project});
  await assert.rejects(inbox.refresh({project}),/正在核对/);
  await assert.rejects(first,/读取 GitHub/);
  assert.deepEqual(inbox.list(),{total:0,rows:[]});
  responses.set(issues,[]);
  assert.deepEqual(await inbox.refresh({project}),{added:31});
  for(let index=0;index<3;index++) assert.deepEqual(await inbox.refresh({project}),{added:0});
  const count=requests.length;
  await assert.rejects(inbox.refresh({project}),/频繁/);
  assert.equal(requests.length,count);
  assert.equal(inbox.list({limit:999}).rows.length,31);
});

test('复查时被忽略的事件不能再派发，失败重试需新版本，任务已入库则恢复原任务',async context=>{
  const {project,inbox,engine,dispatches,find}=fixture(context);
  await inbox.refresh({project});
  const comment=find('comment');
  const pending=inbox.decide(decision(comment));
  await inbox.decide(decision(comment,'dismiss'));
  await assert.rejects(pending,/版本/);
  const check=find('check');
  const dispatch=engine.dispatchInbox;
  engine.dispatchInbox=async()=>{throw new Error('模拟提供方尚未配置');};
  await assert.rejects(inbox.decide(decision(check)),/模拟提供方/);
  await assert.rejects(inbox.decide(decision(check)),/版本/);
  const latest=find('check');
  assert.equal(latest.state,'pending');
  assert.deepEqual(dispatches,[]);
  engine.dispatchInbox=async entry=>{
    await dispatch(entry);
    throw new Error('模拟回执传递中断');
  };
  const task=await inbox.decide(decision(latest));
  assert.equal(find('check').state,'confirmed');
  assert.deepEqual(find('check').task,task);
  await assert.rejects(inbox.decide(decision(latest)),/版本/);
  assert.deepEqual(dispatches,[latest]);
});
