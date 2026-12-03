'use strict';

// node desktop/tests/smoke-verification-1.3.cjs <Windows distribution resources/app> <evidence folder>
// Run in a new temporary profile. First controls preview windows in the matching Electron
// runtime; cold start uses the distribution's unchanged, versioned AgentDeck.exe itself.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const net=require('node:net');
const {randomUUID,createHash}=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const testName=/^agentdeck-verify-13-[0-9a-f]{32}$/;
const reportName='项目验证发布包验收.json';
const guardResource='desktop/core/windows-job/AgentDeck.ProjectJob.exe';
const windowsShell=path.join(process.env.SystemRoot || 'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
const hash=x=>createHash('sha256').update(x).digest('hex');
const fileSHA=f=>hash(fs.readFileSync(f));
const json=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const save=(file,obj)=>fs.writeFileSync(file,JSON.stringify(obj,null,2)+'\n');
const normalized=obj=>JSON.parse(JSON.stringify(obj));
const expected='查到《银河列车》，在库 13 本';
const missing='没有符合条件的书目。';
const wait=async(label,fn,ms=18000)=>{
  const end=Date.now()+ms;
  do {const value=await fn();if(value)return value;await delay(70);} while(Date.now()<end);
  throw Error('等待超时：'+label);
};
const readLedger=trial=>{const f=path.join(trial,'verification-ledger.jsonl');return fs.existsSync(f)?fs.readFileSync(f,'utf8').trim().split('\n').filter(Boolean).map(x=>JSON.parse(x)):[];};
const getRun=(s,ref)=>s.threads.find(t=>t.id===ref.threadId)?.runs.find(r=>r.id===ref.runId);
const fromPage=(fn,args)=>'('+fn.toString()+')(...'+JSON.stringify(args)+')';
const canRebind=port=>new Promise((resolve,reject)=>{
  const server=net.createServer();server.once('error',reject);
  server.listen(port,'127.0.0.1',()=>{const value=server.address().port;server.close(()=>resolve(value));});
});
const alive=pid=>{try {process.kill(pid,0);return true;} catch(e) {if(e.code!=='ESRCH')throw e;return false;}};
function trialFiles(trial) {
  assert.equal(path.dirname(fs.realpathSync(trial)),fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(trial),testName);
  return {stage:path.join(trial,'evidence'),profile:path.join(trial,'profile'),report:path.join(trial,'evidence',reportName),
    east:path.join(trial,'东河书店'),west:path.join(trial,'南山书店')};
}
function fingerprints(bundle) {
  const files=['package.json','desktop/main.cjs','desktop/preload.cjs','desktop/core/project-commands.cjs','desktop/core/local-browser.cjs',
    'desktop/core/project-verification.cjs',guardResource,'desktop/core/windows-job/ProjectJob.cs','desktop/compiled/index.html','desktop/compiled/ui.js','desktop/compiled/ui.css'];
  return Object.fromEntries(files.map(f=>[f,fileSHA(path.join(bundle,f))]));
}
function runningImage(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid>0);
  const find='[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-Process -Id '+pid+' -ErrorAction Stop).Path))';
  const proc=spawnSync(windowsShell,['-NoProfile','-NonInteractive','-Command',find],{windowsHide:true,encoding:'utf8',timeout:6000});
  assert.equal(proc.status,0,proc.stderr);
  return fs.realpathSync(Buffer.from(proc.stdout.trim(),'base64').toString('utf8'));
}
function seed(trial,bundle) {
  const f=trialFiles(trial);fs.mkdirSync(f.stage);
  for(const [project,stock] of [[f.east,13],[f.west,27]]) {
    fs.mkdirSync(project);fs.copyFileSync(path.join(__dirname,'fixtures/verification-1.3-fixture.cjs'),path.join(project,'project.cjs'));
    save(path.join(project,'fixture.json'),{name:path.basename(project),stock});
    save(path.join(project,'package.json'),{name:'agentdeck-library-fixture',private:true,version:'1.0.0',scripts:{
      dev:'node project.cjs serve',test:'node project.cjs pass','test:fail':'node project.cjs fail','test:slow':'node project.cjs slow'}});
  }
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const store=new Store(path.join(f.profile,'workspace.sqlite'));
  try {
    store.set('project',f.east);store.set('tools',{codex:path.join(trial,'no-codex.exe'),antigravity:path.join(trial,'no-agy.exe')});
    store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:'verify-fixture',name:'书店验收员',executable:fs.realpathSync(process.execPath),
      args:[path.join(f.east,'project.cjs'),'role'],access:['read'],revision:randomUUID()}]);
    const reviewer=store.roles.find(r=>r.id==='reviewer');
    store.updateRole({...reviewer,provider:'verify-fixture',model:'reader'});
  } finally {store.close();}
}
function controls(dom) {
  const visible=id=>dom(id=>Boolean(document.querySelector('[data-testid="'+id+'"]')?.getClientRects().length),id);
  const click=async id=>{
    await wait(id,()=>dom(id=>{const e=document.querySelector('[data-testid="'+id+'"]');return Boolean(e?.getClientRects().length && !e.disabled);},id));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  const input=async(id,val)=>{
    await wait(id,()=>visible(id));
    await dom((id,val)=>{const e=document.querySelector('[data-testid="'+id+'"]');e.focus();
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(e),'value').set.call(e,val);
      e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}));},id,val);
  };
  const option=async(id,val)=>{
    await wait(id+'='+val,()=>dom((id,val)=>Array.from(document.querySelector('[data-testid="'+id+'"]')?.options || []).some(o=>o.value===val),id,val));
    await input(id,val);
  };
  const value=id=>dom(id=>document.querySelector('[data-testid="'+id+'"]')?.value,id);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const panel=async()=>{
    if(!await visible('panel-tab-verification'))await click('toggle-inspector');
    await click('panel-tab-verification');await wait('项目验证面板',()=>visible('verification-pane'));
  };
  const details=async(record,target)=>{
    const id=target+'-'+record.id;
    await wait('历史条目',()=>visible('verification-record-'+record.id));
    if(!await visible(id))await click('verification-details-'+record.id);
    await wait('展开 '+id,()=>visible(id));
  };
  const imageData=async(record)=>{
    await details(record,'verification-image');
    if(!await visible('verification-screenshot-'+record.id))await click('verification-image-'+record.id);
    return wait('显示持久化截图',()=>dom(id=>{const img=document.querySelector('[data-testid="verification-screenshot-'+id+'"]');return img?.naturalWidth>0 && img.src;},record.id));
  };
  return {visible,click,input,option,value,snapshot,panel,details,imageData};
}
function saveImage(stage,report,name,bytes,extra={}) {
  assert.equal(path.basename(name),name);assert.ok(bytes.length>4000);
  fs.writeFileSync(path.join(stage,name),bytes);
  report.images.push({file:name,sha256:hash(bytes),bytes:bytes.length,...extra});
}
function jpeg(src){
  assert.match(src,/^data:image\/jpeg;base64,/);
  const bytes=Buffer.from(src.slice(src.indexOf(',')+1),'base64');assert.ok(bytes[0]===255&&bytes[1]===216);return bytes;
}
async function firstElectron() {
  const {app,BrowserWindow,dialog,nativeTheme}=require('electron');
  const bundle=fs.realpathSync(process.env.VERIFY13_BUNDLE),trial=fs.realpathSync(process.env.VERIFY13_TRIAL),f=trialFiles(trial);
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'),f.profile);
  nativeTheme.themeSource='light'; app.on('browser-window-created',(_event,win)=>{win.show=()=>{};});
  let nextProject='';const originalDialog=dialog.showOpenDialog;
  dialog.showOpenDialog=async(...args)=>{
    if(nextProject && args.at(-1)?.properties?.includes('openDirectory')){const project=nextProject;nextProject='';return {canceled:false,filePaths:[project]};}
    throw Error('Unexpected native dialog in isolated test');
  };
  require(path.join(bundle,'desktop/main.cjs'));
  const report={version:'1.3.0',bundle,releaseSHA256:fingerprints(bundle),electron:process.versions.electron,platform:process.platform,
    projects:{east:f.east,west:f.west},refs:{},records:{},images:[],checks:[]};
  function check(s){report.checks.push(s);console.log('PASS '+s);}
  let win,dom;
  try {
    await app.whenReady();win=await wait('发布包主窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
    win.webContents.setBackgroundThrottling(false);win.webContents.debugger.attach('1.3');
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
    dom=(fn,...args)=>win.webContents.executeJavaScript(fromPage(fn,args),true);
    const {visible,click,input,option,value,snapshot,panel,details,imageData}=controls(dom);
    const info=ref=>dom(ref=>window.agentDeck.verificationInfo(ref),ref);
    const snap=async(name,id)=>{
      if(id)await dom(id=>document.querySelector('[data-testid="'+id+'"]')?.scrollIntoView({block:'nearest'}),id);
      await dom(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true)))));
      const image=await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      saveImage(f.stage,report,name,image.toPNG(),{source:'主窗口',...image.getSize()});
    };
    const submitTask=async(key,project)=>{
      await click('new-thread');
      if((await snapshot()).project!==project){
        nextProject=project;await click('select-project');await wait('工作区 '+project,async()=>(await snapshot()).project===project);
      }
      const prompt='@审查员 为'+path.basename(project)+'准备本机项目验证。';
      await input('prompt',prompt);await click('send');
      const ref=await wait('已完成的正常任务',async()=>{
        const thread=(await snapshot()).threads.find(t=>t.project===project&&t.runs.some(r=>r.prompt===prompt && r.state==='completed'));
        if(thread)return {threadId:thread.id,runId:thread.runs.find(r=>r.prompt===prompt).id};
      });
      report.refs[key]=ref;await panel();return ref;
    };
    const collect=async(ref,n,state)=>{
      const record=await wait('验证 '+n+' '+state,async()=>{const data=await info(ref),r=data.records[n-1];return data.records.length===n && r?.state===state && r;},30000);
      const at=(getRun(await snapshot(),ref).verifications || [])[n-1];assert.equal(at.id,record.id);
      return record;
    };
    const preview=async()=>{
      const url=await value('verification-url');await click('verification-preview');
      const external=await wait('独立本机预览窗口',()=>BrowserWindow.getAllWindows().find(w=>w!==win && w.webContents.getURL()===url));
      const props=await external.webContents.executeJavaScript('({bridge:typeof window.agentDeck,node:typeof window.require,process:typeof window.process,title:document.title})');
      assert.equal(props.bridge,'undefined');assert.equal(props.node,'undefined');assert.equal(props.process,'undefined');assert.match(props.title,/东河书店/);
      assert.equal(external.isVisible(),false);
      const web=external.webContents.getLastWebPreferences();assert.ok(web.sandbox&&web.contextIsolation&&!web.nodeIntegration&&!web.preload);
      const png=await external.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true});
      saveImage(f.stage,report,'02-隔离窗口中的本地库存页面.png',png.toPNG(),{source:'独立开发服务预览',...png.getSize()});
      external.destroy();return props;
    };
    const setStep=async(i,action,selector,val)=>{
      await option('verification-step-action-'+i,action);await input('verification-step-selector-'+i,selector);
      if(action!=='click')await input('verification-step-value-'+i,val);
    };
    const startBrowser=async(query,text,first)=>{
      if(first){
        await setStep(0,'fill','#query',query);await click('verification-add-step');
        await setStep(1,'click','#search');await click('verification-add-step');await setStep(2,'assertText','#result',text);
      }else {await input('verification-step-value-0',query);await input('verification-step-value-2',text);}
      await click('verification-browser-run');
    };
    const saveBrowser=async(key,record,filename)=>{
      assert.equal(record.kind,'browser');assert.ok(record.hasImage);
      const bytes=jpeg(await imageData(record));assert.equal(hash(bytes),record.imageSHA256);
      saveImage(f.stage,report,filename,bytes,{source:'验证历史截图',recordId:record.id});
      report.records[key]=record;
    };
    await wait('本机审查员 CLI',async()=>(await snapshot()).tools.some(t=>t.id==='verify-fixture'&&t.available));assert.equal(win.isVisible(),false);
    const shell=await dom(()=>({bridge:typeof window.agentDeck,node:typeof window.require,process:typeof window.process,ipc:typeof window.ipcRenderer}));
    assert.deepEqual(shell,{bridge:'object',node:'undefined',process:'undefined',ipc:'undefined'});
    const prefs=win.webContents.getLastWebPreferences();assert.ok(prefs.sandbox&&prefs.contextIsolation&&!prefs.nodeIntegration);
    const east=await submitTask('east',f.east);
    const catalog=await info(east);assert.ok(catalog.tests.some(x=>x.id==='npm:test') && catalog.tests.some(x=>x.id==='npm:test:fail'));
    assert.ok(catalog.servers.some(x=>x.id==='npm:dev'));assert.deepEqual(catalog.records,[]);
    await option('verification-server-script','npm:dev');await click('verification-server-start');
    const server=await wait('可访问的本机服务',async()=>{const v=(await info(east)).server;return v.state==='running'&&v.url&&v;},25000);
    const actualPort=Number(new URL(server.url).port);
    const native=await wait('实际服务子进程',()=>readLedger(trial).find(e=>e.event==='server'&&Number(new URL(e.url).port)===actualPort));
    const guard=runningImage(server.pid);assert.equal(guard.toLowerCase(),fs.realpathSync(path.join(bundle,guardResource)).toLowerCase());
    assert.notEqual(server.pid,native.pid);assert.equal(fileSHA(guard),report.releaseSHA256[guardResource]);
    assert.ok(alive(native.pid));assert.equal((await fetch(server.url)).status,200);
    const href=new URL(server.url).href;await input('verification-url',href);
    await snap('01-项目验证与已启动的服务.png','verification-server-state');
    report.previewIsolation=await preview();report.shellIsolation=shell;
    check('从项目面板启动 npm run dev，独立 Chromium 预览访问真实回环服务；预览没有应用桥和 Node，工作台只有限定桥');
    await option('verification-test-script','npm:test');await click('verification-test-run');
    const pass=await collect(east,1,'passed');assert.equal(pass.exitCode,0);assert.match(pass.log,/FIXTURE-PASS-13/);report.records.testPass=pass;
    await option('verification-test-script','npm:test:fail');await click('verification-test-run');
    const fail=await collect(east,2,'failed');assert.equal(fail.exitCode,7);assert.match(fail.log,/FIXTURE-FAIL-7/);report.records.testFail=fail;
    await details(fail,'verification-log');
    await snap('03-失败脚本的真实退出码与日志.png','verification-log-'+fail.id);
    check('两个已声明的 npm 脚本真实执行，历史记录分别保留退出码 0、7 及标准输出与错误输出');
    await startBrowser('银河',expected,true);const ok=await collect(east,3,'passed');
    assert.deepEqual(ok.results.map(r=>[r.action,r.state]),[['fill','passed'],['click','passed'],['assertText','passed']]);
    assert.ok(ok.results[2].detail.includes(expected));assert.equal(ok.finalUrl,href);
    await saveBrowser('browserPass',ok,'04-浏览器真实搜索通过.jpg');
    await startBrowser('失踪书目','本页应显示库存 99 本',false);const bad=await collect(east,4,'failed');
    assert.deepEqual(bad.results.map(r=>r.state),['passed','passed','failed']);assert.ok(bad.results[2].detail.includes(missing));
    await saveBrowser('browserFail',bad,'05-浏览器失败时的实际页面.jpg');await snap('06-界面中的失败步骤和截图.png','verification-screenshot-'+bad.id);
    const searches=readLedger(trial).filter(e=>e.event==='search');
    assert.deepEqual(searches.map(x=>[x.project,x.q,x.text,x.trustedInput,x.trustedClick]),
      [['东河书店','银河',expected,true,true],['东河书店','失踪书目',missing,true,true]]);
    assert.ok(readLedger(trial).filter(e=>e.event==='page').every(e=>Object.values(e.isolation).every(x=>x==='undefined')));
    check('真实浏览器的可信输入、鼠标点击触发两次异步库存 API；成功和失败均记录三步并能读取保存的 JPEG 原图');
    await option('verification-test-script','npm:test:slow');await click('verification-test-run');
    const running=await collect(east,5,'running');const slow=await wait('可取消的脚本子进程',()=>readLedger(trial).find(e=>e.event==='test'&&e.mode==='slow'));
    await click('verification-cancel-'+running.id);const stopped=await collect(east,5,'interrupted');
    await wait('正在运行的 npm 测试子进程已退出',()=>!alive(slow.pid));report.records.cancel=stopped;
    await click('verification-rerun-'+fail.id);const again=await collect(east,6,'failed');assert.equal(again.exitCode,7);assert.notEqual(again.id,fail.id);report.records.rerun=again;
    const west=await submitTask('west',f.west);assert.deepEqual((await info(west)).records,[]);assert.equal((await info(west)).server.state,'stopped');
    await option('verification-test-script','npm:test');await click('verification-test-run');const westPass=await collect(west,1,'passed');
    assert.equal(westPass.exitCode,0);assert.match(westPass.log,/南山书店/);report.records.west=westPass;
    assert.equal((await info(east)).records.length,6);
    await click('thread-'+east.threadId);await panel();await wait('原项目开发服务仍在',async()=>(await info(east)).server.state==='running');
    await click('verification-server-stop');
    await wait('停止原项目服务',async()=>(await info(east)).server.state==='stopped');await wait('监听进程已退出',()=>!alive(native.pid));
    assert.equal(await canRebind(actualPort),actualPort);
    await wait('Windows 项目进程助手已退出',()=>!alive(server.pid));
    report.server={started:server,actualPid:native.pid,port:actualPort,released:true,guard:{executable:guard,sha256:fileSHA(guard),pid:server.pid,exited:true}};
    report.ledger=readLedger(trial);report.history={east:(await info(east)).records,west:(await info(west)).records};
    assert.equal(report.ledger.filter(x=>x.event==='role').length,2);
    check('取消长测试停止实际子进程；重跑保留原失败记录；切换项目隔离历史，停止开发服务后原端口能重新绑定');
    save(f.report,report);dialog.showOpenDialog=originalDialog;app.quit();
  }catch(e){
    console.error(e);console.error('fixture ledger',JSON.stringify(readLedger(trial)));
    if(dom)try{console.error(await dom(()=>document.querySelector('main')?.innerText.slice(-1000)+' '+document.querySelector('.project-panel')?.innerText.slice(-1900)));}catch{}
    app.exit(1);
  }
}

