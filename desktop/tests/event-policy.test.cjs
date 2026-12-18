'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {EventInbox}=require('../core/event-inbox.cjs');
const {GitDelivery}=require('../core/git-delivery.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const repository='github.com/fixture/policy';
const commit='a'.repeat(40),branch='agentdeck/'+commit.slice(0,24);
const base='repos/fixture/policy';
const comments=base+'/issues/7/comments?per_page=30';
const reviews=base+'/pulls/7/comments?per_page=30';
const issues=base+'/issues?state=open&per_page=30';
const ref=base+'/git/ref/heads/'+branch;
const minute=60000;
const confirm=row=>({project:row.project,action:'confirm',id:row.id,version:row.version});
const makeComment=(id,body='请看例子 '+id)=>({id,body,user:{login:'teammate',type:'User',id:19},created_at:'2026-08-05T00:01:00Z'});
const filters={interval:5,rules:['failed-check','pr-comment','review-comment','issue'],notify:'all'};

for(const reason of ['过期','被新预览替换']) test('本地仓库核对期间账号同步预览'+reason+'，不再读取账号',async t=>{
  const f=fixture(t);
  const original=await f.apply('preview',{filters});
  const lookup=f.engine.gitDelivery.ghContext;
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.engine.gitDelivery.ghContext=async input=>{
    started.resolve();
    await release.promise;
    return lookup(input);
  };
  const save=preview=>f.apply('save',{confirmed:true,token:preview.token});
  const rejected=assert.rejects(save(original),/重新预览/);
  await started.promise;
  let replacement;
  try {
    if(reason==='过期') f.advance(original.expiresAt-f.now);
    else replacement=await f.apply('preview',{filters:{...filters,interval:15}});
  } finally {release.resolve();}
  await rejected;
  assert.deepEqual(f.calls,[]);
  assert.equal(f.list().policy.enabled,false);
  assert.equal(f.timer,undefined);
  await assert.rejects(save(original),/重新预览/);
  assert.deepEqual(f.calls,[]);
  const current=await save(replacement || await f.apply('preview',{filters}));
  assert.equal(current.enabled,true);
  assert.equal(current.filters.interval,replacement?15:5);
  assert.deepEqual(f.calls,['user']);
});

test('暂停同步后退出，迟到的窗口列表和提醒请求不再读取已关闭的数据库',async()=>{
  const store=new Store(':memory:');
  const inbox=new EventInbox({store},{trial:true});
  await inbox.close();
  store.close();
  for(const query of [{project:process.cwd()},{project:process.cwd(),noticeId:'last-notice',noticeVersion:1}])
    assert.deepEqual(inbox.list(query,{fromUI:true}),{total:0,rows:[]});
});

function fixture(t,{trial=true,publicOnly=false}={}) {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-event-watch-'));
  const database=path.join(temp,'isolated.sqlite');
  const project=path.join(temp,'team'),other=path.join(temp,'other');
  fs.mkdirSync(project);
  fs.mkdirSync(other);
  const notices=[],calls=[],tasks=[];
  const responses=new Map([
    ['user',{login:'local-account',id:33}],
    [comments,[makeComment(21),makeComment(21),makeComment(22,'日常例子')]],
    [reviews,[{...makeComment(23,'紧急修复'),commit_id:commit}]],
    [issues,[{...makeComment(24),state:'open',number:9,title:'跟踪问题'}]],
    [ref,{object:{sha:commit}}],
  ]);
  const pr={number:7,url:'https://'+repository+'/pull/7',state:'OPEN',headRefOid:commit,headRefName:branch,baseRefName:'main',
    checkedAt:Date.parse('2026-08-05T00:00:30Z'),checks:[{runId:'12',jobId:'42',name:'构建',state:'FAILURE'}]};
  const receipt={commit,remote:'origin',branch,baseBranch:'main',baseCommit:'b'.repeat(40),
    pushedAt:Date.parse('2026-08-05T00:00:00Z'),pr:structuredClone(pr)};
  const run={id:'delivery',state:'completed',steps:[],gitDelivery:receipt};
  const thread={id:'origin',project,runs:[run]};
  const engine={
    store:new Store(database),
    gitDelivery:{
      async ghContext(input) {
        assert.equal(input.project,project);
        assert.equal(input.remote,'origin');
        return {root:project,repository};
      },
      async findPR(context,source,options) {
        calls.push('pr');
        assert.equal(context.repository,repository);
        assert.equal(source.commit,commit);
        assert.equal(options.eventNumber,7);
        assert.equal(options.signal.aborted,false);
        return pr;
      },
      async ghCommand(root,args,options) {
        const [method,endpoint]=args;
        assert.equal(root,project);
        assert.deepEqual(args,['api',endpoint]);
        assert.equal(method,'api');
        assert.equal(options.signal.aborted,false);
        assert.equal(options.extra.GH_HOST,'github.com');
        assert.ok(responses.has(endpoint),endpoint);
        calls.push(endpoint);
        const value=responses.get(endpoint);
        if(value instanceof Error) throw value;
        const result=typeof value==='function'?await value(options.signal):value;
        return {stdout:Buffer.from(JSON.stringify(result))};
      },
    },
    async dispatchInbox(entry,validate) {
      validate();
      tasks.push(entry);
      const task={threadId:'analysis-'+entry.id,runId:'run-'+entry.id};
      engine.store.save({id:task.threadId,project,runs:[{id:task.runId,steps:[],state:'completed',
        source:{kind:'inbox',eventId:entry.id}}]});
      return task;
    },
  };
  engine.store.save(thread);
  engine.store.set('selectedProjectsV1',[project,other]);
  let now=Date.parse('2026-08-05T12:00:00Z'),timer;
  const options={trial,publicOnly,now:()=>now,onChange:notice=>{if(notice) notices.push(notice);},
    setTimer(fn,delay){timer={fn,delay};return timer;},clearTimer(handle){if(timer===handle) timer=undefined;}};
  const state={project,other,thread,run,receipt,pr,engine,calls,notices,tasks,responses,
    inbox:new EventInbox(engine,options),
    get timer(){return timer;},get now(){return now;},
    advance(time){now+=time;},
    async tick() {
      assert.ok(timer,'应当存在下一次只读同步');
      const {fn,delay}=timer;
      timer=undefined;
      now+=delay;
      await fn();
    },
    async reopen(mode={}) {
      await state.inbox.close();
      engine.store.close();
      engine.store=new Store(database);
      Object.assign(options,mode);
      state.inbox=new EventInbox(engine,options);
      state.inbox.start();
    },
    list(extra={}) {return state.inbox.list({project,...extra});},
    async apply(operation,extra={}) {
      return state.inbox.control({project,operation,version:state.list().policy?.version,...extra});
    },
    async enable(input={}) {
      const preview=await state.apply('preview',{filters:{...filters,...input}});
      return state.apply('save',{token:preview.token,confirmed:true});
    },
  };
  state.inbox.start();
  t.after(async()=>{
    await state.inbox.close();
    engine.store.close();
    fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
  });
  return state;
}

test('原目录移走再用同一路径时，列表、总览、过滤预览和处理都不读取旧目录的事件',async t=>{
  const f=fixture(t);
  const {ActivityIndex}=require('../core/team-activity.cjs');
  let dashboard=new ActivityIndex(f.engine.store);
  const summary=()=>dashboard.query({view:'projects'}).rows.find(row=>row.project===f.project);
  await f.enable({include:['例子','问题'],urgent:['问题']});
  await f.tick();
  assert.equal(f.list().total,3);
  assert.deepEqual([summary().pending,summary().high],[3,1]);
  const original=f.list().rows;
  const moved=f.project+'-before';
  fs.renameSync(f.project,moved);
  fs.mkdirSync(f.project);
  const old=f.list();
  assert.equal(old.total,0);
  assert.equal(f.list({project:''}).total,0);
  assert.equal(old.policy.enabled,false);
  assert.deepEqual(old.policy.repositories,[]);
  assert.deepEqual(old.policy.filters.urgent,[]);
  assert.deepEqual([summary().pending,summary().high],[0,0]);
  const requests=f.calls.length;
  for(const action of ['dismiss','confirm']) await assert.rejects(f.inbox.decide({...confirm(original[0]),action}));
  assert.equal(f.calls.length,requests);
  await assert.rejects(f.apply('preview',{filters}),/没有可核对|变化/);
  await assert.rejects(f.inbox.refresh({project:f.project}),/没有可核对|变化/);
  assert.equal(f.inbox.observe(f.thread,f.run),0);
  assert.equal(f.calls.length,requests);
  const fresh={...structuredClone(f.thread),id:'current-origin'};
  fresh.runs[0].id='new-delivery';
  f.engine.store.save(fresh);
  const preview=await f.apply('preview',{filters});
  assert.equal(preview.total,0);
  assert.equal(preview.matched,0);
  await f.apply('save',{token:preview.token,confirmed:true});
  await f.tick();
  const next=f.list().rows;
  assert.equal(next.length,5);
  assert.ok(next.every(row=>!original.some(item=>item.id===row.id)));
  assert.deepEqual([summary().pending,summary().high],[5,1]);
  assert.equal((await f.inbox.decide(confirm(next.find(item=>item.rule==='pr-comment')))).threadId.startsWith('analysis-'),true);
  await f.reopen();
  dashboard=new ActivityIndex(f.engine.store);
  assert.equal(f.list().total,5);
  assert.equal(f.list({state:'confirmed'}).total,1);
  fs.renameSync(f.project,f.project+'-after');
  fs.renameSync(moved,f.project);
  assert.deepEqual(f.list().rows,original);
  assert.deepEqual([summary().pending,summary().high],[3,1]);
});

test('账号分页交界处重复的条目不能证明未扫描的旧事件已消失',async t=>{
  const f=fixture(t);
  f.responses.set(comments,[makeComment(500)]);
  await f.enable({rules:['pr-comment']});
  await f.tick();
  const first=f.list().rows[0];
  f.responses.set(comments,Array.from({length:30},(_,i)=>makeComment(i+1)));
  f.responses.set(comments+'&page=2',[makeComment(30),makeComment(31)]);
  await f.tick();
  assert.equal(f.list().policy.partial,true);
  const rows=f.list({limit:100}).rows;
  assert.equal(rows.length,32);
  assert.equal(rows.find(item=>item.id===first.id).state,'pending');
  assert.equal(f.notices.at(-1).count,31);
  f.responses.set(comments+'&page=2',[makeComment(31)]);
  await f.tick();
  assert.equal(f.list().policy.partial,false);
  assert.equal(f.list({state:'dismissed'}).rows[0].id,first.id);
});

test('已归档 Issue 经核实重新打开可以再入箱，手动忽略和已确认的任务不复活',async t=>{
  const f=fixture(t);
  const issue=i=>({...makeComment(i),state:'open',number:i,title:'跟踪 '+i});
  f.responses.set(issues,[issue(10),issue(11),issue(12)]);
  await f.enable({rules:['issue']});
  await f.tick();
  const byNumber=n=>f.list().rows.find(item=>item.title.startsWith('Issue #'+n+' '));
  const before=byNumber(10);
  await f.inbox.decide({...confirm(byNumber(11)),action:'dismiss'});
  const task=await f.inbox.decide(confirm(byNumber(12)));
  f.responses.set(issues,[]);
  await f.tick();
  assert.equal(byNumber(10).state,'dismissed');
  assert.equal(byNumber(10).archived,true);
  assert.equal(byNumber(11).archived,undefined);
  await f.reopen();
  const updates=[10,11,12].map(i=>({...issue(i),updated_at:'2026-08-06T01:00:00Z',body:'重新打开 '+i}));
  f.responses.set(issues,updates);
  await f.tick();
  const after=byNumber(10);
  assert.equal(after.id,before.id);
  assert.ok(after.version>before.version);
  assert.equal(after.state,'pending');
  assert.equal(after.archived,undefined);
  assert.equal(after.excerpt,'重新打开 10');
  await assert.rejects(f.inbox.decide(confirm(before)),/版本/);
  assert.equal(byNumber(11).state,'dismissed');
  assert.deepEqual(byNumber(12).task,task);
  assert.equal(f.notices.length,2);
  assert.equal(f.notices[1].count,1);
  await f.tick();
  assert.equal(f.list().total,3);
  assert.equal(f.notices.length,2);
  assert.equal(f.tasks.length,1);
});

test('无归档原因的旧库继续保留用户忽略和已确认决定，不将无目录凭据的正文泄露给现路径',async t=>{
  const f=fixture(t);
  await f.enable();
  await f.tick();
  const lookup=rule=>f.list({rule}).rows[0];
  const dismissed=lookup('issue'),confirmed=lookup('failed-check'),missing=lookup('pr-comment');
  await f.inbox.decide({...confirm(dismissed),action:'dismiss'});
  const task=await f.inbox.decide(confirm(confirmed));
  const {db}=f.engine.store;
  db.exec('ALTER TABLE event_inbox_v1 DROP COLUMN archived');
  db.prepare("UPDATE event_inbox_v1 SET directory='',excerpt='尚未复核的旧内容' WHERE id=?").run(missing.id);
  await f.reopen();
  assert.equal(f.list().total,4);
  assert.doesNotMatch(JSON.stringify(f.list()),/尚未复核/);
  await assert.rejects(f.inbox.decide(confirm(missing)),/变化/);
  await f.tick();
  assert.equal(f.list().total,5);
  assert.equal(lookup('issue').state,'dismissed');
  assert.equal(lookup('issue').archived,undefined);
  assert.deepEqual(lookup('failed-check').task,task);
  assert.equal(f.tasks.length,1);
  assert.equal(f.list().rows.find(row=>row.id===missing.id).excerpt,missing.excerpt);
  assert.equal(f.engine.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});

test('非隔离工作台无自动同步入口，原手动读取和分页截断保护仍有效',async t=>{
  const f=fixture(t,{trial:false});
  assert.equal(f.list().policy,undefined);
  assert.equal(f.timer,undefined);
  await assert.rejects(f.apply('preview',{filters}),/尚未/);
  assert.deepEqual(f.calls,[]);
  await f.inbox.refresh({project:f.project});
  const earlier=f.list().rows.find(row=>row.excerpt==='请看例子 21');
  f.responses.set(comments,Array.from({length:30},(_,i)=>makeComment(100+i)));
  await f.inbox.refresh({project:f.project});
  assert.equal(f.list({limit:100}).rows.find(row=>row.id===earlier.id).state,'pending');
  assert.ok(!f.calls.some(item=>item.includes('&page=')));
});

test('未启用同步的旧库移除或重开项目不创建订阅表和计时器',async t=>{
  const f=fixture(t,{trial:false});
  f.engine.store.set('removedProjectsV1',[projectTeamKey(f.project)]);
  f.inbox.removeProject(f.project);
  await f.reopen();
  assert.equal(f.timer,undefined);
  assert.deepEqual(f.calls,[]);
  assert.deepEqual(f.engine.store.db.prepare(`SELECT name FROM sqlite_schema
    WHERE name IN ('event_policy_v1','event_notices_v1','event_public_limit_v1')`).all(),[]);
});

for(const interrupted of [false,true]) test('回退后移除项目不再沿用账号订阅 · '+(interrupted?'启动复核':'正常移除'),async t=>{
  const f=fixture(t);
  const policy=await f.enable();
  await f.tick();
  const pending=f.list().rows;
  f.calls.length=0;
  await f.reopen({trial:false});
  f.engine.store.set('removedProjectsV1',[projectTeamKey(f.project)]);
  if(interrupted) await f.reopen();
  else f.inbox.removeProject(f.project);
  assert.equal(f.timer,undefined);
  f.engine.store.set('removedProjectsV1',[]);
  await f.reopen({trial:true});
  assert.equal(f.timer,undefined);
  assert.equal(f.list().policy.enabled,false);
  assert.equal(f.list().policy.version,policy.version+1);
  assert.deepEqual(f.list().policy.repositories,[]);
  assert.deepEqual(f.list().rows,pending);
  assert.deepEqual(f.calls,[]);
  await f.enable();
  assert.deepEqual(f.calls,['user']);
});

test('公开模式在版本或仓库检查前拒绝账号预览，原手动 gh 读取仍只取首页',async t=>{
  const f=fixture(t,{trial:false,publicOnly:true});
  let contexts=0;
  const context=f.engine.gitDelivery.ghContext;
  f.engine.gitDelivery.ghContext=async request=>{contexts++;return context(request);};
  for(const publicURL of [undefined,'','  ',null]) {
    await assert.rejects(f.inbox.control({operation:'preview',project:f.project,version:999,publicURL,filters}),
      /账号自动同步尚未在当前工作台开放/);
  }
  assert.equal(contexts,0);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.timer,undefined);
  assert.equal(f.list().policy.enabled,false);
  f.responses.set(comments,Array.from({length:30},(_,i)=>makeComment(100+i)));
  assert.deepEqual(await f.inbox.refresh({project:f.project}),{added:33});
  assert.deepEqual(f.calls,['pr','user',comments,reviews,issues]);
  assert.equal(f.timer,undefined);
  assert.equal(f.list().total,33);
  assert.deepEqual(f.notices,[]);
  assert.deepEqual(f.tasks,[]);
});

for(const legacy of [false,true]) test('公开模式重开已启用的账号策略只暂停一次，保留待办 · '+(legacy?'旧库缺来源':'已知 gh'),async t=>{
  const f=fixture(t);
  await f.enable();
  await f.tick();
  const key=projectTeamKey(f.project);
  if(legacy) f.engine.store.db.exec("UPDATE event_policy_v1 SET body=json_remove(body,'$.transport')");
  const previous=f.inbox.watch.policy(key);
  const before=f.list().rows;
  assert.equal(previous.enabled,true);
  f.calls.length=0;
  f.notices.length=0;
  await f.reopen({trial:false,publicOnly:true});
  for(let i=0;i<2;i++) {
    const status=f.list().policy;
    assert.equal(status.enabled,false);
    assert.equal(status.version,previous.version+1);
    assert.equal(status.nextAt,null);
    assert.match(status.message,legacy?/核实|核对|未验证/:/账号自动同步尚未在当前工作台开放/);
    assert.deepEqual(f.list().rows,before);
    assert.equal(f.engine.store.db.prepare('SELECT enabled FROM event_policy_v1').get().enabled,0);
    f.advance(60*minute);
    await f.inbox.watch.tick();
    assert.equal(f.timer,undefined);
    await assert.rejects(f.inbox.poll(previous));
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.notices,[]);
    await f.reopen();
  }
  await f.reopen({trial:true,publicOnly:true});
  assert.equal(f.timer,undefined);
  await f.enable();
  assert.deepEqual(f.calls,['user']);
  assert.equal(f.timer.delay,0);
});

