'use strict';
const displayLabel=process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'右侧副屏';

const {app,BrowserWindow,Tray,screen}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
const {setTimeout:delay}=require('node:timers/promises');
const {assertTestDisplay,parseDisplayConfig,resolveTargetDisplay}=require('./fixtures/windows-ui-display.cjs');

const explicitExit=app.commandLine.hasSwitch('agentdeck-check-explicit-exit');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^ad-active-tray-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database)!==explicitExit ||
    [root,profile,database].some(file=>fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())) {
  console.error('活动任务托盘回归需要工作台提供的隔离配置目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
const project=path.join(root,'project'),started=path.join(project,'started');
const idsFile=path.join(root,'quit-check.json');
const resultText='协作任务正常交付';
const {Store}=require(path.join(desktop,'core/store.cjs'));
const {Engine}=require(path.join(desktop,'core/engine.cjs'));
const providers=require(path.join(desktop,'core/providers.cjs'));
const releaseFirst=Promise.withResolvers(),releaseFinalization=Promise.withResolvers();
let engine,finalizing,calls=0,menu,tray,expectedQuit=false,mainClosed=false;

function seedProject() {
  fs.mkdirSync(profile,{recursive:true});
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'background.test.cjs'),`
    const fs=require('node:fs');
    const {setTimeout:delay}=require('node:timers/promises');
    require('node:test')('项目测试继续运行',{timeout:20000},async()=>{
      fs.appendFileSync('started','x');
      const attempt=fs.readFileSync('started','utf8').length;
      while(!fs.existsSync('release-'+attempt)) await delay(40);
      console.log('后台测试完成');
    });
  `);
  const store=new Store(database);
  try {store.set('project',project);}
  finally {store.close();}
}

// Keep dispatch, queueing, IPC, persistence and the project test real. Gate only the provider reply and finalization.
const createProviders=providers.createProviders;
let available=explicitExit;
const catalogs=[];
providers.createProviders=(...args)=>({...createProviders(...args),
  findBinary:id=>id==='codex'?process.execPath:null,
  probeTools:async()=>[{id:'codex',name:'Codex',available,path:available?process.execPath:'',access:['read','write']}],
  listModels:async({provider,project:folder})=>{
    catalogs.push({provider,folder,available});
    return {models:[{id:'isolated-menu'}]};
  },
  async runStep({role,signal}) {
    assert.deepEqual([role.id,role.provider],['reviewer','codex']);
    calls++;
    if(explicitExit) await delay(30000,undefined,{signal});
    else if(calls===1) await releaseFirst.promise;
    return {text:resultText};
  },
});
const settleVisual=Engine.prototype.settleVisual;
Engine.prototype.settleVisual=async function(thread,run) {
  if(run.prompt.includes('收尾回归')) {
    engine=this;
    finalizing=run;
    await releaseFinalization.promise;
  }
  return settleVisual.call(this,thread,run);
};
const setContextMenu=Tray.prototype.setContextMenu;
Tray.prototype.setContextMenu=function(value) {
  setContextMenu.call(this,value);
  tray=this;
  menu=value;
};

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(35);}
  throw new Error('等待超时：'+label);
}
async function checkDuplicate(win,first,second) {
  const events=[];
  const observe=(_event,args)=>{if(args.includes('--agentdeck-secondary-smoke')) events.push(args);};
  app.on('second-instance',observe);
  const db=new DatabaseSync(database,{readOnly:true});
  const records=()=>[first,second].map(({threadId,runId})=>{
    const thread=JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(threadId).body);
    return thread.runs.find(item=>item.id===runId).state;
  });
  const alias=path.join(root,'profile-alias');
  try {
    assert.deepEqual(records(),['running','queued']);
    assert.equal(app.hasSingleInstanceLock(),true);
    assert.equal(fs.realpathSync.native(profile),profile);
    fs.symlinkSync(profile,alias,process.platform==='win32'?'junction':'dir');
    for(const [index,dataDir] of [profile,alias].entries()) {
      await execFile(process.execPath,[path.join(__dirname,'fixtures/secondary-workbench.cjs'),
        '--user-data-dir='+dataDir,'--background','--agentdeck-secondary-smoke'],{
        env:{...process.env,AGENTDECK_DATA_DIR:dataDir},windowsHide:true,timeout:10000,
      });
      await wait('收到同一配置的第二个后台进程',()=>events.length===index+1);
      assert.ok(events[index].includes('--background'));
      assert.ok(!win.isVisible() && !win.isFocused() && app.hasSingleInstanceLock());
      assert.equal(calls,1);
      assert.deepEqual(records(),['running','queued']);
      console.log('PASS · 同配置'+(index?'别名':'原目录')+'后台重启进入原实例，运行、排队与托盘状态不变。');
    }
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {
    db.close();
    app.removeListener('second-instance',observe);
    if(fs.existsSync(alias) && fs.lstatSync(alias).isSymbolicLink() && fs.realpathSync.native(alias)===profile)
      fs.unlinkSync(alias);
  }
}
function fail(error) {console.error(error);app.exit(1);}

