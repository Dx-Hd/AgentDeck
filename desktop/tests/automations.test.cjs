'use strict';

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {Store} = require('../core/store.cjs');
const {Automations} = require('../core/automations.cjs');
const {saveAutomationOverviewSummary} = require('../core/automation-overview-summary.cjs');

const project=fs.realpathSync(path.join(__dirname,'../sample'));
const morning=+new Date(2026,11,2,8,0);
const minute=60000;
const prefs='automations.v1';
const task={name:'项目检查',roleId:'reviewer',project,text:'逐项检查任务说明。',schedule:{type:'manual'}};

function memory(t,options={}) {
  const store=options.store || new Store(':memory:');
  if (!options.store) t.after(()=>store.close());
  const clock={at:morning};
  const calls=[];
  const saveRun=(input,state='completed')=>{
    const id=randomUUID();
    const run={id:'run-'+id,state,source:input.source,steps:[]};
    const thread={id:'thread-'+id,project:input.project,runs:[run]};
    store.save(thread);
    return {threadId:thread.id,runId:run.id};
  };
  const automations=new Automations({store,now:()=>clock.at,resolveCommand:options.resolveCommand,resolveWorkflow:options.resolveWorkflow,
    readCodexQuota:async (signal,reserve)=>{
      const result=await options.readCodexQuota?.(signal);
      if (result?.status!=='ready') return result;
      const minimum=Math.min(...result.windows.map(window=>window.remainingPercent));
      return {...result,aboveReserve:minimum>reserve,minimumRemainingPercentText:String(minimum)};
    },
    dispatch:async input=>{calls.push(input);return options.dispatch?options.dispatch(input,saveRun):saveRun(input);}});
  return {store,clock,calls,saveRun,rules:automations};
}

const quota=(...remaining)=>({status:'ready',windows:remaining.map(remainingPercent=>({remainingPercent}))});

test('quota is opt-in and both triggers require the lowest readable percentage to exceed the reserve',async t=>{
  let result=quota(60.01),reads=0;
  const {rules,clock,calls,store}=memory(t,{readCodexQuota:()=>{reads++;return result;}});
  const rule=await rules.save({...task,schedule:{type:'interval',minutes:1}});
  await rules.run(rule.id);
  assert.equal(reads,0);
  for (const invalid of [-1,101,'60',NaN]) await assert.rejects(rules.save({...rule,codexReservePercent:invalid}),/保留百分比/);
  await rules.save({...rule,codexReservePercent:60});
  assert.ok((await rules.run(rule.id)).runId);
  result=quota(99,60);
  clock.at+=minute;
  await rules.tick();
  assert.match(rules.get(rule.id).history[0].error,/最低剩余额度 60%，保留 60%/);
  assert.equal(rules.get(rule.id).history[0].trigger,'schedule');
  assert.equal(rules.get(rule.id).nextAt,clock.at+minute);
  result=quota(59.99);
  assert.equal(await rules.run(rule.id),null);
  const entry=rules.get(rule.id).history[0];
  assert.equal(entry.state,'skipped');
  assert.equal(entry.trigger,'manual');
  assert.match(entry.error,/最低剩余额度 59\.99%，保留 60%/);
  assert.equal(store.threads.size,2);
  await rules.save({...rule,codexReservePercent:null});
  await rules.run(rule.id);
  assert.equal(reads,3);
  assert.equal(calls.length,3);
});

