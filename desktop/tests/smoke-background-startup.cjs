'use strict';

const {app,BrowserWindow,Tray,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const failureMode=app.commandLine.hasSwitch('agentdeck-background-probe-failure');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^ad-bg-startup-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(database)!==failureMode ||
  [root,profile,database].some(file=>fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())) {
  console.error('后台启动探测回归需要工作台提供的隔离配置目录。');app.exit(1);return;
}

const bundle=process.env.AGENTDECK_SMOKE_APP;
const desktop=path.join(bundle,'desktop');
const project=path.join(root,'project');
if(!failureMode) {
  for(const dir of [profile,project]) fs.mkdirSync(dir,{recursive:true});
  const {Store}=require(path.join(desktop,'core/store.cjs'));
  const store=new Store(database);
  try {
    store.set('project',project);
    store.set('tools',{codex:path.join(root,'unavailable-codex.exe'),antigravity:path.join(root,'unavailable-agy.exe')});
    store.set('automations.v1',[{id:'bg-probe-rule',name:'后台探测调度规则',project,roleId:'reviewer',enabled:true,
      schedule:{type:'daily',time:'09:00'},zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
      nextAt:Date.now()+86400000,history:[]}]);
  } finally {store.close();}
}

app.commandLine.appendSwitch('background');

const probeGate=Promise.withResolvers();
let probeCalls=0,modelStepCalls=0,catalogCalls=0;
const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>({...createProviders(...args),
  findBinary:()=>null,
  probeTools:async()=>{
    probeCalls++;
    if(probeCalls===1) return probeGate.promise;
    return [{id:'codex',name:'Codex',available:true,path:process.execPath,detail:'手动刷新就绪',access:['read','write']}];
  },
  listModels:async()=>{catalogCalls++;throw new Error('后台启动探测烟测不应读取模型列表。');},
  runStep:async()=>{modelStepCalls++;throw new Error('后台启动探测烟测不应执行模型步骤。');},
});

const {Automations}=require(path.join(desktop,'core/automations.cjs'));
const originalStart=Automations.prototype.start;
let startCalls=0;
let automationsInstance=null;
Automations.prototype.start=function(...args) {
  startCalls++;
  automationsInstance=this;
  return originalStart.apply(this,args);
};

let tray=null;
const setContextMenu=Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu=function(value) {
  setContextMenu.call(this,value);
  tray=this;
};

const errorLogs=[];
const originalConsoleError=console.error.bind(console);
console.error=(...args)=>{
  errorLogs.push(args.map(item=>String(item)).join(' '));
  originalConsoleError(...args);
};

const dispatchRequests=[],catalogRequests=[];
const handle=ipcMain.handle.bind(ipcMain);
const dispatchChannels=new Set(['deck:send','deck:runAutomation']);
ipcMain.handle=(channel,listener)=>handle(channel,channel==='deck:listModels'?(...args)=>{
  catalogRequests.push(channel);
  return listener(...args);
}:dispatchChannels.has(channel)?(...args)=>{
  dispatchRequests.push(channel);
  return listener(...args);
}:listener);

require(path.join(desktop,'main.cjs'));

async function wait(name,read) {
  const end=Date.now()+11000;
  while(Date.now()<end) {const result=await read();if(result)return result;await delay(40);}
  throw new Error('等待超时：'+name);
}

async function verify() {
  await app.whenReady();
  const win=await wait('后台工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  const snapshotTools=()=>win.webContents.executeJavaScript(
    '(async () => JSON.stringify((await window.agentDeck.snapshot()).tools))()',true).then(JSON.parse);
  const ensureNoDispatch=()=>{
    assert.deepEqual(catalogRequests,[],'托盘后台未打开模型菜单时，输入框不应发起模型目录请求');
    assert.equal(catalogCalls,0);
    assert.deepEqual(dispatchRequests,[],'后台启动探测不应派发任务');
    assert.equal(modelStepCalls,0,'后台启动探测不应执行模型步骤');
  };
  await wait('工具探测尚未返回时调度已启动',()=>startCalls>=1 && automationsInstance?.started && tray && !tray.isDestroyed());
  assert.equal(probeCalls,1,'初始工具连接探测应已发出');
  assert.equal(startCalls,1,'Automations.start 仅应调用一次');
  assert.equal(win.isVisible(),false,'后台启动窗口在工具探测等待期间应保持隐藏');

  await wait('后台输入框已就绪',()=>win.webContents.executeJavaScript(
    'Boolean(document.querySelector(\'[data-testid="composer-model"]\'))',true));
  assert.deepEqual(await snapshotTools(),[],'探测未返回前工具连接列表应保持为空');
  assert.equal(catalogCalls,0,'工具探测未返回时，输入框不应自动启动模型目录读取');
  ensureNoDispatch();

  if(!failureMode) {
    await win.webContents.executeJavaScript(`(()=>{
      window.__bgProbeToolsFrames=[];
      window.__bgProbeUnsub=window.agentDeck.subscribeWorkspace(frame=>{
        if(Array.isArray(frame?.globals?.tools)) window.__bgProbeToolsFrames.push(frame.globals.tools);
      });
    })()`,true);
    const resolvedTools=[{id:'codex',name:'Codex',available:true,path:process.execPath,detail:'模拟就绪',access:['read','write']}];
    probeGate.resolve(resolvedTools);
    await wait('deck:workspace 广播工具连接结果',()=>win.webContents.executeJavaScript(
      'window.__bgProbeToolsFrames.some(tools=>tools.some(tool=>tool.id==="codex" && tool.available===true))',true));
    await win.webContents.executeJavaScript('void window.__bgProbeUnsub?.()',true);
    const tools=await snapshotTools();
    assert.equal(tools.length,1);
    assert.equal(tools[0].id,'codex');
    assert.equal(tools[0].available,true);
    assert.equal(startCalls,1,'释放成功探测后不应重复启动调度');
    assert.equal(win.isVisible(),false,'释放成功探测后后台窗口仍应保持隐藏');
    ensureNoDispatch();
    console.log('PASS · 工具连接探测挂起时后台窗口保持隐藏且调度已启动，释放成功探测后正常广播连接结果。');
  } else {
    probeGate.reject(new Error('模拟工具连接探测失败'));
    await wait('初始工具探测失败记录原错误',()=>errorLogs.some(line=>line.includes('工具连接检测失败') && line.includes('模拟工具连接探测失败')));
    await delay(100);
    assert.deepEqual(await snapshotTools(),[],'初始工具探测失败后不应判定 CLI 已连接');
    assert.equal(catalogCalls,0,'工具探测失败后，输入框不应自动读取不可用的模型目录');
    const refreshed=await win.webContents.executeJavaScript(
      '(async () => JSON.stringify(await window.agentDeck.refreshTools()))()',true).then(JSON.parse);
    assert.equal(probeCalls,2,'初始探测失败后仍应保留手动刷新能力');
    assert.ok(Array.isArray(refreshed) && refreshed.some(tool=>tool.id==='codex' && tool.available===true));
    assert.ok((await snapshotTools()).some(tool=>tool.id==='codex' && tool.available===true));
    assert.equal(startCalls,1,'释放失败探测后不应重复启动调度');
    assert.equal(win.isVisible(),false,'释放失败探测后后台窗口仍应保持隐藏');
    ensureNoDispatch();
    console.log('PASS · 工具连接探测失败时保留原错误记录与手动刷新能力且不判定连接成功，调度保持运行且窗口保持隐藏。');
  }
}

verify().then(()=>app.quit(),error=>{originalConsoleError(error);app.exit(1);});
