'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {TaskRelay}=require('../core/task-relay.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');

async function workspace(context) {
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ad-relay-'));
  context.after(()=>fs.rm(folder,{recursive:true,force:true,maxRetries:3}));
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,windowsHide:true,stdio:'pipe'});
  const source=path.join(folder,'origin','shop'),target=path.join(folder,'target','shop');
  await fs.mkdir(source,{recursive:true});
  git(source,'init','-q');
  await fs.writeFile(path.join(source,'index.txt'),'base');
  git(source,'add','index.txt');
  git(source,'-c','user.name=Demo','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','commit','-qm','initial');
  git(folder,'clone','-q',source,target);
  async function station(project) {
    const app={project,calls:[]};
    const open=async()=>{
      app.store=new Store(path.join(project,'..','workspace.sqlite'));
      app.engine=new Engine(app.store,{runStep:async call=>{
        app.calls.push(call);
        call.beforePrompt?.(call.role);
        return {text:'任务结果\nsecret=DEMO_REDACTED_123456\n'+project,sessionId:'never-transfer'};
      }});
      app.engine.tools=[{id:'codex',available:true,access:['read','write'],path:'local-only'}];
      await app.engine.setProject(project);
      app.relay=new TaskRelay(app.engine);
    };
    const close=async()=>{await app.engine.stop();app.store.close();};
    app.restart=async()=>{await close();await open();};
    app.get=()=>app.relay.status({project});
    app.do=(operation,fields={},packet)=>app.relay.control({project,operation,...fields},packet);
    app.export=id=>app.relay.export({project,id});
    app.inspect=async packet=>(await app.do('inspect',{},packet)).preview;
    app.confirm=(draft,operation='confirm')=>app.do(operation,{token:draft.token,proof:draft.fingerprint});
    app.settle=async ids=>{
      const {run}=app.engine.resolve(ids);
      const end=Date.now()+6000;
      while(app.engine.active.has(run.id) || ['running','queued'].includes(run.state)) {
        assert.ok(Date.now()<end);
        await delay(10);
      }
      assert.equal(run.state,'completed',run.error);
      return run;
    };
    await open();
    return {app,close};
  }
  const first=await station(source),second=await station(target);
  const origin=first.app,peer=second.app;
  const ids=await origin.engine.send({text:'@开发工程师 请只读核对项目，禁止二次委派。'});
  await origin.settle(ids);
  const original=path.join(source,'index.txt'),copy=path.join(target,'index.txt');
  await fs.writeFile(original,'dirty original');
  const prepare=async()=>(await origin.do('prepare',{...ids,code:peer.get().code,note:'带回核对结果'})).preview;
  const offer=async()=>{
    const draft=await prepare();
    await origin.confirm(draft);
    return origin.export(draft.id);
  };
  return {origin,peer,original,copy,prepare,offer,ids,close:async()=>{await first.close();await second.close();}};
}

function exercise(name,run) {
  test(name,async context=>{
    const fixture=await workspace(context);
    try {await run(fixture);} finally {await fixture.close();}
  });
}

exercise('切换前拒绝未登记目录，断开原交接后仍须复核目标的登记状态',async({origin,peer})=>{
  const {engine,store,project}=origin;
  let closes=0;
  const options={listedOnly:true,beforeSwitch:async dir=>{
    assert.equal(dir,peer.project);
    closes++;
    store.set('selectedProjectsV1',[project]);
  }};
  await assert.rejects(engine.setProject(peer.project,options),/不在工作台列表/);
  assert.equal(closes,0);
  assert.equal(engine.project,project);
  store.set('selectedProjectsV1',[project,peer.project]);
  await assert.rejects(engine.setProject(peer.project,options),/不在工作台列表/);
  assert.equal(closes,1);
  assert.equal(engine.project,project);
  await engine.setProject(project,options);
  assert.equal(closes,1);
  store.set('selectedProjectsV1',[project,peer.project]);
  const original=peer.project+'-kept';
  await assert.rejects(engine.setProject(peer.project,{listedOnly:true,beforeSwitch:async dir=>{
    assert.equal(dir,peer.project);
    await fs.rename(dir,original);
    await fs.mkdir(dir);
  }}),/切换的项目目录已变化/);
  assert.equal(engine.project,project);
  assert.equal(await fs.readFile(path.join(original,'index.txt'),'utf8'),'base');
  assert.deepEqual(await fs.readdir(peer.project),[]);
});