test('ambiguous or failed reads produce one retryable skip and preserve enabled and next scheduled time',async t=>{
  let read;
  const {rules,clock,calls}=memory(t,{readCodexQuota:()=>read()});
  const rule=await rules.save({...task,codexReservePercent:0,schedule:{type:'interval',minutes:1}});
  const generic='无法确认 Codex 剩余额度（保留 0%），可重试。';
  const diagnostics=[
    ['login-required','读取额度需要登录 ChatGPT 账户。请在「工具」中打开 Codex 登录后重试。'],
    ['timeout','读取 Codex 额度超时。请稍后重试。'],
    ['unsupported','当前 Codex CLI 不支持读取额度。请更新或选择新版 CLI 后重试。'],
    ['unavailable','当前自动化无法使用所选 Codex CLI。请在「工具」中重新检测或选择 CLI 后重试。'],
    ['invalid','Codex 未返回有效的额度数据。请在「工具」中重新读取额度后重试。'],
    ['failed','Codex 额度读取失败。请在「工具」中检查 Codex CLI 是否可用后重试。'],
  ];
  const outcomes=[
    ...diagnostics.map(([status,explanation])=>[()=>({status,error:'private CLI reply',account:'private@example.test'}),
      `无法确认 Codex 剩余额度（保留 0%）。${explanation}`]),
    [()=>{throw new Error('Not logged in: private@example.test');},generic],
    [()=>({status:'toString'}),generic],
    [()=>({status:['login-required']}),generic],
    [()=>Object.create({status:'login-required'}),generic],
    [()=>quota(),generic],
    [()=>quota(90,NaN),generic],
    [()=>quota(0),'Codex 最低剩余额度 0%，保留 0%，本次已跳过。'],
  ];
  for (const [index,[outcome,expected]] of outcomes.entries()) {
    read=outcome;
    clock.at+=minute;
    await Promise.all([rules.tick(),rules.tick()]);
    const current=rules.get(rule.id);
    assert.equal(current.history.length,index+1);
    assert.equal(current.history[0].state,'skipped');
    assert.equal(current.history[0].error,expected);
    const [row]=rules.readOverview({category:'skipped'}).entries;
    assert.equal(row.error,expected);
    assert.equal(current.enabled,true);
    assert.equal(current.nextAt,clock.at+minute);
    assert.equal(current.pending,null);
  }
  assert.equal(calls.length,0);
  read=()=>quota(78);
  clock.at+=minute;
  await rules.tick();
  assert.equal(calls.length,1);
});

test('legacy quota skips preserve the saved generic reason in rule history and overview',async t=>{
  const {rules,store,calls}=memory(t);
  const rule=await rules.save({...task,codexReservePercent:60});
  const error='无法确认 Codex 剩余额度（保留 60%），可重试。';
  const entry={occurrence:'manual:legacy',at:morning,trigger:'manual',state:'skipped',error,threadId:'',runId:''};
  store.set(prefs,[{...rules.get(rule.id),history:[entry]}]);
  assert.deepEqual(rules.snapshot().rules[0].history,[entry]);
  const before=rules.readOverview({project,category:'skipped'}).entries;
  assert.equal(before[0].error,error);
  const otherProject=path.dirname(project);
  await rules.save({...rule,project:otherProject});
  assert.deepEqual(rules.get(rule.id).history,[{...entry,project}]);
  assert.deepEqual(rules.readOverview({project,category:'skipped'}).entries,before);
  assert.equal(rules.readOverview({project:otherProject}).total,0);
  assert.equal(calls.length,0);
});

test('unlinked occurrences keep their project after editing the rule, reopening and exporting',async t=>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-automation-project-')));
  const dbFile=path.join(root,'workspace.sqlite');
  let store=new Store(dbFile);
  t.after(()=>{
    store?.close();
    fs.rmSync(root,{recursive:true,force:true});
  });
  let remaining=15,preparationFailed=false;
  const options={readCodexQuota:()=>quota(remaining),resolveCommand:()=>{
    if (preparationFailed) throw new Error('项目甲派发准备失败');
    return {text:task.text};
  }};
  const before=memory(t,{...options,store});
  const rule=await before.rules.save({...task,command:{pluginId:'check',commandId:'read'},codexReservePercent:60});
  assert.equal(await before.rules.run(rule.id),null);
  before.clock.at+=minute;
  preparationFailed=true;
  await assert.rejects(before.rules.run(rule.id),/项目甲派发准备失败/);
  preparationFailed=false;
  const original=before.rules.readOverview({project});
  assert.equal(original.counts.skipped,1);
  assert.equal(original.counts.attention,1);
  assert.equal(before.calls.length,0);
  await before.rules.save({...rule,project:root});
  store.close();
  store=null;
  store=new Store(dbFile);
  const after=memory(t,{...options,store});
  after.clock.at=before.clock.at;
  assert.deepEqual(after.rules.readOverview({project}).entries,original.entries);
  assert.equal(after.rules.readOverview({project:root}).total,0);

  remaining=25;
  after.clock.at+=minute;
  assert.equal(await after.rules.run(rule.id),null);
  assert.equal(after.calls.length,0);
  const other=after.rules.readOverview({project:root});
  assert.equal(other.total,1);
  assert.equal(other.counts.skipped,1);
  for (const [folder,filename,count,reasons,excluded] of [
    [project,'original.md',2,['剩余额度 15%','项目甲派发准备失败'],['剩余额度 25%']],
    [root,'new.md',1,['剩余额度 25%'],['剩余额度 15%','项目甲派发准备失败']],
  ]) {
    const filePath=path.join(root,filename);
    assert.equal(await saveAutomationOverviewSummary(store,after.rules,{range:'week',project:folder,category:'all'},()=>({filePath})),true);
    const markdown=fs.readFileSync(filePath,'utf8').replaceAll('\\%','%');
    assert.ok(markdown.includes(`匹配记录 · ${count} 条`));
    for (const reason of reasons) assert.ok(markdown.includes(reason),reason);
    for (const reason of excluded) assert.ok(!markdown.includes(reason),reason);
  }
  after.rules.remove(rule.id);
  assert.deepEqual(after.rules.readOverview({project}).entries.map(row=>({...row,ruleAvailable:true})),original.entries);
  assert.equal(after.rules.readOverview({project:root}).total,1);
});

