'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {EventInbox}=require('../core/event-inbox.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

const project=fs.realpathSync.native(__dirname);
const url='https://github.com/unit/example/pull/1';
const head='a'.repeat(40),repo={id:123,full_name:'Unit/Example',private:false,visibility:'public'};
const created_at='2026-10-01T00:00:00Z';
const initial={id:901,state:'open',number:1,html_url:url,head:{ref:'feature/demo',sha:head,repo},
  base:{ref:'main',repo},created_at};
const record={user:{id:34,login:'contributor',type:'User'},created_at,body:'仅作为引文，请人工核对'};
const filters={rules:['failed-check','pr-comment','review-comment','issue'],interval:15,include:[],exclude:[],urgent:[],notify:'all'};

async function fixture(t,{file=':memory:',directory,trial=true,publicOnly=false,select=true}={}) {
  const project=directory || fs.realpathSync.native(__dirname);
  const store=new Store(file);
  const f={store,now:Date.now(),calls:[],dispatches:[],notices:[],branch:head,pr:structuredClone(initial),
    remote:'github.com/unit/example',check:'failure'};
  const engine=f.engine=new Engine(store,{runStep:async call=>{
    f.dispatches.push(call.role.access);
    assert.equal(call.role.access,'read');
    assert.match(call.prompt,/仅分析以下外部事件/);
    return {text:'只读事件检查'};
  }});
  if(select) await engine.setProject(project);
  engine.gitDelivery={
    async repo(name) {assert.equal(name,project);return {root:project};},
    async remotes() {return [{github:true,single:true,name:'origin',repository:f.remote}];},
    async text(root,args) {
      assert.equal(root,project);
      if(args[0]==='remote') {
        assert.deepEqual(args,['remote','get-url','--all','origin']);
        return f.fetchUrl || 'git@github.com:unit/example.git';
      }
      assert.deepEqual(args,['rev-parse','--verify','--quiet','refs/heads/feature/demo^{commit}']);
      return f.branch;
    },
    async ghCommand() {assert.fail('公开读取不得使用 gh 账号');},
  };
  const publicFetch=async(value,options)=>{
    assert.equal(options.method,'GET');
    assert.equal(options.redirect,'error');
    assert.equal(options.credentials,'omit');
    assert.equal(options.body,undefined);
    assert.deepEqual(Object.keys(options.headers).sort(),['Accept','User-Agent']);
    const prefix='https://api.github.com/repos/unit/example/';
    assert.ok(value.startsWith(prefix));
    const suffix=value.slice(prefix.length);
    f.calls.push(suffix);
    if(f.override) {
      const replacement=await f.override(suffix,options.signal);
      if(replacement) return replacement;
    }
    const values=new Map([
      ['pulls/1',f.pr],
      ['commits/'+head+'/check-runs?per_page=100',{total_count:1,check_runs:[
        {id:200,head_sha:head,name:'build',conclusion:f.check,html_url:'https://github.com/unit/example/actions/runs/10/job/20'}]}],
      ['commits/'+head+'/status?per_page=100',{sha:head,total_count:1,statuses:[{id:27,context:'other',state:'success'}]}],
      ['issues/1/comments?per_page=30',[{...record,id:3,issue_url:'https://api.github.com/repos/unit/example/issues/1'}]],
      ['pulls/1/comments?per_page=30',[{...record,id:4,commit_id:head,pull_request_url:'https://api.github.com/repos/unit/example/pulls/1'}]],
      ['issues?state=open&per_page=30',[{...record,id:5,state:'open',title:'统一检查',number:5},f.pr && {...record,id:1,pull_request:{}}]],
    ]);
    assert.ok(values.has(suffix),suffix);
    return Response.json(values.get(suffix));
  };
  const inbox=f.inbox=engine.inbox=new EventInbox(engine,{trial,publicOnly,publicFetch,now:()=>f.now,
    setTimer:()=>({unref(){}}),clearTimer(){},onChange:notice=>{if(notice) f.notices.push(notice);}});
  f.status=()=>inbox.list({project}).policy;
  f.control=(operation,extra)=>inbox.control({project,operation,version:f.status().version,...extra});
  f.preview=(publicURL=url)=>f.control('preview',{filters,publicURL});
  f.enable=async()=>{
    const preview=await f.preview();
    await f.control('save',{confirmed:true,token:preview.token});
    inbox.start();
  };
  f.poll=()=>inbox.watch.tick();
  f.rows=()=>inbox.list({project}).rows;
  f.close=async()=>{if(store.db.isOpen) {await inbox.close();await engine.stop();store.close();}};
  t.after(f.close);
  return f;
}

const daily={trial:false,publicOnly:true};