async function connectDebugger(url) {
  const socket=new WebSocket(url),pending=new Map();let id=0;
  socket.addEventListener('message',event=>{
    const reply=JSON.parse(event.data),entry=pending.get(reply.id);if(!entry)return;
    pending.delete(reply.id);clearTimeout(entry.timer);
    if(reply.error)entry.reject(Error(reply.error.message));else entry.resolve(reply.result);
  });
  socket.addEventListener('close',()=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Error('调试连接已关闭'));}pending.clear();});
  await new Promise((resolve,reject)=>{socket.addEventListener('open',resolve,{once:true});socket.addEventListener('error',reject,{once:true});});
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const key=++id,timer=setTimeout(()=>{pending.delete(key);reject(Error('Chromium 命令超时 '+method));},8000);
    pending.set(key,{resolve,reject,timer});socket.send(JSON.stringify({id:key,method,params}));
  });
  const dom=async(fn,...args)=>{
    const result=await send('Runtime.evaluate',{expression:fromPage(fn,args),awaitPromise:true,returnByValue:true,userGesture:true});
    if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  return {dom,send,close:()=>socket.close()};
}

function processWindows(pid) {
  assert.ok(Number.isSafeInteger(pid) && pid>0);
  // Chromium may still paint an initially hidden BrowserWindow. Inspect Win32
  // visibility on this exact process to establish whether any desktop UI was shown.
  const source=`Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public class TrialWindow {
  public string className;
  public bool visible;
  public delegate bool Callback(IntPtr h, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback fn, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder name, int n);
  public static TrialWindow[] ForProcess(uint target) {
    var list = new List<TrialWindow>();
    EnumWindows((h,d) => {uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid==target) {var name=new StringBuilder(200); GetClassName(h,name,name.Capacity);
        list.Add(new TrialWindow {className=name.ToString(), visible=IsWindowVisible(h)});}
      return true;},IntPtr.Zero);
    return list.ToArray();
  }
}
'@
ConvertTo-Json -InputObject @([TrialWindow]::ForProcess(${pid})) -Compress`;
  const proc=spawnSync(windowsShell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(source,'utf16le').toString('base64')],
    {windowsHide:true,encoding:'utf8',timeout:10000});
  assert.equal(proc.status,0,proc.stderr || String(proc.error || 'EnumWindows'));
  return JSON.parse(proc.stdout.trim());
}

