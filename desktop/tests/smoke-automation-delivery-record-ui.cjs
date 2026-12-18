'use strict';

const {assertTestDisplay}=require('./fixtures/windows-ui-display.cjs');
const displayLabel=process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'右侧副屏';

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {setTimeout:delay}=require('node:timers/promises');
const {app,BrowserWindow,dialog,screen,shell}=require('electron');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-automation-delivery-ui-[a-f\d]{32}$/.test(path.basename(root)) ||
  path.basename(profile)!=='profile' || fs.realpathSync(root)!==root ||
  fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink() ||
  fs.existsSync(path.join(profile,'workspace.sqlite')) || fs.existsSync(path.join(root,'project'))) {
  console.error('需要未使用的隔离临时目录。');app.exit(1);return;
}
const bundle=path.resolve(process.env.AGENTDECK_SMOKE_APP);
const project=path.join(root,'project'),exportsDir=path.join(root,'exports'),unavailable=path.join(root,'unavailable');
for(const folder of [project,exportsDir,unavailable]) fs.mkdirSync(folder);
process.env.AGENTDECK_DATA_DIR=profile;
process.env.AGENTDECK_SAMPLE_ROOT=path.join(root,'samples');
const fixture=path.join(root,'adapter.cjs'),journal=path.join(root,'invocations.jsonl');
const codexPath=path.join(root,'no-codex.exe'),testMarker='Windows 后台 Node 证据';
const reply='已按旧规则核对已有的登记表。';
const scenario='ARCH-R24';
const legacyGate=path.join(root,'gate-legacy-save.flag');
const autoPassGate=path.join(root,'gate-auto-pass.flag');
const fallbackGates={
  '正在拆分':path.join(root,'gate-fallback-plan.flag'),
  '正在开发':path.join(root,'gate-fallback-developer.flag'),
  '正在审查':path.join(root,'gate-fallback-reviewer-1.flag'),
  '正在审查（备用）':path.join(root,'gate-fallback-reviewer-2.flag'),
  '正在汇总':path.join(root,'gate-fallback-summary.flag'),
};
const inactiveDisplayId=process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS==='1' &&
  process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS!=='1'?process.env.AGENTDECK_UI_TEST_DISPLAY_ID?.trim():undefined;
fs.copyFileSync(path.join(__dirname,'fixtures/delivery-1-cli.cjs'),path.join(root,'receipt-fixture.cjs'));
fs.writeFileSync(fixture,"require('./receipt-fixture.cjs');\n");
fs.writeFileSync(path.join(root,'case.json'),JSON.stringify({project,file:'delivery.txt',
  cases:{legacy:scenario,autoPass:'ARCH-R26-PASS',autoFail:'ARCH-R26-FAIL',fallback:'ARCH-R43-BACKUP'},
  stageGates:[
    {scenario:'legacy',stage:'reviewer',invocation:1,file:legacyGate},
    {scenario:'autoPass',stage:'plan',invocation:1,file:autoPassGate},
    {scenario:'fallback',stage:'plan',invocation:1,file:fallbackGates['正在拆分']},
    {scenario:'fallback',stage:'developer',invocation:1,file:fallbackGates['正在开发']},
    {scenario:'fallback',stage:'reviewer',invocation:1,file:fallbackGates['正在审查']},
    {scenario:'fallback',stage:'reviewer',invocation:2,file:fallbackGates['正在审查（备用）']},
    {scenario:'fallback',stage:'summary',invocation:1,file:fallbackGates['正在汇总']},
  ]}));
fs.writeFileSync(path.join(project,'delivery.test.cjs'),`
const fs=require('node:fs');
require('node:test')(${JSON.stringify(testMarker)},async()=>{
  fs.appendFileSync('test-count.txt','1');
  require('node:assert/strict').equal(fs.readFileSync('delivery.txt','utf8'),'ready');
  const {setTimeout}=require('node:timers/promises');
  if(fs.existsSync('pre-review-next')) {
    console.log('PRE-REVIEW-LIVE-HEAD');
    while(fs.existsSync('pre-review-next')) await setTimeout(30);
    console.error('PRE-REVIEW-LIVE-BLOCK');
    while(fs.existsSync('pre-review-finish')) await setTimeout(30);
    console.log('PRE-REVIEW-FINAL-TAIL');
  }
});
`);
const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
const store=new Store(path.join(profile,'workspace.sqlite'));
try {
  store.set('project',project);
  store.set('tools',{codex:codexPath,antigravity:path.join(root,'no-agy.exe')});
  store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:'receipt-fixture',name:'本机验收 CLI',
    executable:process.execPath,args:[fixture],access:['read','write'],revision:randomUUID()}]);
  for(const id of ['manager','developer','reviewer']) store.updateRole({id,provider:'receipt-fixture',model:'receipt-local'});
  store.saveProjectTeam(project,{roleIds:['manager','developer','reviewer'],autoReviewTest:'node:test',
    reviewFallback:{provider:'receipt-fixture',model:'receipt-backup'}});
} finally {store.close();}

