'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setImmediate:nextTurn}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {EventInbox}=require('../core/event-inbox.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');
const {EventReminders}=require('../ui/event-reminders.mjs');

const repository='github.com/example/scope-check',url='https://'+repository+'/pull/12';
const original='a'.repeat(40),other='b'.repeat(40);
const filters={rules:['pr-comment'],interval:15,notify:'all',include:['private-filter'],urgent:['priority']};
const minute=60000;

// Use the real scheduler, SQLite, directory identity and task dispatch. Only
// Git, anonymous HTTP, model execution and passage of time are simulated.
async function fixture(t) {
  const temp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'ad-event-scope-')),project=path.join(root,'project');
  const key=projectTeamKey(project),moved=path.join(root,'original');
  fs.mkdirSync(project);
  const database=path.join(root,'scope.sqlite'),peers=[];
  const f={project,key,local:original,remote:original,now:Date.now(),requests:[],notices:[],runs:[],accounts:0,
    comments:[{id:81,body:'private-filter · 请复核该项'}]};
  const queue=f.queue=new EventReminders();
  const account=()=>{f.accounts++;assert.fail('公开来源不得使用本地账号');};
  const options={trial:false,publicOnly:true,now:()=>f.now,
    setTimer:()=>({unref(){}}),clearTimer(){},
    onChange(notice,policyVersion) {
      if(!notice) return;
      f.notices.push(notice);
      queue.capture({features:{eventSync:false,publicEventSync:true},eventNotice:{...notice,policyVersion}});
    },
    async publicFetch(address,options) {
      const prefix='https://api.github.com/repos/example/scope-check/';
      assert.ok(address.startsWith(prefix));
      assert.deepEqual([options.method,options.credentials,options.redirect],['GET','omit','error']);
      const endpoint=address.slice(prefix.length);
      f.requests.push(endpoint);
      const created_at='2026-01-01T00:00:00Z';
      if(endpoint==='pulls/12' || endpoint==='pulls/13') {
        const number=Number(endpoint.slice(6));
        const repo={id:10,full_name:'example/scope-check',private:false,visibility:'public'};
        const reply={id:10+number,number,html_url:'https://'+repository+'/pull/'+number,state:'open',created_at,
          head:{repo,ref:'feature',sha:number===12?f.remote:other},base:{repo,ref:'main'}};
        await f.hold?.();
        return Response.json(reply);
      }
      assert.equal(endpoint,'issues/12/comments?per_page=30');
      return Response.json(f.comments.map(comment=>({...comment,user:{login:'example-person',id:7,type:'User'},created_at,
        issue_url:prefix+'issues/12'})));
    }};
  async function close() {
    for(const {inbox,engine,store} of peers.splice(0)) {
      await inbox.close();
      await engine.stop();
      store.close();
    }
    await f.inbox?.close();
    await f.engine?.stop();
    if(f.store?.db.isOpen) f.store.close();
  }
  t.after(async()=>{
    await close();
    assert.equal(fs.realpathSync.native(root),root);
    assert.equal(path.dirname(root),temp);
    assert.match(path.basename(root),/^ad-event-scope-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,maxRetries:4});
    assert.equal(f.accounts,0);
  });
  function startEngine(store) {
    const engine=new Engine(store,{async runStep(input) {
      input.beforePrompt?.(input.role);
      f.runs.push([input.project,input.role.id,input.role.access]);
      return {text:'只读分析完成'};
    }});
    engine.gitDelivery={
      repo:async value=>{assert.equal(value,project);return {root:project};},
      remotes:async()=>[{github:true,single:true,name:'origin',repository}],
      text:async(_,args)=>{
        if(args[0]==='remote') return 'https://'+repository+'.git';
        assert.equal(args[0],'rev-parse');
        return f.local;
      },
      ghContext:account,ghCommand:account,
    };
    return engine;
  }
  f.open=async()=>{
    const fresh=!f.store;
    if(!fresh) await close();
    f.store=new Store(database);
    const engine=f.engine=startEngine(f.store);
    if(fresh) await engine.setProject(project);
    f.inbox=engine.inbox=new EventInbox(engine,options);
    f.inbox.start();
  };
  await f.open();
  f.anotherWindow=()=>{
    const store=new Store(database);
    const engine=startEngine(store);
    const inbox=engine.inbox=new EventInbox(engine,options);
    peers.push({store,engine,inbox});
    inbox.start();
    return inbox;
  };
  f.list=()=>f.inbox.list({project});
  f.saved=()=>f.store.db.prepare('SELECT enabled,version,nextAt FROM event_policy_v1 WHERE projectKey=?').get(key);
  f.control=(operation,extra={})=>f.inbox.control({project,operation,version:f.saved()?.version || 0,...extra});
  f.preview=async()=>{
    const calls=f.requests.length;
    const preview=await f.control('preview',{publicURL:url,filters});
    assert.equal(f.requests.length,calls);
    return preview;
  };
  f.enable=async()=>f.control('save',{token:(await f.preview()).token,confirmed:true});
  f.poll=async()=>{f.now+=16*minute;await f.inbox.watch.tick();};
  f.seed=async()=>{
    const active=await f.enable();
    assert.equal(active.enabled,true);
    await f.poll();
    assert.equal(f.notices.length,1);
    assert.equal(f.list().total,1);
    assert.equal(f.runs.length,0);
    return {version:active.version,entry:f.list().rows[0],notice:queue.pending.get(key)};
  };
  f.move=replace=>{fs.renameSync(project,moved);if(replace) fs.mkdirSync(project);};
  f.restore=()=>{if(fs.existsSync(project)) fs.renameSync(project,path.join(root,'replacement'));fs.renameSync(moved,project);};
  return f;
}