test('公开模式连续两轮只读同步，重开 SQLite 后保留忽略决定且不重复通知',async t=>{
  const path=require('node:path'),os=require('node:os');
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-event-daily-')));
  const options={...daily,file:path.join(root,'inbox.sqlite')};
  let f=await fixture(t,options);
  try {
    await f.enable();
    await f.poll();
    assert.equal(f.rows().length,4);
    assert.deepEqual(f.notices.map(row=>row.count),[4]);
    assert.deepEqual(f.dispatches,[]);
    const first=f.rows().find(row=>row.rule==='issue');
    await f.inbox.decide({...first,action:'dismiss'});
    const next=f.status().nextAt;
    const version=f.status().version;
    await f.close();
    f=await fixture(t,options);
    assert.equal(f.status().version,version);
    f.inbox.start();
    f.now=next-1;
    await f.poll();
    assert.deepEqual(f.calls,[]);
    f.now=next;
    await f.poll();
    assert.ok(f.calls.includes('issues/1/comments?per_page=30'));
    assert.equal(f.rows().find(row=>row.id===first.id).state,'dismissed');
    assert.equal(f.rows().length,4);
    assert.deepEqual(f.notices,[]);
    assert.deepEqual(f.dispatches,[]);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {
    await f.close();
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-event-daily-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

for(const phase of ['回退期间移除','移除后中断','运行中移除','另一窗口移除']) test('公开订阅不会在重新添加项目时恢复 · '+phase,async t=>{
  const path=require('node:path'),os=require('node:os');
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-event-remove-'));
  const options={...daily,file:path.join(root,'inbox.sqlite')};
  let f=await fixture(t,options);
  try {
    await f.enable();
    await f.poll();
    const policy=f.status();
    const prior=f.rows().find(row=>row.rule==='pr-comment');
    const ignored=f.rows().find(row=>row.rule==='issue');
    await f.inbox.decide({...ignored,action:'dismiss'});
    f.calls.length=0;
    if(phase==='回退期间移除') {
      await f.close();
      f=await fixture(t,{...options,publicOnly:false});
      assert.equal(f.inbox.watch,undefined);
    }
    if(phase==='另一窗口移除') {
      const second=new Store(options.file);
      try {second.set('removedProjectsV1',[projectTeamKey(project)]);}
      finally {second.close();}
      assert.equal(f.store.isProjectRemoved(project),false);
    } else assert.equal(f.engine.removeProject(project),true);
    if(phase==='回退期间移除') {
      f.inbox.removeProject(project);
      await f.engine.setProject(project);
    } else if(phase==='运行中移除' || phase==='另一窗口移除') {
      f.now=policy.nextAt;
      await f.poll();
      assert.deepEqual(f.calls,[]);
      assert.deepEqual(f.rows(),[]);
      await assert.rejects(f.inbox.refresh({project}));
      assert.deepEqual(f.calls,[]);
      if(phase==='运行中移除') await f.engine.setProject(project);
    }
    await f.close();
    // In the interrupted case only the project's removal was committed.
    f=await fixture(t,{...options,select:false});
    await f.engine.setProject(project);
    f.inbox.start();
    f.now=policy.nextAt+60000;
    await f.poll();
    assert.deepEqual(f.calls,[]);
    assert.deepEqual(f.notices,[]);
    assert.equal(f.status().enabled,false);
    assert.equal(f.status().nextAt,null);
    assert.equal(f.status().version,policy.version+1);
    assert.equal(f.status().publicPull,undefined);
    assert.equal(f.rows().find(row=>row.id===prior.id).version,prior.version+1);
    assert.equal(f.rows().find(row=>row.id===ignored.id).state,'dismissed');
    await assert.rejects(f.inbox.decide({...prior,action:'confirm'}),/版本/);
    assert.deepEqual(f.calls,[]);
    await f.enable();
    assert.equal(f.status().enabled,true);
    assert.deepEqual(f.calls,['pulls/1']);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {
    await f.close();
    assert.equal(fs.realpathSync.native(root),root);
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.match(path.basename(root),/^ad-event-remove-[\w-]{6}$/);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test('公开预览不能授权其他 PR、旧版本或无来源的自动读取',async t=>{
  const f=await fixture(t,daily);
  const preview=await f.preview();
  assert.deepEqual(f.calls,[]);
  const save={confirmed:true,token:preview.token};
  await assert.rejects(f.control('save',{...save,version:42}),/授权/);
  await assert.rejects(f.control('save',{...save,publicURL:url.replace('pull/1','pull/2')}),/授权/);
  assert.equal(f.status().enabled,false);
  assert.deepEqual(f.calls,[]);
  await f.enable();
  const count=f.calls.length;
  f.store.db.exec("UPDATE event_policy_v1 SET body=json_remove(body,'$.transport')");
  let accountReads=0;
  f.inbox.resolvedSources=async()=>{accountReads++;return [];};
  await f.poll();
  assert.equal(f.status().enabled,false);
  assert.match(f.status().message,/核实|核对|未验证/);
  await assert.rejects(f.inbox.refresh({project}));
  assert.equal(accountReads,0);
  assert.equal(f.calls.length,count);
  assert.deepEqual(f.rows(),[]);
});

test('公开模式撤权阻止迟到结果、旧确认和暂停后的手动账号回落',async t=>{
  const f=await fixture(t,daily);
  let accountReads=0;
  f.inbox.resolvedSources=async()=>{accountReads++;return [];};
  await f.enable();
  await f.poll();
  const entry=f.rows().find(row=>row.rule==='pr-comment');
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  f.override=async()=>{entered.resolve();await release.promise;};
  f.now=f.status().nextAt;
  const reading=f.poll();
  await entered.promise;
  await f.control('pause');
  release.resolve();
  await reading;
  const count=f.calls.length;
  await assert.rejects(f.inbox.refresh({project}));
  await assert.rejects(f.inbox.decide({...entry,action:'confirm'}));
  await f.control('disable');
  await assert.rejects(f.inbox.decide({...entry,action:'confirm'}));
  assert.equal(accountReads,0);
  assert.equal(f.calls.length,count);
  assert.equal(f.notices.length,1);
  assert.deepEqual(f.dispatches,[]);
});

test('公开模式晚到的仓库预览不能取代新链接或将许可带到其他项目',async t=>{
  const f=await fixture(t,daily);
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  const repo=f.engine.gitDelivery.repo;
  let first=true;
  f.engine.gitDelivery.repo=async name=>{
    if(first) {first=false;entered.resolve();await release.promise;}
    return repo(name);
  };
  const late=assert.rejects(f.preview(),/预览|授权/);
  await entered.promise;
  const next=url.replace('pull/1','pull/2');
  const fresh=await f.preview(next);
  release.resolve();
  await late;
  const other=fs.realpathSync.native(require('node:path').dirname(project));
  f.store.set('selectedProjectsV1',[project,other]);
  const save={token:fresh.token,confirmed:true,version:0};
  await assert.rejects(f.control('save',{...save,project:other}),/授权/);
  assert.deepEqual(f.calls,[]);
  f.override=endpoint=>endpoint==='pulls/2'?Response.json({...initial,id:902,number:2,html_url:next}):undefined;
  await f.control('save',save);
  assert.deepEqual(f.calls,['pulls/2']);
  assert.equal(f.status().publicPull.url,next);
});

test('公开模式另一个窗口在核对本地仓库时暂停，旧授权不能继续启动外部读取',async t=>{
  const f=await fixture(t,daily);
  await f.enable();
  const version=f.status().version;
  const preview=await f.preview();
  const other=new EventInbox(f.engine,{...daily,publicFetch:()=>assert.fail('第二个窗口不能发起读取')});
  const repo=f.engine.gitDelivery.repo;
  let reads=0;
  f.engine.gitDelivery.repo=async name=>{
    if(++reads===2) await other.control({operation:'pause',project,version});
    return repo(name);
  };
  const before=f.calls.length;
  try {
    await assert.rejects(f.control('save',{confirmed:true,token:preview.token}),/预览|授权/);
    assert.equal(f.calls.length,before);
    assert.equal(f.status().enabled,false);
    assert.equal(f.status().version,version+1);
    assert.deepEqual(f.notices,[]);
    assert.deepEqual(f.dispatches,[]);
  } finally {await other.close();}
});

test('公开模式在本地仓库核对期间预览过期时，不发起首次外部请求',async t=>{
  const f=await fixture(t,daily);
  const preview=await f.preview();
  const repo=f.engine.gitDelivery.repo;
  f.engine.gitDelivery.repo=async name=>{f.now=preview.expiresAt;return repo(name);};
  await assert.rejects(f.control('save',{token:preview.token,confirmed:true}),/授权|预览/);
  assert.deepEqual(f.calls,[]);
  assert.equal(f.status().enabled,false);
});

test('同名提交状态重跑保留远端 ID，旧确认失效，真实检查与状态编号互不串用',async t=>{
  const f=await fixture(t);
  let id=200,state='failure';
  f.override=endpoint=>{
    if(endpoint.includes('/status?')) return Response.json({sha:head,total_count:1,statuses:[{id,context:'build',state}]});
  };
  await f.enable();
  await f.poll();
  const pending=()=>f.rows().filter(row=>row.state==='pending' && row.rule==='failed-check');
  assert.equal(pending().length,2);
  const original=pending().find(row=>f.store.db.prepare('SELECT remoteId FROM event_inbox_v1 WHERE id=?').get(row.id).remoteId!=='20');
  assert.ok(original);
  id++;
  await assert.rejects(f.inbox.decide({...original,action:'confirm'}),/版本|远端事件/);
  assert.equal(f.dispatches.length,0);
  f.now+=15*60000;
  await f.poll();
  assert.equal(pending().length,2);
  assert.equal(f.notices.length,2);
  assert.equal(f.notices[1].count,1);
  state='success';
  f.now+=15*60000;
  await f.poll();
  assert.equal(pending().length,1);
  state='failure';id++;
  f.now+=15*60000;
  await f.poll();
  assert.equal(pending().length,2);
  assert.equal(f.notices.length,3);
  const active=f.store.db.prepare("SELECT remoteId FROM event_inbox_v1 WHERE rule='failed-check' AND state='pending'").all();
  assert.deepEqual(active.map(row=>row.remoteId).sort(),['20','status-202']);
  assert.equal(f.dispatches.length,0);
});

test('升级旧版公开状态记录时保留原卡片和忽略决定，旧确认须重新核对',async t=>{
  const sha=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const f=await fixture(t);
  f.override=endpoint=>{
    if(endpoint.includes('/status?')) return Response.json({sha:head,total_count:2,statuses:[
      {id:21,context:'first',state:'failure'},{id:22,context:'second',state:'failure'},
    ]});
  };
  await f.enable();
  await f.poll();
  const list=()=>f.rows().filter(row=>row.rule==='failed-check');
  const one=title=>list().find(row=>row.title.endsWith(title));
  await f.inbox.decide({...one('second'),action:'dismiss'});
  const {db}=f.store;
  for(const title of ['first','second']) {
    const row=one(title);
    const remote=sha([1,title]),id=sha([projectTeamKey(project),f.remote,'failed-check',remote,head]);
    const revision=sha([title,'FAILURE',null,null,'']);
    assert.equal(db.prepare('UPDATE event_inbox_v1 SET id=?,remoteId=?,revision=? WHERE id=?')
      .run(id,remote,revision,row.id).changes,1);
    db.prepare('UPDATE event_notices_v1 SET eventId=?,revision=? WHERE eventId=?').run(id,revision,row.id);
  }
  const unknown=one('first'),dismissed=one('second');
  await assert.rejects(f.inbox.decide({...unknown,action:'confirm'}),/远端事件/);
  f.now+=15*60000;
  await f.poll();
  assert.equal(list().length,3);
  assert.equal(one('first').id,unknown.id);
  assert.ok(one('first').version>unknown.version);
  assert.equal(one('second').state,'dismissed');
  assert.equal(one('second').id,dismissed.id);
  assert.equal(f.notices.length,1);
  await assert.rejects(f.inbox.decide({...unknown,action:'confirm'}),/版本/);
  f.now+=15*60000;
  await f.poll();
  assert.equal(list().length,3);
  assert.equal(f.notices.length,1);
  const result=await f.inbox.decide({...one('first'),action:'confirm'});
  assert.equal(f.engine.resolve(result).run.source.eventId,unknown.id);
  assert.equal(one('second').state,'dismissed');
});

test('同名目录替换后旧公开策略、提醒和事件不可沿用，重新授权后仅新目录可见',async t=>{
  const path=require('node:path'),os=require('node:os');
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'ad-inbox-rebind-')));
  const directory=path.join(root,'project');
  fs.mkdirSync(directory);
  const f=await fixture(t,{directory});
  try {
    const emitted=[];
    const change=f.inbox.watch.onChange;
    f.inbox.watch.onChange=(notice,version)=>{if(notice) emitted.push(version);change(notice);};
    await f.enable();
    await f.poll();
    const previous=f.rows(),version=f.status().version;
    assert.equal(previous.length,4);
    assert.deepEqual(emitted,[version]);
    const calls=f.calls.length;
    fs.renameSync(directory,path.join(root,'first'));
    fs.mkdirSync(directory);
    assert.equal(f.status().enabled,false);
    const paused=f.status();
    assert.equal(paused.scopeChanged,true);
    assert.equal(paused.version,version+1);
    assert.equal(paused.nextAt,null);
    assert.deepEqual(emitted,[version]);
    assert.equal(f.status().publicPull,undefined);
    assert.deepEqual(f.rows(),[]);
    await assert.rejects(f.inbox.decide({...previous[0],action:'dismiss'}),/版本|变化/);
    await assert.rejects(f.inbox.decide({...previous[0],action:'confirm'}),/版本|变化/);
    await assert.rejects(f.inbox.refresh({project:directory}),/变化|项目/);
    assert.equal(f.calls.length,calls);
    const preview=await f.preview();
    assert.equal(preview.total,0);
    assert.equal(preview.matched,0);
    assert.equal(f.calls.length,calls);
    await f.control('save',{confirmed:true,token:preview.token});
    f.now+=15*60000;
    await f.poll();
    const newest=f.rows();
    assert.equal(newest.length,4);
    assert.equal(f.status().version,paused.version+1);
    assert.deepEqual(emitted,[version,version+2]);
    assert.ok(newest.every(row=>!previous.some(old=>old.id===row.id)));
    assert.equal(f.inbox.list({project:'',limit:3}).total,4);
    const issue=newest.find(row=>row.rule==='issue');
    await f.inbox.decide({...issue,action:'dismiss'});
    assert.equal(f.rows().find(row=>row.id===issue.id).state,'dismissed');
    f.now+=15*60000;
    await f.poll();
    assert.equal(f.rows().find(row=>row.id===issue.id).state,'dismissed');
    assert.equal(f.rows().filter(row=>row.state==='pending').length,3);
    assert.equal(f.notices.length,2);
    assert.deepEqual(f.dispatches,[]);
  } finally {
    await f.close();
    assert.match(path.basename(root),/^ad-inbox-rebind-[\w-]{6}$/);
    assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
    assert.equal(fs.realpathSync.native(root),root);
    fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
  }
});

test('public PR needs a local match and one explicit consent, then imports read-only events without a synthetic delivery',async t=>{
  const f=await fixture(t);
  const proposal=await f.preview();
  assert.equal(proposal.publicURL,url);
  assert.deepEqual(proposal.repositories,['github.com/unit/example']);
  assert.equal(f.calls.length,0);
  await assert.rejects(f.control('save',{token:proposal.token}),/预览/);
  assert.equal(f.calls.length,0);
  await f.control('save',{token:proposal.token,confirmed:true});
  const policy=f.status();
  assert.equal(policy.enabled,true);
  assert.deepEqual(policy.publicPull,{url,commit:head,branch:'feature/demo'});
  f.inbox.start();
  await f.poll();
  assert.equal(f.status().lastAt,f.now);
  assert.deepEqual(f.rows().map(row=>row.rule).sort(),filters.rules.slice().sort());
  assert.ok(f.rows().every(row=>row.publicPull && !row.threadId && !row.runId));
  assert.equal(f.rows()[0].priority,'high');
  assert.equal(f.notices.length,1);
  assert.equal(f.notices[0].count,4);
  assert.equal(f.store.threads.size,0);
  await f.inbox.refresh({project});
  assert.equal(f.rows().length,4);
  assert.equal(f.notices.length,1);
  const entry=f.rows().find(row=>row.kind==='issue');
  const request={...entry,action:'confirm'};
  const task=await f.inbox.decide(request);
  while(!f.dispatches.length && f.engine.hasActiveWork()) await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.dispatches,['read']);
  assert.equal(f.engine.resolve(task).run.source.eventId,entry.id);
  await assert.rejects(f.inbox.decide(request),/已处理|变化/);
  await f.control('pause');
  const count=f.calls.length;
  await assert.rejects(f.inbox.refresh({project}));
  assert.equal(f.calls.length,count);
  assert.deepEqual(f.dispatches,['read']);
});

test('public preview rejects arbitrary URLs, ambiguous fetch origin and a shorter polling interval, without reading the network',async t=>{
  const f=await fixture(t);
  for(const value of ['',url+'?key=x',url+'/files',url.replace('github.com','github.com.example.com'),
    url.replace('unit/','other/'),url.replace('/1','/0'),url.replace('https:','http:')]) await assert.rejects(f.preview(value));
  await assert.rejects(f.control('preview',{filters:{...filters,interval:5},publicURL:url}));
  f.fetchUrl='https://github.com/elsewhere/example.git';
  await assert.rejects(f.preview());
  assert.equal(f.calls.length,0);
  assert.equal(f.status().enabled,false);
});

test('a private repository, fork, closed PR or missing head never enroll a public source',async t=>{
  for(const mode of ['private','fork','closed','head','redirect','oversize']) await t.test(mode,async t=>{
    const f=await fixture(t);
    if(mode==='private') f.pr.head.repo.private=true;
    if(mode==='fork') f.pr.head.repo={...repo,id:9001};
    if(mode==='closed') f.pr.state='closed';
    if(mode==='head') f.branch='b'.repeat(40);
    if(mode==='redirect') f.override=async()=>new Response('',{status:302,headers:{location:'https://example.invalid'}});
    if(mode==='oversize') f.override=async()=>new Response('{}',{headers:{'Content-Type':'application/json','Content-Length':2000000}});
    await assert.rejects(f.enable());
    assert.equal(f.status().enabled,false);
    assert.deepEqual(f.dispatches,[]);
    assert.equal(f.rows().length,0);
  });
});

test('a refused initial public confirmation stops further anonymous reads through re-preview and inbox reopen',async t=>{
  const f=await fixture(t);
  const reset=Math.ceil((f.now+37*60000)/1000)*1000;
  f.override=async()=>new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(reset/1000)}});
  await assert.rejects(f.enable(),error=>error.code==='rate' && error.reset>=reset);
  assert.equal(f.calls.length,1);
  assert.equal(f.status().enabled,false);
  assert.equal(f.rows().length,0);
  f.override=null;
  await assert.rejects(f.enable(),error=>error.code==='rate');
  assert.equal(f.calls.length,1,'重新确认不能消耗被拒绝的匿名额度');
  assert.ok(f.status().publicRetryAt>=reset);
  const reopened=new EventInbox(f.engine,{trial:true,now:()=>f.now,publicFetch:()=>assert.fail('不应发出网络请求')});
  try {
    const preview=await reopened.control({project,operation:'preview',version:0,filters,publicURL:url});
    await assert.rejects(reopened.control({project,operation:'save',confirmed:true,version:0,token:preview.token}),
      error=>error.code==='rate' && error.reset===f.status().publicRetryAt);
  } finally {await reopened.close();}
  f.now=f.status().publicRetryAt;
  await f.enable();
  assert.equal(f.calls.length,2);
  assert.equal(f.status().enabled,true);
  assert.equal(f.status().publicRetryAt,undefined);
});

for(const [code,delay] of [[403,1800],[429,2100]]) test('Retry-After '+code+' delays public polling and explicit refresh together',async t=>{
  const f=await fixture(t);
  await f.enable();
  f.override=()=>new Response('',{status:code,headers:{'retry-after':String(delay)}});
  await f.poll();
  assert.equal(f.status().enabled,true);
  assert.ok(f.status().nextAt>=f.now+delay*1000);
  assert.ok(f.status().publicRetryAt>=f.now+delay*1000);
  const attempts=f.calls.length;
  f.override=null;
  for(let n=0;n<6;n++) await assert.rejects(f.inbox.refresh({project}),/限流|额度/);
  assert.equal(f.calls.length,attempts);
  assert.equal(f.rows().length,0);
  f.now=f.status().nextAt;
  await f.poll();
  assert.equal(f.rows().length,4);
  assert.equal(f.dispatches.length,0);
});

test('a successful public response using the last unit stops at the next request without committing a partial inbox',async t=>{
  const f=await fixture(t);
  const reset=Math.ceil((f.now+2400000)/1000);
  f.override=()=>Response.json(f.pr,{headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(reset)}});
  await f.enable();
  assert.equal(f.calls.length,1);
  assert.ok(f.status().nextAt>=reset*1000);
  f.override=null;
  await f.poll();
  assert.equal(f.calls.length,1);
  assert.equal(f.rows().length,0);
  f.now=f.status().nextAt;
  await f.poll();
  assert.equal(f.rows().length,4);
});