// Supply deterministic account windows through the real Codex quota parser.
let usedPercent=75,quotaReads=0;
const rpc=require(path.join(bundle,'desktop/core/rpc.cjs'));
rpc.openRpc=({binary,cwd})=>{
  assert.equal(binary,codexPath);
  assert.equal(cwd,profile);
  return {async request(method) {
    if(method==='initialize') return {};
    assert.equal(method,'account/rateLimits/read');
    quotaReads++;
    return {rateLimits:{primary:{usedPercent}}};
  },notify(){},async close(){}};
};
const providers=require(path.join(bundle,'desktop/core/providers.cjs'));
const createProviders=providers.createProviders;
providers.createProviders=(...args)=>{
  const adapters=createProviders(...args);
  return {...adapters,findBinary:(id,override)=>id==='codex'?codexPath:adapters.findBinary(id,override)};
};

dialog.showErrorBox=(title,message)=>{console.error(title+'：'+message);app.exit(1);};
const openedRecords=[];
shell.openPath=async file=>{openedRecords.push(file);return '';};
require(path.join(bundle,'desktop/main.cjs'));

async function wait(label,read) {
  const deadline=Date.now()+18000;
  while(Date.now()<deadline) {
    const value=await read();
    if(value) return value;
    await delay(40);
  }
  throw new Error('等待超时：'+label);
}

