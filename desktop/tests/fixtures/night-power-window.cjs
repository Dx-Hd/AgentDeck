'use strict';

require('./windows-ui-display.cjs');
const {app,BrowserWindow,screen,Tray,powerSaveBlocker}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const proof=require('./desktop-night-proof.cjs');
const {digest}=require('./overnight-goal-record.cjs');
const {check}=require('./night-power-evidence.cjs');
const {watchShutdown,watchNightDisplay}=require('./night-shutdown.cjs');
const {settings,record}=require('../soak-night-power.cjs');

async function until(label,read,limit=15000) {
  const timeout=performance.now()+limit;
  while(performance.now()<timeout) {
    const result=await read();
    if(result) return result;
    await delay(60);
  }
  throw Error('没有等到'+label);
}

// Observe calls made by the real workbench. Only the UI can acquire a
// request. Keep released IDs so every subsequent sample rechecks them too.
const handles=[];
function observePower() {
  const start=powerSaveBlocker.start.bind(powerSaveBlocker);
  const stop=powerSaveBlocker.stop.bind(powerSaveBlocker);
  powerSaveBlocker.start=type=>{
    assert.equal(type,'prevent-app-suspension');
    const id=start(type);
    handles.push({id,type,startedAt:Date.now(),stoppedAt:null});
    return id;
  };
  powerSaveBlocker.stop=id=>{
    const result=stop(id);
    const handle=handles.find(item=>item.id===id && item.stoppedAt===null);
    if(handle && !powerSaveBlocker.isStarted(id)) handle.stoppedAt=Date.now();
    return result;
  };
}

