'use strict';

const {app,BrowserWindow,Tray,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const earlyFault=app.commandLine.hasSwitch('agentdeck-check-engine-begin-error');
const closeFault=earlyFault || app.commandLine.hasSwitch('agentdeck-check-store-close-error');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^ad-tray-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || profile!==process.env.AGENTDECK_DATA_DIR ||
  fs.existsSync(path.join(profile,'workspace.sqlite'))!==closeFault) {
  console.error('托盘回归需要本轮指定的隔离配置目录。');app.exit(1);return;
}

const bundle=process.env.AGENTDECK_SMOKE_APP;
const project=path.join(root,'project');
if(closeFault) {
  require('./fixtures/tray-close-error-ui.cjs')({profile,project,bundle,earlyFault});
  return;
}
for(const dir of [profile,project]) fs.mkdirSync(dir,{recursive:true});
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
try {
  const at=Date.now()-1000;
  store.set('project',project);
  store.set('tools',{codex:path.join(root,'unavailable-codex.exe'),antigravity:path.join(root,'unavailable-agy.exe')});
  store.set('automations.v1',[{id:'tray-rule',name:'托盘回归规则',project,roleId:'reviewer',enabled:true,
    schedule:{type:'daily',time:'09:00'},zone:Intl.DateTimeFormat().resolvedOptions().timeZone,
    nextAt:Date.now()+86400000,history:[]}]);
  store.save({id:'tray-thread',title:'已交付的后台任务',project,createdAt:at,updatedAt:at,runs:[{
    id:'tray-run',createdAt:at,finishedAt:at,updatedAt:at,state:'completed',prompt:'工作台后台交付',
    source:{kind:'automation',id:'tray-rule',name:'托盘回归规则',occurrence:'manual:tray-run'},
    steps:[{id:'tray-step',roleId:'reviewer',kind:'review',state:'completed',verdict:'pass',output:'后台交付已完成。'}],
  }]});
} finally {store.close();}

let tray,menu;
const setContextMenu=Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu=function(value) {
  setContextMenu.call(this,value);
  tray=this;
  menu=value;
};
const extraRequests=[];
const handle=ipcMain.handle.bind(ipcMain);
const modelOrDispatch=new Set(['deck:listModels','deck:connectionModels','deck:send','deck:runAutomation']);
ipcMain.handle=(channel,listener)=>handle(channel,modelOrDispatch.has(channel)?(...args)=>{
  extraRequests.push(channel);
  return listener(...args);
}:listener);
require(path.join(bundle,'desktop/main.cjs'));