async function verifyDeliveryBrowserSteps(dom,round) {
  let message='内容未就绪';
  const server=http.createServer((_request,response)=>{
    response.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    response.end(`<!doctype html><button id="start" onclick="if(event.isTrusted){const result=document.querySelector('#result');result.textContent=result.dataset.received?'重复点击':'${message}';result.dataset.received='yes'}">显示结果</button>
      <p id="result">尚未点击</p><span class="item"></span><span class="item"></span><span class="item"></span>`);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  try {
    const steps=[
      {action:'click',selector:'#start'},
      {action:'assertText',selector:'#result',value:'内容已确认'},
      {action:'assertCount',selector:'.item',value:3},
    ];
    const input={threadId:round.threadId,runId:round.runId,kind:'browser',url:`http://127.0.0.1:${server.address().port}/`,steps};
    const run=()=>dom(input=>window.agentDeck.verifyProject(input),input);
    const first=await run();
    assert.equal(first.state,'failed');
    assert.equal(first.results[0]?.state,'passed',first.results[0]?.detail || first.error);
    assert.deepEqual(first.results.map(({action,state})=>[action,state]),[['click','passed'],['assertText','failed']]);
    assert.match(first.results[1].detail,/内容未就绪/);
    message='内容已确认';
    const second=await run();
    assert.equal(second.state,'passed',second.error || JSON.stringify(second.results));
    assert.deepEqual(second.results.map(({action,state})=>[action,state]),steps.map(({action})=>[action,'passed']));
    assert.notEqual(first.id,second.id);
    return [first.id,second.id];
  } finally {
    await new Promise(resolve=>server.close(resolve));
  }
}

function readArchivedRun({threadId,runId}) {
  const db=new DatabaseSync(path.join(profile,'workspace.sqlite'),{readOnly:true});
  try {
    const row=db.prepare('SELECT body FROM threads WHERE id=?').get(threadId);
    return JSON.parse(row.body).runs.find(run=>run.id===runId);
  } finally {db.close();}
}

async function verify() {
  await app.whenReady();
  const win=await wait('Electron 工作台',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const click=async id=>{
    await wait(id,()=>dom(id=>{const el=document.querySelector('[data-testid="'+id+'"]');return Boolean(el && !el.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const type=(id,value)=>dom((id,value)=>{
    const el=document.querySelector('[data-testid="'+id+'"]');
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value);
    el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id,value);
  const choose=async directory=>{
    const showOpenDialog=dialog.showOpenDialog;
    dialog.showOpenDialog=(parent,options)=>{
      assert.equal(parent,win);
      assert.equal(options.title,'选择交付记录保存目录');
      assert.deepEqual(options.properties,['openDirectory']);
      return {canceled:false,filePaths:[directory]};
    };
    try {
      await click('automation-choose-delivery-directory');
      await wait('保存目录显示在编辑器',async()=>await read('automation-delivery-directory','value')===directory);
    } finally {dialog.showOpenDialog=showOpenDialog;}
  };
  const readRule=async id=>{
    const {rules}=(await snapshot()).automations;
    return id?rules.find(rule=>rule.id===id):rules[0];
  };
  const checkInactiveDisplay=()=>{
    if(!inactiveDisplayId) return;
    assert.equal(win.isVisible(),true);
    const display=screen.getDisplayMatching(win.getBounds());
    assert.equal(display.id,Number(inactiveDisplayId));
    assertTestDisplay(display,screen.getPrimaryDisplay(),{fullRight:false});
    assert.equal(win.isFocused(),false,'专项窗口应保持未激活');
  };

  await click('nav-automations');
  await click('automation-new');
  assert.equal(await read('automation-save-delivery-toggle','checked'),false);
  const title='核对登记表 '+scenario;
  await type('automation-name','轮次交付');
  await type('automation-text',title);
  await type('automation-type','interval');
  await click('automation-save-delivery-toggle');
  await choose(exportsDir);
  await click('automation-save');
  const rule=await wait('保存规则',readRule);
  assert.equal(rule.deliveryDirectory,exportsDir);

  let browserIds;
  fs.writeFileSync(legacyGate,'');
  try {
    win.showInactive();
    await wait('工作台可见',()=>win.isVisible());
    checkInactiveDisplay();
    await click('automation-run-'+rule.id);
    const round=await wait('自动化已分配原轮次',async()=> (await readRule()).history.find(entry=>entry.threadId && entry.runId));
    browserIds=await verifyDeliveryBrowserSteps(dom,round);
    checkInactiveDisplay();
    win.close();
    await wait('工作台收纳到托盘',()=>!win.isDestroyed() && !win.isVisible());
    assert.deepEqual(fs.readdirSync(exportsDir),[]);
  } finally {
    fs.rmSync(legacyGate,{force:true});
  }
  await wait('窗口隐藏时写入隔离目录',()=>fs.readdirSync(exportsDir).find(file=>file.endsWith('.md')));
  assert.equal(win.isVisible(),false);
  const saved=await wait('运行记录保存成功',async()=> (await readRule()).history.find(entry=>entry.deliveryRecord?.state==='saved'));
  assert.equal(saved.state,'completed');
  const {filename}=saved.deliveryRecord;
  assert.deepEqual(fs.readdirSync(exportsDir),[filename]);
  const bytes=fs.readFileSync(path.join(exportsDir,filename));
  const markdown=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  assert.ok(markdown.startsWith('# '+title+'\n\n'));
  assert.ok(markdown.endsWith('## 最终回复原文\n\n'+reply));
  win.showInactive();
  await wait('重新打开后工作台可见',()=>win.isVisible());
  const status=await wait('界面显示保存回执',()=>read('automation-history-delivery-record-'+saved.runId));
  assert.equal(status,'交付记录已保存 · '+filename);

  const archived=readArchivedRun(saved);
  const receipts=archived.verifications.filter(record=>record.kind==='browser');
  assert.deepEqual(receipts.map(record=>record.id),browserIds);
  assert.equal(archived.deliveryRecord.filename,filename);
  assert.equal(archived.steps.find(step=>step.state==='completed' && step.output)?.output,reply);
  const manualPath=path.join(root,'手动交付记录.md');
  await click('automation-open-'+saved.runId);
  const originalSaveDialog=dialog.showSaveDialog;
  let saveRequests=0;
  dialog.showSaveDialog=async (parent,options)=>{
    assert.equal(parent,win);
    assert.equal(options.title,'保存交付记录');
    assert.equal(options.defaultPath,title+'.md');
    saveRequests++;
    return {canceled:false,filePath:manualPath};
  };
  try {
    checkInactiveDisplay();
    await click('save-delivery-'+saved.runId);
    await wait('手动交付记录保存成功',()=>dom(()=>document.querySelector('.notice[role="status"]')?.textContent==='交付记录已保存。'));
    assert.equal(saveRequests,1);
    checkInactiveDisplay();
  } finally {dialog.showSaveDialog=originalSaveDialog;}
  const manualBytes=fs.readFileSync(manualPath);
  assert.deepEqual(manualBytes,bytes);
  const [metadata,rawReply]=markdown.split('## 最终回复原文\n\n');
  assert.equal(rawReply,reply);
  const browserLines=metadata.split('\n').filter(line=>line.startsWith('- 浏览器验证') || line.startsWith('  - 第 '));
  assert.deepEqual(browserLines,[
    '- 浏览器验证 · 失败 · '+new Date(receipts[0].finishedAt).toISOString()+' · 回执 ID ` '+receipts[0].id+' `',
    '  - 第 2 步 · 断言文字',
    '- 浏览器验证 · 通过 · 3 项通过 · '+new Date(receipts[1].finishedAt).toISOString()+' · 回执 ID ` '+receipts[1].id+' `',
  ]);
  if(inactiveDisplayId) {
    const evidenceDir=path.join(root,'delivery-evidence');
    fs.mkdirSync(evidenceDir);
    fs.copyFileSync(manualPath,path.join(evidenceDir,'手动交付记录.md'));
    fs.copyFileSync(path.join(exportsDir,filename),path.join(evidenceDir,'自动交付记录.md'));
  }
  const displayEvidence=inactiveDisplayId?`${displayLabel} ${inactiveDisplayId} 可见未激活；`:'';
  console.log(`PASS · 浏览器交付记录专项：${displayEvidence}手动与自动化 Markdown 逐字节一致；${browserLines[1].trim().slice(2)}；3 项通过；回执 ID ${browserIds.join('、')}；最终回复 ${JSON.stringify(rawReply)}`);

  await click('nav-automations');
  await click('automation-rules-tab');
  await click('automation-edit-'+rule.id);
  assert.equal(await read('automation-save-delivery-toggle','checked'),true);
  assert.equal(await read('automation-delivery-directory','value'),exportsDir);
  await choose(unavailable);
  await click('automation-save');
  await wait('更新后的保存目录',async()=> (await readRule()).deliveryDirectory===unavailable);
  fs.rmdirSync(unavailable);
  await click('automation-run-'+rule.id);
  const failed=await wait('目录失效的保存回执',async()=> (await readRule()).history.find(entry=>entry.deliveryRecord?.state==='failed'));
  assert.equal(failed.state,'completed');
  assert.notEqual(failed.deliveryRecord.filename,filename);
  const failure=await wait('界面显示保存失败原因',()=>read('automation-history-delivery-record-'+failed.runId));
  assert.equal(failure,'交付记录保存失败 · '+failed.deliveryRecord.filename+' · 保存目录不存在或不可用。');
  const failedHistory='automation-history-delivery-record-'+failed.runId;
  const failedOverview='overview-delivery-record-'+failed.runId;
  assert.equal(await read(failedHistory+'-open'),undefined);
  assert.equal(await read(failedHistory+'-directory'),' · 请核对重存位置 '+unavailable);
  const failedJournal=fs.readFileSync(journal,'utf8');
  assert.equal(failedJournal.trim().split('\n').length,2);
  assert.deepEqual(fs.readdirSync(exportsDir),[filename]);
  console.log('PASS Electron 规则编辑、目录选择 IPC、托盘隐藏时真实写入 UTF-8 Markdown、运行记录显示文件名及目录失效原因。两轮 CLI 各执行一次。');

  await click(failedHistory+'-retry');
  await wait('原目录仍缺失时保留最新回执',async()=> (await readRule()).history.find(entry=>entry.runId===failed.runId)
    ?.deliveryRecord.retryError===failed.deliveryRecord.error);
  assert.equal(await read(failedHistory),failure);
  assert.equal(await read(failedHistory+'-retry-error'),undefined);

  await click('automation-edit-'+rule.id);
  await choose(exportsDir);
  await click('automation-save');
  await wait('规则已切换回其他目录',async()=> (await readRule()).deliveryDirectory===exportsDir);
  const redirect=path.join(root,'retry-redirect');
  fs.mkdirSync(redirect);
  fs.symlinkSync(redirect,unavailable,'junction');
  try {
    await click(failedHistory+'-retry');
    assert.match(await wait('规则历史显示重试重定向原因',()=>read(failedHistory+'-retry-error')),/原保存目录已指向其他位置/);
    assert.equal(await read(failedHistory),failure);
    assert.deepEqual(fs.readdirSync(redirect),[]);
    assert.equal(fs.readFileSync(journal,'utf8'),failedJournal);
  } finally {fs.unlinkSync(unavailable);}
  win.close();
  await wait('重试失败后关闭窗口到托盘',()=>!win.isDestroyed() && !win.isVisible());
  win.showInactive();
  await wait('重新打开窗口仍显示重试失败',async()=>win.isVisible() && await read(failedHistory+'-retry-error'));

  const originalFile=path.join(exportsDir,filename),canonicalFile=fs.realpathSync(originalFile);
  const historyStatus='automation-history-delivery-record-'+saved.runId;
  const overviewStatus='overview-delivery-record-'+saved.runId;
  assert.equal(await read(historyStatus+'-open'),'打开交付记录');
  assert.equal(await read(historyStatus+'-retry'),undefined);
  await click(historyStatus+'-open');
  await wait('规则历史调用本地打开',()=>openedRecords.length===1);
  await click('automation-overview-tab');
  await click(overviewStatus+'-open');
  await wait('运行总览调用本地打开',()=>openedRecords.length===2);
  assert.deepEqual(openedRecords,[canonicalFile,canonicalFile]);
  assert.equal(await read(failedOverview+'-open'),undefined);
  assert.equal(await read(failedOverview+'-retry'),'重新保存交付');
  assert.equal(await read(failedOverview+'-directory'),' · 请核对重存位置 '+unavailable);

  const movedFile=path.join(root,filename);
  fs.renameSync(originalFile,movedFile);
  try {
    await click(overviewStatus+'-open');
    const reason=await wait('归档移走后显示就地错误',()=>read(overviewStatus+'-error'));
    assert.match(reason,/文件或原保存目录可能已移走/);
    assert.equal(await read(overviewStatus),status);
    assert.deepEqual(openedRecords,[canonicalFile,canonicalFile]);
    await click('automation-entry-task-'+saved.runId);
    await wait('归档移走后仍能打开原任务',()=>read('run-'+saved.runId,'tagName'));
  } finally {fs.renameSync(movedFile,originalFile);}

  const movedDirectory=path.join(root,'exports-moved'),replacement=path.join(root,'exports-replacement');
  fs.mkdirSync(replacement);
  fs.writeFileSync(path.join(replacement,filename),'替代目录中的同名记录');
  fs.renameSync(exportsDir,movedDirectory);
  try {
    fs.symlinkSync(replacement,exportsDir,'junction');
    try {
      assert.equal(fs.readFileSync(originalFile,'utf8'),'替代目录中的同名记录');
      for(const [tab,recordStatus,openTask] of [
        ['automation-rules-tab',historyStatus,'automation-open-'+saved.runId],
        ['automation-overview-tab',overviewStatus,'automation-entry-task-'+saved.runId],
      ]) {
        await click('nav-automations');
        await click(tab);
        await click(recordStatus+'-open');
        const reason=await wait('保存目录被联接替换后显示就地错误',()=>read(recordStatus+'-error'));
        assert.match(reason,/原保存目录已指向其他位置/);
        assert.equal(await read(recordStatus),status);
        assert.deepEqual(openedRecords,[canonicalFile,canonicalFile]);
        await click(openTask);
        await wait('保存目录被联接替换后仍能打开原任务',()=>read('run-'+saved.runId,'tagName'));
      }
    } finally {fs.unlinkSync(exportsDir);}
  } finally {fs.renameSync(movedDirectory,exportsDir);}
  console.log('PASS Electron 原保存目录被联接替换后，两处均显示原因，未新增本地打开调用，原任务仍可打开。');

  await click('nav-automations');
  await click('automation-rules-tab');
  await click('automation-remove-'+rule.id);
  await click('automation-confirm-remove');
  await wait('原规则删除',async()=>!(await snapshot()).automations.rules.some(item=>item.id===rule.id));
  const reloaded=new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
  win.webContents.reload();
  await reloaded;
  await click('nav-automations');
  await click('automation-overview-tab');
  await wait('重载后仍显示已删除的规则',async()=>await read('automation-entry-rule-'+saved.runId)==='规则已删除');
  await click(overviewStatus+'-open');
  await wait('删除规则并重载后调用本地打开',()=>openedRecords.length===3);
  assert.deepEqual(openedRecords,[canonicalFile,canonicalFile,canonicalFile]);
  console.log('PASS Electron 两处入口在改目录后打开同一归档，文件移走时就地报错且可打开原任务，删规则并重载后仍可打开归档。已截获本地打开调用。');

  await click('automation-overview-attention');
  const count=id=>dom(id=>document.querySelector('[data-testid="'+id+'"] > span')?.textContent,id);
  await wait('保存失败计入需要处理',async()=>await count('automation-overview-attention')==='1');
  assert.match(await read('automation-entry-'+failed.runId),/任务已完成/);
  assert.match(await read(failedOverview+'-retry-error'),/原保存目录已指向其他位置/);
  fs.mkdirSync(unavailable);
  const retryButton=failedOverview+'-retry';
  await dom(id=>{
    const button=document.querySelector('[data-testid="'+id+'"]');
    button.click();
    button.click();
  },retryButton);
  await wait('保存后及时更新总览计数并移出筛选',async()=>
    await count('automation-overview-attention')==='0' && await count('automation-overview-delivered')==='2' &&
    (await read('automation-entry-'+failed.runId))===undefined);
  await click('automation-overview-delivered');
  assert.equal(await read(failedOverview+'-retry'),undefined);
  assert.equal(await read(failedOverview),'交付记录已保存 · '+failed.deliveryRecord.filename);
  assert.doesNotMatch(await read('automation-entry-'+failed.runId),/保存目录不存在|原保存目录已指向其他位置/);
  const retriedFile=path.join(unavailable,failed.deliveryRecord.filename);
  assert.deepEqual(fs.readdirSync(unavailable),[failed.deliveryRecord.filename]);
  assert.match(fs.readFileSync(retriedFile,'utf8'),/## 最终回复原文\n\n已按旧规则核对已有的登记表。$/);
  await click(failedOverview+'-open');
  await wait('从总览打开重试后的原交付',()=>openedRecords.length===4);
  assert.equal(openedRecords[3],fs.realpathSync(retriedFile));
  assert.deepEqual(fs.readFileSync(originalFile),bytes);
  assert.equal(fs.readFileSync(journal,'utf8'),failedJournal);
  console.log('PASS Electron 原目录 junction 替换时零写入，规则改目录、删除及窗口重载后，仍从总览保存并打开原交付，计数即时更新。');

  await click('automation-rules-tab');
  await click('automation-new');
  await type('automation-name','后台补测交付');
  await type('automation-role','manager');
  await type('automation-text','ARCH-R26-PASS。请 @开发工程师 写入交付，再请 @审查员 核对。');
  await type('automation-type','interval');
  await click('automation-save-delivery-toggle');
  await choose(exportsDir);
  await click('automation-codex-reserve-toggle');
  await type('automation-codex-reserve-percent','25');
  await click('automation-save');
  const autoRule=await wait('后台补测规则保存',async()=>
    (await snapshot()).automations.rules.find(rule=>rule.name==='后台补测交付'));
  const runButton='automation-run-'+autoRule.id;
  const initialJournal=fs.readFileSync(journal,'utf8');
  await click(runButton);
  const skipped=await wait('额度相等时跳过',async()=> (await readRule()).history.find(entry=>entry.state==='skipped'));
  assert.match(skipped.error,/最低剩余额度 25%，保留 25%/);
  assert.equal(quotaReads,1);
  assert.equal(skipped.runId,'');
  assert.equal(skipped.deliveryPreview,undefined);
  assert.equal(fs.readFileSync(journal,'utf8'),initialJournal);
  assert.deepEqual(fs.readdirSync(project),['delivery.test.cjs']);
  assert.deepEqual(fs.readdirSync(exportsDir),[filename]);

  usedPercent=20;
  fs.writeFileSync(autoPassGate,'');
  try {
    await click(runButton);
    win.close();
    await wait('协作自动化收纳到托盘',()=>!win.isDestroyed() && !win.isVisible());
  } finally {
    fs.rmSync(autoPassGate,{force:true});
  }
  const completed=await wait('后台补测、复审和保存完成',async()=> (await readRule()).history.find(entry=>entry.deliveryRecord?.state==='saved'));
  assert.equal(win.isVisible(),false);
  assert.equal(completed.autoReview.state,'resumed');
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'1');
  const archive=completed.deliveryRecord.filename;
  assert.deepEqual(fs.readdirSync(exportsDir).sort(),[filename,archive].sort());
  assert.match(fs.readFileSync(path.join(exportsDir,archive),'utf8'),/自动补测（node:test） · 通过 · 退出码 0/);
  win.showInactive();
  await wait('重新显示后台补测回执',async()=>String(await read('automation-history-auto-review-'+completed.runId)).includes('已接回原审查'));
  assert.equal(await read('automation-history-delivery-preview-'+completed.runId),'已汇总后台开发、补测和原位复审。');
  await click('automation-overview-tab');
  await wait('运行总览显示补测与保存回执',async()=>
    String(await read('overview-auto-review-'+completed.runId)).includes('已接回原审查') &&
    (await read('overview-delivery-record-'+completed.runId))==='交付记录已保存 · '+archive);
  assert.equal(await read('overview-delivery-preview-'+completed.runId),'已汇总后台开发、补测和原位复审。');
  await click('overview-auto-review-'+completed.runId+'-log');
  await wait('从总览打开实际通过日志',async()=>String(await read('verification-log-'+completed.autoReview.recordId)).includes(testMarker));

  await click('nav-automations');
  await click('automation-rules-tab');
  await click('automation-edit-'+autoRule.id);
  await type('automation-text','ARCH-R26-FAIL。请 @开发工程师 写入交付，再请 @审查员 核对。');
  await click('automation-save');
  await wait('保存失败补测场景',async()=> (await readRule()).text.includes('ARCH-R26-FAIL'));
  await click(runButton);
  const unverified=await wait('后台补测失败且保留待验证状态',async()=> (await readRule()).history.find(entry=>
    entry.state==='failed' && entry.autoReview?.state==='unverified'));
  assert.match(unverified.error,/原审查仍待验证/);
  assert.equal(unverified.deliveryRecord,undefined);
  await wait('规则显示补测后仍待验证',async()=>String(await read('automation-history-auto-review-'+unverified.runId)).includes('仍待验证'));
  assert.equal(await read('automation-history-delivery-record-'+unverified.runId+'-open'),undefined);
  assert.equal(await read('automation-history-delivery-record-'+unverified.runId+'-retry'),undefined);
  await click('automation-history-auto-review-'+unverified.runId+'-log');
  await wait('从规则打开实际失败日志',async()=>String(await read('verification-log-'+unverified.autoReview.recordId)).includes('rejected'));
  await click('nav-automations');
  await click('automation-overview-tab');
  await click('automation-overview-attention');
  await wait('总览显示补测后仍待验证',async()=>String(await read('overview-auto-review-'+unverified.runId)).includes('仍待验证'));
  assert.equal(await read('overview-delivery-record-'+unverified.runId+'-open'),undefined);
  assert.equal(await read('overview-delivery-preview-'+unverified.runId),undefined);
  await click('automation-entry-task-'+unverified.runId);
  await wait('打开原待验证审查任务',()=>read('run-attention-'+unverified.runId,'tagName'));
  assert.equal(quotaReads,3);
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'11');
  assert.deepEqual(fs.readdirSync(exportsDir).sort(),[filename,archive].sort());
  const calls=fs.readFileSync(journal,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(calls.filter(call=>call.scenario==='autoPass').map(call=>[call.stage,call.access]),
    [['plan','read'],['developer','write'],['reviewer','read'],['reviewer','read'],['summary','read']]);
  assert.deepEqual(calls.filter(call=>call.scenario==='autoFail').map(call=>[call.stage,call.access]),
    [['plan','read'],['developer','write'],['reviewer','read']]);
  console.log('PASS Electron 额度阈值跳过整轮、托盘内实际 Node 补测和原位复审、保存单份交付、失败时保留原审查及可打开的日志。');

  await click('nav-automations');
  await click('automation-rules-tab');
  await click('automation-edit-'+autoRule.id);
  await type('automation-text','ARCH-R43-BACKUP。请 @开发工程师 写入交付，再请 @审查员 核对。');
  await click('automation-save');
  await wait('保存备用审查场景',async()=> (await readRule()).text.includes('ARCH-R43-BACKUP'));
  await dom(project=>window.agentDeck.saveProjectTeam({project,team:{roleIds:['manager','developer','reviewer'],
    autoReviewTest:'node:test',autoReviewTiming:'before-review',reviewFallback:{provider:'receipt-fixture',model:'receipt-backup'}}}),project);
  await click('automation-new');
  await type('automation-name','排队额度复查');
  await type('automation-role','developer');
  await type('automation-text','检查排队后的额度复查。');
  await type('automation-type','manual');
  await click('automation-codex-reserve-toggle');
  await type('automation-codex-reserve-percent','25');
  await click('automation-save');
  const queuedRule=await wait('保存排队额度规则',async()=>
    (await snapshot()).automations.rules.find(rule=>rule.name==='排队额度复查'));
  assert.equal(queuedRule.project,autoRule.project);
  await click('automation-overview-tab');
  await click('automation-overview-all');
  await click('automation-rules-tab');
  await click('automation-rule-'+autoRule.id);
  const nextBlock=path.join(project,'pre-review-next'),finishTest=path.join(project,'pre-review-finish');
  fs.writeFileSync(nextBlock,'');
  fs.writeFileSync(finishTest,'');
  for(const gate of Object.values(fallbackGates)) fs.writeFileSync(gate,'');
  let liveId,queuedRun,quotaReadsBeforeQueue;
  try {
    await click(runButton);
    await click('automation-overview-tab');
    const live=await wait('备用审查场景的本轮任务',async()=>{
      const entry=(await readRule(autoRule.id)).history[0];
      return ['queued','running'].includes(entry.state) && entry.runId && entry;
    });
    await wait('第一条规则占用项目',async()=>await read('overview-state-'+live.runId)==='正在拆分');
    quotaReadsBeforeQueue=quotaReads;
    await click('automation-rules-tab');
    await click('automation-rule-'+queuedRule.id);
    await click('automation-run-'+queuedRule.id);
    queuedRun=await wait('第二条规则通过首次额度检查并排队',async()=>{
      const entry=(await readRule(queuedRule.id)).history[0];
      return entry?.state==='queued' && entry.waitingForProject && entry.runId && entry;
    });
    assert.equal(quotaReads,quotaReadsBeforeQueue+1);
    usedPercent=75;
    await click('automation-overview-tab');
    const checkPhase=async phase=>{
      await wait('打开的总览显示'+phase,async()=>(await read('overview-state-'+live.runId))===phase);
      assert.doesNotMatch(await read('automation-entry-'+live.runId),/项目经理/);
      if(phase==='正在审查') assert.match(await read('overview-pre-review-test-'+live.runId),/^审查前测试通过/);
      if(fallbackGates[phase]) fs.rmSync(fallbackGates[phase],{force:true});
    };
    try {
      for(const phase of ['正在拆分','正在开发','审查前正在测试']) await checkPhase(phase);
      liveId=await wait('运行中的审查前测试已产生输出',async()=>{
        const test=(await readRule(autoRule.id)).history[0].preReviewTest;
        return test?.state==='running' && test.hasLog && test.recordId;
      });
      const liveLog='verification-log-'+liveId;
      const assertRunningLog=async marker=>{
        await wait('同一条审查前测试记录显示 '+marker,async()=>String(await read(liveLog)).includes(marker));
        assert.equal(await read('verification-status-'+liveId),'执行中');
        assert.doesNotMatch(await read('verification-record-'+liveId),/退出码|通过/);
      };
      await click('overview-pre-review-test-'+live.runId+'-log');
      await assertRunningLog('PRE-REVIEW-LIVE-HEAD');
      await click('nav-automations');
      await click('automation-rules-tab');
      await click('automation-rule-'+autoRule.id);
      await click('automation-history-pre-review-test-'+live.runId+'-log');
      await assertRunningLog('PRE-REVIEW-LIVE-HEAD');
      fs.unlinkSync(nextBlock);
      await assertRunningLog('PRE-REVIEW-LIVE-BLOCK');
      assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'111');
      await click('nav-automations');
      await click('automation-overview-tab');
    } finally {
      fs.rmSync(nextBlock,{force:true});
      fs.rmSync(finishTest,{force:true});
    }
    for(const phase of ['正在审查','正在审查（备用）','正在汇总']) await checkPhase(phase);
    var backup=await wait('备用审查实际完成并保存',async()=> (await readRule(autoRule.id)).history.find(entry=>
      entry.deliveryPreview?.startsWith('备用审查完成') && entry.deliveryRecord?.state==='saved'));
    var liveRunId=live.runId;
  } finally {
    for(const gate of Object.values(fallbackGates)) fs.rmSync(gate,{force:true});
  }
  assert.equal(backup.runId,liveRunId);
  assert.equal(backup.preReviewTest.state,'passed');
  assert.equal(backup.preReviewTest.recordId,liveId);
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'111');
  const preview='备用审查完成，本轮交付已汇总。…';
  await click('automation-rules-tab');
  await click('automation-rule-'+autoRule.id);
  await wait('规则历史单次预览',async()=> (await read('automation-history-delivery-preview-'+backup.runId))===preview);
  await click('automation-history-pre-review-test-'+backup.runId+'-log');
  await wait('同一条审查前测试记录显示真实通过',async()=>(await read('verification-status-'+liveId))==='通过');
  assert.match(await read('verification-record-'+liveId),/退出码 0/);
  assert.match(await read('verification-log-'+liveId),/PRE-REVIEW-LIVE-HEAD.*PRE-REVIEW-LIVE-BLOCK.*PRE-REVIEW-FINAL-TAIL/s);
  await click('nav-automations');
  await click('automation-overview-tab');
  await click('automation-overview-recovered');
  await wait('总览单次预览',async()=> (await read('overview-delivery-preview-'+backup.runId))===preview);
  await click('automation-entry-task-'+backup.runId);
  await wait('打开备用审查任务的完整最终交付',async()=>String(await read('final-result-'+backup.runId)).includes('原任务保留的完整交付详情。'));
  const results=fs.readFileSync(journal,'utf8').trim().split('\n').map(JSON.parse).filter(item=>item.scenario==='fallback');
  assert.deepEqual(results.map(item=>item.stage),['plan','developer','reviewer','reviewer','summary']);
  console.log('PASS Electron 非分页总览跟随真实拆分、写入、审查前测试、首审、备用接手和汇总刷新。');
  console.log('PASS Electron 普通交付和备用审查完成均显示最终交付预览，可打开原任务查看全文。');

  const quotaSkip=await wait('出队复查后保存跳过原因',async()=>{
    const entry=(await readRule(queuedRule.id)).history.find(item=>item.runId===queuedRun.runId);
    return entry?.state==='skipped' && entry;
  });
  assert.equal(quotaReads,quotaReadsBeforeQueue+2);
  assert.match(quotaSkip.error,/最低剩余额度 25%，保留 25%/);
  await click('nav-automations');
  await click('automation-overview-tab');
  await click('automation-overview-skipped');
  assert.equal(await wait('总览显示出队跳过记录',()=>read('overview-state-'+quotaSkip.runId)),'已跳过');
  const checkSkippedConversation=async()=>{
    await wait('加载已跳过规则的原对话',()=>read('run-'+quotaSkip.runId,'tagName'));
    assert.equal(await dom(()=>document.querySelector('[data-testid="run-status-bar"]')?.dataset.runId),quotaSkip.runId);
    assert.equal(await read('run-status-stage'),'已跳过');
    assert.match(await read('run-status-progress'),/^0\/1 步/);
    assert.equal(await read('run-status-receipt-badge'),'暂无回执');
    assert.equal(await dom(runId=>document.querySelector('[data-testid="run-'+runId+'"] .run-error')?.textContent,quotaSkip.runId),quotaSkip.error);
  };
  await click('automation-entry-task-'+quotaSkip.runId);
  await checkSkippedConversation();
  await click('new-thread');
  await wait('离开已跳过的对话',async()=>!(await read('run-status-bar','tagName')));
  await click('thread-'+quotaSkip.threadId);
  await checkSkippedConversation();
  console.log('PASS Electron 同项目任务出队复查额度等于保留值，从总览和历史打开原对话均显示已跳过、原原因、0/1 步和暂无回执。');
}

verify().then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