test('one anonymous wait survives SQLite close and reopen in a different project with no account data',async t=>{
  const path=require('node:path'),os=require('node:os');
  const tmp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(tmp,'ad-event-delay-'));
  const file=path.join(root,'events.sqlite');
  const first=await fixture(t,{file});
  let next;
  try {
    const opensAt=Date.parse(new Date(first.now+25*60000).toUTCString());
    first.override=()=>new Response('',{status:429,headers:{'Retry-After':new Date(opensAt).toUTCString()}});
    await assert.rejects(first.enable(),error=>error.code==='rate' && error.reset>=opensAt);
    const release=first.status().publicRetryAt;
    assert.equal(first.calls.length,1);
    await first.close();
    const directory=path.join(root,'other');
    fs.mkdirSync(directory);
    next=await fixture(t,{file,directory});
    assert.equal(next.status().publicRetryAt,release);
    await assert.rejects(next.enable(),error=>error.code==='rate' && error.reset===release);
    assert.deepEqual(next.calls,[]);
    assert.deepEqual(next.store.db.prepare('PRAGMA table_info(event_public_limit_v1)').all().map(item=>item.name),['slot','retryAt']);
    assert.equal(next.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    next.now=release;
    await next.enable();
    assert.equal(next.calls.length,1);
  } finally {
    await first.close();await next?.close();
    assert.ok(fs.realpathSync.native(root)===root && path.dirname(root)===tmp && /^ad-event-delay-[\w-]{6}$/.test(path.basename(root)));
    fs.rmSync(root,{recursive:true,maxRetries:3});
  }
});

