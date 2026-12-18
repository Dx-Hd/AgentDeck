'use strict';

// Test entry point copied to a disposable directory. The production main,
// renderer, preload, handlers and window stay intact for both measurements.
const started=process.hrtime.bigint();
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {app,dialog,screen,session}=require('electron');
const {applyWindowIsolation,resolveTargetDisplay}=require('./windows-ui-display.cjs');
const {measureView,readView}=require('./bench-electron-renderer.cjs');

const digest=value=>createHash('sha256').update(value).digest('hex');
const elapsed=start=>Number(process.hrtime.bigint()-start)/1e6;
const root=__dirname,home=process.cwd(),profile=path.join(home,'profile');
const sample=path.join(home,'sample.json');
let failed=false,unavailableGitProbes=0;
function fail(error) {
  if(failed) return;
  failed=true;
  console.error(error?.stack || error);
  app.exit(1);
}
function guard(callback) {
  return (...args)=>{try {return callback(...args);} catch(error) {fail(error);}};
}

function isolate() {
  assert.match(path.basename(root),/^ad-e-history-[\w-]{6}$/);
  assert.equal(fs.realpathSync.native(root),root);
  assert.equal(path.dirname(home),root);
  assert.match(path.basename(home),/^pair-\d-[AB]$/);
  assert.equal(process.env.AGENTDECK_DATA_DIR,profile);
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),profile);
  assert.equal(fs.realpathSync.native(profile),profile);
  const info=fs.lstatSync(path.join(profile,'workspace.sqlite'));
  assert.ok(info.isFile() && info.nlink===1);
  app.setPath('userData',profile);
  app.setPath('sessionData',profile);
  app.setPath('appData',home);
  app.setPath('crashDumps',home);
  app.setPath('logs',home);
  dialog.showErrorBox=(title,message)=>fail(Error(title+' '+message));
  // All production CLI paths point to absent files in the synthetic database.
  // Refuse any unintended command, network connection or listener.
  const deny=kind=>()=>{const error=Error('隔离测量意外调用 '+kind);fail(error);throw error;};
  const commands=require('node:child_process');
  for(const method of ['spawn','exec','execSync','execFileSync','spawnSync','fork']) commands[method]=deny(method);
  commands.execFile=(file,args)=>{
    // Opening a thread asks gitEnvironment about its (fictional) project.
    // Simulate a missing Git binary for exactly this read-only probe.
    const expected=['--no-optional-locks','-C',args?.[2],'rev-parse','--is-bare-repository','--absolute-git-dir',
      '--path-format=absolute','--git-common-dir'];
    if(file!=='git' || !/^C:\\AgentDeckHistoryFixture\\[a-z-]+$/.test(args?.[2]) ||
        JSON.stringify(args)!==JSON.stringify(expected)) return deny('execFile')();
    unavailableGitProbes++;
    throw Object.assign(Error('git unavailable in the synthetic history fixture'),{code:'ENOENT'});
  };
  const net=require('node:net');
  net.Socket.prototype.connect=deny('connect');
  net.Server.prototype.listen=deny('listen');
  globalThis.fetch=deny('fetch');
  app.once('ready',guard(()=>{
    session.defaultSession.webRequest.onBeforeRequest((request,reply)=>{
      const allowed=/^(?:file|about|data|blob):/.test(request.url);
      reply({cancel:!allowed});
      if(!allowed) fail(Error('页面发起了非本地请求。'));
    });
  }));
}

function footprint(win) {
  const renderer=win.webContents.getOSProcessId();
  const rows=app.getAppMetrics().map(row=>({pid:row.pid,workingSetKiB:row.memory.workingSetSize}));
  const mainKiB=rows.find(row=>row.pid===process.pid)?.workingSetKiB;
  const rendererKiB=rows.find(row=>row.pid===renderer)?.workingSetKiB;
  const totalKiB=rows.reduce((sum,row)=>sum+row.workingSetKiB,0);
  assert.ok([mainKiB,rendererKiB,totalKiB].every(value=>Number.isFinite(value) && value>0));
  return {mainKiB,rendererKiB,totalKiB,processes:rows.length};
}