async function paused(f,prior) {
  assert.deepEqual({...f.saved()},{enabled:0,version:prior.version+1,nextAt:0});
  const status=await f.control('status');
  assert.equal(status.enabled,false);
  assert.equal(status.version,prior.version+1);
  assert.equal(status.nextAt,null);
  assert.ok(prior.notice);
  assert.equal(await f.queue.verify({eventInbox:query=>f.inbox.list(query)},f.project,prior.notice),undefined);
  assert.equal(f.queue.pending.has(f.key),false);
  assert.equal(f.runs.length,0);
  return status;
}

for(const mode of ['status','timer','manual']) for(const replacement of [false,true])
  test('公开订阅持久暂停 · '+mode+' · '+(replacement?'同名目录替换':'目录移走'),async t=>{
    const f=await fixture(t),prior=await f.seed(),calls=f.requests.length;
    f.move(replacement);
    if(mode==='status') await f.control('status');
    if(mode==='timer') await f.poll();
    if(mode==='manual') await assert.rejects(f.inbox.refresh({project:f.project}));
    const status=await paused(f,prior);
    assert.equal(status.scopeChanged,true);
    assert.deepEqual(status.repositories,[]);
    assert.equal(status.publicPull,undefined);
    assert.ok(!JSON.stringify(status).includes(repository) && !JSON.stringify(status).includes('private-filter'));
    assert.deepEqual(f.list().rows,[]);
    await f.open();
    assert.deepEqual(await f.control('status'),status);
    await assert.rejects(f.control('disable',{version:prior.version}),/变化|预览/);
    if(mode==='status') {
      const cleared=await f.control('disable');
      assert.equal(cleared.version,prior.version+2);
      assert.equal(cleared.enabled,false);
      assert.deepEqual(cleared.repositories,[]);
      assert.ok(!cleared.scopeChanged);
    }
    f.restore();
    await f.poll();
    assert.equal(f.requests.length,calls);
    assert.equal(f.list().policy.enabled,false);
    assert.equal(f.list().policy.version,prior.version+(mode==='status'?2:1));
    await assert.rejects(f.inbox.decide({...prior.entry,action:'confirm'}));
    assert.equal(f.requests.length,calls);
    assert.equal(f.notices.length,1);
  });

