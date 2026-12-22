'use strict';

// Main process test entry. Only this copy may attach an offline synthetic
// workload. Both product builds run their real main, preload, renderer and IPC.
const started=process.hrtime.bigint();
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {createHash}=require('node:crypto');
const {app,dialog,screen,session}=require('electron');
const {applyWindowIsolation,resolveTargetDisplay}=require('./windows-ui-display.cjs');
const {ConversationProbe}=require('./bench-conversation-probe.cjs');
const {project,activate,draft,digest,replyText}=require('./bench-conversation-data.cjs');
const {visible,aimInput,armInput,readScreen}=require('./bench-conversation-renderer.cjs');

const root=path.dirname(__dirname),home=process.cwd(),profile=path.join(home,'profile');
const reopen=app.commandLine.hasSwitch('conversation-reopen');
const resultFile=path.join(home,reopen?'reopened.json':'live.json');
let failed=false,probe,gitProbes=0;
function fail(error) {
  if(failed) return;
  failed=true;
  console.error(String(error.stack || error).slice(0,1800));
  app.exit(1);
}
function guard(fn) {
  return (...args)=>{try{return fn(...args);}catch(error){fail(error);}};
}
const deny=what=>()=>{const error=Error('离线窗口禁止调用 '+what);fail(error);throw error;};

function isolate() {
  assert.match(path.basename(root),/^ad-e-conversation-[\w-]{6}$/);
  assert.equal(fs.realpathSync.native(root),root);
  assert.equal(path.dirname(home),root);
  assert.match(path.basename(home),/^pair-[1-5]-[AB]$/);
  assert.equal(fs.realpathSync.native(profile),profile);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),profile);
  for(const key of ['HOME','USERPROFILE','APPDATA','LOCALAPPDATA','TEMP','TMP'])
    assert.equal(process.env[key],home);
  const db=fs.lstatSync(path.join(profile,'workspace.sqlite'));
  assert.ok(db.isFile() && db.nlink===1 && !fs.existsSync(resultFile));
  assert.equal(fs.existsSync(path.join(home,'live.json')),reopen);
  assert.ok(!fs.existsSync(project));
  for(const key of ['userData','sessionData']) app.setPath(key,profile);
  for(const key of ['appData','crashDumps','logs']) app.setPath(key,home);
  dialog.showErrorBox=(title,message)=>fail(Error(title+' '+message));
  const commands=require('node:child_process');
  for(const method of ['spawn','spawnSync','execSync','exec','execFileSync','fork']) commands[method]=deny(method);
  commands.execFile=(file,args)=>{
    const expected=['--no-optional-locks','-C',project,'rev-parse','--is-bare-repository','--absolute-git-dir',
      '--path-format=absolute','--git-common-dir'];
    if(file!=='git' || JSON.stringify(args)!==JSON.stringify(expected)) return deny('execFile')();
    gitProbes++;
    throw Object.assign(Error('missing synthetic git'),{code:'ENOENT'});
  };
  const net=require('node:net');
  net.Socket.prototype.connect=deny('connect');
  net.Server.prototype.listen=deny('listen');
  globalThis.fetch=deny('fetch');
  app.once('ready',guard(()=>{
    session.defaultSession.webRequest.onBeforeRequest((request,reply)=>{
      const allowed=/^(?:file|about|data|blob):/.test(request.url);
      reply({cancel:!allowed});
      if(!allowed) fail(Error('窗口发起了外部请求'));
    });
  }));
}

function memory(win) {
  const metrics=app.getAppMetrics();
  const working=pid=>metrics.find(row=>row.pid===pid)?.memory.workingSetSize;
  return {mainKiB:working(process.pid),rendererKiB:working(win.webContents.getOSProcessId()),
    totalKiB:metrics.reduce((sum,row)=>sum+row.memory.workingSetSize,0),processes:metrics.length};
}