test('preparation precedes a fresh quota read, and a receipt during preparation bypasses it',async t=>{
  let prepare,entered,reads=0;
  let remaining=99;
  const {rules,saveRun,calls}=memory(t,{resolveCommand:async()=>{
    entered?.resolve();
    await prepare?.promise;
    return {text:'已准备'};
  },readCodexQuota:()=>{reads++;return quota(remaining);}});
  const rule=await rules.save({...task,command:{pluginId:'check',commandId:'read'},codexReservePercent:78.2});
  prepare=Promise.withResolvers();
  entered=Promise.withResolvers();
  const first=rules.run(rule.id);
  await entered.promise;
  assert.equal(reads,0);
  remaining=78.19999999999999;
  prepare.resolve();
  assert.equal(await first,null);
  assert.equal(reads,1);
  assert.match(rules.get(rule.id).history[0].error,/最低剩余额度 78\.19999999999999%，保留 78\.2%/);
  prepare=Promise.withResolvers();
  entered=Promise.withResolvers();
  const second=rules.run(rule.id);
  await entered.promise;
  const {occurrence}=rules.get(rule.id).pending;
  const receipt=saveRun({project,source:{kind:'automation',id:rule.id,occurrence}});
  prepare.resolve();
  assert.deepEqual(await second,receipt);
  assert.equal(reads,1);
  assert.equal(calls.length,0);
});

test('a receipt arriving during an aborted quota read wins over the skip and remains live',async t=>{
  const entered=Promise.withResolvers();
  const result=Promise.withResolvers();
  let reads=0;
  const {rules,clock,calls,saveRun}=memory(t,{readCodexQuota:signal=>{reads++;entered.resolve(signal);return result.promise;}});
  const rule=await rules.save({...task,codexReservePercent:100,schedule:{type:'interval',minutes:1}});
  const manual=rules.run(rule.id);
  const signal=await entered.promise;
  const {occurrence}=rules.get(rule.id).pending;
  await assert.rejects(rules.run(rule.id),/还未结束/);
  clock.at+=minute;
  const tick=rules.tick();
  const receipt=saveRun({project,source:{kind:'automation',id:rule.id,occurrence}},'running');
  const stopped=rules.stop();
  assert.equal(signal.aborted,true);
  result.resolve(quota(0));
  assert.deepEqual(await manual,receipt);
  await Promise.all([stopped,tick]);
  assert.equal(reads,1);
  assert.equal(calls.length,0);
  const history=rules.snapshot().rules[0].history;
  assert.match(history[0].error,/上一轮仍在执行/);
  assert.equal(history[1].state,'running');
  assert.equal(history[1].runId,receipt.runId);
});