test('首次公开确认时分支不匹配，不产生可恢复的授权',async t=>{
  const f=await fixture(t);
  const {token}=await f.preview();
  await assert.rejects(f.control('save',{token}));
  assert.deepEqual(f.requests,[]);
  f.local=other;
  await assert.rejects(f.enable());
  const calls=f.requests.length;
  assert.equal(f.list().policy.enabled,false);
  f.local=original;
  await f.open();
  await f.poll();
  assert.equal(f.requests.length,calls);
  assert.deepEqual(f.list().rows,[]);
  assert.deepEqual(f.notices,[]);
});

for(const mode of ['manual','timer','confirm','save'])
  test('已确认的公开 PR 绑定变化只暂停一次 · '+mode,async t=>{
    const f=await fixture(t),prior=await f.seed();
    if(mode==='timer') f.remote=other;
    else f.local=other;
    if(mode==='manual') await assert.rejects(f.inbox.refresh({project:f.project}));
    if(mode==='confirm') await assert.rejects(f.inbox.decide({...prior.entry,action:'confirm'}));
    if(mode==='save') await assert.rejects(f.enable());
    if(mode==='timer') await f.poll();
    await paused(f,prior);
    const calls=f.requests.length;
    f.remote=f.local=original;
    await f.open();
    await f.poll();
    assert.equal(f.list().policy.version,prior.version+1);
    assert.equal(f.list().rows[0].analysisBlocked,true);
    await assert.rejects(f.inbox.decide({...prior.entry,action:'confirm'}));
    assert.equal(f.requests.length,calls);
    const resumed=await f.enable();
    assert.equal(resumed.version,prior.version+2);
    assert.equal(resumed.enabled,true);
    await f.poll();
    assert.equal(f.notices.length,1);
    assert.equal(f.runs.length,0);
    const [entry]=f.list().rows;
    assert.equal(entry.id,prior.entry.id);
    assert.ok(!entry.analysisBlocked);
    assert.notEqual(entry.version,prior.entry.version);
    const analyze=()=>f.inbox.decide({...entry,action:'confirm'});
    const results=await Promise.allSettled([analyze(),analyze()]);
    assert.equal(results.filter(result=>result.status==='fulfilled').length,1);
    const until=Date.now()+4000;
    while(f.engine.hasActiveWork() && Date.now()<until) await nextTurn();
    assert.deepEqual(f.runs,[[f.project,'manager','read']]);
    assert.equal(f.list().rows[0].state,'confirmed');
  });

test('旧轮询的慢响应不能撤销另一窗口重新确认的公开 PR',async t=>{
  const f=await fixture(t),prior=await f.seed();
  const second=f.anotherWindow();
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.remote=other;
  f.hold=async()=>{started.resolve();await release.promise;};
  const reading=f.poll();
  try {
    await Promise.race([started.promise,reading.then(()=>assert.fail('未进入预期的读取'))]);
    f.hold=null;
    f.remote=original;
    const change=(operation,version,extra={})=>second.control({project:f.project,operation,version,...extra});
    const stopped=await change('pause',prior.version);
    const {token}=await change('preview',stopped.version,{publicURL:url,filters});
    const current=await change('save',stopped.version,{token,confirmed:true});
    release.resolve();
    await reading;
    assert.equal(f.saved().version,current.version);
    assert.equal(f.saved().enabled,1);
    assert.equal(f.list().policy.message,'');
    assert.equal(f.notices.length,1);
    assert.equal(f.runs.length,0);
  } finally {release.resolve();await reading;}
});