async function wait(name,read) {
  const end=Date.now()+11000;
  while(Date.now()<end) {const result=await read();if(result)return result;await delay(40);}
  throw new Error('等待超时：'+name);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(window=>window.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const read=(id,prop='textContent')=>dom((id,prop)=>document.querySelector('[data-testid="'+id+'"]')?.[prop],id,prop);
  const area=name=>read('automation-'+name+'-tab','ariaSelected').then(value=>value==='true');
  const saved=()=>dom(()=>JSON.parse(localStorage.getItem('agentdeck:automation-overview-filters')));
  const choose=(id,value)=>dom((id,value)=>{
    const select=document.querySelector('[data-testid="'+id+'"]');
    select.value=value;select.dispatchEvent(new Event('change',{bubbles:true}));
  },id,value);
  const menuClick=label=>{
    const item=menu.items.find(item=>item.label===label);
    assert.ok(item,label);
    item.click({});
  };
  const hide=async()=>{
    win.close();
    await wait('关闭后隐藏到托盘',()=>!win.isDestroyed() && !win.isVisible() && tray && !tray.isDestroyed());
  };
  const expected={range:'day',project,category:'delivered',area:'rules'};
  const checkOverview=async()=>{
    await wait('可见窗口显示筛选后的后台交付',async()=>win.isVisible() && await area('overview') && await read('overview-delivery-preview-tray-run'));
    assert.equal(await read('automation-overview-range','value'),expected.range);
    assert.equal(await read('automation-overview-project','value'),expected.project);
    assert.equal(await read('automation-overview-delivered','ariaPressed'),'true');
    assert.deepEqual(await saved(),expected);
  };

  await wait('工作台主导航',()=>read('nav-automations'));
  win.show();
  await wait('初始工作台可见',()=>win.isVisible());
  await click('nav-automations');
  await wait('工作台已读取隔离规则',()=>read('automation-rule-tray-rule'));
  await click('automation-overview-tab');
  await choose('automation-overview-range','day');
  await wait('总览已读取隔离项目',()=>dom(project=>Array.from(document.querySelector('[data-testid="automation-overview-project"]').options).some(option=>option.value===project),project));
  await choose('automation-overview-project',project);
  await click('automation-overview-delivered');
  await click('automation-rules-tab');
  assert.deepEqual(await saved(),expected);
  const requestsBeforeTray=extraRequests.length;

  await hide();
  menuClick('运行总览');
  await checkOverview();
  await click('nav-automations');
  await wait('主导航恢复主动选择的规则页签',()=>area('rules'));
  menuClick('运行总览');
  await checkOverview();
  console.log('PASS · 关闭到 Windows 托盘后唤回同一窗口，工作台已打开时也可直达，保留已保存筛选和规则页签偏好。');

  win.setSize(850,700);
  await wait('窗口进入窄屏布局',()=>dom(()=>matchMedia('(max-width: 1000px)').matches));
  await dom(()=>document.querySelector('.topbar .side-menu').click());
  await click('nav-automations');
  await wait('窄窗主导航恢复规则页签',()=>area('rules'));
  await hide();
  menuClick('运行总览');
  await checkOverview();
  assert.equal(win.getSize()[0],850);
  console.log('PASS · 850 像素宽窗口从托盘唤回后直接显示筛选过的运行总览。');

  await hide();
  menuClick('打开工作台');
  await checkOverview();
  menuClick('查看自动化');
  await wait('查看自动化沿用普通入口',()=>area('rules'));
  assert.deepEqual(extraRequests.slice(requestsBeforeTray),[]);
  console.log('PASS · 打开工作台保留当前页面，查看自动化恢复常用页签，未调用派发或模型读取。');

  const currentVersion=JSON.parse(fs.readFileSync(path.join(bundle,'package.json'),'utf8')).version;
  const versionParts=String(currentVersion).split('.');
  const patchNumber=Number.parseInt(versionParts[2] || '0',10);
  const otherVersion=[versionParts[0] || '2',versionParts[1] || '5',String(patchNumber>0?patchNumber-1:patchNumber+1)].join('.');
  const emitSecondInstance=(argv,additionalData)=>app.emit('second-instance',{},argv,process.cwd(),additionalData);

  await hide();
  emitSecondInstance(['AgentDeck.exe','--background'],{agentDeckVersion:otherVersion});
  await delay(150);
  assert.equal(win.isVisible(),false);
  assert.equal(await read('workbench-notice'),undefined);

  emitSecondInstance(['AgentDeck.exe'],undefined);
  await wait('无版本信息唤起可见窗口',()=>win.isVisible());
  await delay(100);
  assert.equal(await read('workbench-notice'),undefined);

  await hide();
  emitSecondInstance(['AgentDeck.exe'],{agentDeckVersion:currentVersion});
  await wait('同版本唤起可见窗口',()=>win.isVisible());
  await delay(100);
  assert.equal(await read('workbench-notice'),undefined);

  emitSecondInstance(['AgentDeck.exe','--agentdeck-version=9.9.9'],{agentDeckVersion:'9.9.9 --bad'});
  await delay(100);
  assert.equal(await read('workbench-notice'),undefined);

  await hide();
  emitSecondInstance(['AgentDeck.exe'],{agentDeckVersion:otherVersion});
  const noticeText=await wait('不同版本唤起显示提示',async()=>win.isVisible() && await read('workbench-notice'));
  assert.equal(noticeText,'已打开的 AgentDeck '+currentVersion+'，刚才启动 '+otherVersion+'。');
  await click('dismiss-notice');
  await wait('关闭版本差异提示',async()=>await read('workbench-notice')===undefined);
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.deepEqual(extraRequests.slice(requestsBeforeTray),[]);
  console.log('PASS · 单实例不同版本前台唤起显示可关闭提示，同版本、无版本、非法版本及后台启动均不误提示。');
}

verify().then(()=>app.quit(),error=>{console.error(error);app.exit(1);});