test('stopping or pausing a reserved scheduled occurrence prevents dispatch without duplicating its record',async t=>{
  for (const stop of [true,false]) {
    const entered=Promise.withResolvers();
    const result=Promise.withResolvers();
    const {rules,clock,calls,store}=memory(t,{readCodexQuota:signal=>{entered.resolve(signal);return result.promise;}});
    const rule=await rules.save({...task,codexReservePercent:60,schedule:{type:'interval',minutes:1}});
    clock.at+=minute;
    const tick=rules.tick();
    const signal=await entered.promise;
    const stopped=stop?rules.stop():rules.toggle(rule.id,false);
    assert.equal(signal.aborted,stop);
    result.resolve(quota(78));
    await Promise.all([tick,stopped]);
    const resumed=memory(t,{store,readCodexQuota:()=>quota(78)});
    resumed.clock.at=clock.at;
    await resumed.rules.tick();
    assert.equal(calls.length+resumed.calls.length,0);
    assert.equal(resumed.rules.get(rule.id).history.length,1);
    assert.equal(resumed.rules.get(rule.id).history[0].state,'skipped');
    assert.equal(resumed.rules.get(rule.id).enabled,stop);
    if(stop) assert.match(resumed.rules.get(rule.id).history[0].error,/额度读取已取消.*可重试/);
    else assert.match(resumed.rules.get(rule.id).history[0].error,/规则已暂停/);
  }
});

test('a bound flow uses the original local schedule date and saved inputs after a midnight wake',async t=>{
  const invocations=[];
  const workflow={id:'morning-review',values:{filename:'检查.md'}};
  const {clock,calls,rules}=memory(t,{resolveWorkflow:(ref,context)=>{
    invocations.push({ref,context});
    const day=new Date(context.at).getDate();
    return {id:ref.id,name:'每日交接',text:'检查 '+ref.values.filename,steps:[{roleId:'reviewer'}],
      acceptance:{path:day+'-'+ref.values.filename,contains:'已核对'}};
  }});
  clock.at=+new Date(2026,11,2,20);
  const rule=await rules.save({project,workflow,name:'晚间检查',schedule:{type:'daily',time:'23:55'}});
  assert.deepEqual(rule.workflow,workflow);
  clock.at=+new Date(2026,11,3,0,5);
  await rules.tick();
  assert.equal(calls.length,1);
  assert.deepEqual(invocations.at(-1),{ref:workflow,context:{project,at:+new Date(2026,11,2,23,55)}});
  assert.equal(calls[0].source.workflowId,'morning-review');
  assert.equal(calls[0].workflow.acceptance.path,'2-检查.md');
  assert.deepEqual(calls[0].source.acceptance,calls[0].workflow.acceptance);
  const edited=await rules.save({...rule,workflow:{id:workflow.id,values:{filename:'更新.md'}},schedule:{type:'manual'}});
  await rules.run(edited.id);
  assert.equal(calls[1].workflow.acceptance.path,'3-更新.md');
});

test('each occurrence freezes its own validated retry budget without changing earlier runs',async t=>{
  const {calls,rules}=memory(t);
  const policy={maxRetries:2,fallback:{provider:'codex',model:'test-model',effort:'low'}};
  const rule=await rules.save({...task,recoveryPolicy:policy});
  await rules.run(rule.id);
  const edited=await rules.save({...rule,recoveryPolicy:{maxRetries:0}});
  await rules.run(edited.id);
  assert.deepEqual(calls[0].source.recoveryPolicy,policy);
  assert.equal(calls[1].source.recoveryPolicy,undefined);
  assert.equal(calls[0].source.trigger,'manual');
  await assert.rejects(rules.save({...task,recoveryPolicy:{maxRetries:4}}),/0 至 3/);
  await assert.rejects(rules.save({...task,recoveryPolicy:{maxRetries:1,fallback:{provider:'missing',model:'x'}}}),/备用/);
  await assert.rejects(rules.save({...task,recoveryPolicy:{maxRetries:1,fallback:{provider:'codex',model:'x',access:'write'}}}),/备用/);
});

test('cross-project overview preserves terminal runs, evicted dispatch failures and deleted rules for seven local dates',async t=>{
  const {clock,store,rules}=memory(t,{dispatch:async (job,save)=>{
    if(job.text==='故障规则') throw Error('启动前已失败');
    return save(job);
  }});
  const bad=await rules.save({...task,text:'故障规则'});
  const good=await rules.save({...task,name:'另一项目',project:path.dirname(project)});
  for(let i=0;i<43;i++) {
    clock.at+=minute;
    await assert.rejects(rules.run(bad.id),/失败/);
  }
  const success=await rules.run(good.id);
  const thread=store.threads.get(success.threadId);
  thread.runs[0].recovery={used:1,events:[{reason:'network',status:'completed'}]};
  store.save(thread);
  assert.equal(rules.get(bad.id).history.length,40);
  const report=rules.snapshot().overview;
  assert.equal(report.counts.attention,43);
  assert.equal(report.counts.recovered,1);
  assert.ok(report.entries.every(e=>e.ruleAvailable));
  assert.ok(report.entries.some(e=>e.project===project && e.error.includes('启动前')));
  assert.equal(report.entries.find(e=>e.runId===success.runId).project,path.dirname(project));
  thread.runs[0].recovery.manualContinuationAt=clock.at;
  assert.equal(rules.snapshot().overview.counts.delivered,1);
  delete thread.runs[0].recovery.manualContinuationAt;
  rules.remove(bad.id);rules.remove(good.id);
  const archived=rules.snapshot().overview;
  assert.deepEqual(archived.counts,report.counts);
  assert.ok(archived.entries.every(e=>!e.ruleAvailable));
  clock.at+=8*24*60*minute;
  assert.equal(rules.snapshot().overview.entries.length,0);
});

