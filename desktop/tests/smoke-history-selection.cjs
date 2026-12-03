'use strict';

// Test the packaged renderer with its own temporary SQLite and controlled IPC reply timing.
// Electron --user-data-dir=%TEMP%/agentdeck-history-ui-<32 hex>/profile
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-history-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))) {console.error('需要新的隔离测试目录。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..')),project=path.join(root,'project');
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),{Workflows}=require(path.join(bundle,'desktop/core/workflows.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
const name=i=>'history-'+String(i).padStart(3,'0');
try {
  for(let i=0;i<115;i++) {
    const id=name(i),stamp=now-i*1000;
    store.save({id,title:'已保存对话 '+id,project,createdAt:stamp,updatedAt:stamp,runs:[{id:id+'-run',state:'completed',
      prompt:'保存的正文 '+id,createdAt:stamp,finishedAt:stamp,steps:[{id:id+'-step',kind:'work',roleId:'developer',roleName:'开发工程师',
        provider:'codex',access:'write',goal:'核对',dependsOn:[],state:'completed',output:'答复 '+id,files:[],diff:''}]}]});
  }
  const workflows=new Workflows({store});
  workflows.save({source:{threadId:name(100),runId:name(100)+'-run'},name:'历史核对流程'});
  store.set('project',project);store.set('tools',{codex:path.join(root,'disabled-codex.exe'),antigravity:path.join(root,'disabled-agy.exe')});
} finally {store.close();}

let firstState,releaseList,holdId='',releaseDetail,floor=0,publicSnapshots=0;
const detailed=[];
const register=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,original)=>{
  if(channel==='deck:workspaceState') return register(channel,async(...args)=>{
    const state=await original(...args);floor=Math.max(floor,state.revision);
    if(!firstState) {firstState=state;await new Promise(resolve=>{releaseList=resolve;});}
    else state.revision=floor;
    return state;
  });
  if(channel==='deck:threadDetail' || channel==='deck:selectedDetail') return register(channel,async(event,input)=>{
    detailed.push(input.threadId);
    const data=await original(event,input);data.revision=Math.max(data.revision,floor);
    if(input.threadId===holdId){holdId='';await new Promise(resolve=>{releaseDetail=resolve;});}
    return data;
  });
  if(channel==='deck:snapshot') return register(channel,(...args)=>{publicSnapshots++;return original(...args);});
  if(channel==='deck:listModels') return register(channel,()=>({models:[]}));
  return register(channel,original);
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,read) {
  const end=Date.now()+15000;while(Date.now()<end){const value=await read();if(value)return value;await delay(35);}
  throw new Error('等待超时：'+label);
}
async function verify() {
  await app.whenReady();
  const win=await wait('发布窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1210,740);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const exists=id=>wait(id,()=>read(id,'tagName'));
  const openRow=i=>click('thread-'+name(i));
  const run=i=>exists('run-'+name(i)+'-run');
  const visibleRows=()=>dom(()=>document.querySelectorAll('.history-scroll [data-testid^="thread-"]').length);
  const emit=data=>web.send('deck:workspace',{...data,revision:++floor});
  const type=(id,value)=>dom((id,value)=>{const input=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,value);input.dispatchEvent(new Event('input',{bubbles:true}));},id,value);
  await wait('已截住初始索引',()=>releaseList);
  floor+=1000;
  emit({removedThreadId:name(111)});
  emit({thread:{...firstState.threads.find(row=>row.id===name(102)),title:'归档来源核验'}});
  releaseList();await run(0);assert.equal(await visibleRows(),40);assert.deepEqual(detailed,[name(0)]);
  await click('project-search-toggle');await type('project-search',name(111));assert.equal(await read('thread-'+name(111),'tagName'),undefined);
  await type('project-search','归档来源核验');await exists('thread-'+name(102));await openRow(102);await run(102);
  assert.equal(await visibleRows(),41);await click('history-load-more');assert.equal(await visibleRows(),81);
  holdId=name(2);await openRow(2);await wait('扣留第一次详情',()=>releaseDetail);await exists('chat-history-loading');
  assert.equal(await read('prompt','tagName'),undefined);await openRow(3);await run(3);releaseDetail();releaseDetail=null;await delay(70);
  assert.equal(await read('run-'+name(2)+'-run','tagName'),undefined);await run(3);
  const count=detailed.length,background=firstState.threads.find(row=>row.id===name(7));
  emit({thread:{...background,title:'后台进度'}});await delay(100);assert.equal(detailed.length,count);
  emit({thread:background,refreshProject:project.toLowerCase().replaceAll('\\','/')});await wait('同项目状态刷新',()=>detailed.length===count+1);
  assert.equal(detailed.at(-1),name(3));
  emit({globals:{roles:firstState.roles.map(role=>role.id==='reviewer'?{...role,enabled:false}:role)}});await wait('权限刷新',()=>detailed.length===count+2);
  holdId=name(4);await openRow(4);await wait('扣留第二次详情',()=>releaseDetail);
  await dom(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'n',code:'KeyN',ctrlKey:true,bubbles:true,cancelable:true})));
  await exists('prompt');releaseDetail();releaseDetail=null;await delay(70);assert.equal(await read('run-'+name(4)+'-run','tagName'),undefined);
  await click('nav-workflows');await exists('workflow-origin');await click('workflow-origin');await run(100);
  assert.equal(await read('thread-'+name(100),'ariaCurrent'),'page');
  const ready=new Promise(resolve=>web.once('did-finish-load',resolve));web.reload();await ready;await run(100);
  assert.equal(await visibleRows(),41);assert.equal(publicSnapshots,0);assert.equal(detailed.at(-1),name(100));
  console.log('PASS initial delayed list + removal, 40/81 visible rows, searchable selected older history, stale thread detail, project/role invalidation, Ctrl+N, workflow deep link, reload restore; legacy full-snapshot IPC = 0');
}
verify().then(()=>app.exit(0),error=>{console.error(error.stack || error);app.exit(1);});