app.on('before-quit',event=>{
  if(!expectedQuit) {event.preventDefault();fail(new Error('活动工作尚未结束，关窗却触发了退出。'));}
});
app.on('will-quit',event=>{
  try {
    assert.ok(expectedQuit && mainClosed,'应用退出前应关闭主窗口');
    const {first,second,interrupted,passedId,stoppedId}=JSON.parse(fs.readFileSync(idsFile,'utf8'));
    const db=new DatabaseSync(database,{readOnly:true});
    try {
      const stored=ref=>JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(ref.threadId).body)
        .runs.find(run=>run.id===ref.runId);
      assert.equal(stored(first).state,'completed');
      assert.equal(stored(second).state,'completed');
      const records=stored(second).verifications;
      assert.ok(records.some(record=>record.id===passedId && record.state==='passed' && record.exitCode===0));
      if(explicitExit) {
        assert.ok(records.some(record=>record.id===stoppedId && record.state==='interrupted' && record.finishedAt));
        assert.equal(stored(interrupted).state,'cancelled');
        console.log('PASS · 托盘明确退出停止活动任务和项目测试，并保存已完成结果及中断回执。');
      } else console.log('PASS · 托盘已存在且工作完全结束时，关闭主窗口正常退出并保留结果。');
    } finally {db.close();}
  } catch(error) {event.preventDefault();fail(error);}
});