test('removed flows pause dependent schedules, keep receipts and cannot silently run a text fallback',async t=>{
  let available=true;
  const {calls,rules}=memory(t,{resolveWorkflow:ref=>{
    if(!available) throw new Error('流程已移除');
    return {id:ref.id,name:'项目复核',text:'核对文件',steps:[{roleId:'reviewer'}]};
  }});
  const rule=await rules.save({project,name:'每月报告',workflow:{id:'review'},schedule:{type:'daily',time:'12:00'}});
  const independent=await rules.save({...task,schedule:{type:'daily',time:'11:00'}});
  await rules.run(rule.id);
  available=false;
  rules.pauseWorkflow('review');
  assert.equal(rules.get(independent.id).enabled,true);
  assert.equal(rules.get(rule.id).enabled,false);
  assert.equal(rules.get(rule.id).nextAt,null);
  assert.equal(rules.get(rule.id).history.length,1);
  await assert.rejects(rules.toggle(rule.id,true),/已移除/);
  await assert.rejects(rules.run(rule.id),/已移除/);
  assert.equal(calls.length,1);
  assert.match(rules.get(rule.id).history[0].error,/已移除/);
});

test('large overviews page every matching project and change revision only for visible outcomes',t=>{
  const {store,clock,rules}=memory(t);
  const yesterday=clock.at-24*60*minute, oldProject=path.dirname(project);
  for(let i=0;i<135;i++) {
    const at=i===0?yesterday:clock.at-i*1000;
    const run={id:'batch-'+i,createdAt:at,state:'completed',steps:[],source:{kind:'automation',id:'daily',
      name:'目录检查',occurrence:'schedule:'+at,at,trigger:'schedule'}};
    store.save({id:'chat-'+i,updatedAt:at,project:i===0?oldProject:project,runs:[run]});
  }
  const report=rules.snapshot().overview;
  assert.equal(report.total,135);
  assert.equal(report.entries.length,120);
  assert.equal(report.truncated,true);
  assert.equal(rules.readOverview({range:'today',project:oldProject}).total,0);
  const last=rules.readOverview({range:'week',project:oldProject,limit:1});
  assert.equal(last.entries[0].runId,'batch-0');
  assert.equal(last.counts.delivered,1);
  const alias=oldProject.toUpperCase().replaceAll('\\','/')+'/';
  assert.equal(rules.readOverview({range:'week',project:alias}).total,1);
  const aliasThread=store.threads.get('chat-1');
  aliasThread.project=project.toUpperCase().replaceAll('\\','/')+'/';
  assert.equal(rules.readOverview({range:'week',project}).total,134);
  assert.equal(rules.readOverview({range:'week'}).projects.length,2);
  aliasThread.project=project;
  assert.equal(rules.readOverview({range:'week',offset:120,limit:15}).entries.length,15);
  const item=store.threads.get('chat-0').runs[0];
  item.steps.push({output:'本次流式文本',state:'completed'});
  assert.equal(rules.snapshot().overview.revision,report.revision);
  item.state='failed';item.error='没有交付。';
  assert.notEqual(rules.snapshot().overview.revision,report.revision);
  assert.equal(rules.readOverview({category:'attention',limit:1}).entries[0].error,'没有交付。');
});