exercise('只向工作台投影当前写权，重开、接管、交还和父子目录保持一致',async({origin,peer,offer})=>{
  const get=(station,dir=station.project)=>station.store.relayLock.projectStates([dir])[projectTeamKey(dir)];
  const {project}=origin;
  const parent=path.dirname(project),nested=path.join(project,'nested');
  assert.deepEqual(origin.store.relayLock.projectStates([project]),{});
  const changes=[];
  origin.engine.onChange=()=>changes.push(get(origin));
  const packet=await offer();
  assert.equal(changes.at(-1),'outbound');
  assert.equal(get(origin,parent),'outbound');
  assert.equal(get(origin,nested),'outbound');
  assert.equal(get(origin,peer.project),undefined);
  await origin.restart();
  assert.equal(get(origin),'outbound');
  const receiving=[];
  peer.engine.onChange=()=>receiving.push(get(peer));
  await peer.confirm(await peer.inspect(packet));
  assert.equal(receiving.at(-1),'active');
  assert.throws(()=>peer.engine.removeProject(peer.project),/已接管.*交还.*只读/);
  peer.store.assertProjectAvailable(peer.project);
  const {id}=peer.get().transfer;
  await peer.confirm((await peer.do('prepareReturn',{id})).preview);
  assert.equal(receiving.at(-1),'returned');
  origin.engine.onChange=()=>changes.push(get(origin));
  await origin.confirm(await origin.inspect(peer.export(id)));
  assert.equal(changes.at(-1),undefined);
  assert.equal(get(origin,nested),undefined);
  assert.equal(get(peer),'returned');
  assert.deepEqual(peer.store.relayLock.projectStates([peer.project]),{[projectTeamKey(peer.project)]:'returned'});
  assert.ok(!JSON.stringify(changes).includes('dirty original'));
});

exercise('跨电脑迁移：冻结与重启、独立权限续做、回传核对和重复导入',async({origin,peer,offer,original,copy,ids})=>{
  const packet=await offer();
  assert.doesNotMatch(packet,/dirty original|never-transfer|DEMO_REDACTED/);
  await origin.restart();
  const {transfer}=origin.get();
  assert.equal(origin.export(transfer.id),packet);
  await assert.rejects(origin.engine.send({text:'另一个对话'}),/只读/);
  assert.throws(()=>origin.engine.retry({...ids,stepId:origin.engine.resolve(ids).run.steps[0].id}),/只读/);
  assert.throws(()=>origin.store.assertProjectAvailable(path.dirname(origin.project)),/只读/);
  assert.throws(()=>origin.store.assertProjectAvailable(path.join(origin.project,'child')),/只读/);
  assert.throws(()=>origin.engine.removeProject(origin.project),/只读/);
  await assert.rejects(peer.inspect(packet.slice(0,-9)+'1234'),/验证/);
  await assert.rejects(origin.inspect(packet),/验证/);
  const draft=await peer.inspect(packet);
  assert.equal(draft.fingerprint,transfer.fingerprint);
  assert.equal(draft.task.runId,ids.runId);
  assert.doesNotMatch(JSON.stringify(draft),/DEMO_REDACTED|never-transfer|local-only/);
  assert.equal(await fs.readFile(copy,'utf8'),'base');
  await assert.rejects(peer.do('confirm',{token:draft.token,proof:'wrong'}),/指纹/);
  const retry=await peer.inspect(packet);
  const taking=peer.confirm(retry);
  await assert.rejects(peer.confirm(retry),/重复/);
  await taking;
  await peer.restart();
  await assert.rejects(peer.inspect(packet),/状态/);
  assert.equal(await fs.readFile(copy,'utf8'),'dirty original');
  assert.equal(peer.calls.length,0);
  const {id,role}=peer.get().transfer;
  assert.equal(role.access,'read');
  const continuation={id,version:role.version,text:'继续核对'};
  await assert.rejects(peer.do('continue',{...continuation,version:'old'}),/状态/);
  const resumed=await peer.do('continue',continuation);
  const run=await peer.settle(resumed.transfer.continuation);
  assert.equal(run.source.originRun,ids.runId);
  assert.equal(run.steps[0].access,'read');
  assert.equal(run.noDelegation,true);
  assert.equal(peer.calls.length,1);
  await peer.restart();
  await assert.rejects(peer.do('continue',continuation),/状态/);
  await fs.writeFile(copy,'target changes');
  const returning=(await peer.do('prepareReturn',{id})).preview;
  await peer.confirm(returning);
  await peer.restart();
  await assert.rejects(peer.engine.send({text:'重复写入'}),/只读/);
  const receipt=peer.export(id);
  await fs.writeFile(original,'drift');
  await assert.rejects(origin.inspect(receipt));
  await assert.rejects(origin.engine.send({text:'重复写入'}),/只读/);
  await fs.writeFile(original,'dirty original');
  const incoming=await origin.inspect(receipt);
  assert.equal(incoming.result.state,'completed');
  await origin.confirm(incoming);
  assert.equal(await fs.readFile(original,'utf8'),'target changes');
  assert.equal(origin.get().history[0].phase,'restored');
  assert.equal(origin.engine.resolve(ids).run.state,'completed');
  await assert.rejects(origin.inspect(receipt),/状态/);
  await assert.rejects(peer.inspect(packet),/状态/);
  origin.store.assertProjectAvailable(origin.project);
});