test('预览只使用本机记录，授权绑定项目、版本和有效期，合并去重提醒不带正文且从不自动派发',async t=>{
  const f=fixture(t),input={...filters,exclude:['常例'],urgent:['紧急']};
  assert.equal(f.timer,undefined);
  for(const invalid of [{rules:[]},{rules:['reply']},{interval:1},{notify:'push'},{include:['a'.repeat(49)]}]) {
    await assert.rejects(f.apply('preview',{filters:{...input,...invalid}}));
  }
  const preview=await f.apply('preview',{filters:input});
  assert.deepEqual(preview.repositories,[repository]);
  assert.equal(preview.total,0);
  await assert.rejects(f.apply('save',{token:preview.token}),/授权/);
  await assert.rejects(f.apply('save',{token:preview.token,confirmed:true,project:f.other}),/授权/);
  f.advance(2*minute);
  await assert.rejects(f.apply('save',{token:preview.token,confirmed:true}),/授权/);
  assert.deepEqual(f.calls,[]);
  const saved=await f.enable(input);
  assert.equal(saved.enabled,true);
  assert.deepEqual(f.calls,['user']);
  assert.equal(f.timer.delay,0);
  await f.tick();
  assert.equal(f.timer.delay,5*minute);
  const first=f.list();
  assert.equal(first.total,4);
  assert.equal(f.list({priority:'high'}).total,2);
  assert.equal(f.list({state:'pending',rule:'review-comment'}).total,1);
  assert.throws(()=>f.list({rule:'write'}),/筛选/);
  assert.doesNotMatch(JSON.stringify(first),/日常|local-account|teammate/);
  assert.deepEqual(f.notices.map(row=>[row.project,row.count,row.high]),[[f.project,4,2]]);
  assert.deepEqual(Object.keys(f.notices[0]).sort(),['count','high','id','project']);
  assert.deepEqual(f.tasks,[]);
  const original=f.responses.get(comments);
  await f.tick();
  assert.equal(f.notices.length,1);
  f.responses.set(comments,[makeComment(21,'紧急 · 评论已更新')]);
  await f.tick();
  assert.deepEqual(f.notices.map(row=>[row.count,row.high]),[[4,2],[1,1]]);
  const edited=f.list({rule:'pr-comment'}).rows[0];
  assert.equal(edited.version,2);
  await assert.rejects(f.inbox.decide(confirm(first.rows.find(row=>row.id===edited.id))),/版本/);
  await f.reopen();
  assert.equal(f.timer.delay,5*minute);
  f.responses.set(comments,original);
  await f.tick();
  assert.equal(f.notices.length,2,'曾提醒过的旧版本再次出现不重复通知');
  await assert.rejects(f.apply('pause',{version:0}),/授权/);
  await f.apply('pause');
  assert.equal(f.timer,undefined);
  assert.equal(f.list().policy.enabled,false);
  await f.reopen();
  assert.equal(f.timer,undefined);
  assert.equal(f.list().total,4);
  await f.apply('disable');
  assert.deepEqual(f.list().policy.repositories,[]);
  assert.equal(f.list().total,4);
  assert.deepEqual(f.tasks,[]);
});