test('removing a pack pauses schedules for its current and historical members and keeps the version on past receipts',async t=>{
  const {rules,calls}=memory(t,{resolveCommand:({pluginId})=>({text:'核对清单',name:'核对',pluginVersion:'2.0.0',packId:'team',packVersion:'1.1.0'}),
    resolveWorkflow:({id})=>({id,name:'复核流程',text:'核对文件',steps:[{roleId:'reviewer'}]})});
  const schedule={type:'daily',time:'15:45'};
  const command=await rules.save({...task,schedule,command:{pluginId:'team.check',commandId:'report'}});
  const flow=await rules.save({project,name:'以前版本的流程',schedule,workflow:{id:'team.earlier'}});
  const ordinary=await rules.save({...task,schedule});
  await rules.run(command.id);
  assert.equal(calls[0].source.packVersion,'1.1.0');
  rules.pausePackEntries({pluginIds:['team.check'],workflowIds:['team.current','team.earlier']});
  assert.equal(rules.get(command.id).enabled,false);assert.equal(rules.get(flow.id).enabled,false);
  assert.equal(rules.get(ordinary.id).enabled,true);assert.equal(rules.get(command.id).history.length,1);
});

test('manual tasks keep the saved project and role ID, and history follows the actual task',async t=>{
  const {store,calls,rules}=memory(t);
  const rule=await rules.save(task);
  assert.equal(rules.hasScheduled(),false);
  store.set('project',path.dirname(project));
  store.updateRole({...store.roles.find(role=>role.id==='reviewer'),name:'独立复审'});
  const receipt=await rules.run(rule.id);
  assert.equal(calls[0].project,project);
  assert.equal(calls[0].roleId,'reviewer');
  assert.equal(calls[0].source.kind,'automation');
  assert.equal(calls[0].source.id,rule.id);
  let entry=rules.snapshot().rules[0].history[0];
  assert.equal(entry.state,'completed');
  assert.equal(entry.threadId,receipt.threadId);
  const thread=store.threads.get(receipt.threadId);
  Object.assign(thread.runs[0],{state:'failed',error:'上游模型不可用'});
  store.save(thread);
  entry=rules.snapshot().rules[0].history[0];
  assert.equal(entry.error,'上游模型不可用');
  assert.equal(entry.state,'failed');
  assert.equal(rules.remove(rule.id),true);
  assert.equal(rules.snapshot().rules.length,0);
  assert.equal(store.threads.get(receipt.threadId).runs.length,1);
});

test('a delayed interval dispatches only its newest occurrence and preserves its phase across edits',async t=>{
  const {rules,clock,calls}=memory(t);
  const rule=await rules.save({...task,schedule:{type:'interval',minutes:5}});
  assert.equal(rule.nextAt,morning+5*minute);
  clock.at+=3*minute;
  const renamed=await rules.save({...rule,name:'每天项目检查'});
  assert.equal(renamed.nextAt,rule.nextAt);
  clock.at=morning+68*minute;
  await Promise.all([rules.tick(),rules.tick()]);
  assert.equal(calls.length,1);
  const [snapshot]=rules.snapshot().rules;
  assert.equal(snapshot.history.length,1);
  assert.equal(snapshot.history[0].at,morning+65*minute);
  assert.equal(snapshot.history[0].trigger,'schedule');
  assert.equal(snapshot.nextAt,morning+70*minute);
  assert.equal(calls[0].source.occurrence,'schedule:'+(morning+65*minute));
  rules.toggle(rule.id,false);
  clock.at+=4*60*minute;
  await rules.tick();
  assert.equal(calls.length,1);
  assert.equal(rules.hasScheduled(),false);
  const resumed=rules.toggle(rule.id,true);
  assert.equal(resumed.nextAt,clock.at+5*minute);
  assert.equal(rules.hasScheduled(),true);
});

test('daily and weekly rules use local dates and avoid an offline backlog across a year boundary',async t=>{
  const {rules,clock,calls}=memory(t);
  const daily=await rules.save({...task,schedule:{type:'daily',time:'09:00'}});
  const weekly=await rules.save({...task,name:'周五复核',schedule:{type:'weekly',time:'16:00',weekday:5}});
  assert.equal(daily.nextAt,+new Date(2026,11,2,9));
  assert.equal(weekly.nextAt,+new Date(2026,11,4,16));
  clock.at=+new Date(2027,0,8,18);
  await rules.tick();
  await rules.tick();
  assert.equal(calls.length,2);
  const byId=new Map(rules.snapshot().rules.map(rule=>[rule.id,rule]));
  assert.equal(byId.get(daily.id).history[0].at,+new Date(2027,0,8,9));
  assert.equal(byId.get(daily.id).nextAt,+new Date(2027,0,9,9));
  assert.equal(byId.get(weekly.id).history[0].at,+new Date(2027,0,8,16));
  assert.equal(byId.get(weekly.id).nextAt,+new Date(2027,0,15,16));
});