test('仅对本批仍待处理的事件提醒，其他窗口忽略新项后旧待办不得补数',async t=>{
  const f=await fixture(t),prior=await f.seed(),second=f.anotherWindow();
  assert.ok(f.queue.discard(prior.notice));
  f.comments.push({id:82,body:'private-filter · 新讨论'},{id:83,body:'private-filter · priority'});
  await f.poll();
  const notice=f.queue.pending.get(f.key);
  assert.deepEqual([notice.count,notice.high],[2,1]);
  assert.deepEqual(Object.keys(f.notices.at(-1)).sort(),['count','high','id','project']);
  const read=extra=>f.inbox.list({project:f.project,state:'pending',limit:1,
    noticeId:notice.id,noticeVersion:notice.policyVersion,...extra}).notice;
  const verify=()=>f.queue.verify({eventInbox:query=>f.inbox.list(query)},f.project,notice);
  assert.deepEqual(read(),{count:2,high:1});
  assert.equal(read({noticeVersion:notice.policyVersion+1}),undefined);
  assert.equal(read({noticeId:'not-this-batch'}),undefined);
  assert.deepEqual(await verify(),{count:2,high:1});
  const incoming=f.list().rows.filter(row=>row.id!==prior.entry.id);
  assert.equal(incoming.length,2);
  for(const priority of ['high','normal']) {
    const row=incoming.find(item=>item.priority===priority);
    await second.decide({...row,action:'dismiss'});
    const expected=priority==='high'?{count:1,high:0}:undefined;
    assert.deepEqual(read(),expected);
    assert.deepEqual(await verify(),expected);
  }
  assert.equal(f.inbox.list({project:f.project,state:'pending'}).total,1);
  assert.equal(f.queue.pending.has(f.key),false);
  assert.deepEqual(f.runs,[]);
});

test('未读批次合并时同一评论只计入当前版本，旧版本和已暂停来源不再提醒',async t=>{
  const f=await fixture(t),prior=await f.seed();
  f.comments[0].body+=' · priority';
  f.comments.push({id:82,body:'private-filter · 另一条新讨论'});
  await f.poll();
  const merged=f.queue.pending.get(f.key);
  const verify=()=>f.queue.verify({eventInbox:query=>f.inbox.list(query)},f.project,merged);
  assert.equal(f.notices.length,2);
  assert.equal(f.list().total,2);
  assert.equal(f.inbox.list({project:f.project,noticeId:prior.notice.id,noticeVersion:prior.version}).notice,undefined);
  assert.deepEqual(await verify(),{count:2,high:1});
  assert.equal(f.inbox.list({project:path.join(f.project,'other'),noticeId:merged.id,noticeVersion:prior.version}).notice,undefined);
  await f.control('pause');
  assert.equal(await verify(),undefined);
  assert.equal(f.queue.pending.size,0);
  assert.deepEqual(f.runs,[]);
});

test('公开手动同步保留未变的优先项和原提醒，仍可读入关键词外的同类事件',async t=>{
  const f=await fixture(t);
  f.comments[0].body+=' · priority';
  f.comments.push({id:82,body:'仅手动读取的讨论'});
  const {entry,notice,version}=await f.seed();
  const verify=()=>f.queue.verify({eventInbox:query=>f.inbox.list(query)},f.project,notice);
  const refresh=()=>f.inbox.refresh({project:f.project,version},{fromUI:true});
  const prior=()=>f.list().rows.find(row=>row.id===entry.id);
  assert.equal(entry.priority,'high');
  assert.deepEqual(await verify(),{count:1,high:1});
  const before=f.requests.length;
  assert.deepEqual(await refresh(),{added:1,partial:false});
  assert.deepEqual(f.requests.slice(before),['pulls/12','issues/12/comments?per_page=30','pulls/12']);
  assert.equal(f.list().total,2);
  assert.deepEqual(prior(),entry);
  assert.deepEqual(await verify(),{count:1,high:1});
  await f.poll();
  assert.deepEqual(prior(),entry);
  assert.deepEqual(await verify(),{count:1,high:1});
  assert.equal(f.notices.length,1);
  f.comments[0].body='private-filter · 远端已更新';
  await refresh();
  assert.equal(prior().priority,'normal');
  assert.equal(prior().version,entry.version+1);
  assert.equal(await verify(),undefined);
  assert.equal(f.notices.length,1);
  assert.deepEqual(f.runs,[]);
});

