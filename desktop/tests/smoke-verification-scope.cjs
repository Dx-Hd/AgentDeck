'use strict';

// Exercise the packaged workspace with a real disposable project test. No model is used.
// Electron + --user-data-dir=%TEMP%/agentdeck-verification-scope-<32 hex>/profile.
const {app,BrowserWindow,ipcMain}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-verification-scope-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.existsSync(path.join(profile,'workspace.sqlite'))) {
  console.error('需要新的隔离测试目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'));
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
const fixtures=[['one','alpha',2],['two','beta',1]];
try {
  for(const [threadId,name,rounds] of fixtures) {
    const folder=path.join(root,name);fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder,'package.json'),JSON.stringify({name,private:true,scripts:{['test:'+name]:'node local-test.cjs'}}));
    fs.writeFileSync(path.join(folder,'local-test.cjs'),"console.log('开始验证 '+process.cwd()); setTimeout(()=>console.log('CHECKED "+name+"'),1600);");
    const runs=Array.from({length:rounds},(_,i)=>({id:threadId+(i+1),state:'completed',createdAt:now-1000+i,finishedAt:now-900+i,prompt:'项目 '+name+' 轮次 '+(i+1),
      steps:[{id:name+i,roleId:'reviewer',roleName:'审查员',provider:'codex',access:'read',kind:'review',state:'completed',goal:'核对',output:'完成。'}]}));
    store.save({id:threadId,project:folder,runs,title:name,createdAt:now-1000,updatedAt:threadId==='one'?now:now-1});
    if(threadId==='one') store.set('project',folder);
  }
  store.set('tools',{codex:path.join(root,'no-codex.exe'),antigravity:path.join(root,'no-agy.exe')});
} finally {store.close();}
let hold=false,releasePrevious=null;
const register=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,listener)=>{
  if(channel!=='deck:verificationInfo') return register(channel,listener);
  register(channel,async(event,input)=>{
    const result=await listener(event,input);
    if(hold && input.threadId==='one' && input.runId==='one1') {hold=false;await new Promise(resolve=>{releasePrevious=resolve;});}
    return result;
  });
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(name,read) {
  const end=Date.now()+15000;
  while(Date.now()<end){const value=await read();if(value)return value;await delay(40);}
  throw new Error('等待超时：'+name);
}
async function verify() {
  await app.whenReady();
  const win=await wait('发布版窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1160,730);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,prop='textContent')=>dom((id,prop)=>document.querySelector('[data-testid="'+id+'"]')?.[prop],id,prop);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const type=(id,value)=>dom((id,value)=>{const field=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  const state=()=>dom(()=>window.agentDeck.snapshot());
  const records=async threadId=>(await state()).threads.find(thread=>thread.id===threadId).runs.flatMap(run=>run.verifications || []);
  async function openPanel() {
    if(!await read('panel-tab-verification','tagName')) await click('toggle-inspector');
    await wait('面板验证入口',()=>read('panel-tab-verification','tagName'));await click('panel-tab-verification');
  }
  await wait('原任务',()=>read('run-one2'));await openPanel();
  await wait('第一个项目测试',async()=>(await read('verification-test-script','value'))==='npm:test:alpha');
  await type('verification-url','127.32.1.7:4123/demo');
  await type('verification-step-action-0','fill');await type('verification-step-selector-0','#query');await type('verification-step-value-0','春风');
  await click('verification-add-step');await type('verification-step-selector-1','#result');await type('verification-step-value-1','春风已找到');
  await click('verification-step-up-1');
  assert.equal(await read('verification-step-selector-0','value'),'#result');
  await click('panel-tab-diff');await click('panel-tab-verification');
  assert.equal(await read('verification-url','value'),'127.32.1.7:4123/demo');
  assert.equal(await read('verification-step-selector-1','value'),'#query');
  hold=true;await type('verification-run','one1');await wait('旧项目的目录读取正在途上',()=>releasePrevious);
  await click('thread-two');await wait('第二个任务',()=>read('run-two1'));await openPanel();
  await wait('读取第二个项目',async()=>(await read('verification-test-script','value'))==='npm:test:beta');
  assert.equal(await read('verification-url','value'),'');
  releasePrevious();await delay(150);
  assert.equal(await read('verification-test-script','value'),'npm:test:beta');
  assert.equal(await read('verification-step-selector-0','value'),'');
  assert.equal(await read('verification-run','value'),'two1');
  await click('verification-test-run');
  const active=await wait('真实进程正在执行',async()=>(await records('two')).find(record=>record.state==='running'));
  await wait('最终结果返回前可停止',()=>read('verification-cancel-'+active.id));
  await click('verification-cancel-'+active.id);
  await wait('记录已中断',async()=>(await read('verification-status-'+active.id))==='已中断');
  await wait('后台结束后可重跑',async()=>(await read('verification-rerun-'+active.id,'disabled'))===false);
  await click('verification-rerun-'+active.id);
  const passed=await wait('原脚本真实重跑通过',async()=>(await records('two')).find(record=>record.state==='passed'));
  assert.equal(passed.scriptId,'npm:test:beta');
  await wait('真实输出进入回执',async()=>(await read('verification-log-'+passed.id))?.includes('CHECKED beta'));
  assert.equal((await records('one')).length,0);
  await click('panel-tab-diff');await click('open-verification-two1');
  await wait('聊天回执进入原轮次',()=>read('verification-status-'+passed.id));
  win.setContentSize(790,570);await delay(100);
  if(!await read('panel-tab-verification','tagName')) await click('toggle-inspector');
  await click('panel-tab-verification');
  await wait('窄窗不溢出',()=>dom(()=>{const panel=document.querySelector('.verification-pane');return panel && panel.scrollWidth<=panel.clientWidth+1;}));
  assert.equal(await read('verification-run','value'),'two1');
  console.log('PASS · 实际 IPC：轮次草稿、顺序调整、旧项目迟到响应隔离、运行中停止、真实 Node 测试重跑与输出、聊天回执、790px。');
}
verify().then(()=>app.exit(0),error=>{releasePrevious?.();console.error(error);app.exit(1);});