exercise('取消、占用、过期、接收端冲突和拒收回执均不丢失原任务',async({origin,peer,original,copy,prepare,offer})=>{
  const draft=await prepare();
  origin.store.assertProjectAvailable(origin.project);
  await fs.writeFile(original,'changed');
  await assert.rejects(origin.confirm(draft),/工作区/);
  origin.engine.busyProjects.add(origin.project.toLowerCase());
  await assert.rejects(prepare,/结束/);
  origin.engine.busyProjects.clear();
  const packet=await offer();
  await fs.writeFile(copy,'must keep');
  const received=await peer.inspect(packet);
  assert.ok(received.problem);
  await assert.rejects(peer.confirm(received));
  const declining=await peer.inspect(packet);
  await peer.confirm(declining,'decline');
  await peer.restart();
  await assert.rejects(peer.inspect(packet),/状态/);
  const receipt=peer.export(declining.id);
  const unlock=await origin.inspect(receipt);
  assert.equal(unlock.declined,true);
  await origin.confirm(unlock);
  assert.equal(await fs.readFile(copy,'utf8'),'must keep');
  assert.equal(await fs.readFile(original,'utf8'),'changed');
  assert.equal(origin.get().history[0].phase,'rejected');
  origin.store.assertProjectAvailable(origin.project);
});

exercise('同一对工作台可再次接力，过时接收码、预览后漂移及前次回执不能改变执行权',async({origin,peer,original,copy,offer,ids})=>{
  await assert.rejects(origin.do('prepare',{...ids,code:peer.get().code.slice(0,-1)}),/接收码/);
  const packet=await offer();
  const outdated=await peer.inspect(packet);
  await fs.writeFile(copy,'dirty original');
  await assert.rejects(peer.confirm(outdated),/变化/);
  await peer.confirm(await peer.inspect(packet));
  assert.throws(()=>peer.engine.removeProject(peer.project),/只读/);
  const {id}=peer.get().transfer;
  await peer.confirm((await peer.do('prepareReturn',{id})).preview);
  const receipt=peer.export(id);
  await origin.confirm(await origin.inspect(receipt));
  await fs.writeFile(original,'second version');
  const next=await offer();
  await assert.rejects(origin.inspect(receipt),/状态/);
  await peer.confirm(await peer.inspect(next));
  assert.equal(await fs.readFile(copy,'utf8'),'second version');
  await assert.rejects(peer.inspect(packet),/状态/);
  await peer.restart();
  assert.equal(peer.get().transfer.phase,'active');
  assert.throws(()=>origin.store.assertProjectAvailable(origin.project),/只读/);
});