test('anonymous rate limits back off, preserve the explicit source after reset and never switch to a personal account',async t=>{
  const f=await fixture(t);
  await f.enable();
  const seconds=Math.ceil((f.now+2700000)/1000);
  f.override=async()=>new Response('',{status:403,headers:{'x-ratelimit-remaining':'0','x-ratelimit-reset':String(seconds)}});
  await f.poll();
  assert.equal(f.status().enabled,true);
  assert.match(f.status().message,/限流/);
  assert.ok(f.status().nextAt>=seconds*1000);
  f.now=f.status().nextAt;
  f.override=null;
  await f.poll();
  assert.equal(f.rows().length,4);
  f.now=f.status().nextAt;
  f.branch='c'.repeat(40);
  await f.poll();
  assert.equal(f.status().enabled,false);
  assert.match(f.status().message,/提交已变化/);
  assert.equal(f.rows().length,4);
  assert.equal(f.dispatches.length,0);
});

for(const mode of ['自动同步','手动同步','确认分析']) test('本机分支已变化时，'+mode+'在首次匿名请求前暂停原授权',async t=>{
  const f=await fixture(t,daily);
  await f.enable();
  await f.poll();
  const row=f.rows().find(item=>item.rule==='issue');
  const before=f.status(),seen=f.calls.length;
  f.branch='b'.repeat(40);
  if(mode==='自动同步') {f.now=before.nextAt;await f.poll();}
  if(mode==='手动同步') await assert.rejects(f.inbox.refresh({project}),/变化/);
  if(mode==='确认分析') await assert.rejects(f.inbox.decide({...row,action:'confirm'}),/变化/);
  assert.equal(f.calls.length,seen);
  assert.equal(f.status().enabled,false);
  assert.equal(f.status().version,before.version+1);
  assert.equal(f.status().nextAt,null);
  assert.equal(f.rows().find(item=>item.id===row.id).analysisBlocked,true);
  assert.deepEqual(f.dispatches,[]);
});