test('过滤仅约束自动导入，同步高优先级提醒、手动覆盖和完整远端复查可并用',async t=>{
  const f=fixture(t);
  await f.enable({rules:['pr-comment','review-comment'],include:['例子','紧急'],exclude:['日常'],notify:'high'});
  await f.tick();
  assert.deepEqual(f.calls,['user','user','pr',comments,reviews,'user']);
  assert.equal(f.list().total,2);
  assert.equal(f.notices.length,0);
  assert.deepEqual(await f.inbox.refresh({project:f.project}),{added:3,partial:false});
  const row=f.list({rule:'review-comment'}).rows[0];
  f.responses.set('user',{login:'local-account',id:99});
  await assert.rejects(f.inbox.decide(confirm(row)),/账号/);
  await f.tick();
  assert.equal(f.timer,undefined);
  assert.match(f.list().policy.message,/账号/);
  assert.equal(f.list().policy.enabled,false);
  assert.deepEqual(f.tasks,[]);
  f.responses.set('user',{login:'local-account',id:33});
  const task=await f.inbox.decide(confirm(row));
  assert.equal(f.tasks.length,1);
  assert.deepEqual(f.list({rule:'review-comment'}).rows[0].task,task);
});

test('三页上限后轮换读取后续页，保留未扫描事件并按独立远端坐标复核',async t=>{
  const f=fixture(t);
  f.responses.set(comments,[makeComment(999)]);
  await f.enable({rules:['pr-comment']});
  await f.tick();
  const old=f.list().rows[0];
  for(let page=1;page<=3;page++) f.responses.set(comments+(page===1?'':'&page='+page),
    Array.from({length:30},(_,i)=>makeComment((page-1)*30+i+1)));
  f.responses.set(comments+'&page=4',[makeComment(91)]);
  await f.tick();
  assert.equal(f.list().total,91);
  assert.equal(f.list().policy.partial,true);
  assert.equal(f.list({limit:100}).rows.find(row=>row.id===old.id).state,'pending');
  await f.tick();
  assert.equal(f.list().total,92);
  assert.equal(f.list({state:'pending'}).total,92);
  const target=f.list({limit:100}).rows.find(row=>row.excerpt==='请看例子 91');
  const url=base+'/issues/comments/91';
  f.responses.set(url,{...makeComment(91),issue_url:'https://api.github.com/'+base+'/issues/8'});
  await assert.rejects(f.inbox.decide(confirm(target)),/远端事件/);
  f.responses.set(url,{...makeComment(91),issue_url:'https://api.github.com/'+base+'/issues/7'});
  await f.inbox.decide(confirm(target));
  assert.equal(f.tasks.length,1);
  f.responses.set(comments,[]);
  await f.tick();
  assert.equal(f.list({state:'pending'}).total,0);
  assert.equal(f.list({state:'confirmed'}).total,1);
  assert.equal(f.list().policy.partial,false);
});