async function nativeRestart(trial,bundle,exe,env) {
  const f=trialFiles(trial),report=json(f.report);assert.deepEqual(fingerprints(bundle),report.releaseSHA256);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs')),{Automations}=require(path.join(bundle,'desktop/core/automations.cjs'));
  const store=new Store(path.join(f.profile,'workspace.sqlite'));let rule;
  try {
    // The standard --background entry only stays open with an enabled schedule.
    rule=await new Automations({store}).save({name:'隐藏窗口验收',enabled:true,roleId:'reviewer',text:'隔离环境中的远期占位',project:f.east,schedule:{type:'interval',minutes:43200}});
    assert.ok(rule.nextAt>Date.now()+25*24*3600000);
  } finally {store.close();}
  const port=await canRebind(0),root='http://127.0.0.1:'+port;
  const child=spawn(exe,['--background','--user-data-dir='+f.profile,'--remote-debugging-address=127.0.0.1','--remote-debugging-port='+port],
    {env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let trace='';for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{trace=(trace+d.toString()).slice(-2400);});
  const exiting=new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(code,signal)=>resolve({code,signal}));});
  let client;
  try {
    const page=await wait('发行 EXE 的隐藏工作台',async()=>{
      if(child.exitCode!==null || child.signalCode) throw Error('发行 EXE 提前退出 '+child.exitCode+' '+trace);
      try {const rows=await fetch(root+'/json/list',{signal:AbortSignal.timeout(1100)}).then(r=>r.json());
        return rows.find(row=>row.type==='page' && row.url.endsWith('/compiled/index.html'));} catch {return false;}
    },25000);
    const file=fs.realpathSync(require('node:url').fileURLToPath(page.url));
    assert.equal(file.toLowerCase(),fs.realpathSync(path.join(bundle,'desktop/compiled/index.html')).toLowerCase());
    client=await connectDebugger(page.webSocketDebuggerUrl);
    const {dom}=client,{snapshot,click,panel,imageData}=controls(dom);
    await wait('发行程序 preload 和主界面就绪',async()=>{
      try {return await dom(()=>typeof window.agentDeck?.snapshot==='function' && Boolean(document.querySelector('[data-testid="new-thread"]')));}
      catch(error){if(/context|navigation|navigated/i.test(error.message))return false;throw error;}
    });
    const cold=await wait('发行程序已恢复两个项目',async()=>{const s=await snapshot();return s.threads.length===2&&s;});
    for(const [key,ref] of Object.entries(report.refs)){
      assert.deepEqual(normalized(getRun(cold,ref).verifications),report.history[key]);
      const view=await dom(ref=>window.agentDeck.verificationInfo(ref),ref);assert.deepEqual(normalized(view.records),report.history[key]);assert.equal(view.server.state,'stopped');
    }
    const visibility=await dom(()=>document.visibilityState);
    const nativeWindows=processWindows(child.pid),chromiumWindows=nativeWindows.filter(x=>x.className.startsWith('Chrome_WidgetWin'));
    assert.ok(chromiumWindows.length,'Expected Chromium workbench window');
    assert.ok(chromiumWindows.every(x=>!x.visible),'发行进程出现可见窗口');
    await click('thread-'+report.refs.east.threadId);await panel();
    for(const key of ['browserPass','browserFail']){
      const saved=report.records[key],bytes=jpeg(await imageData(saved));
      assert.equal(hash(bytes),saved.imageSHA256);
      if(key==='browserFail')saveImage(f.stage,report,'07-发行程序冷启动读出的失败截图.jpg',bytes,{source:'AgentDeck.exe 冷启动后从可见历史条目读取的原图',recordId:saved.id});
    }
    const displayed=await dom(()=>Array.from(document.querySelectorAll('.verification-pane [data-testid^="verification-record-"]')).map(row=>row.dataset.testid.slice('verification-record-'.length)));
    assert.deepEqual([...displayed].sort(),report.history.east.map(r=>r.id).sort());
    assert.deepEqual(readLedger(trial),report.ledger);assert.equal(await canRebind(report.server.port),report.server.port);
    report.restart={at:new Date().toISOString(),exe,exeSHA256:fileSHA(exe),page:page.url,documentVisibility:visibility,nativeWindows,displayed,records:report.history.east.length+report.history.west.length,
      imageHashes:[report.records.browserPass.imageSHA256,report.records.browserFail.imageSHA256],newExecutions:0};
    report.checks.push('独立启动正式 AgentDeck.exe；两项目历史、退出码与两张原截图哈希保持一致，服务未自启、未重复执行');
    console.log('PASS '+report.checks.at(-1));
    await dom(id=>window.agentDeck.toggleAutomation({id,enabled:false}),rule.id);
    const close=await fetch(root+'/json/close/'+encodeURIComponent(page.id));assert.ok(close.ok);
    const exited=await wait('发行进程正常退出',()=>child.exitCode!==null && {code:child.exitCode},12000);assert.equal(exited.code,0);
    await exiting;save(f.report,report);
  }catch(e){console.error('发行进程诊断',trace);if(client)try{console.error(await client.dom(()=>document.querySelector('.project-panel')?.innerText));}catch{}throw e;}
  finally {client?.close();if(child.exitCode===null&&!child.signalCode) child.kill();await exiting.catch(()=>{});}
}