test('暂停的公开 PR 明确提示重新确认，不尝试手动联网或切换账号',async t=>{
  const f=await fixture(t);
  await f.seed();
  const paused=await f.control('pause'),before=f.requests.length;
  for(const fromUI of [true,false])
    await assert.rejects(f.inbox.refresh({project:f.project,version:paused.version},{fromUI}),/已暂停.*重新/);
  assert.equal(f.requests.length,before);
  assert.deepEqual(f.list().policy,paused);
  assert.equal(f.list().rows[0].analysisBlocked,true);
  assert.deepEqual(f.runs,[]);
});

test('手动同步只使用页面已核对的授权，遗漏版本或另一窗口修改订阅时不读取',async t=>{
  const f=await fixture(t);
  const project=f.project;
  const sync=version=>f.inbox.refresh({project,version},{fromUI:true});
  const {version}=await f.seed();
  const before=f.requests.length;
  for(const stale of [undefined,null,-1,String(version),0,version+1])
    await assert.rejects(sync(stale),/同步设置.*刷新/);
  assert.equal(f.requests.length,before);
  const second=f.anotherWindow();
  const preview=await second.control({project,operation:'preview',version,publicURL:url,filters:{...filters,notify:'off'}});
  const saved=await second.control({project,operation:'save',version,token:preview.token,confirmed:true});
  assert.equal(saved.version,version+1);
  const confirmed=f.requests.length;
  await assert.rejects(sync(version),/同步设置.*刷新/);
  await assert.rejects(f.inbox.refresh({project,version}),/同步设置.*刷新/);
  assert.equal(f.requests.length,confirmed);
  assert.deepEqual(await sync(saved.version),{added:0,partial:false});
  assert.deepEqual(f.requests.slice(confirmed),['pulls/12','issues/12/comments?per_page=30','pulls/12']);
  assert.equal(f.notices.length,1);
  assert.deepEqual(f.runs,[]);
});

test('旧页面的公开同步不能在重置后改用 gh，旧账号页面也不能自动切换到新公开来源',async t=>{
  const f=await fixture(t),project=f.project;
  const sync=version=>f.inbox.refresh({project,version},{fromUI:true});
  const receipt={commit:other,repository,remote:'origin',branch:'feature',baseBranch:'main',pushedAt:f.now,
    pr:{number:2,url:'https://'+repository+'/pull/2',state:'OPEN',headRefOid:other,
      headRefName:'feature',baseRefName:'main',checks:[]}};
  f.store.save({id:'previous',project,runs:[{id:'delivery',state:'completed',steps:[],gitDelivery:receipt}]});
  const reads=[];
  f.engine.gitDelivery.ghContext=async()=>({root:project,repository});
  f.engine.gitDelivery.findPR=async()=>{reads.push('pr');return receipt.pr;};
  f.engine.gitDelivery.ghCommand=async(_root,[operation,endpoint])=>{
    assert.equal(operation,'api');
    reads.push(endpoint);
    return {stdout:JSON.stringify(endpoint==='user'?{id:123,login:'fixture'}:[])};
  };
  const expected=['pr','user',...['issues/2/comments?per_page=30','pulls/2/comments?per_page=30','issues?state=open&per_page=30']
    .map(suffix=>'repos/example/scope-check/'+suffix)];
  assert.equal(f.list().policy.version,0);
  await assert.rejects(sync(undefined),/同步设置.*刷新/);
  assert.deepEqual(reads,[]);
  assert.deepEqual(await sync(0),{added:0});
  assert.deepEqual(reads,expected);
  reads.length=0;
  const {version}=await f.seed();
  const before=f.requests.length;
  await assert.rejects(sync(0),/同步设置.*刷新/);
  const reset=await f.anotherWindow().control({project,version,operation:'disable'});
  assert.equal(reset.version,version+1);
  for(const stale of [version,undefined]) await assert.rejects(sync(stale),/同步设置.*刷新/);
  assert.deepEqual(reads,[]);
  assert.equal(f.requests.length,before);
  assert.deepEqual(await sync(reset.version),{added:0});
  assert.deepEqual(reads,expected);
  assert.equal(f.requests.length,before);
  assert.deepEqual(f.runs,[]);
});