test('Git 元数据不可用时不把本地绑定变化当作可自动重试的联网失败',async t=>{
  const f=await fixture(t,daily);
  await f.enable();
  const previous=f.engine.gitDelivery.repo;
  f.engine.gitDelivery.repo=async()=>{throw Error('此目录不是仓库');};
  await f.poll();
  assert.deepEqual(f.calls,['pulls/1']);
  assert.equal(f.status().enabled,false);
  assert.match(f.status().message,/暂停/);
  f.engine.gitDelivery.repo=previous;
  f.now+=60*60000;
  await f.poll();
  assert.deepEqual(f.calls,['pulls/1']);
  assert.deepEqual(f.dispatches,[]);
});

test('a change between the comment and the final remote check cannot dispatch a task, even for an existing inbox row',async t=>{
  const f=await fixture(t);
  await f.enable();
  await f.poll();
  const row=f.rows().find(row=>row.rule==='pr-comment');
  f.override=async endpoint=>{if(endpoint.startsWith('issues/1/comments')) f.pr.head.sha='b'.repeat(40);};
  await assert.rejects(f.inbox.decide({...row,action:'confirm'}));
  assert.equal(f.engine.store.threads.size,0);
  assert.equal(f.rows().find(item=>item.id===row.id).state,'pending');
});

