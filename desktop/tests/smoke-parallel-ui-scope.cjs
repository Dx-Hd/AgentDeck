'use strict';

// Renderer edge cases in a real packaged window, with controlled info timing and no CLI dispatch.
// Electron --user-data-dir=%TEMP%/agentdeck-parallel-ui-<32 hex>/profile.
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-parallel-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))) {console.error('需要新的隔离测试目录。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now(),groups={};
let writer;
function parallel(id,key,scriptId) {
  const branches=['x','y'].map((suffix,index)=>({id:id+'-'+suffix,roleId:writer.id,roleName:writer.name,goal:'目标 '+(index+1)}));
  const file=id+'.txt';
  return {state:'validated',prepared:true,choices:{},branches,checks:[{id:id+'-'+key,phase:'combined',reviewKey:key,scriptId,type:scriptId?'test':'files',state:'passed',startedAt:now-1200,finishedAt:now-1100}],
    review:{reviewKey:key,files:[file],diff:'--- a/'+file+'\n+++ b/'+file+'\n@@\n+来自 '+id,conflicts:[],allConflicts:[],choices:{},branches:branches.map(branch=>({...branch,files:[file],diff:'+目标'}))}};
}
try {
  const writers=store.roles.filter(role=>role.enabled!==false && role.access==='write');
  writer=writers[0];assert.ok(writer);
  for(const other of writers.slice(1))store.setRoleEnabled(other.id,false);
  for(const [index,id] of ['alpha','beta'].entries()) {
    const project=path.join(root,id);fs.mkdirSync(project);
    const runId=id+'-run',p=parallel(id,'review-1',id==='alpha'?'npm:test:alpha':'');
    const run={id:runId,state:'completed',parallel:p,prompt:id+' 变更',createdAt:now-1000,finishedAt:now-200,
      steps:p.branches.map(branch=>({...branch,kind:'work',access:'write',provider:'codex',state:'completed',output:'测试记录',dependsOn:[]}))};
    store.save({id,title:id,project,runs:[run],createdAt:now,updatedAt:now-index});
    groups[id]={project,runId,parallel:p};
  }
  store.set('project',groups.alpha.project);
  store.set('tools',{codex:path.join(root,'no-codex.exe'),antigravity:path.join(root,'no-agy.exe')});
} finally {store.close();}
let holdAlpha=true,releaseAlpha,betaCatalogError=true,submitted,acceptCalls=0;
const register=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,original)=>{
  if(channel==='deck:parallelInfo') return register(channel,async(_event,{threadId,runId})=>{
    const group=groups[threadId];assert.equal(group.runId,runId);
    if(threadId==='alpha' && holdAlpha) {holdAlpha=false;await new Promise(resolve=>{releaseAlpha=resolve;});}
    return {project:group.project,parallel:group.parallel,tests:threadId==='alpha'?[{id:'npm:test:alpha',label:'alpha 测试',command:'npm run test:alpha'}]:[],
      error:threadId==='beta' && betaCatalogError?'目录读取失败（隔离验收）':''};
  });
  if(channel==='deck:startParallel') return register(channel,(_event,input)=>{submitted=input;throw new Error('界面参数已捕获。');});
  if(channel==='deck:parallelAccept') return register(channel,()=>{acceptCalls++;throw new Error('不应发起过期采纳。');});
  return register(channel,original);
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(name,read) {const end=Date.now()+13000;while(Date.now()<end){const result=await read();if(result)return result;await delay(40);}throw new Error('等待超时：'+name);}
async function smoke() {
  await app.whenReady();
  const win=await wait('程序主窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1190,750);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const type=(id,value)=>dom((id,value)=>{const elem=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(elem),'value').set.call(elem,value);elem.dispatchEvent(new Event('input',{bubbles:true}));},id,value);
  const present=id=>wait(id,()=>read(id,'tagName'));
  await present('open-parallel-alpha-run');await type('prompt','保留普通聊天草稿');
  await click('composer-parallel');await present('parallel-dialog');
  assert.equal(await read('parallel-role-0','value'),writer.id);assert.equal(await read('parallel-role-1','value'),writer.id);
  await type('parallel-title','并行试用');await type('parallel-goal-0','修改引用');await type('parallel-goal-1','补项目测试');
  await dom(()=>document.querySelector('[data-testid="parallel-dialog"] button[aria-label="关闭"]').click());
  assert.equal(await read('prompt','value'),'保留普通聊天草稿');
  await click('composer-parallel');await present('parallel-dialog');assert.equal(await read('parallel-goal-1','value'),'补项目测试');
  await click('parallel-start');await wait('已收集派发参数',()=>submitted);
  assert.equal(submitted.project,groups.alpha.project);assert.equal(submitted.threadId,'alpha');assert.equal(submitted.title,'并行试用');
  assert.deepEqual(submitted.assignments,[{roleId:writer.id,goal:'修改引用'},{roleId:writer.id,goal:'补项目测试'}]);
  await present('parallel-start-error');await dom(()=>document.querySelector('[data-testid="parallel-dialog"] button[aria-label="关闭"]').click());
  await click('open-parallel-alpha-run');await wait('第一项请求等待中',()=>releaseAlpha);
  await click('thread-beta');await present('open-parallel-beta-run');await click('open-parallel-beta-run');
  await wait('显示读取目录的真实错误',()=>dom(()=>document.querySelector('[data-testid="parallel-pane"]').innerText.includes('目录读取失败')));
  assert.equal(await read('parallel-files-only','tagName'),undefined);assert.equal(await read('parallel-verify','disabled'),true);
  releaseAlpha();await delay(100);assert.equal(await read('parallel-run','value'),'beta-run');
  assert.equal(await read('parallel-test-script','tagName'),undefined);
  betaCatalogError=false;
  await dom(()=>[...document.querySelectorAll('[data-testid="parallel-pane"] button')].find(button=>button.textContent==='重新读取').click());
  await present('parallel-files-only');assert.equal(await read('parallel-accept','disabled'),false);
  await click('parallel-accept');await present('parallel-confirm-accept');
  const snap=await dom(()=>window.agentDeck.snapshot());
  groups.beta.parallel=parallel('beta','review-2','');
  snap.threads.find(thread=>thread.id==='beta').runs[0].parallel=groups.beta.parallel;
  web.send('deck:snapshot',snap);
  await wait('过期确认已禁用',()=>read('parallel-confirm-accept','disabled'));
  assert.match(await read('parallel-accept-dialog'),/预览已更新/);await click('parallel-confirm-accept');assert.equal(acceptCalls,0);
  await click('parallel-cancel-decision');await wait('当前版本可以重新确认',async()=>await read('parallel-accept','disabled')===false);
  console.log('PASS ordinary draft / two goals for one writable role / independent project identity / delayed old project reply / catalogue failure vs file-only / stale acceptance dialogue');
}
smoke().then(()=>app.exit(0),error=>{console.error(error.stack || error);app.exit(1);});
