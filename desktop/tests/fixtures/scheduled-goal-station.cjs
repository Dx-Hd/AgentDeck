'use strict';

// An isolated AgentDeck scheduler. It cannot invoke any installed provider,
// open a remote channel, write into a checkout or adopt a draft.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../../core/store.cjs');
const {Engine}=require('../../core/engine.cjs');
const {Automations}=require('../../core/automations.cjs');
const {ProposalWorkspaces}=require('../../core/proposal-workspace.cjs');
const {ProjectCommands}=require('../../core/project-commands.cjs');
const {goalMarkdown}=require('../../core/workflow-goal.cjs');
const {file,check,proposal,config,acceptance}=require('./long-goal.cjs');
const {digest,checkNodeCase,scheduledDetail}=require('./overnight-goal-record.cjs');
const {runtime,scopeLine,observeDispatch,scheduledExecution}=require('./overnight-goal-execution.cjs');

const before='待办';
const testCode=[
  "const test=require('node:test'),assert=require('node:assert/strict');",
  "test('交付与原验收一致',()=>assert.equal(require('node:fs').readFileSync('title.txt','utf8'),'完成'));",
].join('\n');
const names=['中断后核对','独立后续任务'];
const read=file=>fs.readFileSync(file,'utf8');
const schedule=at=>{
  const date=new Date(at);
  return {type:'daily',time:[date.getHours(),date.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')};
};

async function station(phase,lab,plan,record) {
  const project=path.join(lab,'project'),db=path.join(lab,'jobs.sqlite');
  const source=path.join(project,'title.txt'),test=path.join(project,'check.test.cjs');
  const first=phase==='interrupt',last=phase==='verify';
  const workflow={id:'night-sequence',name:'跨时段工作台验证',project,text:'只在隔离草稿中修改 title.txt 并按原标准测试。',
    steps:[{id:'title',roleId:'developer',kind:'work',access:'write',goal:'按用户的验收要求更新标题',dependsOn:[]}]};
  if(first) {
    assert.deepEqual(fs.readdirSync(lab),[]);
    fs.mkdirSync(project);
    fs.writeFileSync(source,before,{flag:'wx'});
    fs.writeFileSync(test,testCode,{flag:'wx'});
  }
  function checked() {
    assert.equal(fs.realpathSync.native(project),project);
    assert.deepEqual(fs.readdirSync(project).sort(),['check.test.cjs','title.txt']);
    for(const file of [source,test,db,db+'-wal',db+'-shm']) {
      if(!fs.existsSync(file)) continue;
      const stat=fs.lstatSync(file);
      assert.ok(stat.isFile() && stat.nlink===1 && fs.realpathSync.native(file)===file);
    }
    assert.equal(read(source),before);assert.equal(read(test),testCode);
  }
  checked();
  if(!first) assert.ok(fs.existsSync(db));
  const store=new Store(db),events=[],calls=[],dispatches=[];
  const integrity=()=>{
    checked();
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
  };
  const jobs=()=>Array.from(store.threads.values()).flatMap(thread=>thread.runs.map(run=>({thread,run})))
    .sort((left,right)=>left.run.source.at-right.run.source.at);
  const testSpec={directory:lab,file:'check.test.cjs',name:'交付与原验收一致'};
  function details(report,saved,index) {
    const result=scheduledDetail(report,saved,{...testSpec,exits:index?[1,0]:[0]});
    assert.equal(read(path.join(saved.goal.directory,'title.txt')),'完成');
    assert.equal(read(path.join(saved.goal.directory,'check.test.cjs')),testCode);
    return result;
  }
  function entry(index) {
    const {thread,run}=jobs()[index];
    const saved=store.readArchivedThread(thread.id).runs.find(row=>row.id===run.id);
    assert.equal(saved.source.at,plan.due[index]);
    assert.equal(saved.source.occurrence,'schedule:'+plan.due[index]);
    assert.equal(saved.source.trigger,'schedule');
    assert.equal(saved.source.name,names[index]);
    assert.equal(saved.goal.adoptedAt,undefined);
    assert.equal(saved.goal.remaining+saved.goal.actions.length,saved.goal.config.maxActions);
    assert.equal(new Set(saved.goal.actions.map(item=>item.id)).size,saved.goal.actions.length);
    assert.ok(saved.createdAt>=plan.due[index] && saved.createdAt<=plan.due[index]+5*60000);
    return {thread,run,saved};
  }
  const adapters={probeTools:async()=>[],runStep:async input=>{
    checked();
    assert.ok(!last && Date.now()<plan.deadline && input.project!==project);
    const relative=path.relative(lab,fs.realpathSync.native(input.project));
    assert.ok(relative && !path.isAbsolute(relative) && !relative.startsWith('..'));
    assert.equal(input.role.access,'read');
    assert.equal(input.sessionId,undefined);
    input.beforePrompt(input.role);
    const review=!!input.schema?.properties?.approved;
    assert.ok(review || input.schema?.properties?.edits);
    calls.push(review?'review':'write');
    assert.ok(calls.length<=(first?2:4));
    const {saved}=entry(first?0:1);
    observeDispatch(engine,saved,input,calls.at(-1),dispatches);
    if(!review) return proposal(!first && calls.length===1?'待复验':'完成');
    const receipt=saved.verifications.at(-1);
    assert.equal(receipt.workbenchTest,true);
    assert.equal(receipt.exitCode,!first && calls.length===2?1:0);
    if(first) {
      const action=saved.goal.actions.at(-1);
      assert.ok(action.kind==='review' && action.state==='running' && action.dispatchedAt && !action.finishedAt);
      assert.deepEqual(calls,['write','review']);
      const report=engine.goalOverview({project}).find(row=>row.runId===saved.id);
      assert.equal(report.checks.length,1);
      checkNodeCase(receipt,report.checks[0],{...testSpec,project:path.join(lab,'proposal-workspaces',digest(saved.id),'project'),round:1,exit:0});
      integrity();
      record('sent',{run:saved.id,due:saved.source.at,created:saved.createdAt,action:action.id,
        execution:scheduledExecution(saved),dispatches,
        receipt:receipt.id,receiptHash:digest(JSON.stringify(receipt)),exit:receipt.exitCode,calls,integrity:true});
      // Deliberately leave this child's SQLite connection unclosed.
      process.exit(73);
    }
    return {text:JSON.stringify({approved:true,detail:receipt.exitCode?'失败属实，按原要求返工。':'实际复验通过。'})};
  }};
  const engine=new Engine(store,adapters,()=>{},new ProposalWorkspaces(lab,store.relayLock));
  engine.goalTrial=true;
  engine.goalCommands=new ProjectCommands();
  const scope=runtime(engine,'Automations.start');
  const service=new Automations({store,resolveWorkflow:async ref=>{
    assert.equal(ref.id,workflow.id);
    return structuredClone(workflow);
  },dispatch:async request=>{
    assert.equal(request.project,project);
    assert.ok(!last && request.workflow && request.source.trigger==='schedule');
    assert.equal(request.source.at,plan.due[first?0:1]);
    assert.equal(events.push(request.source.occurrence),1);
    return engine.dispatchWorkflow(request);
  }});
  engine.isAutomationPaused=id=>!service.rules.some(row=>row.id===id && row.enabled);
  engine.pauseGoalRule=id=>{if(!engine.isAutomationPaused(id)) service.toggle(id,false);};
  try {
    await engine.setProject(project);
    await engine.recoverDeliveries();
    await engine.recoverAutomationRuns();
    if(first) {
      const ruleIds=[];
      for(const [i,at] of plan.due.entries()) {
        const goal={...config(),deadline:plan.deadline,maxRounds:2,maxReworks:1,maxActions:6,acceptance:acceptance(file,check)};
        const rule=await service.save({name:names[i],project,enabled:true,workflow:{id:workflow.id,values:{}},goal,schedule:schedule(at)});
        assert.equal(service.get(rule.id).nextAt,at);
        ruleIds.push(rule.id);
      }
      assert.equal(service.rules.length,2);
      record('armed',{due:plan.due,provider:'simulated',scope,ruleIds});
    } else {
      integrity();
      const {saved}=entry(0);
      const report=engine.goalOverview({project}).find(row=>row.runId===saved.id);
      assert.equal(saved.goal.state,'paused');
      assert.equal(report.canResume,false);
      assert.equal(report.canAdopt,false);
      assert.equal(report.actions.at(-1).state,'interrupted');
      assert.ok(report.actions.at(-1).dispatchedAt);
      assert.equal(saved.verifications.length,1);
      assert.equal(saved.verifications[0].exitCode,0);
      assert.equal(jobs().length,last?2:1);
      await assert.rejects(engine.changeGoal({threadId:report.threadId,runId:report.runId,version:report.version,action:'resume'}));
      assert.deepEqual(events,[]);
      assert.deepEqual(calls,[]);
      record(last?'rechecked':'recovered',{run:saved.id,action:report.actions.at(-1).id,canResume:false,calls:0,
        scope,execution:scheduledExecution(saved),dispatches,
        detail:details(report,saved,0),integrity:true});
    }
    if(!last) {
      const due=plan.due[first?0:1];
      assert.ok(Date.now()<due,'准备完成时已错过测试时刻。');
      service.start();
      // The ordinary scheduler owns its timer. The harness only observes it.
      await delay(Math.max(0,due-Date.now()));
      for(;;) {
        if(Date.now()>=Math.min(plan.deadline,due+5*60000)) throw Error('未在观察时段内收到计划任务。');
        const current=jobs()[first?0:1]?.run;
        if(current && !engine.active.has(current.id) && !['queued','running'].includes(current.state)) break;
        await delay(100);
      }
      assert.ok(!first,'首项未到达指定的复核中断点。');
      assert.deepEqual(events,['schedule:'+due]);
      assert.deepEqual(calls,['write','review','write','review']);
    }
    await Promise.all([service.tick(),service.tick()]);
    integrity();
    assert.equal(jobs().length,2);
    assert.equal(service.rules.length,2);
    for(const [i,at] of plan.due.entries()) {
      const {thread,saved}=entry(i);
      const rule=service.get(saved.source.id);
      assert.equal(rule.pending,null);
      assert.equal(rule.history.length,1);
      const [event]=rule.history;
      assert.equal(event.threadId,thread.id);
      assert.equal(event.runId,saved.id);
      assert.equal(event.occurrence,'schedule:'+at);
    }
    const {thread,saved}=entry(1);
    const report=engine.goalOverview({project}).find(item=>item.runId===saved.id);
    assert.equal(report.state,'passed',saved.error);
    assert.equal(report.canAdopt,true);
    assert.equal(report.remaining,0);
    assert.ok(report.items.every(item=>item.state==='passed'));
    assert.deepEqual(report.rounds.map(row=>row.state),['failed','passed']);
    assert.deepEqual(saved.verifications.map(row=>row.exitCode),[1,0]);
    assert.ok(saved.verifications.every(row=>row.workbenchTest && row.caseProof===1 && row.nodeTest.skipped===0));
    assert.equal(read(path.join(saved.goal.directory,'title.txt')),'完成');
    assert.equal(read(source),before);
    if(last) {
      assert.deepEqual(calls,[]);assert.deepEqual(events,[]);
      const prior=entry(0);
      const markdown=[scopeLine(scope),goalMarkdown(prior.thread,prior.saved),goalMarkdown(thread,saved)].join('\n\n');
      for(const id of [...prior.saved.verifications,...saved.verifications].map(row=>row.id)) assert.ok(markdown.includes(id));
      assert.ok(markdown.includes('已暂停') && markdown.includes('通过') && markdown.includes('待处理'));
      fs.writeFileSync(path.join(path.dirname(lab),'report.md'),markdown,{flag:'wx'});
    }
    record(last?'verified':'completed',{run:saved.id,due:saved.source.at,created:saved.createdAt,calls,
      execution:scheduledExecution(saved),dispatches,
      receipts:saved.verifications.map(row=>[row.id,row.exitCode]),detail:details(report,saved,1),
      adopted:false,integrity:true,occurrences:2});
  } finally {
    await service.stop();
    await engine.stop();
    await engine.goalCommands.close();
    assert.ok(!service.inFlight.size && !engine.goalCommands.active.size && !engine.timers.size && !engine.active.size);
    integrity();store.close();
  }
}
module.exports={station};