// Historical delivery events can be visible alongside an anonymous PR.
// Their row version need not change when the policy is changed elsewhere.
function deliveryEvent(f,project=f.project,id='previous') {
  const receipt={commit:other,baseCommit:original,repository,remote:'origin',branch:'feature',baseBranch:'main',pushedAt:f.now,
    pr:{number:2,url:'https://'+repository+'/pull/2',state:'OPEN',headRefOid:other,headRefName:'feature',
      baseRefName:'main',checks:[{jobId:'99',name:'prior',state:'FAILURE'}]}};
  const run={id:'delivery',state:'completed',steps:[],gitDelivery:receipt};
  const thread={id,project,runs:[run]};
  f.store.save(thread);
  assert.equal(f.inbox.observe(thread,run),1);
  const reads=[];
  f.engine.gitDelivery.ghContext=async query=>{
    reads.push(['context',query.project]);
    return {root:query.project,repository};
  };
  f.engine.gitDelivery.findPR=async context=>{reads.push(['pr',context.root]);return receipt.pr;};
  return reads;
}

const ui={fromUI:true};
const confirmRow=({project,id,version,policyVersion})=>({project,id,version,policyVersion,action:'confirm'});
async function finishAnalysis(f) {
  const until=Date.now()+4000;
  while(f.engine.hasActiveWork() && Date.now()<until) await nextTurn();
  assert.equal(f.engine.hasActiveWork(),false,'模拟分析任务未按时结束');
}

for(const all of [false,true]) test('公开页面的旧账号事件在重置后确认不能隐式访问 gh · '+(all?'全部项目':'单项目'),async t=>{
  const f=await fixture(t),reads=deliveryEvent(f);
  const query=all?{}:{project:f.project};
  const read=()=>f.inbox.list(query,ui).rows.find(row=>!row.publicPull);
  const initial=read(),policy=await f.enable(),visible=read();
  const request=confirmRow(visible);
  const before=f.requests.length;
  await assert.rejects(f.inbox.decide(request,ui),/匿名/);
  const second=f.anotherWindow();
  const reset=await second.control({project:f.project,operation:'disable',version:policy.version});
  assert.equal(read().version,visible.version);
  await assert.rejects(f.inbox.decide(request,ui),/同步设置.*刷新/);
  assert.deepEqual(reads,[]);
  assert.equal(initial.policyVersion,0);
  assert.equal(visible.policyVersion,policy.version);
  assert.equal(visible.analysisBlocked,true);
  assert.equal(read().policyVersion,reset.version);
  assert.ok(!read().analysisBlocked);
  for(const value of [undefined,null,-1,initial.policyVersion,String(reset.version),reset.version+1])
    await assert.rejects(f.inbox.decide({...request,policyVersion:value},ui),/同步设置.*刷新/);
  assert.equal(f.requests.length,before);
  assert.deepEqual(reads,[]);
  assert.deepEqual(f.runs,[]);
  await f.inbox.decide(confirmRow(read()),ui);
  await finishAnalysis(f);
  assert.deepEqual(reads.map(row=>row[0]),['context','pr','context','pr']);
  assert.deepEqual(f.runs,[[f.project,'manager','read']]);
});