async function observe(win,config,times,visible) {
  const view=win.webContents;
  const evaluate=(fn,arg)=>view.executeJavaScript('('+String(fn)+')('+JSON.stringify(arg)+')');
  const reports=[],actions=[];
  const verify=async sidebar=>{
    const data=await evaluate(readView,sidebar);
    reports.push(digest(JSON.stringify(data)));
  };
  const onDisplay=()=>{
    assert.ok(win.isVisible() && !win.isFocused() && !win.isFocusable());
    assert.notEqual(screen.getPrimaryDisplay().id,config.display);
    assert.equal(screen.getDisplayMatching(win.getBounds()).id,config.display);
    assert.equal(view.getURL(),require('node:url').pathToFileURL(path.join(config.bundle,'desktop/compiled/index.html')).href);
  };
  await visible;
  const first=await evaluate(measureView,{...config.views[0],action:'first'});
  times.firstHistoryMs=elapsed(config.start);
  onDisplay();
  actions.push({action:'first',...first});
  // Never force GC. Record the stable interval before screenshot capture,
  // collecting full DOM projections, or switching to another conversation.
  const workingSets=[];
  await delay(2000);
  for(let n=0;n<5;n++) {
    if(n) await delay(250);
    onDisplay();
    workingSets.push({offsetMs:elapsed(config.start)-times.firstHistoryMs,...footprint(win)});
  }
  await verify(true);
  // Inspect buffered timing entries only after measuring first paint and the
  // working set. Keep numbers only, never URLs, task text or script names.
  const render=await evaluate(async()=>{
    const paint=performance.getEntriesByType('paint').map(entry=>[entry.name,entry.startTime]);
    const frames=[];
    if(PerformanceObserver.supportedEntryTypes.includes('long-animation-frame')) {
      await new Promise(resolve=>{
        const observer=new PerformanceObserver(list=>{
          for(const item of list.getEntries()) frames.push({start:item.startTime,duration:item.duration,
            render:item.renderStart,layout:item.styleAndLayoutStart,blocking:item.blockingDuration,
            scripts:item.scripts.map(script=>({duration:script.duration,forced:script.forcedStyleAndLayoutDuration,
              start:script.startTime,offset:script.sourceCharPosition}))});
          finish();
        });
        const timer=setTimeout(finish,100);
        function finish(){clearTimeout(timer);observer.disconnect();resolve();}
        observer.observe({type:'long-animation-frame',buffered:true});
      });
    }
    return {paint,frames};
  },null);
  const image=await view.capturePage();
  const pixels=image.toBitmap(),colors=new Set();
  for(let offset=0;offset+3<pixels.length && colors.size<64;offset+=4*17) colors.add(pixels.readUInt32LE(offset));
  assert.ok(!image.isEmpty() && colors.size>=32,'首次历史窗口没有可核验的实际图像。');
  const raster={...image.getSize(),sampledColors:colors.size,sha256:digest(pixels)};
  for(const target of config.views.slice(1)) for(const action of ['switch','expand']) {
    const result=await evaluate(measureView,{...target,action});
    onDisplay();
    actions.push({action,...result});
    await verify(false);
  }
  assert.equal(app.getPath('userData'),profile);
  fs.writeFileSync(sample,JSON.stringify({electron:process.versions.electron,node:process.version,sqlite:process.versions.sqlite,
    display:config.display,scale:resolveTargetDisplay(screen,config.display).scaleFactor,bounds:win.getBounds(),
    workingSets,times,actions,reports,raster,unavailableGitProbes,render}),{flag:'wx'});
  app.quit();
}

guard(()=>{
  isolate();
  const config=JSON.parse(fs.readFileSync(path.join(home,'setup.json'),'utf8'));
  assert.equal(config.bundle,path.join(root,path.basename(home).at(-1),'bundle'));
  config.start=BigInt(process.env.AD_HISTORY_STARTED);
  const times={processToEntryMs:Number(started-config.start)/1e6};
  assert.ok(times.processToEntryMs>0);
  const timer=setTimeout(()=>fail(Error('窗口测量超时。')),45000);
  app.on('will-quit',()=>clearTimeout(timer));
  app.on('render-process-gone',()=>fail(Error('历史页渲染进程异常退出。')));
  let count=0;
  app.on('browser-window-created',guard((event,win)=>{
    assert.equal(++count,1,'测量不应另开窗口。');
    assert.notEqual(screen.getPrimaryDisplay().id,config.display,'必须使用指定的副屏。');
    times.createdMs=elapsed(config.start);
    applyWindowIsolation(win,{screen,app,config:{active:true,preserveFocus:true,displayId:config.display}});
    win.on('focus',()=>fail(Error('测量窗口意外取得系统焦点。')));
    const visible=new Promise(resolve=>win.once('show',()=>{
      times.shownMs=elapsed(config.start);
      resolve();
    }));
    win.webContents.once('did-fail-load',()=>fail(Error('正式工作台页面加载失败。')));
    win.webContents.on('preload-error',(_event,_file,error)=>fail(error));
    win.webContents.on('console-message',details=>{
      if(details.level==='error') console.error('[历史窗口]',String(details.message).slice(0,1000));
    });
    win.webContents.once('did-finish-load',()=>{
      times.loadedMs=elapsed(config.start);
      observe(win,config,times,visible).catch(fail);
    });
  }));
  require(path.join(config.bundle,'desktop/main.cjs'));
})();
