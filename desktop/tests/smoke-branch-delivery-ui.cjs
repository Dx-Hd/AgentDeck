'use strict';

// Real packaged renderer, isolated stored history and controlled IPC, without model dispatch or Explorer.
// Electron --user-data-dir=%TEMP%/agentdeck-branch-ui-<32 hex>/profile
const {app,BrowserWindow,ipcMain}=require('electron');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-branch-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {console.error('需要未使用的隔离临时目录。');app.exit(1);return;}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..')),project=path.join(root,'project');
process.env.AGENTDECK_DATA_DIR=profile;process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite')),now=Date.now();
const writer=store.roles.find(role=>role.enabled!==false && role.access==='write');
const threadId='promises',runId='edition',firstId='write-first',secondId='write-second',filename='docs/report.md';
const digest='de8365bb772792593ced3189aa963ee68ebcc6e677a0c7552182b041620cd114';
const passed={path:filename,state:'passed',fileState:'passed',checkedAt:now-15000,attempt:1,reason:'reply',
  freshness:'created',detail:'文件包含约定文字。',bytes:118,sha256:digest};
const failed={path:filename,state:'failed',fileState:'failed',checkedAt:now-1000,attempt:2,reason:'reply',
  freshness:'missing',detail:'职位副本缺少约定文件。',bytes:null,sha256:''};
function step(id,goal,extra) {
  return {id,roleId:writer.id,roleName:writer.name,kind:'work',access:'write',provider:writer.provider,goal,parallelBranchId:id,
    state:'failed',attempt:2,dependsOn:[],branchAcceptance:{path:filename,contains:goal,freshness:'changed'},...extra};
}
const steps=[
  step(firstId,'甲版清单',{branchProviderAttempt:2,branchBaseline:{path:filename,state:'missing',checkedAt:now-20000},
    branchChecks:[passed,failed],output:'职位说文件已经写好。',error:'约定文件缺失。',failure:{kind:'delivery'}}),
  step(secondId,'乙版清单',{branchProviderAttempt:1,branchChecks:[passed],error:'CLI 登录失败。',failure:{kind:'login'}})
];
const parallel={state:'failed',prepared:true,choices:{},branches:steps.map(({id,roleId,roleName,goal})=>({id,roleId,roleName,goal})),
  checks:[{id:'combined-check',phase:'combined',reviewKey:'before',scriptId:'',type:'files',state:'failed',startedAt:now-5000,finishedAt:now-4000,
    deliveries:[{stepId:firstId,roleName:writer.name,...passed},{stepId:secondId,roleName:writer.name,...failed,detail:'文件中没有找到要求的原文。'}]}]};