test('全部项目的确认按每行原项目核对版本，初始 0 只属于未配置来源',async t=>{
  const f=await fixture(t),prior=await f.seed();
  const elsewhere=path.join(path.dirname(f.project),'elsewhere');
  fs.mkdirSync(elsewhere);
  await f.engine.setProject(elsewhere);
  const reads=deliveryEvent(f,elsewhere);
  const page=f.inbox.list({},ui);
  const account=page.rows.find(row=>row.project===elsewhere),anonymous=page.rows.find(row=>row.publicPull);
  assert.equal(account.policyVersion,0);
  assert.equal(anonymous.policyVersion,prior.version);
  assert.ok(!account.analysisBlocked && !anonymous.analysisBlocked);
  const count=f.requests.length;
  await assert.rejects(f.inbox.decide({...confirmRow(account),policyVersion:prior.version},ui),/同步设置.*刷新/);
  await assert.rejects(f.inbox.decide({...confirmRow(anonymous),policyVersion:0},ui),/同步设置.*刷新/);
  assert.equal(f.requests.length,count);
  assert.deepEqual(reads,[]);
  await f.inbox.decide(confirmRow(account),ui);
  await finishAnalysis(f);
  assert.ok(reads.length && reads.every(row=>row[1]===elsewhere));
  assert.deepEqual(f.runs,[[elsewhere,'manager','read']]);
  await f.inbox.decide(confirmRow(anonymous),ui);
  await finishAnalysis(f);
  assert.deepEqual(f.runs,[[elsewhere,'manager','read'],[f.project,'manager','read']]);
});

test('核对远端后、创建分析之前换来源仍拒绝旧确认，保留事件可忽略',async t=>{
  const f=await fixture(t),second=f.anotherWindow(),reads=deliveryEvent(f);
  const project=f.project;
  const pending=()=>f.inbox.list({project},ui).rows[0];
  const request=confirmRow(pending());
  const originalDispatch=f.engine.dispatchInbox.bind(f.engine);
  f.engine.dispatchInbox=async(...args)=>{
    const preview=await second.control({operation:'preview',project,version:0,publicURL:url,filters});
    await second.control({operation:'save',project,version:0,confirmed:true,token:preview.token});
    return originalDispatch(...args);
  };
  await assert.rejects(f.inbox.decide(request,ui),/同步设置.*刷新/);
  assert.ok(reads.length);
  assert.deepEqual(f.runs,[]);
  const entry=pending();
  assert.equal(entry.state,'pending');
  assert.equal(entry.analysisBlocked,true);
  const count=reads.length;
  await f.inbox.decide({project,id:entry.id,version:entry.version,action:'dismiss'},ui);
  assert.equal(pending().state,'dismissed');
  assert.equal(reads.length,count);
  assert.deepEqual(f.runs,[]);
});

test('回退关闭订阅时旧版手动确认不要求策略版本，不接收订阅窗口的旧指令',async t=>{
  const f=await fixture(t),reads=deliveryEvent(f);
  const old=new EventInbox(f.engine,{trial:false,publicOnly:false});
  try {
    const [row]=old.list({},ui).rows;
    assert.equal(row.policyVersion,undefined);
    const {project,id,version}=row;
    const request={project,id,version,action:'confirm'};
    await assert.rejects(old.decide({...request,policyVersion:0},ui),/同步设置.*刷新/);
    assert.deepEqual(reads,[]);
    await old.decide(request,ui);
    await finishAnalysis(f);
    assert.deepEqual(f.runs,[[f.project,'manager','read']]);
    assert.ok(reads.length);
  } finally {await old.close();}
});

test('两个窗口同时确认同一公开事件只生成一个原项目只读任务',async t=>{
  const f=await fixture(t),prior=await f.seed(),second=f.anotherWindow();
  const action={...prior.entry,action:'confirm'};
  const settled=await Promise.allSettled([f.inbox.decide(action),second.decide(action)]);
  const accepted=settled.filter(result=>result.status==='fulfilled');
  assert.equal(accepted.length,1);
  const until=Date.now()+4000;
  while((f.engine.hasActiveWork() || second.engine.hasActiveWork()) && Date.now()<until) await nextTurn();
  assert.deepEqual(f.runs,[[f.project,'manager','read']]);
  assert.equal(f.store.db.prepare('SELECT count(*) AS n FROM threads').get().n,1);
  const {threadId,runId}=accepted[0].value;
  assert.deepEqual(f.list().rows[0].task,{threadId,runId});
  const saved=f.store.readArchivedThread(threadId);
  assert.equal(saved.project,f.project);
  assert.equal(saved.runs.length,1);
  assert.equal(saved.runs[0].source.eventId,prior.entry.id);
  assert.equal(saved.runs[0].state,'completed');
  assert.equal(saved.runs[0].steps[0].access,'read');
});