test('手动同步占满本机分钟额度后首次轮询等到可用时刻，不误报 GitHub 网络故障',async t=>{
  const f=fixture(t);
  for(let i=0;i<4;i++) await f.inbox.refresh({project:f.project});
  const saved=await f.enable();
  assert.equal(saved.nextAt,f.now+60000);
  assert.equal(f.timer.delay,60000);
  await assert.rejects(f.inbox.refresh({project:f.project}),/频繁/);
  await f.tick();
  assert.equal(f.list().policy.lastAt,f.now);
  assert.equal(f.list().policy.message,'');
  assert.equal(f.timer.delay,5*60000);
  assert.equal(f.tasks.length,0);
});

test('排队期间额度被手动读取用完，自动读取不消耗失败次数或额外 API',async t=>{
  const f=fixture(t);
  await f.enable();
  for(let i=0;i<4;i++) await f.inbox.refresh({project:f.project});
  const total=f.calls.length;
  await f.tick();
  assert.equal(f.calls.length,total);
  assert.equal(f.list().policy.message,'');
  assert.equal(f.list().policy.lastAt,null);
  assert.equal(f.timer.delay,60000);
  await f.tick();
  assert.equal(f.list().policy.lastAt,f.now);
  assert.ok(f.calls.length>total);
  assert.equal(f.tasks.length,0);
});

