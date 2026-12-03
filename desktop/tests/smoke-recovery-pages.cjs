'use strict';

// Released Electron + IPC, seeded history in a fresh %TEMP%/agentdeck-recovery-pages-<32 hex>/profile.
const {app,BrowserWindow,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const reopened=app.commandLine.hasSwitch('agentdeck-overview-reopened');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-recovery-pages-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))!==reopened) {
  console.error('隔离测试目录与启动阶段不匹配。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
const first=path.join(root,'近期项目'),older=path.join(root,'较早项目');
for(const dir of [first,older,profile]) fs.mkdirSync(dir,{recursive:true});
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
function run(id,time,state) {
  const error=state==='failed'?'本轮交付需要处理。':'';
  return {id,createdAt:time,finishedAt:time,updatedAt:time,state,prompt:'本地回归 '+id,error,
    source:{kind:'automation',id:'removed',name:'已删除的规则',occurrence:'manual:'+id},
    steps:[{id:'s-'+id,roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state,goal:'只读核对',error,output:'核对完成。'}]};
}
if(!reopened) {
  const store=new Store(path.join(profile,'workspace.sqlite')),at=Date.now();
  const yesterday=new Date(at);yesterday.setDate(yesterday.getDate()-1);yesterday.setHours(9,0,0,0);
  try {
    store.set('project',first);
    store.set('tools',{codex:path.join(root,'unavailable-codex.exe'),antigravity:path.join(root,'unavailable-agy.exe')});
    const recent=Array.from({length:145},(_,i)=>run('recent-'+i,Math.max(new Date(at).setHours(0,0,0,0),at-i),i===140?'failed':'completed'));
    const previous=[run('older-skipped',+yesterday,'cancelled'),run('older-attention',+yesterday-1,'failed')];
    for(const [id,project,runs,updatedAt] of [['recent',first,recent,at],['older',older,previous,+yesterday],['landing',first,[],at+1000]]) {
      store.save({id,project,runs,title:id,createdAt:updatedAt,updatedAt});
    }
  } finally {store.close();}
}

const original=ipcMain.handle.bind(ipcMain);
let holdNextDelivered=false,releaseOlderRequest=null;
const requests=[];
ipcMain.handle=(channel,listener)=>{
  if(channel!=='deck:automationOverview') return original(channel,listener);
  original(channel,async(event,query)=>{
    const result=await listener(event,query);
    requests.push({...query});
    if(holdNextDelivered && query.category==='delivered'){
      holdNextDelivered=false;await new Promise(resolve=>{releaseOlderRequest=resolve;});
    }
    return result;
  });
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(name,read) {
  const end=Date.now()+11000;
  while(Date.now()<end) {const result=await read();if(result)return result;await delay(40);}
  throw new Error('等待超时：'+name);
}
async function verify() {
  await app.whenReady();
  const win=await wait('真实窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const read=(id,prop='textContent')=>dom((id,prop)=>document.querySelector('[data-testid="'+id+'"]')?.[prop],id,prop);
  const select=(id,value)=>dom((id,value)=>{
    const field=document.querySelector('[data-testid="'+id+'"]');field.value=value;field.dispatchEvent(new Event('change',{bubbles:true}));
  },id,value);
  const openOverview=async()=>{
    await wait('自动化入口',()=>read('nav-automations'));
    await click('nav-automations');
    await wait('运行总览入口',()=>read('automation-overview-tab'));
    await click('automation-overview-tab');
  };
  async function checkSavedFilters() {
    await wait('恢复筛选后的任务',async()=>
      (await read('automation-entry-recent-140')) && !(await read('automation-entry-older-attention')));
    assert.equal(await read('automation-overview-range','value'),'day');
    assert.equal(await read('automation-overview-project','value'),first);
    assert.equal(await dom(()=>document.querySelector('[data-testid="automation-overview-attention"]').getAttribute('aria-pressed')),'true');
    assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),1);
    assert.ok(requests.some(query=>query.range==='day' && query.project===first && query.category==='attention' && query.offset===0));
  }
  if(reopened) {
    await openOverview();
    await checkSavedFilters();
    console.log('PASS · 退出并重开同一档案后恢复时间范围、项目、处理状态和匹配任务。');
    return;
  }
  const summary=await wait('已截断的快照',()=>dom(async()=>{const snapshot=await window.agentDeck.snapshot();return snapshot.automations?.overview?.truncated?snapshot.automations.overview:false;}));
  assert.equal(summary.entries.length,120);assert.equal(summary.total,147);
  await click('nav-automations');
  await wait('待处理快捷入口',()=>read('automation-attention-shortcut'));
  await click('automation-overview-tab');
  await wait('第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-more');
  await wait('第二页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  await click('automation-overview-more');
  await wait('第三页',async()=>(await read('automation-overview-page'))==='121–145 / 145');
  assert.ok(await read('automation-entry-recent-140'));
  await click('automation-overview-prev');
  await wait('返回上页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  await select('automation-overview-range','week');
  await wait('近七日的全部项目',()=>dom(path=>Array.from(document.querySelector('[data-testid="automation-overview-project"]').options).some(opt=>opt.value===path),older));
  await select('automation-overview-project',older);
  await wait('前 120 条外的旧项目',()=>read('automation-entry-older-attention'));
  await click('automation-overview-skipped');
  await wait('已停止归类为跳过',()=>read('automation-entry-older-skipped'));
  assert.equal(await read('automation-entry-older-attention'),undefined);
  assert.equal(await read('automation-entry-rule-older-skipped','disabled'),true);
  await select('automation-overview-project',first);
  holdNextDelivered=true;
  await click('automation-overview-delivered');
  await wait('正在途中的旧查询',()=>releaseOlderRequest);
  await click('automation-overview-attention');
  await wait('新查询先返回',()=>read('automation-entry-recent-140'));
  releaseOlderRequest();await delay(130);
  assert.ok(await read('automation-entry-recent-140'));
  assert.equal(await read('automation-entry-recent-1'),undefined);
  assert.equal(await dom(()=>document.querySelectorAll('.overview-list > li').length),1);
  win.setContentSize(790,570);
  await wait('窄窗的筛选控件无横向溢出',()=>dom(()=>{const pane=document.querySelector('.automation-page');return pane.scrollWidth<=pane.clientWidth+1;}));
  await click('automation-overview-all');
  await wait('切回全部状态后的第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-more');
  await wait('修改时间范围前的第二页',async()=>(await read('automation-overview-page'))==='61–120 / 145');
  await select('automation-overview-range','day');
  await wait('最近 24 小时回到第一页',async()=>(await read('automation-overview-page'))==='1–60 / 145');
  await click('automation-overview-attention');
  await wait('组合筛选的待处理任务',()=>read('automation-entry-recent-140'));
  await click('automation-entry-task-recent-140');
  await wait('跳到对应任务轮次',()=>read('run-recent-140'));
  await openOverview();
  await checkSavedFilters();
  await click('automation-rules-tab');
  await click('automation-attention-shortcut');
  await wait('需要处理快捷入口包含另一项目',()=>read('automation-entry-older-attention'));
  assert.equal(await read('automation-overview-range','value'),'week');
  assert.equal(await read('automation-overview-project','value'),'');
  await click('automation-overview-tab');
  await checkSavedFilters();
  assert.ok(requests.some(query=>query.offset===120) && requests.some(query=>query.project===older && query.category==='skipped'));
  console.log('PASS · 147 条历史、120 条快照、逐页 60 条、跨项目筛选、已跳过和已删规则、乱序 IPC、窄窗、切换范围回到第一页、打开任务后返回及从快捷入口直接点运行总览均恢复手选筛选。');
}
verify().then(()=>app.quit(),error=>{releaseOlderRequest?.();console.error(error);app.exit(1);});