test('两份 SQLite 连接读取了同一到期时间，只有先领取的一端发请求',async t=>{
  const f=await fixture(t);
  const active=await f.enable(),second=f.anotherWindow();
  const before=f.requests.length;
  let otherRead;
  // Let the other window enter after the due read and before the first
  // window writes its lease. Both run their own unmodified SQL and HTTP path.
  const next=f.inbox.nextRefresh.bind(f.inbox);
  t.mock.method(f.inbox,'nextRefresh',key=>{
    otherRead??=second.watch.tick();
    return next(key);
  });
  await f.poll();
  assert.ok(otherRead);
  await otherRead;
  assert.deepEqual(f.requests.slice(before),['pulls/12','issues/12/comments?per_page=30','pulls/12']);
  assert.equal(f.notices.length,1);
  assert.equal(f.list().total,1);
  assert.deepEqual({...f.saved()},{version:active.version,enabled:1,nextAt:f.now+15*minute});
});

for(const mode of ['timer','manual','confirm']) test('公开读取在途替换目录，迟到事件不得入箱 · '+mode,async t=>{
  const f=await fixture(t),prior=await f.seed();
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  f.hold=async()=>{started.resolve();await release.promise;};
  f.comments.push({id:82,body:'private-filter · 迟到讨论'});
  const before=f.requests.length;
  const reading=mode==='timer'?f.poll():assert.rejects(mode==='manual'?
    f.inbox.refresh({project:f.project}):f.inbox.decide({...prior.entry,action:'confirm'}));
  try {
    await Promise.race([started.promise,reading.then(()=>assert.fail('未进入预期的读取'))]);
    f.move(true);
  } finally {release.resolve();await reading;}
  await paused(f,prior);
  assert.equal(f.requests.length,before+1);
  assert.deepEqual(f.list().rows,[]);
  f.restore();
  await f.poll();
  assert.deepEqual(f.list().rows.map(row=>row.id),[prior.entry.id]);
  assert.equal(f.requests.length,before+1);
  assert.equal(f.notices.length,1);
});

for(const same of [true,false]) test('另一窗口迟到的确认失败不影响新授权 · '+(same?'相同 PR':'不同 PR'),async t=>{
  const f=await fixture(t),prior=await f.seed(),second=f.anotherWindow();
  const publicURL=same?url:url.replace('/12','/13');
  const prepare=()=>second.control({operation:'preview',publicURL,project:f.project,version:prior.version,filters});
  const save=token=>second.control({operation:'save',token,project:f.project,version:prior.version,confirmed:true});
  if(!same) {
    await assert.rejects(save((await prepare()).token));
    assert.equal(f.saved().version,prior.version);
    assert.equal(f.saved().enabled,1);
  }
  const preview=await prepare(),started=Promise.withResolvers(),release=Promise.withResolvers();
  f.remote=other;
  f.hold=async()=>{started.resolve();await release.promise;};
  const old=assert.rejects(save(preview.token));
  try {
    await Promise.race([started.promise,old.then(()=>assert.fail('未进入预期的读取'))]);
    f.hold=null;
    f.remote=original;
    const renewed=await f.enable();
    assert.equal(renewed.version,prior.version+1);
  } finally {release.resolve();await old;}
  const policy=f.list().policy;
  assert.equal(policy.enabled,true);
  assert.equal(policy.version,prior.version+1);
  assert.equal(policy.publicPull.url,url);
  assert.equal(policy.message,'');
  assert.equal(f.notices.length,1);
  assert.deepEqual(f.runs,[]);
});