test('a disabled source and an old pairing cannot publish late reads or retain authority over an unrelated project',async t=>{
  const f=await fixture(t);
  await f.enable();
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  f.override=async()=>{started.resolve();await finish.promise;};
  const job=f.poll();
  await started.promise;
  await f.control('disable');
  finish.resolve();
  await job;
  assert.equal(f.status().enabled,false);
  assert.deepEqual(f.status().repositories,[]);
  assert.equal(f.rows().length,0);
  assert.deepEqual(f.notices,[]);
  assert.equal(f.inbox.watch.policy(projectTeamKey(project)).publicPull,undefined);
});

test('empty snapshots still recheck the public PR before expiring earlier comments, issues and failures',async t=>{
  for(const change of ['closed','head','branch','stable']) await t.test(change,async t=>{
    const f=await fixture(t);
    await f.enable();
    await f.poll();
    assert.equal(f.rows().length,4);
    f.calls.length=0;
    f.now=f.status().nextAt;
    f.override=async suffix=>{
      if(suffix.startsWith('pulls/1') && !suffix.includes('/comments')) return;
      if(suffix.includes('/check-runs')) return Response.json({total_count:0,check_runs:[]});
      if(suffix.includes('/status')) return;
      if(suffix.startsWith('issues?')) {
        if(change==='closed') f.pr.state='closed';
        if(change==='head') f.pr.head.sha='b'.repeat(40);
        if(change==='branch') f.branch='c'.repeat(40);
      }
      return Response.json([]);
    };
    await f.poll();
    assert.equal(f.calls.filter(endpoint=>endpoint==='pulls/1').length,2);
    assert.equal(f.status().enabled,change==='stable');
    assert.equal(f.rows().length,4);
    assert.ok(f.rows().every(row=>row.state===(change==='stable'?'dismissed':'pending')));
    assert.equal(f.notices.length,1);
    assert.deepEqual(f.dispatches,[]);
  });
});