async function verify() {
  const display=parseDisplayConfig();
  assert.ok(display.displayId!==null && display.preserveFocus,'需指定'+displayLabel+'并启用焦点保留');
  await app.whenReady();
  const target=resolveTargetDisplay(screen,display.displayId),primary=screen.getPrimaryDisplay();
  assertTestDisplay(target,primary,{fullRight:true});
  if(!explicitExit) seedProject();
  require(path.join(desktop,'main.cjs'));
  const win=await wait('可见主窗口',()=>BrowserWindow.getAllWindows().find(item=>item.isVisible() &&
    item.webContents.getURL().endsWith('/compiled/index.html')));
  win.on('closed',()=>{mainClosed=true;});
  assert.equal(screen.getDisplayMatching(win.getBounds()).id,target.id);
  assert.equal(win.isFocusable(),false);
  assert.equal(win.isFocused(),false);
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')');
  const node=(id,action)=>dom((id,action)=>{
    const element=document.querySelector('[data-testid="'+id+'"]');
    if(!element) return null;
    if(action==='click') element.click();
    return element.textContent;
  },id,action);
  await wait('工作台渲染',()=>dom(()=>Boolean(window.agentDeck && document.querySelector('[data-testid="nav-automations"]'))));
  assert.deepEqual(await dom(async()=> (await window.agentDeck.snapshot()).automations.rules),[]);
  if(!explicitExit) {
    await wait('未连接时目录保持空闲',async()=>await node('composer-model') &&
      await dom(async()=> (await window.agentDeck.snapshot()).tools.some(tool=>tool.id==='codex' && tool.available===false)));
    assert.deepEqual(catalogs,[]);
    await node('composer-model','click');
    await wait('用户主动打开菜单可重新发现模型',async()=> (await node('round-model'))?.includes('isolated-menu'));
    assert.deepEqual(catalogs,[{provider:'codex',folder:project,available:false}]);
    await node('composer-model','click');
    available=true;
    await dom(()=>window.agentDeck.refreshTools());
    await wait('工具可用后重新按当前项目预读目录',()=>catalogs.some(row=>row.available && row.folder===project && row.provider==='codex'));
    assert.equal(calls,0);
    console.log('PASS · 工具未就绪时不预读，显式打开模型菜单可恢复，工具连接后当前项目目录正常更新。');
  }

  const send=label=>dom(label=>window.agentDeck.send({text:'@审查员 '+label+'，不要委派。'}),label);
  const run=ref=>dom(async ref=>(await window.agentDeck.threadDetail(ref)).thread?.runs.find(item=>item.id===ref.runId),ref);
  const select=async ref=>{
    await wait('打开任务 '+ref.threadId,()=>node('thread-'+ref.threadId,'click'));
    await wait('显示任务 '+ref.runId,()=>node('run-'+ref.runId));
  };
  async function hide() {
    // Exercise the real BrowserWindow close event used by the caption button and Alt+F4.
    win.close();
    await wait('主窗口隐藏到托盘',()=>!win.isDestroyed() && !win.isVisible() && tray && !tray.isDestroyed());
  }
  function menuClick(label) {
    const item=menu?.items.find(item=>item.label===label);
    assert.ok(item,label);
    item.click({});
  }
  async function reopen() {
    menuClick('打开工作台');
    await wait('从托盘重开主窗口',()=>win.isVisible());
    assert.ok(win.webContents===web && !win.isFocused());
  }

  const startTest=ref=>void dom(ref=>window.agentDeck.verifyProject({...ref,kind:'test',scriptId:'node:test'}),ref).catch(fail);
  const testStarted=attempt=>wait('本机测试开始 '+attempt,()=>fs.existsSync(started) && fs.readFileSync(started,'utf8').length===attempt);
  const activeTest=ref=>wait('运行中的测试回执',async()=> (await run(ref)).verifications?.find(record=>record.state==='running'));
  if(explicitExit) {
    const saved=JSON.parse(fs.readFileSync(idsFile,'utf8'));
    const interrupted=await send('退出回归');
    await wait('退出场景的协作任务运行',()=>calls===1);
    startTest(saved.second);
    await testStarted(2);
    const stopped=await activeTest(saved.second);
    await hide();
    fs.writeFileSync(idsFile,JSON.stringify({...saved,interrupted,stoppedId:stopped.id}));
    expectedQuit=true;
    menuClick('退出 AgentDeck');
    return;
  }

  const first=await send('运行回归');
  await wait('首项任务运行',()=>calls===1);
  const second=await send('收尾回归');
  await select(first);
  await hide();
  await reopen();
  assert.match(await node('run-'+first.runId),/执行中|运行中/);
  assert.equal((await run(first)).state,'running');
  assert.equal((await run(second)).state,'queued');
  await hide();
  await checkDuplicate(win,first,second);
  releaseFirst.resolve();
  await wait('排队任务在后台进入收尾',()=>finalizing);
  assert.equal(finalizing.id,second.runId);
  assert.equal(finalizing.state,'completed');
  await reopen();
  await wait('首项结果显示',async()=> (await node('run-'+first.runId))?.includes(resultText));
  await hide();
  releaseFinalization.resolve();
  await wait('协作收尾完成',()=>!engine.active.size && finalizing.finishedAt);
  await reopen();
  await select(second);
  await wait('排队任务结果显示',async()=> (await node('run-'+second.runId))?.includes(resultText));
  console.log('PASS · 关窗收起同一窗口，运行和同项目排队任务继续，任务收尾和最终结果保留。');

  startTest(second);
  await testStarted(1);
  const active=await activeTest(second);
  await hide();
  await reopen();
  const status='verification-status-'+active.id;
  await wait('打开本轮项目验证',()=>node('open-verification-'+second.runId,'click'));
  await wait('验证面板显示运行进度',async()=> (await node(status))==='执行中');
  await hide();
  fs.writeFileSync(path.join(project,'release-1'),'');
  await wait('验证在后台通过',async()=> (await run(second)).verifications.find(record=>record.id===active.id)?.state==='passed');
  await reopen();
  await wait('同一条验证回执显示通过',async()=> (await node(status))==='通过');
  console.log('PASS · 独立本机测试在托盘后台继续，重开后可查看同一回执的进度和通过结果。');

  fs.writeFileSync(idsFile,JSON.stringify({first,second,passedId:active.id}));
  await dom(()=>window.agentDeck.setCloseBehavior('quit'));
  expectedQuit=true;
  win.close();
}

setTimeout(()=>fail(new Error('托盘回归未在时限内完成退出。')),55000).unref();
verify().catch(fail);