test('限流和网络波动退避跨重启保留，不导入半批事件，不回显外部错误',async t=>{
  const f=fixture(t);
  await f.enable();
  const original=f.responses.get(issues);
  f.responses.set(issues,new Error('HTTP 429 rate limit token=private'));
  await f.tick();
  assert.equal(f.list().total,0);
  assert.match(f.list().policy.message,/限流/);
  assert.doesNotMatch(JSON.stringify(f.list().policy),/private/);
  assert.equal(f.timer.delay,15*minute);
  await f.reopen();
  assert.equal(f.timer.delay,15*minute);
  f.responses.set(issues,new Error('offline'));
  await f.tick();
  assert.equal(f.timer.delay,20*minute);
  assert.equal(f.list().total,0);
  f.responses.set(issues,original);
  await f.tick();
  assert.equal(f.list().policy.message,'');
  assert.equal(f.list().total,5);
  assert.equal(f.timer.delay,5*minute);
  assert.equal(f.notices.length,1);
});

for(const action of ['pause','remove','suspend','close']) test('异步读取途中 '+action+' 撤权，丢弃迟来的响应与提醒',async t=>{
  const f=fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.responses.set(comments,async signal=>{started.resolve(signal);return release.promise;});
  await f.enable();
  const sync=f.tick();
  const signal=await started.promise;
  let closing;
  if(action==='pause') await f.apply('pause');
  if(action==='remove') {
    f.engine.store.set('removedProjectsV1',[projectTeamKey(f.project)]);
    f.inbox.removeProject(f.project);
  }
  if(action==='suspend') f.inbox.suspend();
  if(action==='close') closing=f.inbox.close();
  assert.equal(signal.aborted,true);
  release.resolve([makeComment(1)]);
  await Promise.all([sync,closing]);
  assert.equal(f.engine.store.db.prepare('SELECT COUNT(*) AS n FROM event_inbox_v1').get().n,0);
  assert.deepEqual(f.tasks,[]);
  assert.deepEqual(f.notices,[]);
  assert.equal(f.timer,undefined);
  assert.equal(f.calls.includes(reviews),false);
  if(action==='suspend') {
    f.inbox.wake();
    await f.tick();
    assert.ok(f.list().total);
  }
});

