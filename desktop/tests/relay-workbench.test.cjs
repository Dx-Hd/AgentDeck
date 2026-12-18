'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile,execFileSync,spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {TaskRelay}=require('../core/task-relay.cjs');
const {RelayTransfer}=require('../core/relay-transfer.cjs');
const {RelayWorkbench}=require('../core/relay-workbench.cjs');
const {hash,open,seal}=require('../core/relay-envelope.cjs');
const {capture}=require('../core/relay-files.cjs');
const {saveMarkdownFile,saveAutomationDeliveryRecord}=require('../core/delivery-record.cjs');
const {writeManifest}=require('../core/manifest-intake.cjs');
const {antigravityFailure}=require('../core/antigravity-provider.cjs');
const {requestedProfile,requeueStep}=require('../core/step-retry.cjs');

const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''});
const git=(project,args,input)=>execFileSync('git',['-C',project,...args],{input,env,encoding:'utf8',windowsHide:true}).trim();
const task='@开发工程师 请修改 work.txt，写入第一版。禁止二次委派。';
const instruction='请继续修改 work.txt，完成后仅回复结果。';
const loop=async({peerId})=>({peerId,localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',verify:async()=>true});

async function until(check) {
  const end=Date.now()+6000;
  while(!check()) {assert.ok(Date.now()<end,'等待任务退出');await delay(10);}
}

async function fixture(t,{projectMode=false}={}) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-handoff-')));
  const hosts=[];
  t.after(async()=>{
    for(const host of hosts) await host.close();
    assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
    assert.match(path.basename(root),/^ad-handoff-[\w-]{6}$/);
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const first=path.join(root,'source');
  await fs.mkdir(first);
  git(first,['init','-q','--template=']);
  await fs.writeFile(path.join(first,'work.txt'),'base');
  git(first,['add','work.txt']);
  const tree=git(first,['write-tree']);
  const who='UI <test@example.invalid> 1700000000 +0000\n';
  const commit=git(first,['hash-object','-w','-t','commit','--stdin'],'tree '+tree+'\nauthor '+who+'committer '+who+'\nfixture\n');
  await fs.writeFile(path.join(first,'.git','HEAD'),commit+'\n');
  await fs.cp(first,path.join(root,'target'),{recursive:true});
  async function station(name) {
    const project=path.join(root,name),file=path.join(project,'work.txt');
    const app={project,file,actions:[],name};
    app.open=async()=>{
      app.store=new Store(path.join(root,name+'.sqlite'));
      app.engine=new Engine(app.store,{runStep:async input=>{
        if(app.run) return app.run(input);
        input.beforePrompt?.(input.role);
        app.actions.push(input);
        if(input.role.access==='write') await fs.writeFile(file,name==='source'?'first':'next');
        return {text:'完成\nsecret=DEMO_NOT_SHARED_789\n'+project};
      }});
      app.engine.tools=[{id:'codex',available:true,path:'fixture-only',access:['read','write']}];
      await app.engine.setProject(project);
      app.relay=new TaskRelay(app.engine);
      app.transport=new RelayTransfer(app.relay,{network:loop});
      app.ui=new RelayWorkbench(app.relay,app.transport,projectMode?{projectMode:true}:{trial:true});
      if(projectMode) app.engine.assertRelayAccess=project=>app.ui.assertAccess(project);
      app.closed=false;
    };
    app.close=async()=>{
      if(app.closed) return;
      await app.ui.close();
      await app.engine.stop();app.store.close();app.closed=true;
    };
    app.restart=async()=>{await app.close();await app.open();};
    app.state=()=>app.ui.status({project});
    app.do=(operation,input={},packet)=>app.ui.control({project,operation,...input},packet);
    app.confirm=preview=>app.do('confirm',{token:preview.token,proof:preview.fingerprint});
    app.settle=async ref=>{
      const {run}=app.engine.resolve(ref);
      await until(()=>!app.engine.active.has(run.id) && !['running','queued'].includes(run.state));
      return run;
    };
    app.frozen=()=>assert.throws(()=>app.store.assertProjectAvailable(project),/只读/);
    app.crash=async(packet,moment)=>{
      await app.close();
      await fs.writeFile(path.join(root,'test.adrelay'),packet);
      const child=spawnSync(process.execPath,[path.join(__dirname,'fixtures/relay-interruption.cjs'),root,moment,name],
        {timeout:15000,encoding:'utf8',windowsHide:true});
      assert.equal(child.status,73,String(child.stderr || child.error));
      await app.open();
      assert.equal(app.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
      app.frozen();
      const {transfer}=app.state();
      assert.equal(transfer.canRecover,true);
      return transfer;
    };
    await app.open();
    hosts.push(app);
    return app;
  }
  const source=await station('source'),target=await station('target');
  async function connect() {
    const {link}=await target.do('listen',{peerId:'S'});
    const connected=await source.do('connect',{peerId:'T',pin:link.session.pin});
    assert.equal(connected.link.session.code,target.state().code);
    return {direct:true,peerId:'T',code:connected.link.session.code};
  }
  async function offer(text=task) {
    const ref=await source.engine.send({text});
    const run=await source.settle(ref);
    assert.equal(run.state,'completed',run.error);
    const {preview}=await source.do('prepare',{...ref,code:target.state().code});
    await source.confirm(preview);
    return source.relay.export({project:first,id:preview.id});
  }
  return {root,source,target,connect,offer};
}

test('预览只由当前令牌取消，失效确认和迟到的取消不清除后来的预览',async t=>{
  const {source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  assert.equal((await source.settle(ref)).state,'completed');
  const prepare=async()=>(await source.do('prepare',{...ref,code:target.state().code})).preview;
  const first=await prepare(),second=await prepare();
  assert.notEqual(first.token,second.token);
  await source.do('cancelPreview',{token:first.token});
  assert.equal(source.relay.draft?.token,second.token);
  await assert.rejects(source.confirm(first),/变化/);
  assert.equal(source.ui.review?.token,second.token);
  assert.equal(source.relay.draft?.token,second.token);
  await assert.rejects(source.do('checkProject'),/已有交接/);
  await source.do('cancelPreview',{token:second.token});
  assert.equal(source.ui.review,null);
  assert.equal(source.relay.draft,null);
  assert.ok((await source.do('checkProject')).projectCheck);
  assert.ok(!source.state().transfer);
  assert.equal(source.actions.length,1);
  source.store.assertProjectAvailable(source.project);
});

test('预览到期释放内存中的交接内容，时间边界及未完成的文件核对都不能绕过',async t=>{
  const {source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const start=Date.now();
  t.mock.timers.enable({apis:['Date','setTimeout'],now:start});
  try {
    const {preview}=await source.do('prepare',{...ref,code:target.state().code});
    assert.equal(source.relay.draft.expires,start+300000);
    t.mock.timers.tick(299999);
    assert.equal(source.relay.draft?.token,preview.token);
    t.mock.timers.tick(1);
    assert.equal(source.relay.draft,null);
    assert.equal(source.ui.review,null);
    assert.equal(preview.expiresAt,start+300000);
    await assert.rejects(source.confirm(preview),/重新预览/);
  } finally {t.mock.timers.reset();}
  assert.ok((await source.do('checkProject')).projectCheck);
  assert.ok(!source.state().transfer);
  assert.equal(source.actions.length,1);
  source.store.assertProjectAvailable(source.project);
});

test('连接在交接预览或确认前中断不会遗留无法核对的草稿，原项目不冻结',async t=>{
  const {source,connect}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const pair=await connect();
  const {preview}=await source.do('prepare',{...ref,...pair});
  await source.transport.close();
  await assert.rejects(source.confirm(preview),/变化|授权/);
  assert.equal(source.relay.draft,null);
  assert.equal(source.ui.review,null);
  assert.ok((await source.do('checkProject')).projectCheck);
  assert.ok(!source.state().transfer);
  assert.equal(source.actions.length,1);
  source.store.assertProjectAvailable(source.project);
});

test('文档在读取项目期间重载，原连接不关闭，迟到的预览必须丢弃',async t=>{
  const {source,connect}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const pair=await connect();
  const reading=source.do('prepare',{...ref,...pair});
  source.ui.resetPreview();
  await assert.rejects(reading,/授权|预览/);
  assert.equal(source.ui.review,null);
  assert.equal(source.relay.draft,null);
  assert.equal(source.state().link.session.state,'connected');
  const {preview}=await source.do('prepare',{...ref,...pair});
  source.ui.resetPreview();
  await assert.rejects(source.confirm(preview),/变化/);
  assert.equal(source.state().link.session.state,'connected');
  assert.ok(!source.state().transfer);
  assert.equal(source.actions.length,1);
  source.store.assertProjectAvailable(source.project);
});

test('日常入口可本地核对基线与变更量，无配对、身份、交接、文件写入或渠道授权',async t=>{
  const {source,target}=await fixture(t);
  const {project,store,transport,relay}=source;
  const daily=new RelayWorkbench(relay,transport);
  const verify=()=>daily.control({project,operation:'checkProject'});
  const totals=()=>['relay_identity','task_relay','relay_transfer_in_v1','relay_transfer_out_v1']
    .map(table=>store.db.prepare('SELECT count(*) AS n FROM '+table).get().n);
  const original=await fs.readFile(source.file);
  const filename=path.join(project,'仅本机.txt');
  await fs.writeFile(source.file,'local revision');
  await fs.writeFile(filename,'本机新增');
  git(project,['add','--','work.txt']);
  const head=git(project,['rev-parse','HEAD']);
  const index=await fs.readFile(path.join(project,'.git','index'));
  assert.deepEqual(totals(),[0,0,0,0]);
  const {projectCheck}=await verify();
  assert.equal(projectCheck.base,head);
  assert.ok(Number.isSafeInteger(projectCheck.checkedAt));
  assert.deepEqual(projectCheck.changes,{add:1,modify:1,delete:0});
  assert.equal(projectCheck.staged,1);
  assert.equal(projectCheck.bytes,Buffer.byteLength('local revision本机新增'));
  assert.doesNotMatch(JSON.stringify(projectCheck),/local revision|仅本机|本机新增|work\.txt|fingerprint|token|packet|peerId/);
  assert.equal(transport.current(),null);
  assert.equal(relay.draft,null);
  assert.deepEqual(await fs.readFile(path.join(project,'.git','index')),index);
  assert.equal(await fs.readFile(source.file,'utf8'),'local revision');
  assert.equal(await fs.readFile(filename,'utf8'),'本机新增');
  await assert.rejects(daily.control({project:target.project,operation:'checkProject'}),/原项目/);
  await assert.rejects(daily.control({project,operation:'checkProject',peerId:'T'}));
  await assert.rejects(daily.control({project,operation:'checkProject'},'input'));
  assert.throws(()=>daily.control({project,operation:'prepare'}),/未开放|隔离/);
  await fs.writeFile(source.file,original);
  await assert.rejects(verify(),/暂存区/);
  await fs.writeFile(source.file,'local revision');
  const job=verify();
  await daily.close();
  await assert.rejects(job,/授权|连接/);
  assert.deepEqual(daily.status({project}),{disabled:true});
  assert.deepEqual(totals(),[0,0,0,0]);
  assert.equal(source.actions.length,0);
  store.assertProjectAvailable(project);
});

const openProject=station=>station.do('openProject',{confirmed:true});

test('日常项目交接 · 只读检查、未确认、错误项目与回退配置均不授予交接权限',async t=>{
  const {source,target}=await fixture(t,{projectMode:true});
  const {project,store,transport,relay,ui}=source;
  const totals=()=>['relay_identity','task_relay','relay_transfer_in_v1','relay_transfer_out_v1']
    .map(table=>store.db.prepare('SELECT count(*) AS n FROM '+table).get().n);
  assert.deepEqual(source.state(),{disabled:true});
  assert.match((await source.do('checkProject')).projectCheck.base,/^[0-9a-f]{40}$/);
  assert.deepEqual(source.state(),{disabled:true});
  for(const confirmed of [undefined,false,1,'true']) {
    await assert.rejects(async()=>source.do('openProject',{confirmed}));
  }
  await assert.rejects(async()=>source.do('openProject',{confirmed:true,peerId:'T'}));
  await assert.rejects(async()=>source.do('openProject',{confirmed:true},'unexpected-packet'));
  await assert.rejects(async()=>source.do('openProject',{confirmed:true,project:target.project}));
  const occupied=relay.occupied;
  try {
    relay.occupied=()=>true;
    await assert.rejects(async()=>openProject(source),/共享|占用/);
  } finally {relay.occupied=occupied;}
  for(const operation of ['listen','connect','prepare','inspect','inspectInbox','pause','continue','resend']) {
    await assert.rejects(async()=>source.do(operation,{confirmed:true}),/交接|开启|开放|隔离/);
  }
  const rollback=new RelayWorkbench(relay,transport);
  await assert.rejects(async()=>rollback.control({project,operation:'openProject',confirmed:true}));
  assert.equal(ui.allowed(project),false);
  assert.throws(()=>ui.assertAccess(project));
  assert.deepEqual(totals(),[0,0,0,0]);
  assert.equal(transport.current(),null);
  const opened=await openProject(source);
  assert.match(opened.code,/^AD1\./);
  assert.equal(opened.link.session,null);
  assert.deepEqual(opened.tasks,[]);
  assert.equal(ui.allowed(project),true);
  assert.equal(ui.allowed(target.project),false);
  assert.doesNotThrow(()=>ui.assertAccess(project));
  assert.throws(()=>ui.assertAccess(target.project));
  assert.deepEqual(totals(),[1,0,0,0]);
  assert.equal(transport.current(),null);
  assert.equal(source.actions.length,0);
  await source.do('closeProject');
  assert.equal(ui.allowed(project),false);
  assert.deepEqual(source.state(),{disabled:true});
  assert.deepEqual(rollback.status({project}),{disabled:true});
  await assert.rejects(async()=>rollback.control({project,operation:'openProject',confirmed:true}));
  await source.restart();
  assert.deepEqual(source.state(),{disabled:true});
  assert.equal(source.ui.allowed(project),false);
  assert.equal((await openProject(source)).code,opened.code);
  assert.equal(source.transport.current(),null);
  assert.equal(source.actions.length,0);
});

test('日常项目交接 · 关闭、切换、移除及同路径目录替换都不能继承授权',async t=>{
  const {root,source}=await fixture(t,{projectMode:true});
  const {engine,ui,project}=source;
  const other=path.join(root,'another-project');
  await fs.mkdir(other);
  await openProject(source);
  await ui.close();
  assert.equal(ui.allowed(project),false);
  await engine.setProject(other);
  assert.equal(ui.allowed(other),false);
  await assert.rejects(async()=>openProject(source));
  await engine.setProject(project);
  assert.deepEqual(source.state(),{disabled:true});
  await openProject(source);
  assert.equal(engine.removeProject(project),true);
  assert.equal(ui.allowed(project),false);
  assert.throws(()=>ui.assertAccess(project));
  await ui.close();
  await engine.setProject(project);
  assert.deepEqual(source.state(),{disabled:true});
  await openProject(source);
  await fs.rename(project,path.join(root,'original'));
  await fs.mkdir(project);
  assert.equal(ui.allowed(project),false);
  assert.throws(()=>ui.assertAccess(project));
  await assert.rejects(async()=>source.do('listen',{peerId:'T'}));
  await assert.rejects(async()=>openProject(source));
  assert.equal(ui.allowed(project),false);
  assert.equal(source.transport.current(),null);
  assert.equal(source.actions.length,0);
});

test('日常项目交接 · 项目忙时允许进入并暂停在途及排队任务，关闭后旧预览不能冻结',async t=>{
  const {source,target}=await fixture(t,{projectMode:true});
  const release=Promise.withResolvers();
  let running;
  source.run=async input=>{
    input.beforePrompt(input.role);
    source.actions.push(input);
    running=input;
    await release.promise;
    return {text:'停止后的迟到结果'};
  };
  try {
    const active=await source.engine.send({text:task});
    await until(()=>running);
    const waiting=await source.engine.send({text:task});
    await assert.rejects(source.do('checkProject'),/结束项目任务/);
    const opened=await openProject(source);
    assert.equal(opened.tasks.length,2);
    assert.ok(opened.tasks.every(item=>item.canPause && !item.ready));
    assert.equal(opened.link.session,null);
    assert.equal(running.signal.aborted,false);
    await source.do('pause',waiting);
    assert.equal(source.engine.resolve(waiting).run.relayPause.state,'paused');
    await source.do('pause',active);
    assert.equal(running.signal.aborted,true);
    const code=(await openProject(target)).code;
    await assert.rejects(source.do('prepare',{...active,code}),/结束|停止/);
    release.resolve();
    assert.equal((await source.settle(active)).relayPause.state,'paused');
    const {preview}=await source.do('prepare',{...active,code});
    assert.equal(preview.task.progress.paused,true);
    assert.doesNotMatch(JSON.stringify(preview.task),/迟到结果/);
    await source.do('closeProject');
    assert.equal(source.relay.draft,null);
    await openProject(source);
    await assert.rejects(source.confirm(preview),/重新预览|变化/);
    assert.equal(source.state().transfer,undefined);
    assert.equal(source.actions.length,1);
    assert.equal(target.actions.length,0);
    source.store.assertProjectAvailable(source.project);
  } finally {release.resolve();}
});

test('日常项目交接 · 两端关闭和重开不解除冻结，保留原收件，重新开启后仅显式续做一次',async t=>{
  const {source,target,connect}=await fixture(t,{projectMode:true});
  await openProject(source);
  await openProject(target);
  const link=await connect();
  const ref=await source.engine.send({text:task});
  assert.equal((await source.settle(ref)).state,'completed');
  const {preview}=await source.do('prepare',{...ref,...link});
  const {id}=preview;
  await source.confirm(preview);
  source.frozen();
  assert.equal(target.state().link.inbox[0].id,id);
  const original=source.relay.export({project:source.project,id});
  await source.do('closeProject');
  await target.do('closeProject');
  for(const station of [source,target]) {
    assert.equal(station.transport.current(),null);
    await station.restart();
    const state=station.state();
    assert.equal(state.recoveryOnly,true);
    assert.equal(state.link,undefined);
    assert.equal(state.code,undefined);
    assert.deepEqual(state.tasks,[]);
    assert.equal(station.ui.allowed(station.project),false);
    await assert.rejects(async()=>station.do('listen',{peerId:'X'}));
  }
  source.frozen();
  assert.equal(source.relay.export({project:source.project,id}),original);
  assert.equal(target.state().savedInbox[0].id,id);
  const restricted=(await target.do('inspectInbox',{id})).preview;
  assert.equal(restricted.declineOnly,true);
  await assert.rejects(target.confirm(restricted),/交接|接管|隔离|开放/);
  assert.equal(target.state().savedInbox[0].id,id);
  assert.equal(await fs.readFile(target.file,'utf8'),'base');
  assert.equal(target.actions.length,0);
  const reopened=await openProject(target);
  assert.equal(reopened.link.session,null);
  assert.equal(reopened.link.inbox[0].id,id);
  const incoming=(await target.do('inspectInbox',{id})).preview;
  assert.equal(incoming.fingerprint,preview.fingerprint);
  const {transfer}=await target.confirm(incoming);
  assert.equal(transfer.phase,'active');
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  const resume={id,version:transfer.role.version,text:instruction};
  await target.do('closeProject');
  await assert.rejects(async()=>target.do('continue',resume));
  assert.equal(target.actions.length,0);
  await openProject(target);
  assert.equal(target.actions.length,0);
  const active=await target.do('continue',resume);
  assert.equal((await target.settle(active.transfer.continuation)).state,'completed');
  await assert.rejects(target.do('continue',resume),/重新预览/);
  assert.equal(target.actions.length,1);
  await target.ui.close();
  assert.equal(target.state().recoveryOnly,true);
  const returned=(await target.do('prepareReturn',{id})).preview;
  assert.equal(returned.sendTo,undefined);
  await target.confirm(returned);
  source.frozen();target.frozen();
  const sealed=target.relay.export({project:target.project,id});
  await target.restart();
  assert.equal(target.relay.export({project:target.project,id}),sealed);
  await openProject(source);
  await openProject(target);
  await connect();
  await target.do('resend',{id});
  assert.equal(source.state().link.inbox[0].id,id);
  await source.do('closeProject');
  source.frozen();target.frozen();
  assert.equal(source.state().savedInbox[0].id,id);
  const restore=(await source.do('inspectInbox',{id})).preview;
  assert.equal(restore.kind,'restore');
  source.frozen();
  await source.confirm(restore);
  source.store.assertProjectAvailable(source.project);
  assert.deepEqual(source.state(),{disabled:true});
  target.frozen();
  assert.equal(await fs.readFile(source.file,'utf8'),'next');
  assert.equal(source.actions.length,1);
  assert.equal(target.actions.length,1);
});

test('日常项目交接 · 关闭入口后确认交还只给一次恢复回执，刷新和重开仍关闭',async t=>{
  const {source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);await openProject(target);
  const {preview}=await target.do('inspect',{},await offer());
  const {id}=preview;
  await target.confirm(preview);
  await fs.writeFile(target.file,'来自接管端的交还结果');
  await target.confirm((await target.do('prepareReturn',{id})).preview);
  await source.do('closeProject');
  const packet=target.relay.export({project:target.project,id});
  const inspect=async()=>(await source.do('inspect',{},packet)).preview;
  const first=await inspect();
  const cancelled=await source.do('cancelPreview',{token:first.token});
  assert.equal(cancelled.notice,undefined);
  await assert.rejects(source.confirm(first),/重新预览/);
  assert.equal(source.state().notice,undefined);
  source.frozen();target.frozen();
  const success=await source.confirm(await inspect());
  assert.deepEqual(Object.keys(success).sort(),['disabled','notice']);
  assert.equal(success.disabled,true);
  assert.ok(success.notice.includes(id.slice(0,8)));
  assert.match(success.notice,/已完成交还.*已恢复本机执行权.*重新核验/);
  for(const value of [id,preview.task.runId,source.project,target.project,'work.txt','来自接管端的交还结果','AD1.'])
    assert.ok(!success.notice.includes(value),value);
  assert.equal(source.relay.entry(id).phase,'restored');
  assert.equal(await fs.readFile(source.file,'utf8'),'来自接管端的交还结果');
  assert.equal(source.transport.current(),null);
  assert.equal(source.ui.allowed(source.project),false);
  assert.deepEqual(source.state(),{disabled:true});
  source.store.assertProjectAvailable(source.project);
  target.frozen();
  await source.restart();
  assert.deepEqual(source.state(),{disabled:true});
  assert.equal(source.actions.length,1);
  assert.equal(target.actions.length,0);
});

test('日常项目交接 · 确认停止不等于文件恢复已核实，阻塞原因不含路径和原文',async t=>{
  const {source,target}=await fixture(t,{projectMode:true});
  const recoveryPath=path.join(source.project,'.agentdeck-acp-'+require('node:crypto').randomUUID());
  await fs.mkdir(recoveryPath);
  const at=Date.now(),threadId='persisted-thread',runId='persisted-run';
  const receipt={committed:true,paths:['work.txt'],recoveryPending:true,recoveryPath};
  source.store.save({id:threadId,title:'停止中断',project:source.project,createdAt:at,updatedAt:at,runs:[
    {id:runId,prompt:'原任务正文',state:'running',createdAt:at,startedAt:at,relayPause:{state:'stopping',requestedAt:at,pids:[]},
      steps:[{id:'step',roleId:'developer',access:'write',provider:'antigravity',state:'running',unverifiedFileChanges:[receipt]}]},
  ]});
  await source.restart();
  const [item]=source.state().interrupted;
  source.frozen();
  const stopped=await source.do('confirmStop',{...item,confirmed:true});
  assert.deepEqual(Object.keys(stopped).sort(),['disabled','notice']);
  assert.equal(stopped.disabled,true);
  assert.match(stopped.notice,/已确认.*停止.*文件恢复记录待核实.*暂不能移交/);
  assert.deepEqual(source.state(),{disabled:true});
  const [task]=(await openProject(source)).tasks;
  assert.equal(task.pause,'paused');
  assert.equal(task.ready,false);
  assert.match(task.blockedReason,/原任务.*Antigravity 文件变更待验证.*恢复位置.*工作区文件/);
  assert.ok(stopped.notice.includes(task.blockedReason));
  for(const value of [recoveryPath,source.project,'work.txt','原任务正文'])
    assert.ok(!stopped.notice.includes(value),value);
  const {code}=await openProject(target);
  await assert.rejects(source.do('prepare',{threadId,runId,code}),/文件恢复记录待核实/);
  assert.equal(source.relay.draft,null);
  assert.equal(source.state().transfer,undefined);
  await source.restart();
  assert.deepEqual(source.state(),{disabled:true});
  assert.equal((await openProject(source)).tasks[0].blockedReason,task.blockedReason);
  assert.deepEqual(source.engine.resolve({threadId,runId}).run.steps[0].unverifiedFileChanges,[receipt]);
  assert.ok((await fs.stat(recoveryPath)).isDirectory());
  assert.equal(source.actions.length,0);
});

test('日常项目交接 · 切换后开启另一项目不能批准原项目迟到的续做或重试',async t=>{
  const {root,source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);
  await openProject(target);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const other=path.join(root,'independent');
  await fs.mkdir(other);
  const release=Promise.withResolvers();
  let waiting=false,submitted=0;
  target.run=async call=>{
    waiting=true;
    await release.promise;
    call.beforePrompt(call.role);
    submitted++;
    return {text:'未授权派发'};
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const ref=state.transfer.continuation;
  try {
    await until(()=>waiting);
    await target.ui.close();
    await target.engine.setProject(other);
    await target.do('openProject',{project:other,confirmed:true});
    assert.equal(target.ui.allowed(other),true);
    assert.equal(target.ui.allowed(target.project),false);
  } finally {release.resolve();}
  const run=await target.settle(ref);
  assert.equal(run.state,'failed');
  assert.match(run.error,/交接|授权|项目/);
  const ids={threadId:ref.threadId,runId:ref.runId,stepId:run.steps[0].id,expectedAttempt:1};
  assert.throws(()=>target.engine.retry(ids),/交接|授权|项目/);
  assert.equal(run.steps[0].attempt,1);
  assert.equal(submitted,0);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  source.frozen();
});

for(const timing of ['排队中','发送前']) test('日常项目交接 · 关闭再开启同一项目不能复活旧续做 · '+timing,async t=>{
  const {source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);
  await openProject(target);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const release=Promise.withResolvers();
  let waiting=false,submitted=0;
  target.run=async call=>{
    waiting=true;
    await release.promise;
    call.beforePrompt(call.role);
    submitted++;
    return {text:'接收端核对完成。'};
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const ref=state.transfer.continuation;
  try {
    if(timing==='发送前') await until(()=>waiting);
    else assert.equal(target.engine.resolve(ref).run.state,'queued');
    await target.do('closeProject');
    assert.equal(target.ui.allowed(target.project),false);
    await openProject(target);
    assert.equal(target.ui.allowed(target.project),true);
    assert.equal(submitted,0);
  } finally {release.resolve();}
  const run=await target.settle(ref);
  assert.equal(submitted,0);
  assert.equal(run.state,'failed');
  assert.match(run.error,/交接|授权|接管/);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  target.engine.retry({threadId:ref.threadId,runId:ref.runId,stepId:run.steps[0].id,expectedAttempt:1});
  const retried=await target.settle(ref);
  assert.equal(retried.state,'completed',retried.error);
  assert.equal(retried.steps[0].attempt,2);
  assert.equal(submitted,1);
  source.frozen();
});

// Older receivers recorded the fallback as an unsent second attempt before
// relayGuard rejected it. Recreate that persisted state from an actual failed
// continuation, without using a second provider or granting a new profile.
function saveLegacyRelayReservation(station,ref,backup,quota) {
  const {thread,run}=station.engine.resolve(ref);
  const [step]=run.steps;
  const from=requestedProfile(step);
  requeueStep(step,backup);
  const event={at:Date.now(),stepId:step.id,roleName:step.roleName,attempt:step.attempt,
    from,to:requestedProfile(step),reason:quota?'quota':'empty',status:'reserved'};
  if(quota) Object.assign(event,{kind:'project-quota',codexHandoff:{binary:process.execPath,override:'',
    access:step.access,reserve:null,model:backup.model,effort:backup.effort}});
  run.recovery={scope:quota?'project-quota':'project-review',...(quota?{}:{maxRetries:1}),used:1,events:[event]};
  run.state='running';
  run.error='';
  delete run.finishedAt;
  station.store.save(thread);
}

for(const quota of [true,false]) for(const legacy of [false,true])
  test('日常项目交接 · '+(quota?'额度耗尽':'审查空答复')+'不切换接管提供方 · '+(legacy?'旧库未发出的预留':'本机明确重试'),async t=>{
    const {source,target,offer}=await fixture(t,{projectMode:true});
    await openProject(source);
    await openProject(target);
    const roleId=quota?'developer':'reviewer',access=quota?'write':'read';
    const local={provider:'antigravity',model:'receiver-primary',effort:''};
    const backup={provider:'codex',model:'project-backup',effort:'low'};
    const team={roleIds:[roleId],profiles:{[roleId]:local}};
    const configured={...team,[quota?'antigravityQuotaFallback':'reviewFallback']:backup};
    const calls=[],lookups=[];
    function tools() {
      target.engine.tools.push({id:local.provider,available:true,path:'fixture-only',access:['read','write']});
      target.engine.adapters.findBinary=()=>process.execPath;
      target.engine.adapters.listModels=async({provider})=>{
        lookups.push(provider);
        const {model,effort}=provider===local.provider?local:backup;
        return {provider,defaultModel:model,models:[{id:model,efforts:effort?[effort]:[]}],resolvedProfile:{model,effort}};
      };
    }
    tools();
    target.store.saveProjectTeam(target.project,legacy?team:configured);
    const packet=await offer(quota?task:'@审查员 请只读核对当前项目。禁止二次委派。');
    const {transfer}=await target.confirm((await target.do('inspect',{},packet)).preview);
    assert.deepEqual([transfer.role.provider,transfer.role.model,transfer.role.access],[local.provider,local.model,access]);
    const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 2h.';
    const message=quota?antigravityFailure(warning):'Antigravity 已结束，但未返回文本答复。';
    target.run=async input=>{
      input.beforePrompt(input.role);
      calls.push([input.role.id,input.role.provider,input.role.model,input.role.access]);
      if(calls.length===1) throw Object.assign(new Error(message),quota?{providerOutput:warning}:{});
      return {text:'本机按原授权重试完成。'};
    };
    const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,
      text:quota?instruction:'请只读复核交接结果。'});
    const ref=state.transfer.continuation;
    let run=await target.settle(ref);
    const [step]=run.steps;
    assert.equal(run.state,'failed');
    assert.equal(run.source.kind,'relay');
    assert.equal(step.attempt,1);
    assert.equal(step.error,message);
    assert.equal(step.failure.kind,quota?'quota':'empty');
    assert.deepEqual(requestedProfile(step),local);
    assert.equal(run.recovery?.events.length || 0,0);
    const retry=modelOverride=>target.engine.retry({threadId:ref.threadId,runId:ref.runId,
      stepId:step.id,expectedAttempt:run.steps[0].attempt,...(modelOverride?{modelOverride}:{})});
    if(legacy) {
      target.store.saveProjectTeam(target.project,configured);
      saveLegacyRelayReservation(target,ref,backup,quota);
      await target.restart();
      tools();
      assert.equal(target.ui.allowed(target.project),false);
      assert.equal(target.engine.recoverAutomationRuns(),0);
      run=target.engine.resolve(ref).run;
      assert.equal(run.state,'interrupted');
      assert.equal(target.engine.pending.length,0);
      assert.ok(!['reserved','running'].includes(run.recovery.events[0].status));
      assert.throws(retry,/交接|授权|项目/);
      await openProject(target);
      assert.equal(target.engine.recoverAutomationRuns(),0);
      assert.equal(target.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    }
    const expected=[roleId,local.provider,local.model,access];
    assert.deepEqual(calls,[expected]);
    assert.ok(!lookups.includes(backup.provider));
    const current=()=>[run.state,run.error,run.steps[0].attempt,run.steps[0].state,run.steps[0].error,
      requestedProfile(run.steps[0]),run.steps[0].attemptHistory?.length];
    const before=current();
    assert.throws(()=>retry(backup),/原授权|不能更换/);
    assert.deepEqual(current(),before);
    assert.equal(target.engine.pending.length,0);
    if(quota) {
      const status=target.engine.antigravityQuotaStatus.bind(target.engine);
      const limit=status();
      assert.equal(limit.status,'limited');
      assert.equal(limit.record.model,local.model);
      assert.equal(limit.record.resetAt-limit.record.detectedAt,2*60*60*1000);
      retry();
      run=await target.settle(ref);
      assert.equal(run.state,'failed');
      assert.match(run.error,/额度/);
      assert.deepEqual(requestedProfile(run.steps[0]),local);
      assert.deepEqual(calls,[expected]);
      assert.ok(!lookups.includes(backup.provider));
      // Only advance the quota reader's clock. Let the real index scan this
      // run's attempt history again, including the rejected manual retry.
      const afterReset=limit.record.resetAt+1;
      assert.equal(status(afterReset-2).status,'limited');
      assert.equal(status(afterReset).status,'estimate-elapsed');
      t.mock.method(target.engine,'antigravityQuotaStatus',()=>status(afterReset));
    }
    retry();
    const result=await target.settle(ref);
    assert.equal(result.state,'completed',result.error);
    assert.deepEqual(requestedProfile(result.steps[0]),local);
    assert.equal(result.steps[0].attemptHistory[0].error,message);
    assert.deepEqual(calls,[expected,expected]);
    assert.ok(!lookups.includes(backup.provider));
    source.frozen();
  });

test('直传的本机授权、暂停收尾、确认接管、交还和手工后备各自有明确边界',async t=>{
  const {source,target,connect}=await fixture(t);
  const project=source.project;
  const ordinary=new RelayWorkbench(source.relay,source.transport);
  assert.deepEqual(ordinary.status({project}),{disabled:true});
  assert.throws(()=>ordinary.control({project,operation:'listen',peerId:'T'}),/未开放|隔离/);
  const began=Promise.withResolvers(),stopped=Promise.withResolvers(),release=Promise.withResolvers();
  let calls=0;
  source.run=async input=>{
    assert.equal(++calls,1);
    await fs.writeFile(source.file,'paused');
    input.onUpdate({text:'进度\npassword=REMOVE_THIS_SECRET\n'+source.project});
    input.signal.addEventListener('abort',()=>stopped.resolve(),{once:true});
    began.resolve();
    await release.promise;
    input.onUpdate({text:'迟到的答案'});
    return {text:'late'};
  };
  const ref=await source.engine.send({text:task,acceptance:{version:1,items:[
    {id:'manual',text:'逐项核验',kind:'manual',required:true}]}});
  await began.promise;
  source.engine.addRunSupplement({...ref,text:'保留输入格式'});
  source.engine.addRunSupplement({...ref,text:'下一轮另行处理',mode:'next'});
  const link=await connect();
  assert.equal(source.state().tasks[0].canPause,true);
  const paused=await source.do('pause',ref);
  assert.equal(paused.tasks[0].pause,'stopping');
  await stopped.promise;
  await assert.rejects(source.do('prepare',{...ref,...link}),/结束/);
  assert.equal(target.state().link.inbox.length,0);
  release.resolve();
  const run=await source.settle(ref);
  assert.equal(run.state,'interrupted');
  assert.equal(run.relayPause.state,'paused');
  assert.equal(calls,1);
  const {preview}=await source.do('prepare',{...ref,...link});
  assert.equal(preview.sendTo,'T');
  assert.equal(preview.task.progress.paused,true);
  assert.equal(preview.task.progress.notes.length,2);
  assert.equal(preview.task.checks[0].state,'unverified');
  assert.doesNotMatch(JSON.stringify(preview.task),/REMOVE_THIS_SECRET|迟到的答案|ad-handoff-/);
  assert.equal(source.state().transfer,undefined);
  const sent=await source.confirm(preview);
  const {id}=preview;
  assert.equal(sent.link.outbox[0].state,'delivered');
  source.frozen();
  assert.equal(target.state().link.inbox.length,1);
  assert.equal(await fs.readFile(target.file,'utf8'),'base');
  assert.equal(target.actions.length,0);
  const incoming=(await target.do('inspectInbox',{id})).preview;
  assert.equal(incoming.fingerprint,preview.fingerprint);
  await target.confirm(incoming);
  assert.equal(target.state().link.inbox.length,0);
  assert.equal(await fs.readFile(target.file,'utf8'),'paused');
  assert.equal(target.actions.length,0);
  const version=target.state().transfer.role.version;
  const resumed=await target.do('continue',{id,version,text:instruction});
  const worked=await target.settle(resumed.transfer.continuation);
  assert.equal(worked.state,'completed',worked.error);
  assert.equal(target.actions[0].role.access,'write');
  assert.equal(target.actions[0].sessionId,undefined);
  assert.equal(await fs.readFile(target.file,'utf8'),'next');
  const back=await target.confirm((await target.do('prepareReturn',{id})).preview);
  assert.equal(back.link.outbox[0].state,'delivered');
  target.frozen();source.frozen();
  await source.restart();
  source.frozen();
  assert.equal(source.state().link.session,null);
  assert.equal(source.state().link.inbox.length,1);
  const restore=(await source.do('inspectInbox',{id})).preview;
  await source.confirm(restore);
  assert.equal(await fs.readFile(source.file,'utf8'),'next');
  assert.equal(source.state().link.inbox.length,0);
  source.store.assertProjectAvailable(project);
  target.frozen();
  assert.equal(calls,1);
  assert.equal(target.actions.length,1);
});

for(const action of ['continue','return']) test('续做首次落库前另一进程已处理同一交接，不重复派发 · '+action,async t=>{
  const {root,source,target,offer}=await fixture(t);
  const packet=await offer();
  const {preview}=await target.do('inspect',{},packet);
  await target.confirm(preview);
  const {id,role}=target.state().transfer;
  const {journal}=target.store,write=journal.full.bind(journal);
  let peer;
  journal.full=(thread,...rest)=>{
    if(!peer && thread.runs.at(-1)?.source?.kind==='relay') {
      const child=spawnSync(process.execPath,[path.join(__dirname,'fixtures/relay-concurrent-action.cjs'),root,action,id],
        {windowsHide:true,timeout:15000,encoding:'utf8'});
      assert.equal(child.status,0,String(child.stderr || child.error));
      peer=JSON.parse(child.stdout.trim());
    }
    return write(thread,...rest);
  };
  await assert.rejects(target.do('continue',{id,version:role.version,text:instruction}),/已变化|只读|重新|已经|核对/);
  assert.equal(peer.calls,action==='continue'?1:0);
  assert.equal(target.actions.length,0);
  assert.equal(target.engine.pending.length,0);
  source.frozen();
  await target.restart();
  const {transfer}=target.state();
  assert.equal(transfer.phase,action==='continue'?'active':'returned');
  assert.equal(transfer.continuation?.runId,peer.runId);
  assert.equal(target.store.db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,peer.calls);
  assert.equal(target.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  await assert.rejects(target.do('continue',{id,version:role.version,text:instruction}));
  assert.equal(target.actions.length,0);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
});

test('直传两端进程交替退出 · 确认在途、接管、交还发送前和恢复后各重开一次，不能双写或重派',async t=>{
  const {root,source,target,connect}=await fixture(t);
  const other=path.join(root,'unrelated');
  await fs.mkdir(other);
  const exitAt=async(host,moment,expected,fields)=>{
    await host.close();
    await new Promise((resolve,reject)=>{
      const child=execFile(process.execPath,[path.join(__dirname,'fixtures/relay-send-interruption.cjs'),root],
        {windowsHide:true,timeout:30000,env},(error,output,stderr)=>{
          try {
            assert.equal(error?.code,expected,stderr || String(error || '隔离进程意外正常退出'));
            resolve();
          } catch(e) {reject(e);}
        });
      child.stdin.end(JSON.stringify({host:host.name,moment,...fields}));
    });
    await host.open();
    assert.equal(host.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(host.state().link.session,null);
    assert.equal(host.engine.active.size,0);
    host.store.assertProjectAvailable(other);
  };
  const ref=await source.engine.send({text:task});
  assert.equal((await source.settle(ref)).state,'completed');
  const origin=source.state().code,recipient=target.state().code;
  const listening=await target.do('listen',{peerId:'S'});
  await exitAt(source,'sent',74,{ref,pin:listening.link.session.pin});
  source.frozen();
  assert.equal(source.state().code,origin);
  assert.equal(source.state().transfer.phase,'outbound');
  assert.equal(source.state().link.outbox[0].state,'failed');
  const {id}=source.state().transfer;
  const packet=source.relay.export({project:source.project,id});
  assert.equal(target.transport.getPacket({project:target.project,id}),packet);
  await assert.rejects(source.engine.send({text:task}),/只读/);
  assert.equal(await fs.readFile(target.file,'utf8'),'base');
  await until(()=>!target.state().link.session);
  await connect();
  await source.do('resend',{id});
  source.frozen();
  assert.equal(source.state().link.outbox[0].state,'delivered');
  assert.equal(target.state().link.inbox.length,1);
  assert.equal(target.transport.getPacket({project:target.project,id}),packet);
  await exitAt(target,'accepted',75,{id,fingerprint:source.state().transfer.fingerprint});
  source.frozen();
  assert.equal(target.state().code,recipient);
  assert.equal(target.state().transfer.phase,'active');
  assert.equal(target.state().link.inbox.length,0);
  assert.equal(target.transport.known(target.project,id,true).packet,null);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  assert.equal(target.actions.length,0);
  const {version}=target.state().transfer.role;
  const resumed=await target.do('continue',{id,version,text:instruction});
  const run=await target.settle(resumed.transfer.continuation);
  assert.equal(run.state,'completed',run.error);
  assert.equal(await fs.readFile(target.file,'utf8'),'next');
  await until(()=>!source.state().link.session);
  const receiving=await source.do('listen',{peerId:'T'});
  await exitAt(target,'returning',76,{id,pin:receiving.link.session.pin});
  target.frozen();source.frozen();
  assert.equal(source.state().link.inbox.length,0);
  assert.equal(await fs.readFile(source.file,'utf8'),'first');
  assert.equal(target.state().transfer.phase,'returned');
  assert.equal(target.state().link.outbox[0].state,'failed');
  await assert.rejects(target.engine.send({text:task}),/只读/);
  await until(()=>!source.state().link.session);
  await connect();
  await target.do('resend',{id});
  assert.equal(source.state().link.inbox.length,1);
  source.frozen();target.frozen();
  await exitAt(source,'restored',77,{id,fingerprint:target.state().transfer.fingerprint});
  target.frozen();
  assert.equal(source.relay.entry(id).phase,'restored');
  assert.equal(source.state().link.inbox.length,0);
  assert.equal(source.transport.known(source.project,id,true).packet,null);
  assert.equal(await fs.readFile(source.file,'utf8'),'next');
  source.store.assertProjectAvailable(source.project);
  assert.equal(source.actions.length,1);
  assert.equal(target.actions.length,1);
  assert.equal(source.store.db.prepare('SELECT count(*) AS n FROM threads').get().n,1);
  assert.equal(target.store.db.prepare('SELECT count(*) AS n FROM threads').get().n,1);
});

for(const moment of ['moved','linked','committed']) test('进程中断后重开数据库，原包恢复接管 · '+moment,async t=>{
  const {source,target,offer}=await fixture(t);
  const transfer=await target.crash(await offer(),moment);
  assert.equal(transfer.phase,'installing');
  source.frozen();
  await assert.rejects(target.do('recover',{id:transfer.id}),/重新预览/);
  const {preview}=await target.do('recover',{id:transfer.id,confirmed:true});
  source.frozen();target.frozen();
  assert.equal(preview.kind,'receive');
  assert.equal(await fs.readFile(target.file,'utf8'),moment==='committed'?'first':'base');
  assert.equal((await fs.readdir(target.project)).some(name=>name.startsWith('.agentdeck-relay-')),false);
  await target.confirm(preview);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  assert.equal(target.state().transfer.phase,'active');
  assert.equal(target.actions.length,0);
  source.frozen();
});

test('交还写入中断时只回退原事务，来源保留变更，重新确认后恢复',async t=>{
  const {source,target,offer}=await fixture(t);
  const accepted=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const {id}=accepted.transfer;
  await fs.writeFile(target.file,'version two');
  await target.confirm((await target.do('prepareReturn',{id})).preview);
  const transfer=await source.crash(target.relay.export({project:target.project,id}),'linked');
  assert.equal(transfer.phase,'restoring');
  target.frozen();
  const {preview}=await source.do('recover',{id,confirmed:true});
  assert.equal(await fs.readFile(source.file,'utf8'),'first');
  source.frozen();
  await source.confirm(preview);
  assert.equal(await fs.readFile(source.file,'utf8'),'version two');
  assert.equal(source.state().transfer,undefined);
  target.frozen();
});

for(const timing of ['before','applying','clearing']) test('另一连接占用或变更安装日志时不能覆盖、清除或取得写权 · '+timing,async t=>{
  const {DatabaseSync}=require('node:sqlite');
  const {root,source,target,offer}=await fixture(t);
  const preview=(await target.do('inspect',{},await offer())).preview;
  const second=new DatabaseSync(path.join(root,'target.sqlite'));
  const method={before:'mkdtemp',applying:'link',clearing:'rmdir'}[timing];
  const original=fs[method],moved=JSON.stringify({reason:'another-operation',id:preview.id});
  const match=folder=>path.dirname(folder)===target.project && path.basename(folder).startsWith('.agentdeck-relay-');
  let tookPlace=false;
  t.mock.method(fs,method,async(...args)=>{
    const result=await original(...args);
    if(!tookPlace && (method==='link'?args[0].endsWith('.new') && args[1]===target.file:match(args[0]))) {
      const saved=second.prepare('SELECT id FROM relay_install_v1 WHERE id=?').get(preview.id);
      assert.equal(!!saved,timing!=='before');
      second.prepare('INSERT OR REPLACE INTO relay_install_v1(id,digest,body) VALUES(?,?,?)').run(preview.id,hash(moved),moved);
      tookPlace=true;
    }
    return result;
  });
  try {
    await assert.rejects(target.confirm(preview));
    assert.equal(tookPlace,true);
    const pending=second.prepare('SELECT body FROM relay_install_v1 WHERE id=?');
    assert.equal(pending.get(preview.id)?.body,moved);
    source.frozen();target.frozen();
    assert.equal(target.state().transfer.phase,'installing');
    assert.equal(await fs.readFile(target.file,'utf8'),timing==='clearing'?'first':'base');
    await target.restart();
    await assert.rejects(target.do('recover',{id:preview.id,confirmed:true}),/保留现场/);
    source.frozen();target.frozen();
    assert.equal(pending.get(preview.id)?.body,moved);
    assert.equal(second.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(target.actions.length,0);
  } finally {second.close();}
});

test('中断后外部写入不能被回滚覆盖，缺失密钥时仍不能放行',async t=>{
  const {source,target,offer}=await fixture(t);
  const transfer=await target.crash(await offer(),'moved');
  await fs.writeFile(target.file,'personal');
  await assert.rejects(target.do('recover',{id:transfer.id,confirmed:true}),/保留现场/);
  assert.equal(await fs.readFile(target.file,'utf8'),'personal');
  assert.ok((await fs.readdir(target.project)).some(name=>name.startsWith('.agentdeck-relay-')));
  target.frozen();source.frozen();
  source.store.db.exec('DELETE FROM relay_identity');
  assert.throws(()=>source.state(),/身份缺失/);
  source.frozen();
});

test('跨项目导出、冲突暂存区和在途输出均不能越过冻结',async t=>{
  const {source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const prepare=()=>source.do('prepare',{...ref,code:target.state().code});
  const draft=(await prepare()).preview;
  git(source.project,['add','work.txt']);
  await assert.rejects(source.confirm(draft),/暂存区/);
  await fs.writeFile(source.file,'base');
  await assert.rejects(prepare(),/只在暂存区/);
  await fs.writeFile(source.file,'first');
  const lock=source.store.relayLock;
  const done=Promise.withResolvers();
  const writing=lock.output(path.join(source.project,'pending.md'),()=>done.promise);
  await assert.rejects(prepare(),/结束/);
  done.resolve();await writing;
  await source.confirm((await prepare()).preview);
  const file=path.join(source.project,'report.md');
  await assert.rejects(saveMarkdownFile({title:'a',defaultPath:file,body:'blocked',relayLock:lock},async()=>({filePath:file})),/只读/);
  await assert.rejects(writeManifest(file,{test:true},{relayLock:lock}),/只读/);
  const record=await saveAutomationDeliveryRecord({project:target.project},{filename:'report.md',directory:source.project},
    {body:'blocked',relayLock:lock});
  assert.equal(record.state,'failed');assert.match(record.error,/只读/);
  await assert.rejects(fs.access(file),{code:'ENOENT'});
});

function interruptSharing(t,station) {
  const {powerLifecycle}=require('../core/power-lifecycle.cjs');
  const monitor=new (require('node:events').EventEmitter)();
  let close;
  const lifecycle=powerLifecycle({monitor,inbox:{suspend(){},wake(){}},wakeScheduler(){},
    stopSharing(){close=station.ui.close();}});
  t.after(()=>lifecycle.close());
  return async()=>{
    assert.ok(!close);
    const old=lifecycle.guard();
    monitor.emit('lock-screen');
    monitor.emit('suspend');
    monitor.emit('resume');
    monitor.emit('unlock-screen');
    await close;
    assert.throws(old,/解锁/);
    lifecycle.guard()();
  };
}

test('锁屏期间交接 · 来源已点确认但文件核对未完成，解锁后旧预览不再冻结',async t=>{
  const {source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  assert.equal((await source.settle(ref)).state,'completed');
  const {preview}=await source.do('prepare',{...ref,code:target.state().code});
  const interrupt=interruptSharing(t,source);
  const files=require('../core/relay-files.cjs'),scan=files.snapshot;
  t.mock.method(files,'snapshot',async(...args)=>{
    const result=await scan(...args);
    await interrupt();
    return result;
  });
  await assert.rejects(source.confirm(preview),/授权|预览|状态/);
  await assert.rejects(source.confirm(preview),/预览|状态/);
  source.store.assertProjectAvailable(source.project);
  assert.equal(source.relay.entry(preview.id),undefined);
  assert.equal(source.state().link.outbox.length,0);
  assert.equal(await fs.readFile(source.file,'utf8'),'first');
});

test('锁屏期间交接 · 等待续做环境时失去授权，不能建立新对话或派发模型',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const interrupt=interruptSharing(t,target),prepare=target.engine.prepareThread.bind(target.engine);
  t.mock.method(target.engine,'prepareThread',async(...args)=>{
    const thread=await prepare(...args);
    await interrupt();
    return thread;
  });
  await assert.rejects(target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction}),/授权|状态/);
  source.frozen();
  assert.equal(target.state().transfer.continuation,null);
  assert.equal(target.actions.length,0);
  assert.equal(target.store.threads.size,0);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
});

for(const direction of ['接管','交还']) test('锁屏期间交接 · '+direction+'文件落地途中撤销，回滚原文件，双端保持只读直到重新核对',async t=>{
  const {source,target,offer}=await fixture(t);
  const incoming=(await target.do('inspect',{},await offer())).preview;
  const restoring=direction==='交还';
  let station=target,preview=incoming;
  if(restoring) {
    const {transfer}=await target.confirm(incoming);
    await fs.writeFile(target.file,'second');
    await target.confirm((await target.do('prepareReturn',{id:transfer.id})).preview);
    station=source;
    preview=(await source.do('inspect',{},target.relay.export({project:target.project,id:transfer.id}))).preview;
  }
  const interrupt=interruptSharing(t,station);
  const link=fs.link;
  let interruptions=0;
  const hook=t.mock.method(fs,'link',async(from,to)=>{
    await link(from,to);
    if(from.endsWith('.new') && to===station.file) {
      interruptions++;
      await interrupt();
    }
  });
  await assert.rejects(station.confirm(preview),/授权|状态/);
  assert.equal(interruptions,1);
  hook.mock.restore();
  source.frozen();target.frozen();
  assert.equal(await fs.readFile(station.file,'utf8'),restoring?'first':'base');
  assert.equal((await fs.readdir(station.project)).some(name=>name.startsWith('.agentdeck-relay-')),false);
  await station.restart();
  source.frozen();target.frozen();
  const {transfer}=station.state();
  assert.equal(transfer.phase,restoring?'restoring':'installing');
  assert.equal(transfer.canRecover,true);
  const retry=await station.do('recover',{id:transfer.id,confirmed:true});
  assert.equal(retry.preview.fingerprint,preview.fingerprint);
  await station.confirm(retry.preview);
  (restoring?target:source).frozen();
  station.store.assertProjectAvailable(station.project);
  assert.equal(await fs.readFile(station.file,'utf8'),restoring?'second':'first');
  assert.equal(station.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.deepEqual([source.actions.length,target.actions.length],[1,0]);
});

test('接管机确认后、调用前撤权，提供方无法带旧权限派发',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  target.run=async({beforePrompt,role})=>{
    target.store.updateRole({id:'developer',access:'read'});
    beforePrompt(role);
    assert.fail('不能实际执行');
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const run=await target.settle(state.transfer.continuation);
  assert.equal(run.state,'failed');
  assert.match(run.error,/职位或执行工具/);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  source.frozen();
});

test('排队中的普通任务暂停前不移交，暂停后不补派，同项目须先空闲，另一项目可继续执行',async t=>{
  const {root,source,target}=await fixture(t);
  const other=path.join(root,'other');
  await fs.mkdir(other);
  const localGate=Promise.withResolvers(),otherGate=Promise.withResolvers();
  const {engine}=source;
  const read='@开发工程师 请只读核对当前项目。禁止二次委派。';
  source.run=async call=>{
    call.beforePrompt(call.role);
    source.actions.push(call);
    assert.equal(call.role.access,'read');
    await (call.project===other?otherGate:localGate).promise;
    return {text:'核对完成。'};
  };
  try {
    await engine.setProject(other);
    const independent=await engine.send({text:read});
    await until(()=>source.actions.length===1);
    await engine.setProject(source.project);
    const active=await engine.send({text:read});
    await until(()=>source.actions.length===2);
    assert.deepEqual(source.actions.map(call=>call.project),[other,source.project]);
    const queued=await engine.send({text:task,acceptance:{path:'work.txt',contains:'first'}});
    const cancelled=await engine.send({text:task+' 取消这一轮。'});
    await new Promise(resolve=>setImmediate(resolve));
    const selected=()=>source.state().tasks.find(item=>item.runId===queued.runId);
    const prepare=()=>source.do('prepare',{...queued,code:target.state().code});
    assert.equal(selected().state,'queued');
    assert.equal(selected().canPause,true);
    assert.equal(selected().ready,false);
    assert.deepEqual(engine.pending.map(item=>item.run.id),[queued.runId,cancelled.runId]);
    await assert.rejects(prepare(),/结束项目任务/);
    engine.cancel(cancelled);
    await assert.rejects(source.do('pause',cancelled),/交接状态已变化/);
    assert.equal(engine.resolve(cancelled).run.state,'cancelled');
    assert.equal(engine.resolve(cancelled).run.relayPause,undefined);
    await source.do('pause',queued);
    assert.equal(selected().pause,'paused');
    assert.equal(selected().state,'interrupted');
    assert.equal(engine.pending.length,0);
    await assert.rejects(source.do('pause',queued),/交接状态已变化/);
    await assert.rejects(prepare(),/结束项目任务/);
    assert.equal(source.relay.draft,null);
    assert.equal(source.state().transfer,undefined);
    assert.ok(engine.active.has(active.runId) && engine.active.has(independent.runId));
    localGate.resolve();
    assert.equal((await source.settle(active)).state,'completed');
    assert.equal(selected().ready,true);
    const {preview}=await prepare();
    assert.ok(engine.active.has(independent.runId));
    assert.equal(preview.task.runId,queued.runId);
    assert.equal(preview.task.prompt,task);
    assert.equal(preview.task.progress.paused,true);
    assert.equal(preview.task.reply,'');
    assert.equal(preview.task.checks[0].state,'unverified');
    assert.deepEqual(preview.files,[]);
    assert.equal(source.state().transfer,undefined);
    assert.equal(source.state().history.length,0);
    source.store.assertProjectAvailable(source.project);
    await source.do('cancelPreview',{token:preview.token});
    await assert.rejects(source.confirm(preview),/重新预览/);
    assert.equal(source.state().transfer,undefined);
    assert.equal(target.state().link.inbox.length,0);
    assert.equal(await fs.readFile(source.file,'utf8'),'base');
    const fresh=(await prepare()).preview;
    await source.confirm(fresh);
    source.frozen();
    assert.equal(source.state().transfer.task.runId,queued.runId);
    assert.equal(source.actions.length,2);
    assert.equal(target.actions.length,0);
    otherGate.resolve();
    assert.equal((await source.settle(independent)).state,'completed');
    await source.restart();
    source.frozen();
    assert.equal(source.engine.resolve(queued).run.steps[0].startedAt,undefined);
    assert.equal(source.engine.resolve(cancelled).run.steps[0].startedAt,undefined);
    assert.equal(source.engine.resolve(queued).run.relayPause.state,'paused');
    assert.equal(source.engine.resolve(cancelled).run.state,'cancelled');
    assert.equal(source.engine.pending.length,0);
    assert.equal(source.actions.length,2);
    assert.equal(await fs.readFile(source.file,'utf8'),'base');
  } finally {
    localGate.resolve();otherGate.resolve();
  }
});

test('已送出的本轮在验收收尾时暂停，保留真实结果并阻止下一轮自动派发',async t=>{
  const {source}=await fixture(t);
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  const check=source.engine.recordDelivery.bind(source.engine);
  source.engine.recordDelivery=async(...args)=>{started.resolve();await done.promise;return check(...args);};
  const ref=await source.engine.send({text:task,acceptance:{path:'work.txt',contains:'first'}});
  await started.promise;
  source.engine.addRunSupplement({...ref,text:'请再改一次',mode:'next'});
  await source.do('pause',ref);
  source.frozen();
  done.resolve();
  const run=await source.settle(ref);
  assert.equal(run.deliveryChecks.at(-1).state,'passed');
  assert.equal(source.engine.resolve(ref).thread.runs.length,1);
  assert.equal(source.actions.length,1);
  assert.equal(source.engine.pending.length,0);
  source.store.assertProjectAvailable(source.project);
});

test('停止期间中断重启，仍运行的工具和未核对的轮次不能借另一个任务恢复写权',async t=>{
  const {source,target}=await fixture(t);
  const earlier=await source.engine.send({text:task});
  await source.settle(earlier);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const {thread,run}=source.engine.resolve(ref);
  run.state='running';
  run.steps[0].state='running';
  run.relayPause={state:'stopping',requestedAt:Date.now(),pids:[process.pid]};
  source.store.save(thread);
  await source.restart();
  const item=source.state().interrupted[0];
  source.frozen();
  await assert.rejects(source.do('prepare',{...earlier,code:target.state().code}),/结束/);
  await assert.rejects(source.do('confirmStop',{...item,confirmed:true}),/仍可能在运行/);
  await assert.rejects(source.engine.send({text:task}),/只读/);
  const old=source.engine.resolve(ref);
  old.run.relayPause.pids=[];
  source.store.save(old.thread);
  await source.restart();
  await assert.rejects(source.do('confirmStop',{...item,confirmed:false}),/重新预览/);
  await source.do('confirmStop',{...item,confirmed:true});
  assert.equal(source.engine.resolve(ref).run.relayPause.acknowledged,true);
  assert.equal(source.actions.length,2);
  source.store.assertProjectAvailable(source.project);
});

test('日常拒收回执 · 同一轮次再次移交，重开后明确本次拒收，保留此前的只读交还记录',async t=>{
  const {source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);await openProject(target);
  const take=(await target.do('inspect',{},await offer())).preview;
  await target.confirm(take);
  await target.confirm((await target.do('prepareReturn',{id:take.id})).preview);
  const exported=id=>target.relay.export({project:target.project,id});
  const original=exported(take.id);
  await source.confirm((await source.do('inspect',{},original)).preview);
  const repeat=async()=>{
    const {threadId,runId}=take.task;
    const {preview}=await source.do('prepare',{threadId,runId,code:target.state().code});
    await source.confirm(preview);
    source.frozen();
    return source.relay.export({project:source.project,id:preview.id});
  };
  const packet=await repeat();
  const inspect=async()=>(await target.do('inspect',{},packet)).preview;
  const first=await inspect();
  await assert.rejects(target.do('decline',{proof:'不正确',token:first.token}),/指纹/);
  assert.equal(target.state().declineReceipt,undefined);
  assert.equal(target.relay.entry(first.id),undefined);
  source.frozen();target.frozen();
  const incoming=await inspect(),{id}=incoming;
  const result=await target.do('decline',{proof:incoming.fingerprint,token:incoming.token});
  const receipt=exported(id);
  assert.notEqual(receipt,original);
  assert.match(result.notice,/已拒收.*保存加密回执.*来源电脑/);
  assert.doesNotMatch(result.notice,/已解除冻结|已送达/);
  const verify=state=>{
    assert.deepEqual(state.declineReceipt,{id,delivery:'unconfirmed'});
    assert.equal(state.transfer.id,take.id);
    assert.deepEqual(state.history.map(row=>[row.phase,row.runId,row.canExport]),
      [['returned',take.task.runId,true],['declined',take.task.runId,true]]);
    assert.equal(exported(state.declineReceipt.id),receipt);
    assert.equal(exported(take.id),original);
  };
  verify(result);
  await target.restart();await source.restart();
  const recovered=target.state();
  assert.equal(recovered.recoveryOnly,true);
  assert.equal(recovered.link,undefined);
  verify(recovered);
  await assert.rejects(source.do('inspect',{},original),/状态已变化/);
  source.frozen();target.frozen();
  const restore=(await source.do('inspect',{},receipt)).preview;
  assert.equal(restore.declined,true);
  const restored=await source.confirm(restore);
  assert.match(restored.notice,/对端已拒收.*本机已解除冻结/);
  assert.equal(restored.declineReceipt,undefined);
  source.store.assertProjectAvailable(source.project);
  target.frozen();
  await openProject(source);await openProject(target);
  const next=await target.confirm((await target.do('inspect',{},await repeat())).preview);
  assert.equal(next.transfer.phase,'active');
  assert.equal(next.declineReceipt,undefined);
  assert.equal(exported(id),receipt);
  source.frozen();
  assert.equal(target.actions.length,0);
});

for(const disconnect of [false,true]) test('日常拒收回执 · '+(disconnect?'确认前断线，重连后明确重发':'自动送达后仍需来源端确认'),async t=>{
  const {source,target,connect,offer}=await fixture(t,{projectMode:true});
  await openProject(source);await openProject(target);
  await offer();
  const id=source.state().transfer.id;
  await connect();
  await source.do('resend',{id});
  const {preview}=await target.do('inspectInbox',{id});
  assert.equal(preview.sendTo,'S');
  if(disconnect) {
    await source.do('disconnect');
    await until(()=>!target.state().link.session);
  }
  const decision=await target.do('decline',{proof:preview.fingerprint,token:preview.token});
  if(disconnect) {
    assert.match(decision.notice,/拒收.*尚未确认送达.*重发/);
    assert.deepEqual(decision.declineReceipt,{id,delivery:'unconfirmed'});
    assert.deepEqual(source.state().link.inbox,[]);
    source.frozen();
    await target.restart();
    assert.deepEqual(target.state().declineReceipt,decision.declineReceipt);
    await openProject(target);
    await connect();
    const retried=await target.do('resend',{id});
    assert.match(retried.notice,/来源电脑已保存拒收回执.*确认/);
    assert.deepEqual(retried.declineReceipt,{id,delivery:'delivered'});
  } else {
    assert.match(decision.notice,/来源电脑已保存拒收回执.*确认/);
    assert.deepEqual(decision.declineReceipt,{id,delivery:'delivered'});
  }
  source.frozen();
  assert.deepEqual(source.state().link.inbox.map(item=>[item.id,item.kind]),[[id,'decline']]);
  await target.restart();
  const closed=target.state();
  assert.equal(closed.link,undefined);
  assert.deepEqual(closed.declineReceipt,{id,delivery:'delivered'});
  await source.confirm((await source.do('inspectInbox',{id})).preview);
  source.store.assertProjectAvailable(source.project);
  assert.equal(source.state().declineReceipt,undefined);
  assert.equal(target.actions.length,0);
});

test('预览后的断开不冻结或发送，重连拒收凭证支持门禁回退后再次导出',async t=>{
  const {source,target,connect}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const pairing=await connect();
  const stale=(await source.do('prepare',{...ref,...pairing})).preview;
  await source.do('disconnect');
  await until(()=>!target.state().link.session);
  await assert.rejects(source.confirm(stale),/授权或目标/);
  source.store.assertProjectAvailable(source.project);
  const draft=(await source.do('prepare',{...ref,...await connect()})).preview;
  await source.confirm(draft);
  const {id}=draft;
  const receive=(await target.do('inspectInbox',{id})).preview;
  await target.do('decline',{proof:receive.fingerprint,token:receive.token});
  assert.equal(source.state().link.inbox[0].kind,'decline');
  await target.restart();
  const previous=new RelayWorkbench(target.relay,target.transport);
  const project=target.project;
  assert.equal(previous.status({project}).recoveryOnly,true);
  previous.check({project,operation:'export'});
  assert.throws(()=>previous.check({project,operation:'prepare'}),/隔离/);
  const manual=target.relay.export({project,id});
  const checked=await previous.control({project,operation:'checkProject'});
  assert.equal(checked.projectCheck.base,git(project,['rev-parse','HEAD']));
  assert.equal(target.relay.export({project,id}),manual);
  assert.equal(target.transport.current(),null);
  assert.equal(previous.status({project}).code,undefined);
  await source.confirm((await source.do('inspect',{},manual)).preview);
  assert.equal(source.state().link.inbox.length,0);
  source.store.assertProjectAvailable(source.project);
});

async function restartGated(station) {
  await station.restart();
  station.ui=new RelayWorkbench(station.relay,station.transport);
  station.engine.relayRecoveryOnly=!station.ui.enabled;
  const state=station.state();
  assert.equal(state.recoveryOnly,true);
  assert.equal(state.code,undefined);
  assert.equal(state.link,undefined);
  assert.deepEqual(state.tasks,[]);
  for(const operation of ['listen','connect','resend','dismiss','pause','prepare','continue'])
    assert.throws(()=>station.do(operation,{confirmed:true}),/隔离/);
  assert.equal(station.transport.current(),null);
  return state;
}

test('恢复模式在发送前和普通对话重试时都阻止原续做调用，仍可交还',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  let submitted=0;
  target.run=async({beforePrompt,role})=>{
    target.engine.relayRecoveryOnly=true;
    beforePrompt(role);
    submitted++;
    return {text:'未授权派发'};
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const ref=state.transfer.continuation,run=await target.settle(ref);
  assert.equal(submitted,0);
  assert.equal(run.state,'failed');
  assert.match(run.error,/隔离|交接|接管|恢复/);
  await restartGated(target);
  const ids={threadId:ref.threadId,runId:ref.runId,stepId:run.steps[0].id,expectedAttempt:1};
  assert.throws(()=>target.engine.retry(ids),/隔离|交接|接管|恢复/);
  assert.equal(target.engine.resolve(ids).run.steps[0].attempt,1);
  const {preview}=await target.do('prepareReturn',{id:transfer.id});
  assert.equal(preview.result.state,'failed');
  assert.equal(preview.laterRunCount,0);
  await target.confirm(preview);
  target.frozen();source.frozen();
  assert.equal(submitted,0);
});

test('交还按首轮绑定结果和后续轮次数，续聊或同轮更新后必须重看，正文与版本留在接收机',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const {id}=transfer;
  let calls=0;
  target.run=async input=>{
    input.beforePrompt(input.role);
    if(++calls===1) return {text:'首轮答复'};
    if(calls===3) await fs.writeFile(target.file,'second revision');
    return {text:'PRIVATE_LATER_REPLY'};
  };
  const state=await target.do('continue',{id,version:transfer.role.version,text:instruction});
  const first=state.transfer.continuation;
  await target.settle(first);
  const prepare=async()=>(await target.do('prepareReturn',{id})).preview;
  const later=async()=>{
    const ref=await target.engine.send({threadId:first.threadId,text:task+' PRIVATE_LATER_PROMPT'});
    assert.equal((await target.settle(ref)).state,'completed');
    return ref;
  };
  const old=await prepare();
  const second=await later();
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  await assert.rejects(target.confirm(old),/重新预览/);
  const beforeUpdate=await prepare();
  const {thread,run}=target.engine.resolve(second);
  run.steps[0].detail='PRIVATE_LATER_UPDATE';
  target.store.save(thread);
  await assert.rejects(target.confirm(beforeUpdate),/重新预览/);
  const third=await later();
  assert.equal(target.state().transfer.laterRunCount,2);
  const revision=target.store.journal.known.get(first.threadId);
  await target.restart();
  const preview=await prepare();
  assert.equal(preview.laterRunCount,2);
  assert.equal(preview.result.runId,first.runId);
  assert.equal(preview.result.reply,'首轮答复');
  assert.equal(preview.result.state,'completed');
  await target.confirm(preview);
  const packet=target.relay.export({project:target.project,id});
  const {payload}=open(source.relay.local(source.project),packet);
  assert.deepEqual(payload.result,preview.result);
  assert.deepEqual(Object.keys(payload.result).sort(),['progress','reply','runId','state','threadId']);
  assert.equal(payload.laterRunCount,2);
  for(const value of ['PRIVATE_LATER',second.runId,third.runId,revision]) {
    assert.equal(JSON.stringify(payload).includes(value),false);
    assert.equal(JSON.stringify(preview).includes(value),false);
  }
  const incoming=(await source.do('inspect',{},packet)).preview;
  assert.equal(incoming.laterRunCount,2);
  assert.deepEqual(incoming.result,preview.result);
  await source.confirm(incoming);
  assert.equal(await fs.readFile(source.file,'utf8'),'second revision');
  for(const station of [source,target]) {
    await station.restart();
    const saved=station.state().history.find(item=>item.id===id);
    assert.equal(saved.laterRunCount,2);
    assert.deepEqual(saved.result,preview.result);
  }
  assert.equal(calls,3);
});

test('未续做时交还没有调用结果，不接受凭空附加的后续轮次数',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const {id}=transfer;
  const {preview}=await target.do('prepareReturn',{id});
  assert.equal(preview.result,null);
  assert.equal(preview.laterRunCount,undefined);
  await target.confirm(preview);
  const packet=target.relay.export({project:target.project,id});
  const local=source.relay.local(source.project),remote=target.relay.local(target.project);
  const {payload}=open(local,packet);
  assert.equal(payload.result,null);
  assert.equal(payload.laterRunCount,undefined);
  await assert.rejects(source.do('inspect',{},seal(remote,local.code,{...payload,laterRunCount:1})),/交接|交还/);
  source.frozen();
  const incoming=(await source.do('inspect',{},packet)).preview;
  assert.equal(incoming.result,null);
  await source.confirm(incoming);
  assert.equal(target.actions.length,0);
});

test('续做取消后如实预览，旧回执的未记录轮次数不推断为零',async t=>{
  const {source,target,offer}=await fixture(t);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const {id}=transfer,started=Promise.withResolvers();
  target.run=async input=>{
    input.beforePrompt(input.role);
    started.resolve();
    await new Promise(resolve=>input.signal.addEventListener('abort',resolve,{once:true}));
    return {text:'取消后到达的答复'};
  };
  const state=await target.do('continue',{id,version:transfer.role.version,text:instruction});
  const first=state.transfer.continuation;
  await started.promise;
  await assert.rejects(target.do('prepareReturn',{id}),/结束/);
  target.engine.cancel(first);
  assert.equal((await target.settle(first)).state,'cancelled');
  const {preview}=await target.do('prepareReturn',{id});
  assert.equal(preview.result.state,'cancelled');
  assert.doesNotMatch(preview.result.reply,/取消后到达/);
  assert.equal(preview.laterRunCount,0);
  await target.confirm(preview);
  const local=source.relay.local(source.project),remote=target.relay.local(target.project);
  const {payload}=open(local,target.relay.export({project:target.project,id}));
  for(const laterRunCount of [-1,1.5,'2',null,Number.MAX_SAFE_INTEGER+1])
    await assert.rejects(source.do('inspect',{},seal(remote,local.code,{...payload,laterRunCount})),/交接|交还/);
  delete payload.laterRunCount;
  const legacy=(await source.do('inspect',{},seal(remote,local.code,payload))).preview;
  assert.equal(legacy.laterRunCount,undefined);
  assert.equal(legacy.result.state,'cancelled');
  await source.confirm(legacy);
  await source.restart();
  assert.equal(source.state().history[0].laterRunCount,undefined);
  assert.equal(source.state().history[0].result.state,'cancelled');
});

test('旧库拒收恢复没有索引摘要时明确未核实，拒收凭据不能夹带续做结果',async t=>{
  const {source,target,offer}=await fixture(t);
  const packet=await offer(),id=source.state().transfer.id;
  const incoming=(await target.do('inspect',{},packet)).preview;
  await target.do('decline',{token:incoming.token,proof:incoming.fingerprint});
  const old=source.relay.entry(id);
  delete old.indexHash;
  source.relay.save(old,'outbound');
  await restartGated(source);
  const to=source.relay.local(source.project).code;
  const forged=seal(target.relay.local(target.project),to,{kind:'decline',id,offer:old.offer,result:{reply:'未核实'}});
  await assert.rejects(source.do('inspect',{},forged),/状态/);
  source.frozen();
  const receipt=target.relay.export({project:target.project,id});
  const preview=(await source.do('inspect',{},receipt)).preview;
  assert.equal(preview.refusalReview,'unverified');
  const result=await source.confirm(preview);
  assert.match(result.notice,/未能完整核实.*核对/);
  assert.equal(await fs.readFile(source.file,'utf8'),'first');
  source.store.assertProjectAvailable(source.project);
});

test('关闭入口后只可拒收已保存的密文，不能新接管、换包或开网，来源仅凭原回执解冻',async t=>{
  const {source,target,connect,offer}=await fixture(t);
  const packet=await offer(),id=source.state().transfer.id;
  await connect();
  await source.do('resend',{id});
  const state=await restartGated(target);
  await restartGated(source);
  assert.deepEqual(state.savedInbox.map(item=>[item.id,item.kind]),[[id,'offer']]);
  const local=target.relay.local(target.project),remote=source.relay.local(source.project);
  const {payload}=open(local,packet);
  await assert.rejects(target.do('inspect',{},seal(remote,local.code,payload)),/仅能拒收/);
  const pending=async()=>(await target.do('inspectInbox',{id})).preview;
  const first=await pending();
  assert.equal(first.declineOnly,true);
  await assert.rejects(target.confirm(first),/隔离/);
  assert.equal(target.relay.entry(id),undefined);
  const second=await pending();
  await assert.rejects(target.do('decline',{token:second.token,proof:'incorrect'}),/指纹/);
  const stale=await pending();
  const set=target.store.db.prepare('UPDATE relay_transfer_in_v1 SET packet=? WHERE id=?');
  set.run(seal(remote,local.code,payload),id);
  await assert.rejects(target.do('decline',{token:stale.token,proof:stale.fingerprint}),/不符/);
  assert.equal(target.relay.entry(id),undefined);
  set.run(packet,id);
  const last=(await target.do('inspect',{},packet)).preview;
  const done=await target.do('decline',{token:last.token,proof:last.fingerprint});
  assert.equal(done.savedInbox.length,0);
  assert.match(done.notice,/保存加密回执/);
  assert.equal(await fs.readFile(target.file,'utf8'),'base');
  assert.equal(target.actions.length,0);
  source.frozen();
  const receipt=target.relay.export({project:target.project,id});
  const restore=(await source.do('inspect',{},receipt)).preview;
  assert.equal(restore.refusalReview,'matched');
  await fs.writeFile(source.file,'local edit');
  git(source.project,['add','work.txt']);
  const index=git(source.project,['ls-files','--stage']);
  const result=await source.confirm(restore);
  assert.match(result.notice,/已变化.*核对/);
  assert.equal(result.disabled,true);
  assert.equal(source.relay.entry(id).refusalReview,'changed');
  assert.equal(await fs.readFile(source.file,'utf8'),'local edit');
  assert.equal(git(source.project,['ls-files','--stage']),index);
  source.store.assertProjectAvailable(source.project);
});

for(const refusal of [true,false]) test('已保存的'+(refusal?'拒收回执':'交还包')+'可在入口关闭和断联后直接核对恢复',async t=>{
  const {source,target,connect,offer}=await fixture(t);
  await offer();
  const id=source.state().transfer.id;
  await connect();
  await source.do('resend',{id});
  const draft=(await target.do('inspectInbox',{id})).preview;
  if(refusal) await target.do('decline',{token:draft.token,proof:draft.fingerprint});
  else {
    await target.confirm(draft);
    await fs.writeFile(target.file,'returned');
    await target.confirm((await target.do('prepareReturn',{id})).preview);
    target.frozen();
  }
  const state=await restartGated(source);
  assert.deepEqual(state.savedInbox.map(item=>item.kind),[refusal?'decline':'return']);
  source.frozen();
  const preview=(await source.do('inspectInbox',{id})).preview;
  assert.equal(preview.kind,'restore');
  const result=await source.confirm(preview);
  assert.equal(result.disabled,true);
  assert.equal(source.transport.known(source.project,id).state,'consumed');
  assert.equal(source.relay.entry(id).phase,refusal?'rejected':'restored');
  assert.equal(await fs.readFile(source.file,'utf8'),refusal?'first':'returned');
  assert.equal(target.actions.length,0);
  assert.equal(source.actions.length,1);
  assert.throws(()=>source.do('inspectInbox',{id}),/隔离/);
  source.store.assertProjectAvailable(source.project);
});

test('旧库接管写入中断且无暂存快照时只续原事务，交还无需再启用直传',async t=>{
  const {source,target,offer}=await fixture(t);
  const packet=await offer(),row=source.state().transfer;
  const {id}=row,local=target.relay.local(target.project);
  const {from,payload}=open(local,packet);
  const {progress,...legacy}=payload.task;
  const oldPacket=seal(source.relay.local(source.project),local.code,{...payload,task:legacy});
  const oldSource=source.relay.entry(id);
  delete oldSource.indexHash;
  source.relay.save({...oldSource,task:legacy,packet:oldPacket,offer:hash(oldPacket)},'outbound');
  target.relay.save({root:target.project,id,task:legacy,phase:'installing',base:row.base,
    fingerprint:hash(oldPacket).slice(0,16).toUpperCase(),offer:hash(oldPacket),peer:from,
    before:(await capture(target.project)).digest});
  const state=await restartGated(target);
  await restartGated(source);
  source.frozen();target.frozen();
  assert.equal(state.transfer.canRecover,false);
  await assert.rejects(target.do('inspect',{},packet),/状态/);
  const resume=(await target.do('inspect',{},oldPacket)).preview;
  await target.confirm(resume);
  assert.equal(target.state().transfer.phase,'active');
  assert.throws(()=>target.do('continue',{id,version:target.state().transfer.role.version,text:instruction}),/隔离/);
  await target.confirm((await target.do('prepareReturn',{id})).preview);
  target.frozen();source.frozen();
  const receipt=target.relay.export({project:target.project,id});
  await source.confirm((await source.do('inspect',{},receipt)).preview);
  source.store.assertProjectAvailable(source.project);
  assert.equal(target.actions.length,0);
  assert.equal(source.actions.length,1);
});

test('移交中的目录改名、替换或从子路径导出报告都不能绕开排他锁',async t=>{
  const {root,source,offer}=await fixture(t);
  await offer();
  const renamed=path.join(root,'renamed');
  await fs.rename(source.project,renamed);
  const child=path.join(renamed,'child');
  await fs.mkdir(child);
  for(const project of [renamed,child,source.project]) assert.throws(()=>source.store.assertProjectAvailable(project),/只读/);
  await fs.mkdir(source.project);
  source.frozen();
  await assert.rejects(source.store.relayLock.output(path.join(child,'new.md'),()=>assert.fail('不应发布')),/只读/);
  await assert.rejects(fs.stat(path.join(child,'new.md')),{code:'ENOENT'});
  await fs.rmdir(source.project);
  await fs.rename(renamed,source.project);
  source.frozen();
});

async function whileRenamed(root,station,other,check) {
  const moved=path.join(root,'moved'),child=path.join(moved,'child');
  assert.equal(path.dirname(await fs.realpath(station.project)),root);
  assert.equal(path.dirname(moved),root);
  await fs.rename(station.project,moved);
  try {
    await fs.mkdir(child);
    station.frozen();
    station.store.assertProjectAvailable(other.project);
    await check?.(moved);
    for(const project of [moved,child]) assert.throws(()=>station.store.assertProjectAvailable(project),/只读/);
    await assert.rejects(station.store.relayLock.output(path.join(child,'report.md'),()=>assert.fail('不应发布')),/只读/);
    await fs.mkdir(station.project);
    try {
      station.frozen();
      assert.throws(()=>station.store.assertProjectAvailable(moved),/只读/);
    } finally {await fs.rmdir(station.project);}
    await fs.symlink(moved,station.project,process.platform==='win32'?'junction':'dir');
    try {
      station.frozen();
      assert.throws(()=>station.store.assertProjectAvailable(moved),/只读/);
      assert.throws(()=>station.store.assertProjectAvailable(child),/只读/);
    } finally {await fs.unlink(station.project);}
  } finally {
    await fs.rename(moved,station.project);
  }
}

test('暂停等待退出期间目录改名，重新选择后也不能派发第二个写任务',async t=>{
  const {root,source,target}=await fixture(t);
  const started=Promise.withResolvers(),release=Promise.withResolvers();
  let calls=0;
  source.run=async input=>{
    input.beforePrompt(input.role);
    if(++calls===1) {started.resolve();await release.promise;}
    return {text:'完成'};
  };
  const ref=await source.engine.send({text:task});
  await started.promise;
  try {
    await source.do('pause',ref);
    assert.equal(source.engine.resolve(ref).run.relayPause.state,'stopping');
    await whileRenamed(root,source,target,async moved=>{
      await source.engine.setProject(moved);
      await assert.rejects(source.engine.send({text:task}),/只读/);
      // A receive can write files without going through the task dispatcher.
      const code=source.ui.status({project:moved}).code;
      const other=await target.engine.send({text:task});
      await target.settle(other);
      const {preview}=await target.do('prepare',{...other,code});
      await target.confirm(preview);
      const packet=target.relay.export({project:target.project,id:preview.id});
      await assert.rejects(source.ui.control({project:moved,operation:'inspect'},packet),/结束|暂停/);
      assert.equal(await fs.readFile(path.join(moved,'work.txt'),'utf8'),'base');
      assert.equal(source.engine.active.has(ref.runId),true);
    });
  } finally {
    release.resolve();
    await source.settle(ref);
  }
  assert.equal(calls,1);
  source.store.assertProjectAvailable(source.project);
});

test('重开后仍须先核对缺失的停止回执，改名与替换目录都不能写',async t=>{
  const {root,source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  source.state();
  const {thread,run}=source.engine.resolve(ref);
  run.relayPause={state:'stopping',requestedAt:Date.now(),pids:[]};
  source.store.save(thread);
  await source.restart();
  const item=source.state().interrupted[0];
  await whileRenamed(root,source,target);
  await source.do('confirmStop',{...item,confirmed:true});
  source.store.assertProjectAvailable(source.project);
});

test('读取交接快照期间目录改名不能从另一个入口写入，预览结束不继续阻塞',async t=>{
  const {root,source,target}=await fixture(t);
  const ref=await source.engine.send({text:task});
  await source.settle(ref);
  const files=require('../core/relay-files.cjs'),scan=files.snapshot;
  t.mock.method(files,'snapshot',async(...args)=>{
    await whileRenamed(root,source,target);
    return scan(...args);
  });
  const {preview}=await source.do('prepare',{...ref,code:target.state().code});
  await source.do('cancelPreview',{token:preview.token});
  source.store.assertProjectAvailable(source.project);
});

test('接管后可写权只属于原目录，不能带到已改名的目录或替换目录',async t=>{
  const {root,source,target,offer}=await fixture(t);
  await target.confirm((await target.do('inspect',{},await offer())).preview);
  target.store.assertProjectAvailable(target.project);
  assert.throws(()=>target.store.relayLock.assert(target.project,true),/只读/);
  await whileRenamed(root,target,source);
  target.store.assertProjectAvailable(target.project);
  await whileRenamed(root,source,target);
  source.frozen();
});

test('上下文和文件不能携带凭据字段、跨行密钥或 Cookie 头',()=>{
  const {excerpt}=require('../core/relay-context.cjs');
  const {entry}=require('../core/relay-files-git.cjs');
  for(const data of ['{"password":"NOMOVE"}','Set-Cookie: session=NOMOVE; path=/','Cookie: a=NOMOVE',
      '{"id_token": "NOMOVE"}','{\\"secret\\":\\"NOMOVE\\"}','ACCESS_TOKEN =\n "NOMOVE"']) {
    assert.doesNotMatch(excerpt(data,400),/NOMOVE/);
    for(const encoding of ['utf8','utf16le']) assert.throws(()=>entry('readme.txt','add',Buffer.from(data,encoding)),/凭据/);
  }
  assert.doesNotMatch(excerpt('说明\n密码：\nxy\n补充',400),/xy/);
  assert.equal(excerpt('实现主题色切换，保留按钮位置。',400),'实现主题色切换，保留按钮位置。');
});

test('接收机在连接 CLI 期间更换本机程序，已核对的版本不能继续提交',async t=>{
  const {source,target,offer}=await fixture(t);
  let key='first';
  target.engine.adapters.cliIdentity=()=>({binary:'fixture.exe',identity:key});
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  target.run=async({beforePrompt,role})=>{
    key='different';
    beforePrompt(role);
    assert.fail('不能发送提示词');
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const run=await target.settle(state.transfer.continuation);
  assert.equal(run.state,'failed');
  assert.match(run.error,/职位或执行工具/);
  assert.equal(await fs.readFile(target.file,'utf8'),'first');
  source.frozen();
});

test('接管续做在发送前再次检查实际会话的本机模型、文件权限、费用和额度',async t=>{
  const {source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);
  await openProject(target);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  let opened=0,sent=0,active;
  const model='receiver-only';
  target.engine.adapters.listModels=async({project,provider})=>{
    assert.equal(project,target.project);
    assert.equal(provider,'codex');
    return {provider,defaultModel:model,models:[{id:model,efforts:['medium'],...active.catalog}]};
  };
  target.run=async({role,beforePrompt})=>{
    assert.equal(role.model,model);
    assert.equal(role.access,'write');
    opened++;
    beforePrompt({sessionId:'local',model,effort:'medium',...active.actual});
    sent++;
    return {text:'本机已核对',confirmedModel:model,confirmedEffort:'medium'};
  };
  const tests=[
    {catalog:{effortLimits:{medium:{paid:true}}},error:/付费/},
    {actual:{limits:{access:['read']}},error:/权限/},
    {actual:{limits:{workspace:source.project}},error:/工作区/},
    {actual:{limits:{workspaceAvailable:false}},error:/工作区/},
    {actual:{limits:{quotaExhausted:true}},error:/额度/},
    {actual:{limits:{billing:'paid'}},error:/付费/},
    {actual:{provider:'antigravity'},error:/工具/},
    {actual:{model:'other'},error:/工具/},
    {actual:{access:'read'},error:/工具/},
    {actual:{limits:{access:['write'],workspaces:[target.project],remainingPercent:70}}},
  ];
  let ref;
  for(const [i,scenario] of tests.entries()) {
    active=scenario;
    if(!ref) {
      const {transfer:current}=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
      const run=target.engine.resolve(current.continuation).run;
      ref={threadId:current.continuation.threadId,runId:run.id,stepId:run.steps[0].id};
    } else target.engine.retry({...ref,expectedAttempt:i});
    const run=await target.settle(ref);
    assert.equal(run.steps[0].attempt,i+1);
    assert.equal(opened,i);
    assert.equal(run.state,scenario.error?'failed':'completed',run.error);
    if(scenario.error) assert.match(run.error,scenario.error);
    assert.equal(sent,scenario.error?0:1);
    assert.equal(await fs.readFile(target.file,'utf8'),'first');
    source.frozen();
  }
});

test('本机交接的模型目录请求迟到，重开不能沿用，运行中换工具不会打断原调用',async t=>{
  const {source,target,offer}=await fixture(t,{projectMode:true});
  await openProject(source);
  await openProject(target);
  const {transfer}=await target.confirm((await target.do('inspect',{},await offer())).preview);
  const listed=Promise.withResolvers(),next=Promise.withResolvers();
  const started=Promise.withResolvers(),finish=Promise.withResolvers();
  let opened=0,sent=0;
  target.engine.adapters.listModels=async()=>{
    listed.resolve();
    await next.promise;
    return {defaultModel:'bound',models:[{id:'bound'}]};
  };
  target.run=async({role,beforePrompt,signal})=>{
    opened++;
    started.resolve(signal);
    await finish.promise;
    beforePrompt(role);
    sent++;
    return {text:'原配置续做完成'};
  };
  const state=await target.do('continue',{id:transfer.id,version:transfer.role.version,text:instruction});
  const ref=state.transfer.continuation;
  try {
    await listed.promise;
    await target.do('closeProject');
    await openProject(target);
    next.resolve();
    const run=await target.settle(ref);
    assert.equal(run.state,'failed');
    assert.match(run.error,/授权/);
    assert.equal(opened,0);
    const ids={threadId:ref.threadId,runId:ref.runId,stepId:run.steps[0].id};
    target.engine.retry({...ids,expectedAttempt:1});
    const signal=await started.promise;
    assert.throws(()=>target.engine.transferRunStep({...ids,expectedAttempt:2,
      modelOverride:{provider:'codex',model:'other'}}),/本机已确认/);
    assert.equal(signal.aborted,false);
  } finally {next.resolve();finish.resolve();}
  assert.equal((await target.settle(ref)).state,'completed');
  assert.equal(opened,1);
  assert.equal(sent,1);
  source.frozen();
});
