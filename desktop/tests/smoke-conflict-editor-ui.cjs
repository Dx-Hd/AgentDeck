'use strict';

// Hidden released renderer with controlled, deliberately out-of-order IPC. No actual model or project writes.
// Electron --user-data-dir=%TEMP%/agentdeck-conflict-ui-<32 hex>/profile
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto'),{setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-conflict-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {console.error('需要未使用的隔离临时目录。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..')),project=path.join(root,'project');
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
const writer=store.roles.find(role=>role.enabled!==false && role.access==='write');
const textFile='docs/交接.md',binaryFile='asset.png',groups=new Map(),writes=[],reads=[];
const source=(text,eol='lf',bom=false)=>({exists:true,text,eol,bom});
const branches=['first','second'].map((id,i)=>({id,roleId:writer.id,roleName:writer.name,goal:['标注日期','补入交接人'][i]}));
function review(key,choices,manual=null) {
  const allConflicts=[textFile,binaryFile].map(file=>({file,branches:branches.map(item=>item.id),choice:choices[file],
    ...(manual && file===textFile?{manualChoice:manual.choice}:{})}));
  return {reviewKey:key,allConflicts,conflicts:allConflicts.filter(row=>!row.choice),branches,files:[textFile,binaryFile],diff:'+当前预览 '+key,choices};
}
try {
  for(const [i,id] of ['alpha','beta'].entries()) {
    const key=id+'-first',choices={[textFile]:'base',[binaryFile]:'base'};
    const p={state:'validated',prepared:true,branches,choices,review:review(key,choices),checks:[
      {id:'baseline-test',phase:'combined',type:'files',scriptId:'',reviewKey:key,state:'passed',startedAt:now-2000,finishedAt:now-1000}]};
    const run={id:id+'-run',state:'completed',createdAt:now-5000,finishedAt:now-50,prompt:id+' 独立目标',parallel:p,
      steps:branches.map(b=>({...b,kind:'work',access:'write',provider:writer.provider,parallelBranchId:b.id,state:'completed',dependsOn:[],output:'已修改'}))};
    groups.set(id,{run,manual:null});
    store.save({id,title:id,project,createdAt:now,updatedAt:now-i,runs:[run]});
  }
  store.set('project',project);store.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
} finally {store.close();}
let revision=1,rows=[],windowForEvents,holdRead=false,holdSave=false,releaseRead,releaseSave;
function publish(id) {
  if(windowForEvents) windowForEvents.send('deck:workspace',{revision:++revision,thread:{...rows.find(item=>item.id===id),updatedAt:now+revision}});
}
const handle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,original)=>{
  if(channel==='deck:workspaceState') return handle(channel,async(...args)=>{
    const data=await original(...args);rows=data.threads;revision=Math.max(revision,data.revision);return data;
  });
  if(channel==='deck:threadDetail' || channel==='deck:selectedDetail') return handle(channel,async(event,{threadId})=>{
    const data=await original(event,{threadId});if(groups.has(data.thread?.id))data.thread.runs=[groups.get(data.thread.id).run];
    return {...data,revision:Math.max(revision,data.revision)};
  });
  if(channel==='deck:parallelInfo') return handle(channel,(_event,input)=>({project,parallel:groups.get(input.threadId).run.parallel,tests:[]}));
  if(channel==='deck:parallelConflictText') return handle(channel,async(_event,input)=>{
    reads.push(input);const {threadId:id,file,reviewKey}=input,group=groups.get(id);
    assert.equal(input.runId,group.run.id);assert.equal(reviewKey,group.run.parallel.review.reviewKey);
    const data=file===binaryFile?{editable:false,reason:'文件包含二进制内容。'}:{
      editable:true,base:source(id+' 起点\n'),variants:[{id:'first',roleName:writer.name,...source('甲版\n','crlf',true)},
        {id:'second',roleName:writer.name,...source('乙的署名 🧭\n')}],manual:group.manual};
    if(holdRead){holdRead=false;await new Promise(resolve=>{releaseRead=resolve;});}
    return {...data,file,reviewKey,limitBytes:128};
  });
  if(channel==='deck:parallelSaveConflictText') return handle(channel,async(_event,input)=>{
    writes.push(input);const group=groups.get(input.threadId),p=group.run.parallel;
    assert.equal(input.runId,group.run.id);assert.equal(input.reviewKey,p.review.reviewKey);
    const choice='manual:'+createHash('sha256').update(JSON.stringify([input.text,input.eol,input.bom])).digest('hex');
    const manual={choice,text:input.text,eol:input.eol,bom:input.bom},choices={...input.choices,[input.file]:choice};
    const next=review(input.threadId+'-saved-'+writes.length,choices,manual);
    if(holdSave){holdSave=false;await new Promise(resolve=>{releaseSave=resolve;});return next;}
    group.manual=manual;Object.assign(p,{review:next,choices,state:'ready'});publish(input.threadId);return next;
  });
  if(channel==='deck:listModels') return handle(channel,()=>({models:[]}));
  return handle(channel,original);
};
app.on('browser-window-created',(_event,win)=>{win.show=()=>{};win.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,read) {
  const end=Date.now()+11000;while(Date.now()<end){const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}
async function verify() {
  await app.whenReady();
  const win=await wait('发布窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1170,745);const web=win.webContents;windowForEvents=web;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const present=id=>wait(id,()=>read(id,'tagName'));
  const gone=id=>wait('关闭 '+id,async()=>await read(id,'tagName')===undefined);
  const type=(id,value)=>dom((id,value)=>{const el=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  const name=part=>'parallel-conflict-'+part;
  const open=async(file)=>{await click('parallel-edit-conflict-'+file);await present(name('editor'));};
  await present('open-parallel-alpha-run');await click('open-parallel-alpha-run');await present('parallel-edit-conflict-'+textFile);
  holdRead=true;await open(textFile);await wait('扣留旧任务的数据',()=>releaseRead);await click(name('close'));await gone(name('editor'));
  await click('thread-beta');await present('open-parallel-beta-run');await click('open-parallel-beta-run');await present('parallel-edit-conflict-'+textFile);
  await open(textFile);await present(name('text'));await type(name('text'),'乙任务的草稿');releaseRead();await delay(80);
  assert.equal(await read(name('text'),'value'),'乙任务的草稿');assert.equal(await read(name('reference-text'),'value'),'beta 起点\n');
  await click(name('close'));await present(name('discard-draft'));await click(name('discard-draft'));await gone(name('editor'));assert.equal(writes.length,0);
  await open(binaryFile);await present(name('unavailable'));assert.match(await read(name('unavailable')),/二进制/);
  assert.equal(await read(name('text'),'tagName'),undefined);assert.equal(await read(name('save'),'tagName'),undefined);
  await click(name('close'));await present('parallel-edit-unavailable-'+binaryFile);await type(name(binaryFile),'second');
  await open(textFile);await present(name('text'));assert.equal(await read(name('text'),'value'),'beta 起点\n');
  await type(name('reference'),'first');assert.equal(await read(name('text'),'value'),'beta 起点\n');
  await click(name('use-reference'));assert.equal(await read(name('text'),'value'),'甲版\n');
  assert.equal(await read(name('eol'),'value'),'crlf');assert.equal(await read(name('bom'),'checked'),true);
  await type(name('text'),'甲的日期\n');await type(name('reference'),'second');await click(name('use-reference'));await present(name('confirm-replace'));
  await click(name('keep-draft'));assert.equal(await read(name('text'),'value'),'甲的日期\n');
  await dom(()=>{const out=document.querySelector('[data-testid="parallel-conflict-text"]'),ref=document.querySelector('[data-testid="parallel-conflict-reference-text"]');
    out.setSelectionRange(out.value.length,out.value.length);ref.focus();ref.setSelectionRange(0,ref.value.length);
    document.dispatchEvent(new Event('selectionchange'));ref.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));});
  await wait('可以插入选区',async()=>await read(name('insert-selection'),'disabled')===false);await click(name('insert-selection'));
  const combined='甲的日期\n乙的署名 🧭\n';assert.equal(await read(name('text'),'value'),combined);
  await type(name('text'),'x'.repeat(124)+'\n');await present(name('size-error'));assert.equal(await read(name('save'),'disabled'),true);
  await click(name('bom'));await gone(name('size-error'));await type(name('text'),combined);await click(name('bom'));
  await click(name('save'));await gone(name('editor'));assert.equal(writes.length,1);
  assert.deepEqual(writes[0],{threadId:'beta',runId:'beta-run',file:textFile,reviewKey:'beta-first',text:combined,eol:'crlf',bom:true,
    choices:{[textFile]:'base',[binaryFile]:'second'}});
  await wait('显示手工版本',async()=>String(await read(name(textFile),'value')).startsWith('manual:'));
  assert.equal(await read('parallel-accept','disabled'),true);
  const token=await read(name(textFile),'value');await type(name(textFile),'base');await type(name(textFile),token);
  await open(textFile);await present(name('text'));assert.equal(await read(name('reference'),'value'),'manual');assert.equal(await read(name('text'),'value'),combined);
  await type(name('text'),'还未保存');await type(name('reference'),'base');await click(name('use-reference'));await click(name('confirm-replace'));
  assert.equal(await read(name('text'),'value'),'beta 起点\n');assert.equal(await read(name('eol'),'value'),'lf');assert.equal(await read(name('bom'),'checked'),false);
  await type(name('text'),'\uFEFF外部文本');assert.equal(await read(name('text'),'value'),'外部文本');assert.equal(await read(name('bom'),'checked'),false);
  await type(name('text'),'');await click(name('save'));await gone(name('editor'));
  assert.equal(writes[1].text,'');assert.equal(writes[1].bom,false);
  await open(textFile);await present(name('text'));assert.equal(await read(name('text'),'value'),'');await type(name('text'),'须保留的过期草稿');
  holdSave=true;await click(name('save'));await wait('扣留旧保存结果',()=>releaseSave);
  const p=groups.get('beta').run.parallel;p.review=review('external-newest',p.choices,groups.get('beta').manual);publish('beta');
  await present(name('stale'));releaseSave();await present(name('save-error'));assert.equal(await read(name('save'),'disabled'),true);
  assert.equal(await read(name('text'),'value'),'须保留的过期草稿');
  await click(name('close'));await click(name('discard-draft'));await gone(name('editor'));
  await open(textFile);await present(name('text'));assert.equal(reads.at(-1).reviewKey,'external-newest');assert.equal(await read(name('text'),'value'),'');
  assert.equal(writes.length,3);
  const layout=()=>dom(()=>{
    const dialog=document.querySelector('[data-testid="parallel-conflict-editor"]'),panes=[...dialog.querySelectorAll('.conflict-workbench textarea')].map(node=>node.getBoundingClientRect());
    return {wide:panes[1].left>=panes[0].right,aligned:Math.abs(panes[1].top-panes[0].top)<=2,stacked:panes[1].top>=panes[0].bottom,
      overflow:dialog.scrollWidth-dialog.clientWidth};
  });
  const wide=await layout();assert.ok(wide.wide && wide.aligned && wide.overflow<=1);
  win.setMinimumSize(370,400);win.setContentSize(480,700);
  await wait('窄窗纵向排列',async()=>{const view=await layout();return view.stacked && view.overflow<=1;});
  console.log('PASS closed delayed read across tasks, binary fallback, reference switching and guarded replacement, selected text insertion, CRLF/BOM byte limit, UTF-8 and empty results, retaining other choices, manual choice round trip, mandatory revalidation, stale save isolation, aligned wide panes and narrow layout.');
}
verify().then(()=>app.exit(0),error=>{console.error(error.stack || error);app.exit(1);});