let run={id:runId,state:'failed',createdAt:now-20000,finishedAt:now-500,prompt:'同一职位的两个独立交付',steps,parallel};
try {
  store.save({id:threadId,title:'职位文件核验',project,createdAt:now,updatedAt:now,runs:[run]});
  store.save({id:'other',title:'独立草稿',project,createdAt:now-100,updatedAt:now-100,runs:[]});
  store.set('project',project);store.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
} finally {store.close();}
const payloads=[],opened=[],rechecks=[];
let revision=1,summary;
const handle=ipcMain.handle.bind(ipcMain);
ipcMain.handle=(channel,original)=>{
  if(channel==='deck:workspaceState') return handle(channel,async(...args)=>{
    const data=await original(...args);revision=Math.max(revision,data.revision);summary=data.threads.find(item=>item.id===threadId);return data;
  });
  if(channel==='deck:threadDetail' || channel==='deck:selectedDetail') return handle(channel,async(event,{threadId:requestedId})=>{
    const data=await original(event,{threadId:requestedId});
    if(data.thread?.id===threadId) data.thread.runs=[run];
    return {...data,revision:Math.max(revision,data.revision)};
  });
  if(channel==='deck:parallelInfo') return handle(channel,()=>({project,parallel:run.parallel,tests:[]}));
  if(channel==='deck:startParallel') return handle(channel,(_event,input)=>{payloads.push(input);throw new Error('界面派活参数已捕获。');});
  if(channel==='deck:parallelRecheckBranch') return handle(channel,(_event,input)=>{rechecks.push(input);return failed;});
  if(channel==='deck:parallelOpenBranch') return handle(channel,(_event,input)=>{opened.push(input);});
  if(channel==='deck:listModels') return handle(channel,()=>({models:[]}));
  return handle(channel,original);
};
app.on('browser-window-created',(_event,window)=>{window.show=()=>{};window.focus=()=>{};});
require(path.join(bundle,'desktop/main.cjs'));
async function wait(label,read) {
  const end=Date.now()+12000;while(Date.now()<end){const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}
async function verify() {
  await app.whenReady();
  const win=await wait('发布窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  win.setContentSize(1110,760);const web=win.webContents;web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const state=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.dataset.state,id);
  const click=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  const present=id=>wait(id,()=>read(id,'tagName'));
  const type=(id,value)=>dom((id,value)=>{const el=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,value);
  const closeDialog=()=>dom(()=>document.querySelector('[data-testid="parallel-dialog"] button[aria-label="关闭"]').click());
  const publish=()=>{
    web.send('deck:workspace',{revision:++revision,thread:{...summary,updatedAt:now+revision,active:run.state==='running'}});
  };
  await present('parallel-step-receipt-'+firstId);
  await click('composer-parallel');await present('parallel-dialog');
  await type('parallel-goal-0','填写报告');await type('parallel-goal-1','复核格式');
  await click('parallel-delivery-toggle-0');await present('parallel-delivery-file-0');
  assert.equal(await read('parallel-delivery-freshness-0','value'),'changed');
  await type('parallel-delivery-file-0','../outside.md');await click('parallel-start');
  await present('parallel-start-error');assert.match(await read('parallel-start-error'),/目标 1.*相对文件路径/);assert.equal(payloads.length,0);
  await type('parallel-delivery-file-0','docs\\report.md');await type('parallel-delivery-text-0','  原文\n第二行  ');
  await click('parallel-delivery-toggle-1');await type('parallel-delivery-file-1','docs/old.md');await type('parallel-delivery-freshness-1','any');await click('parallel-delivery-toggle-1');
  await closeDialog();await click('thread-other');await present('prompt');await click('composer-parallel');await present('parallel-dialog');
  assert.equal(await read('parallel-delivery-toggle-0','checked'),false);await closeDialog();
  await click('thread-'+threadId);await present('parallel-step-receipt-'+firstId);await click('composer-parallel');await present('parallel-delivery-file-0');
  assert.equal(await read('parallel-delivery-file-0','value'),'docs\\report.md');await click('parallel-start');await wait('首次派活参数',()=>payloads.length===1);
  assert.deepEqual(payloads[0].assignments[0].acceptance,{path:filename,contains:'  原文\n第二行  ',freshness:'changed'});
  assert.equal(Object.hasOwn(payloads[0].assignments[1],'acceptance'),false);assert.equal(payloads[0].threadId,threadId);assert.equal(payloads[0].project,project);
  await present('parallel-start-error');await click('parallel-delivery-toggle-1');assert.equal(await read('parallel-delivery-freshness-1','value'),'any');
  await click('parallel-start');await wait('选填存在条件',()=>payloads.length===2);
  assert.deepEqual(payloads[1].assignments[1].acceptance,{path:'docs/old.md',contains:'',freshness:'any'});
  await present('parallel-start-error');await closeDialog();
  assert.equal(await state('parallel-step-receipt-'+firstId),'failed');assert.equal(await state('parallel-step-receipt-'+secondId),'pending');
  await click('parallel-step-receipt-'+firstId);await wait('回执定位到对应目标',()=>read('parallel-branch-'+firstId,'open'));
  assert.equal(await state('parallel-branch-receipt-'+firstId),'failed');assert.equal(await state('parallel-branch-receipt-'+secondId),'pending');
  await dom(id=>document.querySelector('[data-testid="'+id+'"] > summary').click(),'parallel-branch-history-'+firstId);
  assert.match(await read('parallel-branch-history-'+firstId,'innerText'),new RegExp(digest));
  assert.match(await read('parallel-branch-history-'+firstId,'innerText'),/第 2 次执行.*未通过/);
  await click('parallel-open-branch-'+firstId);await click('parallel-recheck-branch-'+firstId);await wait('本地复查参数',()=>rechecks.length);
  assert.deepEqual(opened,[{threadId,runId,stepId:firstId}]);assert.deepEqual(rechecks,[{threadId,runId,stepId:firstId,expectedAttempt:2}]);
  assert.equal(await read('parallel-recheck-branch-'+secondId,'tagName'),undefined);await present('switch-model-'+secondId);
  assert.equal(await state('parallel-delivery-combined-check-'+firstId),'passed');assert.equal(await state('parallel-delivery-combined-check-'+secondId),'failed');
  assert.match(await read('parallel-delivery-combined-check-'+secondId,'innerText'),/目标 2.*未通过[\s\S]*docs\/report.md[\s\S]*乙版清单/);
  run={...run,state:'running',parallel:{...parallel,state:'running'}};publish();
  await wait('整组运行中',async()=>await state('parallel-state')==='running');assert.equal(await read('parallel-recheck-branch-'+firstId,'tagName'),undefined);
  await present('parallel-open-branch-'+firstId);
  run={...run,state:'failed',parallel:{...parallel,state:'discarded'}};publish();
  await wait('已放弃',async()=>await state('parallel-state')==='discarded');assert.equal(await read('parallel-recheck-branch-'+firstId,'tagName'),undefined);
  const recovered={...steps[0],state:'completed',error:'',failure:null,
    branchChecks:[...steps[0].branchChecks,{...passed,attempt:2,reason:'recheck',checkedAt:Date.now()}]};
  run={...run,steps:[recovered,steps[1]],parallel};publish();
  await wait('手动补交后的新回执',async()=>await state('parallel-step-receipt-'+firstId)==='passed');
  assert.equal(await state('parallel-branch-receipt-'+firstId),'passed');assert.equal(await read('parallel-recheck-branch-'+firstId,'tagName'),undefined);
  assert.match(await read('parallel-branch-history-'+firstId,'innerText'),/第 2 次执行.*未通过[\s\S]*手动复查/);
  assert.equal(payloads.length,2);assert.equal(rechecks.length,1);
  console.log('PASS project-scoped draft, disabled/changed/any payloads and exact text, rejected traversal, current-attempt receipts, history SHA, duplicate-role goals, open/recheck identity, running and discarded gates, combined omitted delivery and CLI retry.');
}
verify().then(()=>app.exit(0),error=>{console.error(error.stack || error);app.exit(1);});
