'use strict';

require('./windows-ui-display.cjs');
const {app,BrowserWindow,screen,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const proof=require('./desktop-night-proof.cjs');
const {watchShutdown,watchNightDisplay}=require('./night-shutdown.cjs');
const {check}=require('./resident-evidence.cjs');
const {request,answer,settings,name,verifyTask,assertDue,publish}=require('../soak-workbench-resident.cjs');

async function until(label,read,limit=15000) {
  const timeout=performance.now()+limit;
  while(performance.now()<timeout) {
    const result=await read();
    if(result) return result;
    await delay(60);
  }
  throw Error('没有等到'+label);
}

async function main() {
  const folder=app.commandLine.getSwitchValue('user-data-dir');
  const root=path.dirname(path.dirname(folder)),meta=settings(root);
  const {display,plan}=meta.body;
  assert.equal(app.commandLine.getSwitchValue('resident-proof'),meta.sha256);
  assert.ok(!app.commandLine.hasSwitch('background'));
  const {lab,project,profile}=proof.fixture(root,meta),home=path.join(lab,'home');
  assert.equal(folder,profile);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(process.env.AGENTDECK_SAMPLE_ROOT,path.join(home,'unused-sample'));
  assert.equal(process.env.AGENTDECK_RELAY_TRIAL,undefined);
  assert.equal(process.env.AGENTDECK_UI_TEST_DISPLAY_ID,String(display));
  assert.equal(process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS,'1');
  app.setPath('appData',home);
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  app.setName('AgentDeck · 临时驻留观测');
  const file=path.join(profile,'workspace.sqlite');
  assert.ok(!fs.existsSync(file));
  const {Store}=require('../../core/store.cjs');
  const seed=new Store(file);
  try {
    seed.set('project',project);
    assert.equal(seed.threads.size,0);
  } finally {seed.close();}
  assert.equal(fs.realpathSync.native(file),file);
  assert.equal(fs.statSync(file).nlink,1);
  let store,active=-1,calls=0;
  const quit=watchShutdown(app,()=>store?.db);
  require('../../core/providers.cjs').createProviders=target=>{
    assert.equal(store,undefined);
    store=target;
    return {
      findBinary:()=>null,probeTools:async()=>[{id:'codex',available:true,path:'simulated',access:['read']}],
      listModels:async()=>({models:[]}),
      async runStep(input) {
        assert.equal(calls,active);
        assert.equal(input.project,project);
        assert.equal(input.role.id,'developer');
        assert.equal(input.role.access,'read');
        assert.equal(input.sessionId,undefined);
        assert.ok(input.prompt.includes(request(active)));
        assertDue(plan,active,plan.mode==='quick' && active?rows[0].at:plan.first,Date.now());
        input.beforePrompt(input.role);
        calls++;
        return {text:answer(active)};
      },
    };
  };
  await app.whenReady();
  let hidden=false;
  const primary=meta.body.displayRole==='primary';
  const guard=watchNightDisplay(screen,display,app,()=>hidden,meta.body.displayRole);
  assert.ok(screen.getAllDisplays().some(item=>item.id===display) && (screen.getPrimaryDisplay().id===display)===primary);
  require('../../main.cjs');
  const win=await until('测试屏幕工作台',()=>BrowserWindow.getAllWindows().find(w=>
    w.webContents.getURL().endsWith('/compiled/index.html') && w.isVisible()));
  const web=win.webContents,rendererPid=web.getOSProcessId();
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',false);
  const state=await until('主界面就绪',()=>dom(()=>document.querySelector('[data-testid="nav-automations"]') &&
    window.agentDeck.snapshot()));
  assert.equal(state.userDataDir,profile);
  assert.equal(state.project,project);
  assert.equal(state.threads.length,0);
  assert.equal(state.automations.rules.length,0);
  assert.equal(state.features.handoff,false);
  assert.deepEqual(proof.observeRuntime('resident',state.features),meta.body.runtime);
  assert.equal(state.features.mobile,false);
  assert.equal(state.features.eventSync,false);
  assert.equal(win.isFocused(),false);
  assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
  hidden=true;
  win.hide();
  await until('隐藏窗口回执',async()=>!win.isVisible() && await dom(()=>window.agentDeck.snapshot().then(s=>s.windowVisible===false)));
  let unexpectedlyVisible=false;
  app.on('browser-window-created',()=>{unexpectedlyVisible=true;});
  win.on('show',()=>{unexpectedlyVisible=true;});
  win.on('focus',()=>{unexpectedlyVisible=true;});
  const rows=[],db=store.db;
  let previous=meta.sha256;
  for(let index=0;index<plan.count;index++) {
    const first=plan.mode==='quick' && rows.length?rows[0].at:plan.first;
    const due=first+index*plan.intervalMs;
    while(Date.now()<due) await delay(Math.min(due-Date.now(),60000));
    guard.check();
    assert.ok(Date.now()<plan.deadline && !unexpectedlyVisible && !win.isVisible() && !win.isFocused());
    assert.ok(Date.now()-due<=(plan.mode==='quick'?(index?3000:20000):90000),'错过观测窗口，不补发。');
    assert.equal(web.getOSProcessId(),rendererPid);
    assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
    assert.equal(display===screen.getPrimaryDisplay().id,primary);
    proof.fixture(root,meta);
    const runtime=proof.observeRuntime('resident',await dom(()=>window.agentDeck.snapshot().then(value=>value.features)));
    assert.equal(calls,index);
    assert.equal(store.threads.size,index);
    active=index;
    const at=Date.now(),elapsedMs=Math.round(performance.now());
    assertDue(plan,index,first,at);
    const {threadId,runId}=await dom(text=>window.agentDeck.send({text}),request(index));
    const thread=await until('独立派发完成',async()=>{
      const value=store.threads.get(threadId);
      if(!value || ['running','queued'].includes(value.runs[0]?.state)) return;
      const detail=await dom(id=>window.agentDeck.threadDetail({threadId:id}).then(r=>r.thread),threadId);
      assert.equal(detail?.id,threadId);
      assert.equal(detail.runs[0].id,runId);
      assert.equal(detail.runs[0].state,'completed',detail.runs[0].error);
      return value;
    });
    active=-1;
    assert.equal(calls,index+1);
    assert.equal(web.getOSProcessId(),rendererPid);
    const resources=app.getAppMetrics();
    const row={index,at,elapsedMs,pid:process.pid,rendererPid,display,runtime,visible:win.isVisible() || unexpectedlyVisible,
      focused:win.isFocused(),windows:BrowserWindow.getAllWindows().length,threadId,runId,stepId:thread.runs[0].steps[0].id,
      threads:db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,calls,
      integrity:db.prepare('PRAGMA integrity_check').get().integrity_check,state:thread.runs[0].state,
      access:thread.runs[0].steps[0].access,provider:'simulated',processes:resources.length,
      workingSetKiB:resources.reduce((sum,p)=>sum+p.memory.workingSetSize,0),heapBytes:process.memoryUsage().heapUsed,
      handles:process.getActiveResourcesInfo().length,
      listeners:ipcMain.eventNames().reduce((n,key)=>n+ipcMain.listenerCount(key),0),finishedAt:Date.now()};
    verifyTask(thread,row,project);
    rows.push(row);
    check(plan,rows,{display});
    previous=publish(root,name(index),{previous,row});
  }
  check(plan,rows,{display,complete:true});
  assert.equal(settings(root).sha256,meta.sha256);
  guard.check();
  assert.ok(!unexpectedlyVisible);
  quit(guard.verified(exit=>proof.save(root,'resident-exit',{...exit,phase:'resident',previous})));
}

main().catch(error=>{console.error(error.stack);app.exit(1);});