async function observe(win,config,times,shown) {
  const {views,sequence,display}=config;
  const web=win.webContents;
  const evaluate=(fn,arg=null)=>web.executeJavaScript('('+fn.toString()+')('+JSON.stringify(arg)+')');
  const send=(method,params)=>web.debugger.sendCommand(method,params);
  const actions=[],reports={},workingSets={};
  function check() {
    assert.ok(win.isVisible() && !win.isFocused() && !win.isFocusable(),'窗口须保持可见且不激活');
    assert.equal(screen.getDisplayMatching(win.getBounds()).id,display);
    assert.notEqual(screen.getPrimaryDisplay().id,display);
    assert.equal(web.getURL(),require('node:url').pathToFileURL(path.join(config.bundle,'desktop/compiled/index.html')).href);
    assert.equal(app.getPath('userData'),profile);
  }
  async function steady(name) {
    const start=process.hrtime.bigint();
    const samples=workingSets[name]=[];
    await delay(2000);
    for(let i=0;i<5;i++) {
      if(i) await delay(250);
      check();
      samples.push({offsetMs:Number(process.hrtime.bigint()-start)/1e6,...memory(win)});
    }
  }
  const capture=async label=>{reports[label]=digest(await evaluate(readScreen));};
  async function show(action,view,text,active,expect=view.expect) {
    const frame=await evaluate(visible,{...view,draft:text,active,expect,action});
    if(action==='stream') probe.observed();
    check();
    actions.push(frame);
  }
  const final=sequence.at(-1);
  await shown;
  await show('first',views.long,reopen?draft:'',!reopen,reopen?replyText(final):views.long.expect);
  times.firstVisibleMs=Number(process.hrtime.bigint()-config.start)/1e6;
  // First paint uses each version's default. Compare editing and memory
  // with the same panel visible, including builds that start collapsed.
  const initiallyOpen=await evaluate(()=>{
    const toggle=document.querySelector('[data-testid="toggle-inspector"]');
    if(!toggle || toggle.disabled || !toggle.getClientRects().length) throw Error('缺少项目面板入口');
    const open=toggle.getAttribute('aria-pressed')==='true';
    if(!open) toggle.click();
    return open;
  });
  for(let i=0;!gitProbes && i<100;i++) await delay(50);
  assert.ok(gitProbes>0,'打开项目面板后未观察到 Git 目录检查');
  assert.equal(await evaluate(()=>document.querySelector('[data-testid="toggle-inspector"]')?.getAttribute('aria-pressed')),'true');
  check();
  await steady('initial');
  await capture(reopen?'reopened':'first');
  const image=await web.capturePage(),pixels=image.toBitmap(),colors=new Set();
  for(let i=0;i+3<pixels.length && colors.size<64;i+=68) colors.add(pixels.readUInt32LE(i));
  assert.ok(!image.isEmpty() && colors.size>=32,'没有实际窗口图像');
  const raster={...image.getSize(),colors:colors.size,sha256:createHash('sha256').update(pixels).digest('hex')};
  if(!reopen) {
    await show('switch',views.short,'',false);
    await capture('short');
    await show('switch',views.long,'',true);
    await capture('returned');
    web.debugger.attach('1.3');
    try {
      await send('Emulation.setFocusEmulationEnabled',{enabled:true});
      const point=await evaluate(aimInput);
      for(const type of ['mousePressed','mouseReleased'])
        await send('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
      let text='';
      for(const character of draft) {
        await evaluate(armInput,text);
        await send('Input.insertText',{text:character});
        text+=character;
        await show('input',views.long,text,true);
      }
      await capture('typed');
      for(const [index,output] of sequence.entries()) {
        probe.start(index);
        await show('stream',views.long,draft,true,replyText(output));
      }
      await capture('stream');
      probe.finish();
      await show('finish',views.long,draft,false,replyText(final));
      await capture('finished');
    } finally {if(web.debugger.isAttached()) web.debugger.detach();}
    await steady('completed');
  }
  await show('expand',views.long,draft,false,replyText(final,true));
  await capture(reopen?'reopenedExpanded':'expanded');
  check();
  assert.equal(probe.feed.engine.hasActiveWork(),false);
  const sample={phase:reopen?'reopened':'live',electron:process.versions.electron,node:process.version,sqlite:process.versions.sqlite,
    display,scale:resolveTargetDisplay(screen,display).scaleFactor,bounds:win.getBounds(),times,workingSets,
    actions,reports,packets:probe.packets,full:probe.full,gitProbes,initiallyOpen,raster};
  fs.writeFileSync(resultFile,JSON.stringify(sample),{flag:'wx'});
  app.quit();
}

guard(()=>{
  isolate();
  const setup=JSON.parse(fs.readFileSync(path.join(home,'setup.json'),'utf8'));
  assert.equal(setup.bundle,path.join(root,path.basename(home).at(-1),'bundle'));
  setup.start=BigInt(process.env.AD_HISTORY_STARTED);
  const elapsed=()=>Number(process.hrtime.bigint()-setup.start)/1e6;
  const times={processToEntryMs:Number(started-setup.start)/1e6};
  const timer=setTimeout(()=>fail(Error('窗口测量超时')),50000);
  app.on('will-quit',()=>clearTimeout(timer));
  app.on('render-process-gone',()=>fail(Error('页面进程异常退出')));
  const feed=require(path.join(setup.bundle,'desktop/core/workspace-feed.cjs'));
  feed.WorkspaceFeed=class extends feed.WorkspaceFeed {
    constructor(options) {
      super(options);
      assert.equal(probe,undefined);
      probe=new ConversationProbe(this);
      this.engine.adapters.runStep=deny('model');
    }
  };
  let count=0;
  app.on('browser-window-created',guard((_event,win)=>{
    assert.equal(++count,1);
    assert.notEqual(screen.getPrimaryDisplay().id,setup.display);
    times.createdMs=elapsed();
    applyWindowIsolation(win,{app,screen,config:{active:true,preserveFocus:true,displayId:setup.display}});
    win.on('focus',()=>fail(Error('测量窗口意外取得系统焦点')));
    const shown=new Promise(resolve=>win.once('show',()=>{times.shownMs=elapsed();resolve();}));
    if(!reopen) probe.active=activate(probe.feed.engine);
    win.webContents.once('did-fail-load',()=>fail(Error('正式工作台加载失败')));
    win.webContents.on('preload-error',(_event,_file,error)=>fail(error));
    win.webContents.once('did-finish-load',()=>{
      times.loadedMs=elapsed();
      observe(win,setup,times,shown).catch(fail);
    });
  }));
  require(path.join(setup.bundle,'desktop/main.cjs'));
})();