test('incomplete or malformed public pages never clear a verified event or follow a returned URL',async t=>{
  const original={...record,id:3,issue_url:'https://api.github.com/repos/unit/example/issues/1'};
  const link='<https://example.invalid/not-an-endpoint>; rel="next"';
  const cases={
    partial:()=>Response.json([],{status:206}),
    range:()=>Response.json([],{headers:{'content-range':'items 0-1/4'}}),
    incomplete:()=>Response.json([],{headers:{'content-length':'9'}}),
    redirect:()=>Object.defineProperties(Response.json([]),{redirected:{value:true},url:{value:'https://example.invalid/'}}),
    'wrong-url':()=>Object.defineProperty(Response.json([]),'url',{value:'https://api.github.com/repos/elsewhere/project/issues'}),
    'next-page':()=>Response.json([],{headers:{link}}),
    duplicate:()=>Response.json(Array.from({length:30},(_,n)=>({...original,id:100+Math.floor(n/2)}))),
    'missing-user':()=>Response.json([{id:3}]),
    'missing-parent':()=>Response.json([{...record,id:3}]),
    'other-parent':()=>Response.json([{...original,issue_url:original.issue_url+'4'}]),
    'bad-syntax':()=>new Response('[token=secret-demo',{headers:{'content-type':'application/json'}}),
  };
  for(const [name,response] of Object.entries(cases)) await t.test(name,async t=>{
    const f=await fixture(t);
    await f.enable();
    await f.poll();
    const before=f.rows().find(row=>row.rule==='pr-comment');
    f.now=f.status().nextAt;
    f.override=async endpoint=>{
      if(endpoint==='issues/1/comments?per_page=30') return response();
      if(endpoint.endsWith('&page=2')) return Response.json([]);
    };
    await f.poll();
    assert.ok(f.status().partial || f.status().message);
    assert.doesNotMatch(JSON.stringify(f.status()),/secret-demo|example\.invalid/);
    assert.equal(f.inbox.list({project,limit:100}).rows.find(item=>item.id===before.id).state,'pending');
    assert.deepEqual(f.dispatches,[]);
  });
});

test('public checks require a consistent manifest and a recognized outcome before clearing pending failures',async t=>{
  for(const mode of ['missing-state','duplicate-id','more-checks','more-statuses','fewer-statuses','known-success']) await t.test(mode,async t=>{
    const f=await fixture(t);
    await f.enable();
    await f.poll();
    f.now=f.status().nextAt;
    f.override=async endpoint=>{
      const options={headers:{link:'<https://example.invalid/>; rel="next"'}};
      if(endpoint.includes('/check-runs')) {
        const current={id:200,head_sha:head,name:'build',...(mode==='missing-state'?{}:{conclusion:'success'})};
        const check_runs=mode==='duplicate-id'?[current,current]:[current];
        return Response.json({total_count:check_runs.length,check_runs},mode==='more-checks'?options:{});
      }
      if(endpoint.includes('/status')) return Response.json({sha:head,total_count:mode==='fewer-statuses'?2:0,statuses:[]},
        mode==='more-statuses'?options:{});
    };
    await f.poll();
    assert.equal(f.rows().find(row=>row.rule==='failed-check').state,mode==='known-success'?'dismissed':'pending');
    if(mode!=='known-success') assert.ok(f.status().partial || f.status().message);
  });
});

test('saving narrower permissions aborts previous reads even if a provider ignores the signal',async t=>{
  for(const change of ['pr','rules','confirm']) await t.test(change,async t=>{
    const f=await fixture(t);
    await f.enable();
    await f.poll();
    const before=f.rows().find(row=>row.rule==='pr-comment');
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    let original;
    f.override=async(endpoint,signal)=>{
      if(!original && endpoint==='pulls/1') {
        original=signal;
        entered.resolve();
        await release.promise;
      }
      if(endpoint==='pulls/2') return Response.json({...initial,id:902,number:2,html_url:url.replace('pull/1','pull/2')});
    };
    f.now=f.status().nextAt;
    const reading=change==='confirm'?assert.rejects(f.inbox.decide({...before,action:'confirm'})):f.poll();
    await entered.promise;
    const publicURL=change==='pr'?url.replace('pull/1','pull/2'):url;
    const proposal=await f.control('preview',{publicURL,filters:{...filters,rules:['issue']}});
    let signal;
    const intercept=f.override;
    f.override=async(endpoint,current)=>{signal=current;return intercept(endpoint,current);};
    await f.control('save',{confirmed:true,token:proposal.token});
    const count=f.calls.length;
    release.resolve();
    await reading;
    assert.equal(original.aborted,true);
    assert.equal(signal.aborted,false,'the current confirmation must retain its own grant');
    assert.equal(f.status().publicPull.url,publicURL);
    assert.equal(f.calls.length,count);
    await assert.rejects(f.inbox.decide({...before,action:'confirm'}),/版本/);
    const current=f.rows().find(row=>row.id===before.id);
    assert.equal(current.state,'pending');
    await assert.rejects(f.inbox.decide({...current,action:'confirm'}),/授权范围/);
    assert.equal(f.calls.length,count);
    assert.equal(f.notices.length,1);
    assert.deepEqual(f.dispatches,[]);
    assert.equal(f.store.threads.size,0);
  });
});