async function launch() {
  if(!process.argv[2] || !process.argv[3])throw Error('Provide distribution resources/app and evidence folder');
  const bundle=fs.realpathSync(process.argv[2]),output=path.resolve(process.argv[3]);
  const exe=fs.realpathSync(path.join(bundle,'../..','AgentDeck.exe'));
  assert.equal(json(path.join(bundle,'package.json')).version,'1.3.0');
  const tmp=fs.realpathSync(os.tmpdir()),trial=path.join(tmp,'agentdeck-verify-13-'+randomUUID().replaceAll('-',''));fs.mkdirSync(trial);
  const f=trialFiles(trial),env={...process.env,AGENTDECK_DATA_DIR:f.profile,AGENTDECK_SAMPLE_ROOT:path.join(trial,'samples'),VERIFY13_TRIAL:trial,
    VERIFY13_BUNDLE:bundle,ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
  try {
    seed(trial,bundle);
    const child=spawnSync(require('electron'),[__filename,'--user-data-dir='+f.profile],{env,windowsHide:true,stdio:'inherit',timeout:190000});
    assert.equal(child.status,0,'隔离 Electron 界面 '+(child.error || child.signal || child.status));
    await nativeRestart(trial,bundle,exe,env);
    const report=json(f.report);assert.equal(report.restart.newExecutions,0);
    fs.mkdirSync(output,{recursive:true});
    for(const name of [reportName,...report.images.map(i=>i.file)]) {
      assert.equal(name,path.basename(name));fs.copyFileSync(path.join(f.stage,name),path.join(output,name));
    }
    console.log('Evidence: '+path.join(output,reportName));
  } finally {
    // Only our fixture reads this marker. Product stop/cancel assertions run before it exists.
    fs.writeFileSync(path.join(trial,'stop-fixture'),'done\n');
    const members=readLedger(trial).filter(e=>e.event==='server'||(e.event==='test'&&e.mode==='slow'));
    await wait('隔离测试子进程退出',()=>members.every(e=>!alive(e.pid)),5000);
    const resolved=fs.realpathSync(trial);
    if(path.dirname(resolved)===tmp && testName.test(path.basename(resolved)))fs.rmSync(resolved,{recursive:true,force:true,maxRetries:6,retryDelay:200});
  }
}
if(process.versions.electron)firstElectron().catch(e=>{console.error(e);require('electron').app.exit(1);});
else launch().catch(e=>{console.error(e);process.exitCode=1;});
