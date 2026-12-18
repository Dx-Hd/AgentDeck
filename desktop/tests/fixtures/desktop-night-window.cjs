'use strict';

// Starts the built workbench against an identity-checked disposable profile.
// Production main, preload, scheduler, renderer, draft and test runner. The
// only callable provider in this exercise is the local function below.
require('./windows-ui-display.cjs');
const {app,BrowserWindow,screen,Tray}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {digest,scheduledDetail}=require('./overnight-goal-record.cjs');
const proof=require('./desktop-night-proof.cjs');
const {watchShutdown,watchNightDisplay}=require('./night-shutdown.cjs');
const readText=file=>proof.bytes(file).toString('utf8');
async function wait(name,read,timeout=20000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {
    const result=await read();
    if(result) return result;
    await delay(80);
  }
  throw Error('未观察到 '+name);
}

async function main() {
  const option=name=>app.commandLine.getSwitchValue(name);
  const folder=option('user-data-dir'),root=path.dirname(path.dirname(folder)),phase=option('night-phase');
  const metadata=proof.settings(root);
  const {plan,display}=metadata.body;
  assert.equal(option('night-proof'),metadata.sha256);
  const index=proof.phases.indexOf(phase);
  assert.ok(index>=0 && !fs.existsSync(path.join(root,phase+'.json')));
  const previous=index?proof.read(root,proof.phases[index-1]):metadata;
  const {lab,profile,project}=proof.fixture(root,metadata);
  const background=phase==='background',first=phase==='set';
  assert.equal(background,app.commandLine.hasSwitch('background'));
  assert.equal(folder,profile);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  const sample=path.join(lab,'home','unused-sample');
  assert.equal(process.env.AGENTDECK_SAMPLE_ROOT,sample);
  assert.ok(!fs.existsSync(sample));
  assert.equal(process.env.AGENTDECK_UI_TEST_DISPLAY_ID,String(display));
  assert.equal(process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS,'1');
  // A fresh temporary home has no Windows known-folder registration.
  // Supply Electron's per-process paths without consulting the daily profile.
  app.setPath('appData',path.join(lab,'home'));
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  const file=path.join(profile,'workspace.sqlite');
  assert.equal(fs.existsSync(file),!first);
  if(first) {
    const {Store}=require('../../core/store.cjs');
    const {portableRecipe}=require('../../core/workflows.cjs');
    const recipe=portableRecipe({name:'商城搜索空状态修复',text:'修改 search.js，确保 getSearchView 返回 verified。禁止二次委派。',
      steps:[{id:'edit',roleId:'developer',roleName:'开发工程师',kind:'work',access:'write',
        goal:'修改 search.js 中的 getSearchView，保留测试原文。',dependsOn:[]}],
      acceptance:{path:'search.js',contains:'getSearchView'}});
    const seed=new Store(file);
    try {
      seed.set('project',project);
      // The clean profile starts with one validated recipe, no rules, no
      // conversation history, no receipt, and no provisioned model account.
      seed.set('workflowsV1',[{...recipe,id:require('node:crypto').randomUUID(),createdAt:Date.now(),parameters:[]}]);
    } finally {seed.close();}
  }
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && fs.realpathSync.native(file)===file);
  let db,store,tray;
  const quit=watchShutdown(app,()=>db);
  const calls=[];
  require('../../core/providers.cjs').createProviders=target=>{
    store=target;
    db=target.db;
    return {
      findBinary:id=>id==='codex'?path.join(profile,'simulated.exe'):null,
      probeTools:async()=>[{id:'codex',available:true,path:'simulated',access:['read','write']}],
      listModels:async({project:cwd})=>({provider:'codex',workspace:cwd,defaultModel:'night-local',
        models:[{id:'night-local',access:['read']}]}),
      async runStep(input) {
        assert.ok(background && calls.length<4 && Date.now()>=plan.due);
        assert.equal(input.sessionId,undefined);
        assert.equal(input.role.access,'read');
        assert.notEqual(input.project,project);
        assert.ok(path.relative(profile,input.project).split(path.sep)[0]==='proposal-workspaces');
        proof.fixture(root,metadata);
        input.beforePrompt(input.role);
        const write=!!input.schema?.properties?.edits;
        assert.ok(write || input.schema?.properties?.approved);
        calls.push(write?'write':'review');
        const value=calls.length===1?proof.original.replace('pending','first'):proof.corrected;
        return {text:JSON.stringify(write?{summary:'核对搜索变更',edits:[{path:'search.js',content:value}]}:
          {approved:true,detail:'已核对草稿，按实测结果决定是否返工。'})};
      },
    };
  };
  const setMenu=Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu=function(value) {
    setMenu.call(this,value);
    tray=this;
    this.setToolTip('AgentDeck · 临时夜测');
  };
  app.setName('AgentDeck · 临时夜测');
  await app.whenReady();
  const primary=metadata.body.displayRole==='primary';
  const guard=watchNightDisplay(screen,display,app,()=>background,metadata.body.displayRole);
  assert.ok(screen.getAllDisplays().some(item=>item.id===display) && (screen.getPrimaryDisplay().id===display)===primary);
  require('../../main.cjs');
  const win=await wait('实际工作台',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const overview=()=>dom(project=>window.agentDeck.goalOverview({project}),project);
  const state=await wait('测试屏幕与隔离工作区',async()=>{
    if(background?(!tray || tray.isDestroyed()):!win.isVisible()) return;
    if(!await dom(()=>!!document.querySelector('[data-testid="nav-automations"]'))) return;
    return snapshot();
  });
  assert.equal(state.userDataDir,profile);
  assert.equal(state.project,project);
  assert.ok(state.features.longGoals);
  const runtime=proof.observeRuntime('scheduled',state.features);
  assert.equal(win.isVisible(),!background);
  assert.equal(win.isFocused(),false);
  assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
  const ready=Date.now();
  const event={phase,runtime,previous:previous.sha256,pid:process.pid,platform:process.platform,electron:process.versions.electron,
    ready,visible:win.isVisible(),focused:win.isFocused(),display,tray:!!tray && !tray.isDestroyed(),calls};
  if(first) {
    assert.ok(ready<plan.due);
    assert.equal(state.automations.rules.length,0);
    const workflow=state.workflows.find(row=>row.name==='商城搜索空状态修复');
    assert.ok(workflow);
    const goal={version:2,durationMinutes:10,parallelism:2,decompose:false,
      allowedPaths:['search.js'],prohibited:['不得改动测试'],deadline:plan.cutoff,
      maxRounds:2,maxReworks:1,maxActions:6,acceptance:{version:1,items:[
        {id:'return-value',kind:'file',required:true,path:'search.js',contains:"return 'verified'",
          freshness:'changed',text:'修改搜索结果为 verified。'},
        {id:'regression',kind:'test',required:true,text:'运行原有搜索测试',scriptId:'node:test'},
      ]}};
    const time=new Date(plan.due);
    const schedule={type:'daily',time:[time.getHours(),time.getMinutes()].map(n=>String(n).padStart(2,'0')).join(':')};
    const rule=await dom(input=>window.agentDeck.saveAutomation(input),{enabled:true,name:'跨日交付核对',project,
      workflow:{id:workflow.id,values:{}},goal,schedule});
    assert.ok(rule.enabled && rule.nextAt===plan.due && !rule.history.length);
    assert.deepEqual(await overview(),[]);
    Object.assign(event,{ruleId:rule.id,nextAt:rule.nextAt,rule:proof.ruleState(db)});
    proof.verifyRule(event.rule,phase,plan,rule.id,undefined,Date.now());
  } else {
    const ruleId=previous.body.ruleId;
    assert.equal(state.automations.rules.length,1);
    assert.equal(state.automations.rules[0].id,ruleId);
    if(background) {
      assert.ok(ready<plan.due);
      assert.equal(state.automations.rules[0].nextAt,plan.due);
      assert.deepEqual(await overview(),[]);
      while(Date.now()<plan.due) await delay(plan.due-Date.now());
    } else assert.ok(ready>=plan.reopen);
    const report=await wait('定时触发后的目标报告',async()=>{
      const rows=await overview();
      assert.ok(rows.length<=1);
      return rows.length && !['queued','running'].includes(rows[0].state) && rows[0];
    },90000);
    assert.equal(report.state,'passed',report.reason);
    assert.deepEqual(report.origin,{kind:'schedule',ruleName:'跨日交付核对',at:plan.due});
    assert.deepEqual(report.rounds[0].failedItems,['修改搜索结果为 verified。','运行原有搜索测试']);
    assert.deepEqual(report.rounds[1].failedItems,[]);
    assert.equal(report.canAdopt,true);
    assert.equal(report.remaining,0);
    assert.deepEqual(report.files,['search.js']);
    assert.equal(report.adoptedAt,undefined);
    assert.ok(report.items.every(item=>item.state==='passed'));
    assert.deepEqual(report.checks.map(item=>item.exitCode),[1,0]);
    assert.ok(report.checks.every(item=>item.trusted));
    assert.ok(report.todo.some(item=>item.includes('决定是否采纳')));
    const [rule]=(await snapshot()).automations.rules;
    const expired=!background && plan.mode==='overnight';
    assert.equal(rule.enabled,!expired);
    assert.equal(rule.nextAt,null);
    assert.equal(rule.goalWindow,expired?'expired':'last');
    const thread=store.readArchivedThread(report.threadId),run=thread.runs[0];
    assert.deepEqual(run.deliveryChecks.map(row=>Object.fromEntries(row.items.map(item=>[item.id,item.state]))),[
      {'inherited-file':'passed','return-value':'failed',regression:'failed'},
      {'inherited-file':'passed','return-value':'passed',regression:'passed'},
    ]);
    assert.equal(thread.runs.length,1);
    assert.equal(run.id,report.runId);
    assert.equal(run.source.trigger,'schedule');
    assert.equal(run.source.at,plan.due);
    assert.equal(rule.history.length,1);
    assert.equal(rule.history[0].runId,run.id);
    assert.equal(rule.history[0].threadId,thread.id);
    assert.ok(run.verifications.every(item=>item.caseProof===1 && item.workbenchTest && item.nodeTest.skipped===0));
    assert.equal(run.goal.adoptedAt,undefined);
    assert.equal(readText(path.join(run.goal.directory,'search.js')),proof.corrected);
    assert.equal(readText(path.join(run.goal.directory,'search.test.cjs')),proof.check);
    const markdown=require('../../core/workflow-goal.cjs').goalMarkdown(thread,run);
    const receipts=run.verifications.map(({id,exitCode})=>({id,exitCode}));
    assert.deepEqual(receipts,report.checks.map(({id,exitCode})=>({id,exitCode})));
    const scope=proof.goalScope(run.goal.config);
    assert.deepEqual(proof.goalScope(report.config),scope);
    const execution={threadId:thread.id,runId:run.id,receipts,scope,occurrences:rule.history.map(item=>item.occurrence),
      adopted:!!report.adoptedAt,canAdopt:report.canAdopt,rounds:report.rounds.map(item=>item.state),
      draft:digest(readText(path.join(run.goal.directory,'search.js'))),markdown:digest(markdown)};
    assert.deepEqual(execution.rounds,['failed','passed']);
    execution.detail=scheduledDetail(report,run,{directory:profile,file:'search.test.cjs',name:'搜索交付',exits:[1,0]});
    proof.verifyExecution(execution,plan,markdown);
    Object.assign(event,{execution,ruleId,created:run.createdAt,rule:proof.ruleState(db)});
    proof.verifyRule(event.rule,phase,plan,ruleId,execution,Date.now());
    if(background) {
      assert.equal(win.isVisible(),false);
      assert.deepEqual(calls,['write','review','write','review']);
    } else {
      assert.deepEqual(execution,previous.body.execution);
      assert.equal(calls.length,0);
      await dom(()=>document.querySelector('[data-testid="nav-automations"]').click());
      const period=plan.mode==='overnight'?'night':'recent';
      await wait('持续目标时间筛选',()=>dom(()=>!!document.querySelector('[data-testid="goal-period"]')));
      await dom(value=>{
        const field=document.querySelector('[data-testid="goal-period"]');
        field.value=value;
        field.dispatchEvent(new Event('change',{bubbles:true}));
      },period);
      const range=await wait('报告本机时段',()=>dom(()=>document.querySelector('[data-testid="goal-range"]')?.innerText));
      assert.ok(range.includes('本机时间'));
      if(period==='night') assert.ok(range.includes('20:00:00') && range.includes('08:00:00'));
      const text=await wait('隔夜报告卡片',()=>dom(id=>{
        const card=document.querySelector('[data-testid="goal-report-'+id+'"]');
        if(card?.dataset.state!=='passed') return;
        card.scrollIntoView({block:'center'});
        return card.innerText;
      },run.id));
      assert.match(text,/第 2 \/ 2 轮/);
      assert.ok(text.includes('跨日交付核对') && text.includes(run.id.slice(0,8)));
      assert.match(text,/待本机采纳/);
      const next=await wait('定时规则的截止状态',()=>dom(id=>document.querySelector('[data-testid="automation-next-'+id+'"]')?.innerText,ruleId));
      assert.equal(next,plan.mode==='overnight'?'已到截止时间，不再触发':'截止前没有下次计划');
      const controls=await dom(id=>({
        period:document.querySelector('[data-testid="goal-period"]').value,
        runDisabled:document.querySelector('[data-testid="automation-run-'+id+'"]').disabled,
        toggleDisabled:document.querySelector('[data-testid="automation-toggle-'+id+'"]').disabled,
      }),ruleId);
      const details=await dom(id=>{
        const card=document.querySelector('[data-testid="goal-report-'+id+'"]');
        const closed=Array.from(card.querySelectorAll('details.goal-history:not([open])'));
        const click=section=>section.querySelector('summary').click();
        const read=node=>node.getClientRects().length?node.innerText.replace(/\s+/g,' ').trim():'';
        const labels=(node,selector)=>Array.from(node.querySelectorAll(selector),read);
        const enabled=action=>card.querySelector('[data-testid="goal-'+action+'-'+id+'"]')?.disabled===false;
        // Only open disclosure controls. Never click a decision button.
        closed.forEach(click);
        try {
          return {rounds:Array.from(card.querySelectorAll('details[open] .goal-round'),row=>labels(row,'p')),
            changes:labels(card,'[data-testid="goal-plan-'+id+'"][open] > div'),
            todo:labels(card,'details.goal-history[open] > ul > li'),
            adoptEnabled:enabled('adopt'),retainEnabled:enabled('retain')};
        } finally {
          closed.forEach(click);
          card.scrollIntoView({block:'center'});
        }
      },run.id);
      const view={...controls,range,next,details};
      proof.verifyView(view,plan,execution);
      assert.match(text,/隔离草稿/);
      assert.match(text,/变更文件 search\.js/);
      assert.match(text,/通过/);
      assert.doesNotMatch(text,/已采纳/);
      assert.equal(win.isFocused(),false);
      assert.ok(win.isVisible());
      await delay(250);
      const image=(await web.capturePage()).toPNG();
      // Only a daytime quick check may retire its own still-enabled rule.
      // The overnight observation must stand without a corrective write.
      const paused=expired?rule:await dom(id=>window.agentDeck.toggleAutomation({id,enabled:false}),ruleId);
      assert.equal(paused.enabled,false);
      fs.writeFileSync(path.join(root,'report.md'),markdown,{flag:'wx',flush:true});
      fs.writeFileSync(path.join(root,'report.png'),image,{flag:'wx',flush:true});
      Object.assign(event,{rendered:true,paused:!paused.enabled,image:digest(image),view,
        stoppedBy:expired?'deadline':'quick-cleanup'});
    }
  }
  proof.fixture(root,metadata);
  assert.ok(!fs.existsSync(sample));
  assert.equal(proof.settings(root).sha256,metadata.sha256);
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,first?0:1);
  const resources=app.getAppMetrics();
  const last=proof.save(root,phase,{...event,integrity:'ok',at:Date.now(),
    original:digest(readText(path.join(project,'search.js'))),test:digest(readText(path.join(project,'search.test.cjs'))),
    resources:{processes:resources.length,workingSetKiB:resources.reduce((n,row)=>n+row.memory.workingSetSize,0)}});
  guard.check();
  quit(guard.verified(exit=>proof.save(root,phase+'-exit',{...exit,phase,previous:last})));
}

main().catch(error=>{console.error(error.stack);app.exit(1);});