test('overlap is prevented during dispatch and until the underlying run finishes, even after many skipped slots',async t=>{
  const gate=Promise.withResolvers();
  const entered=Promise.withResolvers();
  let reads=0;
  const {store,rules,clock,calls}=memory(t,{readCodexQuota:()=>{reads++;return quota(78);},dispatch:async(input,saveRun)=>{entered.resolve();await gate.promise;return saveRun(input,'running');}});
  const rule=await rules.save({...task,codexReservePercent:60,schedule:{type:'interval',minutes:1}});
  const manual=rules.run(rule.id);
  await entered.promise;
  await assert.rejects(rules.run(rule.id),/还未结束/);
  assert.throws(()=>rules.remove(rule.id),/正在派活/);
  clock.at+=minute;
  const overlapped=rules.tick();
  assert.equal(rules.snapshot().rules[0].history[0].state,'skipped');
  gate.resolve();
  const ids=await manual;
  await overlapped;
  for(let i=0;i<44;i++) {clock.at+=minute;await rules.tick();}
  const current=rules.snapshot().rules[0];
  assert.equal(calls.length,1);
  assert.equal(reads,1);
  assert.equal(current.busy,true);
  assert.ok(current.history.some(entry=>entry.runId===ids.runId && entry.state==='running'));
  store.threads.get(ids.threadId).runs[0].state='completed';
  clock.at+=minute;
  await rules.tick();
  assert.equal(calls.length,2);
  assert.equal(rules.snapshot().rules[0].history.length,40);
});

test('restart reuses an existing engine receipt, or replays the original delivery key when it had not reached the engine',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-automation-test-'));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  for(const accepted of [false,true]) {
    const dbFile=path.join(base,String(accepted)+'.sqlite');
    const first=new Store(dbFile);
    let pending;
    const a=memory(t,{store:first,readCodexQuota:()=>quota(78),dispatch:(input,saveRun)=>{
      pending=structuredClone(first.settings.get(prefs));
      return accepted?saveRun(input):{threadId:'missing',runId:'missing'};
    }});
    const rule=await a.rules.save({...task,codexReservePercent:60});
    const receipt=await a.rules.run(rule.id);
    // Recreate a process exit after durable reservation and before acknowledgment.
    first.set(prefs,pending);
    first.close();
    const second=new Store(dbFile);
    try {
      let reads=0;
      const b=memory(t,{store:second,readCodexQuota:()=>{reads++;return quota(78);}});
      if(accepted) second.setRoleEnabled('reviewer',false);
      await Promise.all([b.rules.tick(),b.rules.tick()]);
      const [item]=b.rules.snapshot().rules;
      assert.equal(b.calls.length,accepted?0:1);
      assert.equal(reads,accepted?0:1);
      assert.equal(item.history.length,1);
      assert.equal(item.history[0].state,'completed');
      assert.equal(item.history[0].occurrence,a.calls[0].source.occurrence);
      if(accepted) assert.equal(item.history[0].runId,receipt.runId);
      else assert.equal(b.calls[0].source.occurrence,a.calls[0].source.occurrence);
      assert.equal(second.threads.size,1);
    } finally {second.close();}
  }
});

test('after a long shutdown an unfinished reservation never displaces the newest eligible schedule',async t=>{
  for(const accepted of [false,true]) {
    let reservation;
    const a=memory(t,{dispatch:(input,saveRun)=>{
      reservation=structuredClone(a.store.settings.get(prefs));
      return accepted?saveRun(input):{threadId:'absent',runId:'absent'};
    }});
    const rule=await a.rules.save({...task,schedule:{type:'interval',minutes:5}});
    a.clock.at+=5*minute;
    await a.rules.tick();
    a.store.set(prefs,reservation);
    const resumed=memory(t,{store:a.store});
    resumed.clock.at=morning+43*minute;
    await resumed.rules.tick();
    assert.equal(resumed.calls.length,1);
    const records=resumed.rules.snapshot().rules[0].history;
    assert.equal(records[0].at,morning+40*minute);
    assert.equal(records[0].state,'completed');
    assert.equal(records[1].state,accepted?'completed':'skipped');
    assert.equal(resumed.store.threads.size,accepted?2:1);
    assert.equal(resumed.calls[0].source.id,rule.id);
  }
});

