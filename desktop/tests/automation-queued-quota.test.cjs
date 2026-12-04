'use strict';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {backup}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');

const endpoints=new Map();
require('../core/rpc.cjs').openRpc=({binary,cwd,signal})=>{
  const endpoint=endpoints.get(binary);
  assert.equal(cwd,endpoint.root);
  const calls=[];
  return {
    async request(method) {
      calls.push(method);
      if(method==='initialize') return {};
      assert.deepEqual(calls,['initialize','initialized','account/rateLimits/read']);
      return endpoint.read(signal);
    },
    notify(method) {calls.push(method);},
    async close() {},
  };
};

const {readCodexRateLimits}=require('../core/codex-provider.cjs');
const {Engine}=require('../core/engine.cjs');
const {Automations}=require('../core/automations.cjs');
const {Store}=require('../core/store.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ProjectVerification}=require('../core/project-verification.cjs');
const {saveAutomationOverviewSummary}=require('../core/automation-overview-summary.cjs');

const usage=usedPercent=>({rateLimits:{primary:{usedPercent:5},secondary:{usedPercent}}});
async function waitFor(read) {
  for(let count=0;count<500;count++) {
    const value=read();
    if(value) return value;
    await delay(10);
  }
  assert.fail('等待额度或任务状态超时。');
}

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-queued-quota-'));
  const cleanup=[];
  t.after(async()=>{
    try {for(const close of cleanup.reverse()) await close();}
    finally {await fs.rm(root,{recursive:true,force:true});}
  });
  const project=path.join(root,'project'),records=path.join(root,'records');
  await Promise.all([fs.mkdir(project),fs.mkdir(records)]);
  const database=path.join(root,'workspace.sqlite');
  const script='required.test.cjs';
  await fs.writeFile(path.join(project,script),`require('node:test')('记录真实项目测试',()=>{
    require('node:fs').appendFileSync('tests.txt','test\\n');
  });`);
  const binary=path.join(root,'codex.exe'),reads=[],models=[],deliveries=[];
  const releaseModel=Promise.withResolvers();
  let account=()=>usage(20);
  endpoints.set(binary,{root,read(signal){reads.push(signal);return account(signal);}});
  cleanup.push(()=>endpoints.delete(binary));

  function open(file) {
    const store=new Store(file);
    const engine=new Engine(store,{
      findBinary:id=>id==='codex'?binary:null,readCodexRateLimits,
      async runStep({signal,project:cwd}) {
        const number=models.push(cwd);
        if(number===1) {
          await Promise.race([releaseModel.promise,new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}))]);
          signal.throwIfAborted();
        }
        await fs.appendFile(path.join(cwd,'writes.txt'),'model\n');
        return {text:'已完成任务'};
      },
    });
    const verification=new ProjectVerification({engine,commands:new ProjectCommands(),dataDir:root,browser:{close(){}}});
    engine.requiredValidation=(...args)=>verification.runRequired(...args);
    engine.readAutomationQuota=(signal,reserve)=>engine.readAutomationCodexQuota(root,signal,reserve);
    const automations=new Automations({store,readCodexQuota:engine.readAutomationQuota,
      dispatch:job=>{deliveries.push(job);return engine.dispatchAutomation(job);}});
    cleanup.push(async()=>{
      releaseModel.resolve();
      await Promise.all([automations.stop(),engine.stop(),verification.close()]);
      store.close();
    });
    return {store,engine,automations};
  }
  const {store,engine,automations}=open(database);
  store.set('project',project);
  store.saveProjectTeam(project,{roleIds:store.roles.map(role=>role.id),requiredTest:'node:test'});
  const save=(name,options={})=>automations.save({name,project,roleId:'developer',text:'写入本轮交付。',
    schedule:{type:'manual'},deliveryDirectory:records,...options});
  const latest=rule=>automations.present(automations.get(rule.id)).history[0];
  async function startBlocker() {
    const blocker=await save('已启动规则',{codexReservePercent:60});
    const ids=await automations.run(blocker.id);
    await waitFor(()=>models.length===1);
    return ids;
  }
  return {root,project,records,script,store,engine,automations,save,latest,startBlocker,open,reads,models,deliveries,
    respond:handler=>{account=handler;},releaseModel:releaseModel.resolve};
}