async function main() {
  const folder=app.commandLine.getSwitchValue('user-data-dir');
  const root=path.dirname(path.dirname(folder)),meta=settings(root);
  const {display,plan,runtime}=meta.body;
  assert.equal(app.commandLine.getSwitchValue('power-proof'),meta.sha256);
  assert.ok(!app.commandLine.hasSwitch('background'));
  assert.ok(Date.now()>=plan.start && Date.now()<plan.due[0]);
  const {lab,project,profile}=proof.fixture(root,meta),home=path.join(lab,'home');
  assert.equal(folder,profile);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(process.env.AGENTDECK_SAMPLE_ROOT,path.join(home,'unused-sample'));
  assert.equal(process.env.AGENTDECK_RELAY_TRIAL,undefined);
  assert.equal(process.env.AGENTDECK_UI_TEST_DISPLAY_ID,String(display));
  assert.equal(process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS,'1');
  assert.notEqual(process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS,'1');
  app.setPath('appData',home);
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  app.setName('AgentDeck · 临时接电观测');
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
  let store,calls=0,tray,menu;
  const quit=watchShutdown(app,()=>store?.db);
  require('../../core/providers.cjs').createProviders=target=>{
    assert.equal(store,undefined);
    store=target;
    return {
      findBinary:()=>null,probeTools:async()=>[],listModels:async()=>({models:[]}),
      async runStep() {calls++;throw Error('接电观测禁止派发任务。');},
    };
  };
  await app.whenReady();
  let hidden=false,unexpectedWindow=false;
  const primary=meta.body.displayRole==='primary';
  const guard=watchNightDisplay(screen,display,app,()=>hidden,meta.body.displayRole);
  assert.ok(screen.getAllDisplays().some(item=>item.id===display) && (screen.getPrimaryDisplay().id===display)===primary);
  observePower();
  const setMenu=Tray.prototype.setContextMenu;
  Tray.prototype.setContextMenu=function(value) {
    setMenu.call(this,value);
    tray=this;
    menu=value;
  };
  app.on('browser-window-focus',()=>{unexpectedWindow=true;});
  require('../../main.cjs');
  const win=await until('测试屏幕工作台',()=>BrowserWindow.getAllWindows().find(w=>
    w.webContents.getURL().endsWith('/compiled/index.html') && w.isVisible()));
  app.on('browser-window-created',()=>{unexpectedWindow=true;});
  win.on('show',()=>{if(hidden) unexpectedWindow=true;});
  const web=win.webContents,rendererPid=web.getOSProcessId();
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',false);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const state=await until('主界面就绪',()=>dom(()=>document.querySelector('[data-testid="nav-automations"]') &&
    window.agentDeck.snapshot()));
  assert.deepEqual(proof.observeRuntime('resident',state.features),runtime);
  assert.equal(state.features.longGoals,true);
  assert.equal(state.nightPower.onBattery,false,'接电观测需要接通交流电源。');
  const rows=[];
  let previous=meta.sha256,index=0;
  function checkWindow() {
    guard.check();
    assert.equal(unexpectedWindow,false,'观测时工作台抢占焦点或意外显示。');
    assert.equal(win.isVisible(),!hidden);
    assert.equal(win.isFocused(),false);
    assert.equal(web.getOSProcessId(),rendererPid);
    assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
    assert.equal(display===screen.getPrimaryDisplay().id,primary);
    assert.equal(calls,0);
  }
  const menuItem=label=>menu?.items.find(item=>item.label===label);
  async function observe(phase,image) {
    proof.fixture(root,meta);
    const view=await snapshot();
    checkWindow();
    assert.equal(view.userDataDir,profile);
    assert.equal(view.project,project);
    assert.equal(view.windowVisible,win.isVisible());
    assert.equal(view.threads.length,0);
    assert.equal(view.automations.rules.length,0);
    const db=store.db;
    const rules=JSON.parse(db.prepare("SELECT body FROM settings WHERE key='automations.v1'").get()?.body ?? '[]');
    assert.deepEqual(rules,[]);
    if(tray) {
      assert.ok(!tray.isDestroyed());
      assert.equal(!!menuItem('结束保持运行'),view.nightPower.active);
    }
    const row={phase,at:Date.now(),elapsedMs:Math.round(performance.now()),pid:process.pid,
      rendererPid:web.getOSProcessId(),display:screen.getDisplayMatching(win.getBounds()).id,
      runtime:proof.observeRuntime('resident',view.features),visible:win.isVisible(),focused:win.isFocused(),
      state:view.nightPower,threads:db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,
      rules:rules.length,calls,integrity:db.prepare('PRAGMA integrity_check').get().integrity_check,
      handles:handles.map(item=>({...item,started:powerSaveBlocker.isStarted(item.id)}))};
    if(image) row.image=digest(image);
    rows.push(row);
    check(plan,rows,{runtime,display,complete:phase==='deadline'});
    previous=record(root,index++,previous,row);
  }

  const click=id=>dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    if(!button || button.disabled) throw Error('按钮不可用 '+id);
    button.scrollIntoView({block:'center',behavior:'instant'});
    button.click();
  },id);
  const waitPanel=(status,active)=>until('保持运行面板 '+status,()=>dom((status,active)=>{
    const get=id=>document.querySelector('[data-testid="night-power-'+id+'"]');
    const error=document.querySelector('[data-testid="night-power"] [role="alert"]');
    if(error) throw Error(error.textContent);
    const button=get(active?'stop':'start');
    return get('state')?.textContent.includes(status) && button && !button.disabled &&
      !get(active?'start':'stop') && !!get('until')===!active;
  },status,active));
  async function setTime(at,valid) {
    const draft=new Date(at-new Date(at).getTimezoneOffset()*60000).toISOString().slice(0,16);
    await dom(value=>{
      const input=document.querySelector('[data-testid="night-power-until"]');
      if(input.type!=='datetime-local' || input.disabled) throw Error('结束时间输入不可用。');
      input.scrollIntoView({block:'center',behavior:'instant'});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new Event('change',{bubbles:true}));
    },draft);
    await until('本地结束时间校验 '+draft,()=>dom((draft,valid,at)=>{
      const get=id=>document.querySelector('[data-testid="night-power-'+id+'"]');
      const input=get('until'),state=get('state').textContent;
      const time=new Date(at).toLocaleString('zh-CN',{dateStyle:'long',timeStyle:'short',hourCycle:'h23'});
      return input.value===draft && input.validity.valid===valid && input.getAttribute('aria-invalid')===String(!valid) &&
        get('start').disabled===!valid && state.includes(valid?'预计结束于 '+time:'未来 24 小时内');
    },draft,valid,at));
  }
  const start=async()=>{
    checkWindow();
    await setTime(plan.until,true);
    await click('night-power-start');
    const end=new Date(plan.until).toLocaleString('zh-CN',{dateStyle:'long',timeStyle:'short',hourCycle:'h23'});
    await waitPanel('将于 '+end+' 结束',true);
  };
  const closeToTray=async()=>{
    hidden=true;
    win.close();
    await until('关闭后隐藏至托盘',()=>!win.isDestroyed() && !win.isVisible() && tray && !tray.isDestroyed());
    assert.ok(menuItem('结束保持运行')?.enabled);
    checkWindow();
  };
  await click('nav-automations');
  await until('规则页签',()=>dom(()=>!!document.querySelector('[data-testid="automation-rules-tab"]')));
  await click('automation-rules-tab');
  await waitPanel('未开启',false);
  await observe('initial');
  await setTime(plan.start-60000,false);
  await setTime(plan.until+86400000,false);
  assert.deepEqual((await snapshot()).nightPower,rows[0].state);
  assert.equal(handles.length,0);
  await start();
  await observe('manual-on');
  await click('night-power-stop');
  await waitPanel('已手动结束',false);
  await observe('manual-off');
  await start();
  await observe('tray-on');
  await closeToTray();
  menuItem('结束保持运行').click({});
  await until('托盘已解除保持运行',()=>!menuItem('结束保持运行'));
  await observe('tray-off');
  hidden=false;
  menuItem('打开工作台').click({});
  await until('托盘唤回原窗口',()=>win.isVisible());
  await waitPanel('已手动结束',false);
  await start();
  await dom(()=>document.querySelector('[data-testid="night-power"]').scrollIntoView({block:'center',behavior:'instant'}));
  await delay(250);
  checkWindow();
  const image=(await web.capturePage()).toPNG();
  proof.fixture(root,meta);
  fs.writeFileSync(path.join(root,'power.png'),image,{flag:'wx',flush:true});
  await observe('active',image);
  await closeToTray();
  for(const at of plan.due) {
    while(Date.now()<at) {
      checkWindow();
      assert.equal(handles[2].stoppedAt,null,'保持运行提前解除。');
      await delay(Math.min(at-Date.now(),60000));
    }
    await observe('sample');
  }
  // Never request a manual stop here. Require the native timer to release
  // the handle in the background before observing the resulting snapshot.
  while(Date.now()<plan.until) await delay(Math.min(plan.until-Date.now(),60000));
  await until('到期后自动解除原生请求',()=>handles[2].stoppedAt!==null,60000);
  await observe('deadline');
  assert.equal(settings(root).sha256,meta.sha256);
  checkWindow();
  quit(guard.verified(exit=>proof.save(root,'power-exit',{...exit,phase:'power',previous})));
}

main().catch(error=>{
  console.error(error.stack);
  for(const {id} of handles) {
    try {if(powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);}
    catch(failure) {console.error(failure);}
  }
  app.exit(1);
});