test('plugin resolution uses the current enabled command, retains selected inputs and exposes dispatch failures',async t=>{
  let available=true,version=1;
  const source={pluginId:'workspace-review',commandId:'review-changes',values:{scope:'工作区'}};
  let resolved;
  const {store,rules,calls}=memory(t,{resolveCommand:value=>{
    resolved=value;
    if(!available) throw new Error('插件已停用。');
    return {text:'版本 '+version+' '+value.values.scope};
  }});
  const rule=await rules.save({...task,command:source,text:''});
  assert.equal(rule.text,'版本 1 工作区');
  available=false;
  await assert.rejects(rules.run(rule.id),/插件已停用/);
  assert.equal(calls.length,0);
  assert.equal(rules.snapshot().rules[0].history[0].state,'failed');
  assert.match(rules.snapshot().rules[0].history[0].error,/插件已停用/);
  rules.toggle(rule.id,false);
  const rename=await rules.save({...rule,enabled:false,name:'修订计划'});
  assert.equal(rename.name,'修订计划');
  available=true;
  version=2;
  await rules.run(rule.id);
  assert.equal(calls[0].text,'版本 2 工作区');
  assert.deepEqual(resolved,{...source,roleId:'reviewer'});
  assert.equal(calls[0].source.pluginId,source.pluginId);
  store.setRoleEnabled('reviewer',false);
  await assert.rejects(rules.run(rule.id),/已停用/);
  assert.equal(calls.length,1);
});

test('the saved delivery check is frozen on the occurrence before a later rule edit',async t=>{
  const entered=Promise.withResolvers();
  const gate=Promise.withResolvers();
  const {rules,calls}=memory(t,{dispatch:async(input,saveRun)=>{entered.resolve();await gate.promise;return saveRun(input);}});
  const first={path:'reports/weekly.md',contains:'a verified delivery'};
  const rule=await rules.save({...task,acceptance:first});
  assert.deepEqual(rule.acceptance,first);
  const running=rules.run(rule.id);
  await entered.promise;
  const updated=await rules.save({...rule,acceptance:null});
  gate.resolve();
  await running;
  assert.equal(updated.acceptance,null);
  assert.deepEqual(calls[0].source.acceptance,first);
  await rules.run(rule.id);
  assert.equal(calls[1].source.acceptance,undefined);
});

test('a reader can require a reply without a file, or combine both checks on the next occurrence',async t=>{
  const {rules,calls}=memory(t);
  await assert.rejects(rules.save({...task,acceptance:{path:'',contains:'',replyContains:''}}));
  const rule=await rules.save({...task,acceptance:{replyContains:'校验编号 ABC'}});
  assert.equal(rule.acceptance.replyContains,'校验编号 ABC');
  assert.ok(!rule.acceptance.path);
  await rules.run(rule.id);
  const combined={path:'reports/weekly.md',contains:'交接',replyContains:'核对完成'};
  await rules.save({...rule,acceptance:combined});
  await rules.run(rule.id);
  assert.equal(calls[0].source.acceptance.replyContains,'校验编号 ABC');
  assert.ok(!calls[0].source.acceptance.path);
  assert.deepEqual(calls[1].source.acceptance,combined);
});

test('invalid frequencies and missing folders are rejected, a deleted project is reported at dispatch',async t=>{
  const {rules,calls}=memory(t);
  for(const schedule of [{type:'interval',minutes:0},{type:'interval',minutes:1.5},{type:'daily',time:'24:00'},{type:'weekly',time:'09:00',weekday:7}]) {
    await assert.rejects(rules.save({...task,schedule}));
  }
  await assert.rejects(rules.save({...task,project:'relative'}),/项目文件夹/);
  const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'agentdeck-rule-directory-'));
  t.after(()=>fs.rmSync(scratch,{recursive:true,force:true}));
  const sub=path.join(scratch,'workspace');
  fs.mkdirSync(sub);
  const rule=await rules.save({...task,project:sub});
  fs.rmdirSync(sub);
  await assert.rejects(rules.run(rule.id),/文件夹不存在/);
  assert.equal(calls.length,0);
  assert.equal(rules.snapshot().rules[0].history[0].state,'failed');
  assert.equal(rules.snapshot().rules[0].busy,false);
});