test('same-project rules use the original reserve, preserve the skipped receipt, and release the slot',async t=>{
  const f=await fixture(t);
  const first=await f.startBlocker();
  const guarded=await f.save('等待额度复查',{codexReservePercent:60});
  const delivery=f.automations.run(guarded.id),pending=f.automations.get(guarded.id).pending;
  const overviewProgress=()=>new Map(f.automations.readOverview({category:'running'}).entries.map(entry=>[entry.runId,[entry.state,entry.progress]]));
  assert.deepEqual(overviewProgress(),new Map([['',['dispatching',undefined]],[first.runId,['running','正在开发']]]));
  const [second,replayed]=await Promise.all([delivery,f.automations.deliver(guarded.id,pending)]);
  assert.deepEqual(replayed,second);
  assert.equal(f.latest(guarded).state,'queued');
  assert.deepEqual(overviewProgress(),new Map([[second.runId,['queued',undefined]],[first.runId,['running','正在开发']]]));
  const thirdRule=await f.save('关闭额度保留',{codexReservePercent:60});
  const disabled=await f.automations.save({...thirdRule,codexReservePercent:null});
  assert.equal(Object.hasOwn(disabled,'codexReservePercent'),false);
  const third=await f.automations.run(thirdRule.id);
  const noReserve=await f.save('无保留值');
  const fourth=await f.automations.run(noReserve.id);
  const manual=await f.engine.send({text:'@开发工程师 写入手工任务。'});
  await f.automations.save({...guarded,codexReservePercent:25,text:'修改后的规则输入'});
  assert.equal(f.reads.length,2);
  assert.equal(f.store.readArchivedThread(second.threadId).runs[0].source.codexReservePercent,60);
  const resetsAt=Math.floor(Date.now()/1000)+900;
  f.respond(()=>({rateLimits:{primary:{usedPercent:5},secondary:{usedPercent:40,windowDurationMins:10080,resetsAt}}}));
  f.releaseModel();
  await waitFor(()=>[first,second,third,fourth,manual].every(ids=>f.engine.resolve(ids).run.finishedAt));
  await f.engine.recoverAutomationDeliveryRecords();
  const skipped=f.engine.resolve(second).run;
  const reason=skipped.error;
  assert.equal(skipped.state,'skipped');
  assert.match(reason,/最低剩余额度 60%，保留 60%.*次窗口（7 天）剩余 60%，检查时账户报告重置于 .*（本机时间）/);
  assert.deepEqual(skipped.codexQuota.windows,[{kind:'secondary',windowDurationMins:10080,resetsAt,remainingPercentText:'60'}]);
  assert.equal(skipped.codexQuota.reservePercent,60);
  assert.ok(skipped.steps.every(step=>step.state==='skipped' && !step.startedAt));
  assert.equal(skipped.verifications,undefined);
  assert.equal(skipped.deliveryRecord,undefined);
  const archived=f.store.readArchivedThread(second.threadId).runs[0];
  assert.equal(archived.error,reason);
  assert.deepEqual(archived.codexQuota,skipped.codexQuota);
  assert.equal(f.latest(guarded).error,reason);
  assert.deepEqual([f.latest(guarded).state,f.latest(guarded).threadId,f.latest(guarded).runId],['skipped',second.threadId,second.runId]);
  const filters={range:'day',project:f.project,category:'skipped'};
  const overview=f.automations.readOverview(filters).entries.find(entry=>entry.runId===second.runId);
  assert.deepEqual([overview.state,overview.error,overview.threadId],['skipped',reason,second.threadId]);
  const summaryFile=path.join(f.root,'summary.md');
  assert.equal(await saveAutomationOverviewSummary(f.store,f.automations,filters,async()=>({canceled:false,filePath:summaryFile})),true);
  const summary=await fs.readFile(summaryFile,'utf8');
  assert.ok(summary.replace(/\\([^\r\n])/g,'$1').includes(reason));
  assert.deepEqual(await f.automations.deliver(guarded.id,pending),second);
  assert.deepEqual(await f.engine.dispatchAutomation(f.deliveries[1]),second);
  assert.equal(f.reads.length,3);
  assert.equal(f.models.length,4);
  assert.equal(f.store.threads.size,5);
  assert.equal(f.engine.busyProjects.size,0);
  for(const ids of [first,third,fourth,manual]) assert.equal(f.engine.resolve(ids).run.state,'completed');
  assert.equal(await fs.readFile(path.join(f.project,'writes.txt'),'utf8'),'model\n'.repeat(4));
  assert.equal(await fs.readFile(path.join(f.project,'tests.txt'),'utf8'),'test\n'.repeat(4));
  assert.equal((await fs.readdir(f.records)).length,3);
});