test('锁屏可中断已完成来源重验、尚未建任务的确认，重启恢复孤立确认但不重复派发',async t=>{
  const f=fixture(t);
  await f.inbox.refresh({project:f.project});
  const row=f.list({rule:'failed-check'}).rows[0];
  const dispatch=f.engine.dispatchInbox;
  f.engine.dispatchInbox=(entry,validate)=>{f.inbox.suspend();return dispatch(entry,validate);};
  await assert.rejects(f.inbox.decide(confirm(row)),/最新交付/);
  assert.equal(f.tasks.length,0);
  f.inbox.wake();
  const pending=f.list({rule:'failed-check'}).rows[0];
  assert.equal(pending.state,'pending');
  assert.ok(pending.version>row.version);
  f.engine.store.db.prepare("UPDATE event_inbox_v1 SET state='confirmed' WHERE id=?").run(row.id);
  await f.reopen();
  const restored=f.list({rule:'failed-check'}).rows[0];
  assert.equal(restored.state,'pending');
  assert.equal(restored.version,pending.version+1);
  assert.equal(f.tasks.length,0);
  f.engine.dispatchInbox=dispatch;
  const task=await f.inbox.decide(confirm(restored));
  f.engine.store.db.prepare('UPDATE event_inbox_v1 SET taskThreadId=NULL,taskRunId=NULL WHERE id=?').run(row.id);
  await f.reopen();
  assert.deepEqual(f.list({rule:'failed-check'}).rows[0].task,task);
  await assert.rejects(f.inbox.decide(confirm(restored)),/版本/);
  assert.equal(f.tasks.length,1);
});