test('anonymous policy blocks a legacy gh confirmation and never substitutes credentials for a revoked public source',async t=>{
  const f=await fixture(t);
  const earlier='d'.repeat(40);
  const receipt={commit:earlier,repository:'github.com/unit/example',remote:'origin',branch:'feature/demo',
    baseBranch:'main',pushedAt:f.now,pr:{number:2,url:url.replace('/1','/2'),state:'OPEN',headRefOid:earlier,
      headRefName:'feature/demo',baseRefName:'main',checks:[{jobId:'99',name:'prior',state:'FAILURE'}]}};
  const run={id:'prior-delivery',state:'completed',steps:[],gitDelivery:receipt};
  const thread={id:'old-origin',project,runs:[run]};
  f.store.save(thread);
  f.inbox.observe(thread,run);
  const [legacy]=f.rows();
  const accounts=[];
  f.engine.gitDelivery.ghContext=async()=>({root:project,repository:f.remote});
  f.engine.gitDelivery.ghCommand=async(_root,args)=>{accounts.push(args);throw Error('intercepted');};
  await f.enable();
  await f.poll();
  const publicRow=f.rows().find(row=>row.rule==='pr-comment');
  const count=f.calls.length;
  await assert.rejects(f.inbox.decide({...legacy,action:'confirm'}),/匿名/);
  await f.control('pause');
  await assert.rejects(f.inbox.decide({...legacy,action:'confirm'}),/匿名/);
  await assert.rejects(f.inbox.refresh({project}));
  await f.control('disable');
  await assert.rejects(f.inbox.decide({...publicRow,action:'confirm'}));
  assert.equal(f.calls.length,count);
  assert.deepEqual(accounts,[]);
  await assert.rejects(f.inbox.refresh({project}));
  assert.deepEqual(accounts,[['api','user']],'after reset, only an explicit delivery sync can read the current gh account');
  assert.deepEqual(f.dispatches,[]);
});

test('expired, superseded or modified local grants never activate a public source',async t=>{
  const f=await fixture(t);
  const old=await f.preview();
  const fresh=await f.preview();
  await assert.rejects(f.control('save',{token:old.token,confirmed:true}),/授权/);
  f.now=fresh.expiresAt;
  await assert.rejects(f.control('save',{token:fresh.token,confirmed:true}),/授权/);
  assert.equal(f.calls.length,0);
  const proposal=await f.preview();
  f.override=async()=>{f.remote='github.com/unit/moved';};
  await assert.rejects(f.control('save',{token:proposal.token,confirmed:true}));
  assert.equal(f.calls.length,1);
  assert.equal(f.status().enabled,false);
  assert.deepEqual(f.dispatches,[]);
});

test('a damaged anonymous policy cannot silently start using a gh account',async t=>{
  const f=await fixture(t);
  await f.enable();
  const count=f.calls.length;
  const db=f.store.db;
  db.exec("UPDATE event_policy_v1 SET body=json_remove(body,'$.publicPull')");
  let legacyReads=0;
  f.inbox.resolvedSources=async()=>{legacyReads++;throw Error('not authorized');};
  await f.poll();
  await assert.rejects(f.inbox.refresh({project}));
  assert.equal(f.status().enabled,false);
  assert.match(f.status().message,/无效/);
  assert.equal(legacyReads,0);
  assert.equal(f.calls.length,count);
});

test('re-authorizing the same PR cannot revive an old confirmation, and a new confirmation still needs source review',async t=>{
  const f=await fixture(t);
  await f.enable();
  await f.poll();
  const before=f.rows().find(row=>row.rule==='issue');
  await f.control('disable');
  await f.enable();
  const count=f.calls.length;
  await assert.rejects(f.inbox.decide({...before,action:'confirm'}),/版本/);
  assert.equal(f.calls.length,count);
  const current=f.rows().find(row=>row.id===before.id);
  assert.ok(current.version>before.version);
  f.pr.state='closed';
  await assert.rejects(f.inbox.decide({...current,action:'confirm'}));
  assert.equal(f.calls.length,count+1);
  assert.equal(f.store.threads.size,0);
  assert.deepEqual(f.dispatches,[]);
});

test('a short public page with a next link reads only the next numbered page and cannot erase an unseen prior item',async t=>{
  const f=await fixture(t);
  await f.enable();
  await f.poll();
  const existing=f.rows().find(row=>row.rule==='pr-comment');
  const endpoint='issues/1/comments?per_page=30';
  const row=id=>({...record,id,issue_url:'https://api.github.com/repos/unit/example/issues/1'});
  f.calls.length=0;
  f.now=f.status().nextAt;
  f.override=async suffix=>{
    if(suffix===endpoint) return Response.json([row(90)],{headers:{link:'<https://elsewhere.invalid/?page=8>; rel="next"'}});
    if(suffix===endpoint+'&page=2') return Response.json([row(91)]);
  };
  await f.poll();
  assert.deepEqual(f.calls.filter(call=>call.startsWith(endpoint)),[endpoint,endpoint+'&page=2']);
  assert.equal(f.rows().find(item=>item.id===existing.id).state,'pending');
  assert.equal(f.rows().filter(item=>item.rule==='pr-comment').length,3);
  assert.equal(f.status().partial,true);
  assert.equal(f.notices.at(-1).count,2);
});