test('the initial check still rejects equality without creating a task or allowing a repeated delivery',async t=>{
  const f=await fixture(t);
  const rule=await f.save('预约时到线',{codexReservePercent:60});
  f.respond(()=>usage(40));
  const delivery=f.automations.run(rule.id),pending=f.automations.get(rule.id).pending;
  assert.equal(await delivery,null);
  assert.equal(await f.automations.deliver(rule.id,pending),null);
  assert.deepEqual([f.latest(rule).state,f.reads.length,f.models.length,f.store.threads.size],['skipped',1,0,0]);
  assert.deepEqual(await fs.readdir(f.project),[f.script]);
});

test('a scheduled rule in another project still starts directly while the first project is occupied',async t=>{
  const f=await fixture(t);
  const first=await f.startBlocker();
  const other=path.join(f.root,'other-project');
  await fs.mkdir(other);
  const rule=await f.save('另一项目的定时规则',{project:other,codexReservePercent:60,schedule:{type:'interval',minutes:1}});
  f.automations.now=()=>rule.nextAt;
  await f.automations.tick();
  await waitFor(()=>f.latest(rule).state==='completed');
  assert.equal(f.engine.resolve(first).run.state,'running');
  assert.deepEqual(f.models,[f.project,other]);
  assert.equal(f.latest(rule).trigger,'schedule');
  assert.equal(f.reads.length,2);
});

test('missing readings skip before any work, and a simultaneous account refresh cannot authorize the round',async t=>{
  const f=await fixture(t);
  await f.startBlocker();
  const rule=await f.save('待读数',{codexReservePercent:60});
  const ids=await f.automations.run(rule.id);
  const queued=Promise.withResolvers(),account=Promise.withResolvers();
  f.respond(()=>f.reads.length===3?queued.promise:account.promise);
  f.releaseModel();
  await waitFor(()=>f.reads.length===3);
  const request={id:'manual-refresh',path:f.engine.adapters.findBinary('codex')};
  const reading=f.engine.readCodexRateLimits(request,f.root);
  assert.equal(f.engine.readCodexRateLimits(request,f.root),reading);
  await waitFor(()=>f.reads.length===4);
  account.resolve(usage(1));
  assert.equal((await reading).status,'ready');
  assert.equal(f.latest(rule).state,'queued');
  queued.resolve({rateLimits:{}});
  await waitFor(()=>f.engine.resolve(ids).run.finishedAt);
  assert.deepEqual([f.latest(rule).state,f.models.length,f.reads.length],['skipped',1,4]);
  assert.match(f.latest(rule).error,/无法确认 Codex 剩余额度（保留 60%）/);
  assert.equal(f.engine.resolve(ids).run.verifications,undefined);
  assert.equal(await fs.readFile(path.join(f.project,'writes.txt'),'utf8'),'model\n');
  assert.equal(await fs.readFile(path.join(f.project,'tests.txt'),'utf8'),'test\n');
});