test('轮询期间账号变化、PR 关闭和远程仓库更改均不能误派发或静默改用新仓库',async t=>{
  const f=fixture(t);
  await f.enable();
  let reads=0;
  f.responses.set('user',()=>({id:++reads===1?33:88,login:'local-account'}));
  await f.tick();
  assert.equal(f.list().total,0);
  assert.match(f.list().policy.message,/账号/);
  f.responses.set('user',{id:33,login:'local-account'});
  await f.enable();
  await f.tick();
  const original=f.list({rule:'failed-check'}).rows[0];
  f.pr.checks=[];
  f.pr.checksComplete=false;
  await f.tick();
  assert.equal(f.list({rule:'failed-check'}).rows[0].state,'pending');
  assert.equal(f.list().policy.partial,true);
  f.pr.state='CLOSED';
  await f.tick();
  assert.equal(f.list({state:'pending'}).total,0);
  await assert.rejects(f.inbox.decide(confirm(original)),/版本/);
  f.engine.gitDelivery.ghContext=async()=>({root:f.project,repository:'github.com/other/project'});
  const before=f.calls.length;
  await f.tick();
  assert.match(f.list().policy.message,/仓库/);
  assert.equal(f.calls.length,before);
  assert.equal(f.timer,undefined);
  assert.equal(f.tasks.length,0);
});