test('cancelling in the queue, cancelling a pending recheck, and exiting cannot dispatch the queued occurrence',async t=>{
  for(const action of ['cancel before slot','cancel during recheck','exit during recheck']) await t.test(action,async t=>{
    const f=await fixture(t);
    const first=await f.startBlocker();
    const rule=await f.save('等待后取消',{codexReservePercent:60});
    const ids=await f.automations.run(rule.id);
    const next=await f.automations.run((await f.save('同项目后续规则')).id);
    const response=Promise.withResolvers();
    if(action==='cancel before slot') {
      f.engine.cancel(ids);
      f.releaseModel();
    } else {
      f.respond(()=>response.promise);
      f.releaseModel();
      const signal=await waitFor(()=>f.reads[2]);
      if(action==='exit during recheck') {
        const initialResponse=Promise.withResolvers();
        f.respond(()=>initialResponse.promise);
        const initial=await f.save('退出时正在预约',{codexReservePercent:60});
        const delivery=f.automations.run(initial.id);
        const initialSignal=await waitFor(()=>f.reads[3]);
        f.engine.closing=true;
        const stop=f.automations.stop().then(()=>f.engine.stop());
        assert.equal(initialSignal.aborted,true);
        assert.equal(signal.aborted,false);
        response.resolve(usage(1));
        try {
          await waitFor(()=>f.engine.resolve(ids).run.finishedAt && f.engine.busyProjects.size===0);
          assert.equal(f.engine.resolve(next).run.state,'queued');
          assert.equal(f.models.length,1);
        } finally {initialResponse.resolve(usage(1));}
        assert.equal(await delivery,null);
        await stop;
      } else {
        f.engine.cancel(ids);
        await waitFor(()=>signal.aborted);
        response.resolve(usage(1));
      }
    }
    await waitFor(()=>[first,ids,next].every(task=>f.engine.resolve(task).run.finishedAt) && f.engine.busyProjects.size===0);
    assert.equal(f.latest(rule).state,'cancelled');
    assert.equal(f.engine.resolve(ids).run.verifications,undefined);
    assert.deepEqual(await f.engine.dispatchAutomation(f.deliveries[1]),ids);
    const exiting=action==='exit during recheck';
    assert.equal(f.engine.resolve(next).run.state,exiting?'cancelled':'completed');
    const expectedReads=2+Number(action!=='cancel before slot')+Number(exiting);
    assert.deepEqual([f.models.length,f.reads.length],[exiting?1:2,expectedReads]);
    assert.equal(f.engine.busyProjects.size,0);
  });
});

test('a reopened waiting occurrence uses the durable original reserve on its first continuation',async t=>{
  const f=await fixture(t);
  await f.startBlocker();
  const rule=await f.save('重开恢复',{codexReservePercent:60});
  const ids=await f.automations.run(rule.id);
  await f.automations.save({...rule,codexReservePercent:null,text:'规则现有输入'});
  // Reopen a snapshot taken while the second run still waits on the project lock.
  const copy=path.join(f.root,'reopened.sqlite');
  await backup(f.store.db,copy);
  const reopened=f.open(copy);
  const {run}=reopened.engine.resolve(ids);
  assert.equal(run.state,'interrupted');
  assert.equal(reopened.automations.get(rule.id).text,'规则现有输入');
  assert.equal(Object.hasOwn(reopened.automations.get(rule.id),'codexReservePercent'),false);
  assert.equal(run.prompt,rule.text);
  assert.equal(run.source.codexReservePercent,60);
  f.respond(()=>usage(40));
  reopened.engine.retry({...ids,stepId:run.steps[0].id});
  await waitFor(()=>run.finishedAt);
  assert.equal(run.state,'skipped');
  assert.match(run.error,/最低剩余额度 60%，保留 60%/);
  assert.deepEqual([f.models.length,f.reads.length],[1,3]);
  assert.deepEqual(await fs.readdir(f.project),[f.script]);
});