test('旧版无 PR 推送按原分支与远端 SHA 复核，后续明确目标的新回执拒绝仓库变更',async t=>{
  const f=fixture(t);
  f.receipt.pr=null;
  f.receipt.remotes=[{name:'origin',single:true,github:true}];
  await f.enable();
  await f.tick();
  assert.deepEqual(f.calls,['user','user',ref,issues,'user']);
  assert.equal(f.list().total,1);
  f.responses.set(ref,{object:{sha:'f'.repeat(40)}});
  await assert.rejects(f.inbox.decide(confirm(f.list().rows[0])),/远端事件/);
  const delivery=new GitDelivery();
  const config={name:'origin',single:true,github:true,repository};
  delivery.remoteFor=async()=>({root:f.project,config});
  delivery.command=async(_root,args)=>{assert.equal(args[0],'push');}; // intercepted, no git or remote process
  const receipt=await delivery.push({project:f.project,receipt:f.receipt,remote:'origin'});
  assert.equal(receipt.repository,repository);
  config.repository='github.com/other/redirect';
  await assert.rejects(delivery.ghContext({project:f.project,receipt,remote:'origin'}),/推送目标/);
  const controller=new AbortController();
  delivery.ghCommand=async(root,args,options)=>{
    assert.equal(root,f.project);
    assert.deepEqual(args.slice(0,6),['pr','view','7','--repo',repository,'--json']);
    assert.equal(options.signal,controller.signal);
    return {stdout:Buffer.from(JSON.stringify({...f.pr,statusCheckRollup:[{name:'构建',conclusion:'FAILURE'}]}))};
  };
  const exact=await delivery.findPR({root:f.project,repository},receipt,{eventNumber:7,signal:controller.signal});
  assert.equal(exact.headRefOid,commit);
  assert.equal(exact.checks[0].state,'FAILURE');
});

test('人工与定时读取后的确认都要复查分页期间发生变化的原提交、PR 和仓库',async t=>{
  for(const trial of [false,true]) for(const drift of ['head','closed','base','repository','branch','valid']) {
    await t.test((trial?'定时':'手动')+' · '+drift,async t=>{
      const f=fixture(t,{trial});
      if(drift==='branch') {
        f.receipt.pr=null;
        f.receipt.repository=repository;
      }
      if(trial) {await f.enable();await f.tick();}
      else await f.inbox.refresh({project:f.project});
      const title=drift==='branch'?'Issue #9':'PR #7 · 评论';
      const row=f.list().rows.find(item=>item.title.startsWith(title));
      assert.ok(row);
      const endpoint=drift==='branch'?issues:comments;
      const values=f.responses.get(endpoint);
      f.responses.set(endpoint,()=>{
        if(drift==='branch') f.responses.set(ref,{object:{sha:'d'.repeat(40)}});
        if(drift==='head') f.pr.headRefOid='d'.repeat(40);
        if(drift==='closed') f.pr.state='CLOSED';
        if(drift==='base') f.pr.baseRefName='other';
        if(drift==='repository') f.engine.gitDelivery.ghContext=async()=>({root:f.project,repository:'github.com/fixture/changed'});
        return values;
      });
      f.calls.length=0;
      if(drift==='valid') {
        await f.inbox.decide(confirm(row));
        assert.equal(f.tasks.length,1);
        assert.equal(f.calls.filter(call=>call==='pr').length,2);
      } else {
        await assert.rejects(f.inbox.decide(confirm(row)),/远端|提交|仓库|GitHub/);
        assert.equal(f.tasks.length,0);
        assert.equal(f.list().rows.find(item=>item.id===row.id).state,'pending');
      }
    });
  }
});
