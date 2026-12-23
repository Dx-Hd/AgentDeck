'use strict';

const fs=require('node:fs/promises');
const {existsSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {directory,within,readVersionedFile}=require('./workspace.cjs');
const {PartitionPool}=require('./partition-pool.cjs');
const {revisionScenario}=require('./web-qa-editor.cjs');

const origin='http://127.0.0.1:4181';
const mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.png':'image/png',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml',
  '.woff2':'font/woff2','.woff':'font/woff','.ico':'image/x-icon'};
const webQaPartitions=new PartitionPool('agentdeck-web-qa');
class Failure extends Error {}
class TimeoutError extends Error {
  constructor(message) {super(message);this.name='TimeoutError';}
}
function check(ok,message) { if(!ok) throw new Failure(message); }
function brief(error) {return String(error?.message||error).split('\n')[0].slice(0,240);}

async function isFile(root,name) {
  try { return (await fs.lstat(path.join(root,name))).isFile(); }
  catch(error) { if(error.code==='ENOENT') return false; throw error; }
}

async function selectWebRoot(project) {
  const root=await directory(project);
  if(await isFile(root,'index.html')) return root;
  const entries=await fs.readdir(root,{withFileTypes:true});
  if(entries.length>256) throw new Error('请直接选择含 index.html 的项目目录。');
  const candidates=[];
  for(const entry of entries) {
    if(!entry.isDirectory() || /^(\.|node_modules$|venv$)/i.test(entry.name)) continue;
    const sub=path.join(root,entry.name);
    if(await isFile(sub,'index.html') && await isFile(sub,'app.py')) candidates.push(sub);
  }
  if(candidates.length!==1 || path.relative(candidates[0],await fs.realpath(candidates[0]))) {
    throw new Error('请直接选择含唯一 index.html 入口的项目目录。');
  }
  return candidates[0];
}

// Serve bounded copies of explicitly requested front-end assets, never a
// project web server, project dependencies or a general-purpose file URL.
async function snapshot(root,signal) {
  const files=new Map();
  let remaining=16*1024*1024;
  async function read(name) {
    const file=path.join(root,name);
    if(!within(root,file) || path.relative(file,await fs.realpath(file))) throw new Error('资源路径越界或有链接。');
    const stat=await fs.lstat(file,{bigint:true});
    if(!stat.isFile() || stat.nlink!==1n || stat.size>4n*1024n*1024n) throw new Error('资源不是独立小文件。');
    return readVersionedFile(file,stat,{signal,contents:true});
  }
  async function asset(name) {
    if(files.has(name)) return files.get(name);
    if(files.size>=128) throw new Error('资源数量超限。');
    const result=await read(name);
    remaining-=result.bytes.length;
    if(remaining<0) throw new Error('资源总量超限。');
    files.set(name,result);
    return result;
  }
  const index=await asset('index.html');
  const text=index.bytes.toString('utf8');
  const editor=await isFile(root,'app.py') &&
    (text.includes('短剧制作工作台') || (text.includes('/api/projects') && text.includes('script-editor-input')));
  const scenario=editor?revisionScenario():null;
  const blocked=new Set();
  async function respondAsset(method,rawUrl,postData) {
    const url=new URL(rawUrl);
    if(url.origin===origin) {
      if(scenario) {
        const mocked=scenario.respond(method,url.pathname,postData);
        if(mocked) return mocked;
      }
      if(method==='GET') {
        if(url.pathname==='/index.html' || url.pathname==='/') {
          return {status:200,contentType:'text/html; charset=utf-8',body:index.bytes};
        }
        if(url.pathname==='/favicon.ico') return {status:204,contentType:'',body:Buffer.alloc(0)};
        const name=decodeURIComponent(url.pathname.slice(1));
        const type=mime[path.extname(name).toLowerCase()];
        if(type && !name.split('/').some(part=>!part || /^(\.|node_modules$)/i.test(part) || /[:\\\0]/.test(part))) {
          const result=await asset(name);
          return {status:200,contentType:type,body:result.bytes};
        }
      }
    }
    blocked.add(url.origin===origin?'本地接口或资源未模拟':'外部请求被阻止');
    return null;
  }
  async function verify() {
    for(const [name,original] of files) {
      if((await read(name)).hash!==original.hash) throw new Error('测试期间页面或脚本发生变化。');
    }
  }
  return {scenario,respondAsset,blocked,verify,hash:index.hash};
}

function findChrome() {
  const candidates=[];
  if(process.platform==='win32') {
    for(const base of [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]) {
      if(base) candidates.push(path.join(base,'Google','Chrome','Application','chrome.exe'));
    }
  } else if(process.platform==='darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else {
    candidates.push('/usr/bin/google-chrome','/usr/bin/chromium','/usr/bin/chromium-browser');
  }
  return candidates.find(file=>existsSync(file)) || '';
}

function withTimeout(promise,ms,message,signal) {
  Promise.resolve(promise).catch(()=>{});
  if(signal?.aborted) return Promise.reject(signal.reason ?? new Error(message));
  let timer,onAbort;
  const guards=[new Promise((_,reject)=>{timer=setTimeout(()=>reject(new TimeoutError(message)),ms);})];
  if(signal) guards.push(new Promise((_,reject)=>{
    onAbort=()=>reject(signal.reason ?? new Error(message));
    signal.addEventListener('abort',onAbort,{once:true});
  }));
  return Promise.race([promise,...guards]).finally(()=>{
    clearTimeout(timer);
    if(onAbort) signal.removeEventListener('abort',onAbort);
  });
}

async function openElectronCdp(BrowserWindow,blocked,signal) {
  const partition=webQaPartitions.acquire();
  let win,session,released=false;
  const releasePartition=()=>{
    if(!released) {released=true;void webQaPartitions.release(partition,session);}
  };
  try {
    win=new BrowserWindow({
      width:1440,height:980,useContentSize:true,show:false,skipTaskbar:true,
      paintWhenInitiallyHidden:true,backgroundColor:'#ffffff',title:'AgentDeck · Web QA',
      webPreferences:{
        partition,offscreen:true,sandbox:true,nodeIntegration:false,
        contextIsolation:true,webSecurity:true,disableDialogs:true,backgroundThrottling:false,
      },
    });
  } catch(error) {releasePartition();throw error;}
  const wc=win.webContents;
  session=wc.session;
  const listeners=new Map();
  const onMessage=(_event,method,params)=>{
    const list=listeners.get(method);
    if(list) for(const fn of list) fn(params);
  };
  async function close() {
    try {wc.debugger.removeListener?.('message',onMessage);} catch {}
    try {if(wc.debugger.isAttached?.()) wc.debugger.detach?.();} catch {}
    if(!win.isDestroyed()) win.destroy();
    releasePartition();
  }
  try {
    win.removeMenu?.();
    win.once('closed',releasePartition);
    try {if(typeof session?.removeAllListeners==='function') session.removeAllListeners('will-download');} catch {}
    session.setPermissionRequestHandler?.((_contents,_perm,cb)=>cb(false));
    session.setPermissionCheckHandler?.(()=>false);
    session.on?.('will-download',event=>event.preventDefault());
    wc.setWindowOpenHandler?.(()=>({action:'deny'}));
    wc.on?.('will-attach-webview',event=>event.preventDefault());
    wc.on?.('will-navigate',(event,url)=>{
      if(url==='about:blank') return;
      try {if(new URL(url).origin===origin) return;} catch {}
      event.preventDefault();
    });
    session.webRequest?.onBeforeRequest?.((details,cb)=>{
      if(details.url==='about:blank' || /^(?:data:|blob:)/.test(details.url)) {cb({cancel:false});return;}
      if(details.resourceType==='webSocket' || /^wss?:/i.test(details.url)) {
        blocked.add('WebSocket 已阻止');
        cb({cancel:true});
        return;
      }
      try {
        if(new URL(details.url).origin===origin) {cb({cancel:false});return;}
      } catch {}
      blocked.add('外部请求被阻止');
      cb({cancel:true});
    });
    await session.setProxy?.({mode:'direct'});
    if(typeof win.loadURL==='function') {
      await withTimeout(win.loadURL('about:blank'),5000,'无头窗口初始化超时。',signal);
    }
    signal?.throwIfAborted?.();
    wc.debugger.on('message',onMessage);
    wc.debugger.attach('1.3');
  } catch(error) {
    await close();
    throw error;
  }
  return {
    version:'Electron Chromium '+(process.versions?.chrome || '')+' 无头模式',
    send:(method,params)=>wc.debugger.sendCommand(method,params),
    on(event,fn) {
      let list=listeners.get(event);
      if(!list) listeners.set(event,list=new Set());
      list.add(fn);
      return ()=>list.delete(fn);
    },
    close,
  };
}

async function openChromeCdp(signal) {
  const executable=findChrome();
  if(!executable) throw new Error('无法启动无头 Chrome，请检查 Chrome 安装和环境。');
  const profile=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-web-qa-chrome-'));
  let child,ws,closed=false;
  const cleanup=async()=>{
    if(closed) return;
    closed=true;
    try {ws?.close();} catch {}
    if(child && child.exitCode===null && child.signalCode===null) {
      const done=new Promise(resolve=>child.once('close',resolve));
      try {child.kill();} catch {}
      await Promise.race([done,delay(1500)]);
    }
    await fs.rm(profile,{recursive:true,force:true,maxRetries:4,retryDelay:100}).catch(()=>{});
  };
  try {
    child=spawn(executable,[
      '--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,
      '--disable-background-networking','--disable-sync','--no-first-run',
      '--disable-extensions','--no-default-browser-check',
      '--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=<-loopback>',
      '--host-resolver-rules=MAP * ~NOTFOUND','about:blank',
    ],{windowsHide:true,stdio:['ignore','ignore','pipe']});
    const port=await withTimeout(new Promise((resolve,reject)=>{
      let buf='';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data',chunk=>{
        buf+=chunk;
        const m=/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//i.exec(buf);
        if(m) resolve(Number(m[1]));
      });
      child.once('error',reject);
      child.once('exit',(code,sig)=>reject(new Error('无法启动无头 Chrome（'+(sig || code || 0)+'）。')));
    }),10_000,'无法启动无头 Chrome，等待调试端口超时。',signal);
    const meta=await withTimeout(fetch('http://127.0.0.1:'+port+'/json/version').then(r=>r.json()),4000,'无法读取 Chrome 版本。',signal);
    const targets=await withTimeout(fetch('http://127.0.0.1:'+port+'/json/list').then(r=>r.json()),4000,'无法读取 Chrome 页面列表。',signal);
    const pageTarget=targets.find(item=>item.type==='page' && item.webSocketDebuggerUrl);
    if(!pageTarget) throw new Error('无法连接无头 Chrome 页面调试端口。');
    ws=new WebSocket(pageTarget.webSocketDebuggerUrl);
    await withTimeout(new Promise((resolve,reject)=>{
      ws.addEventListener('open',resolve,{once:true});
      ws.addEventListener('error',()=>reject(new Error('Chrome 调试连接失败。')),{once:true});
    }),4000,'Chrome 调试连接超时。',signal);
    let seq=0;
    const pending=new Map();
    const listeners=new Map();
    ws.addEventListener('message',event=>{
      let msg;
      try {msg=JSON.parse(String(event.data));} catch {return;}
      if(msg.id && pending.has(msg.id)) {
        const entry=pending.get(msg.id);
        pending.delete(msg.id);
        if(msg.error) entry.reject(new Error(msg.error.message || 'CDP 错误'));
        else entry.resolve(msg.result);
      } else if(msg.method) {
        const list=listeners.get(msg.method);
        if(list) for(const fn of list) fn(msg.params || {});
      }
    });
    ws.addEventListener('close',()=>{
      for(const entry of pending.values()) entry.reject(new Error('Chrome 调试连接已关闭。'));
      pending.clear();
    });
    const browserLabel=String(meta.Browser || '').replace(/^Chrome\//i,'').trim();
    return {
      version:'Chrome '+(browserLabel || '未知')+' 无头模式',
      send(method,params={}) {
        const id=++seq;
        return new Promise((resolve,reject)=>{
          pending.set(id,{resolve,reject});
          try {ws.send(JSON.stringify({id,method,params}));}
          catch(error) {pending.delete(id);reject(error);}
        });
      },
      on(event,fn) {
        let list=listeners.get(event);
        if(!list) listeners.set(event,list=new Set());
        list.add(fn);
        return ()=>list.delete(fn);
      },
      close:cleanup,
    };
  } catch(error) {
    await cleanup();
    throw error;
  }
}

function createCdpHelpers(raw,signal) {
  async function evaluate(expression,timeoutMs=4000) {
    const res=await withTimeout(raw.send('Runtime.evaluate',{
      expression,returnByValue:true,awaitPromise:true,
    }),timeoutMs,'页面脚本执行超时。',signal);
    if(res?.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本执行失败。');
    }
    return res?.result?.value;
  }
  const roleFinder=`function findByRole(role,name,scopeSel){
    const root=scopeSel?document.querySelector(scopeSel):document;
    if(!root) return null;
    const selector=role==='button'?'button,[role="button"]':role==='tab'?'[role="tab"]':'[role="'+role+'"]';
    const els=Array.from(root.querySelectorAll(selector));
    return els.find(el=>{
      const visible=typeof el.checkVisibility==='function'?el.checkVisibility({opacityProperty:true,visibilityProperty:true}):el.getClientRects().length>0;
      return visible && (el.innerText || el.textContent || el.getAttribute('aria-label') || '').trim()===name;
    }) || null;
  }`;
  async function waitFor(predicateExpr,message,timeoutMs=4000) {
    const start=Date.now();
    for(;;) {
      signal.throwIfAborted();
      const hit=await evaluate(predicateExpr,Math.max(800,timeoutMs-(Date.now()-start)));
      if(hit) return hit;
      if(Date.now()-start>=timeoutMs) throw new TimeoutError(message);
      await delay(50,undefined,{signal});
    }
  }
  async function clickRole(role,name,scopeSelector) {
    await waitFor(`(${roleFinder})(${JSON.stringify(role)},${JSON.stringify(name)},${JSON.stringify(scopeSelector || '')})?true:false`,
      `未找到 ${role}「${name}」`);
    const point=await evaluate(`(()=>{
      const el=(${roleFinder})(${JSON.stringify(role)},${JSON.stringify(name)},${JSON.stringify(scopeSelector || '')});
      if(!el) return null;
      if(el.disabled || el.getAttribute('aria-disabled')==='true') return {disabled:true};
      el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
      const r=el.getBoundingClientRect();
      return {x:Math.floor((Math.max(0,r.left)+Math.min(innerWidth,r.right))/2),y:Math.floor((Math.max(0,r.top)+Math.min(innerHeight,r.bottom))/2)};
    })()`);
    if(!point || point.disabled) throw new Error(`控件「${name}」不可点击。`);
    await raw.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:point.x,y:point.y});
    await raw.send('Input.dispatchMouseEvent',{type:'mousePressed',x:point.x,y:point.y,button:'left',buttons:1,clickCount:1});
    await raw.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:point.x,y:point.y,button:'left',buttons:0,clickCount:1});
  }
  async function fillSelector(selector,value) {
    await waitFor(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return Boolean(el && (el.getClientRects().length>0));})()`,
      `未找到输入框 ${selector}`);
    const info=await evaluate(`(()=>{
      const el=document.querySelector(${JSON.stringify(selector)});
      if(!el || el.disabled || el.readOnly) return {ok:false};
      el.focus();
      if(typeof el.select==='function') el.select();
      return {ok:document.activeElement===el,empty:el.value===''};
    })()`);
    if(!info?.ok) throw new Error(`输入框 ${selector} 无法编辑。`);
    if(!info.empty) {
      await evaluate(`(()=>{
        const el=document.querySelector(${JSON.stringify(selector)});
        const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        const setter=Object.getOwnPropertyDescriptor(proto,'value')?.set;
        if(setter) setter.call(el,''); else el.value='';
        el.dispatchEvent(new Event('input',{bubbles:true}));
      })()`);
    }
    if(value) await raw.send('Input.insertText',{text:value});
  }
  async function waitForText(selector,text,timeoutMs=4000) {
    await waitFor(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return Boolean(el && (el.innerText || el.textContent || '').includes(${JSON.stringify(text)}));})()`,
      `等待 ${selector} 文本「${text}」超时`,timeoutMs);
  }
  async function waitForRoleButton(name,scopeSelector,timeoutMs=4000) {
    await waitFor(`(${roleFinder})('button',${JSON.stringify(name)},${JSON.stringify(scopeSelector || '')})?true:false`,
      `等待按钮「${name}」超时`,timeoutMs);
  }
  async function isDisabledSelector(selector) {
    return Boolean(await evaluate(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});return !el || Boolean(el.disabled) || el.getAttribute('aria-disabled')==='true';})()`));
  }
  async function isDisabledRoleButton(name,scopeSelector) {
    return Boolean(await evaluate(`(()=>{const el=(${roleFinder})('button',${JSON.stringify(name)},${JSON.stringify(scopeSelector || '')});return !el || Boolean(el.disabled) || el.getAttribute('aria-disabled')==='true';})()`));
  }
  async function inputValue(selector) {
    return String(await evaluate(`document.querySelector(${JSON.stringify(selector)})?.value ?? ''`) ?? '');
  }
  return {raw,evaluate,clickRole,fillSelector,waitForText,waitForRoleButton,isDisabledSelector,isDisabledRoleButton,inputValue};
}

async function staticSmoke(cdp,checks) {
  const visible=await cdp.evaluate(`(()=>{
    const body=document.body;
    if(!body) return false;
    const style=getComputedStyle(body);
    if(style.display==='none' || style.visibility==='hidden') return false;
    if((body.innerText || '').trim()) return true;
    return Array.from(body.querySelectorAll('img,canvas,svg,input')).some(el=>{
      return typeof el.checkVisibility==='function'?el.checkVisibility({opacityProperty:true,visibilityProperty:true}):el.getClientRects().length>0;
    });
  })()`);
  if(!visible) throw new Error('首页缺少可见内容或依赖未启动的构建服务。');
  checks.push('首页显示可见内容');
  const editable=await cdp.evaluate(`(()=>{
    const els=Array.from(document.querySelectorAll('input:not([type]),input[type=search],input[type=text],textarea'));
    const el=els.find(item=>{
      const vis=typeof item.checkVisibility==='function'?item.checkVisibility({opacityProperty:true,visibilityProperty:true}):item.getClientRects().length>0;
      return vis && !item.disabled && !item.readOnly;
    });
    if(!el) return false;
    el.focus();
    if(typeof el.select==='function') el.select();
    return document.activeElement===el;
  })()`);
  if(editable) {
    await cdp.raw.send('Input.insertText',{text:'AgentDeck'});
    const actual=await cdp.evaluate(`document.activeElement?.value ?? ''`);
    if(actual!=='AgentDeck') throw new Error('页面使用了自定义输入格式，需要专门用例。');
    checks.push('文本输入及回读');
  } else {
    await cdp.raw.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    await cdp.raw.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
    if(!await cdp.evaluate(`Boolean(document.querySelector('body :focus'))`)) throw new Error('没有可验证的交互控件。');
    checks.push('键盘焦点可进入控件');
  }
}

async function runWebQA({project,signal,dataDir,BrowserWindow=null}) {
  const checks=[],errors=[];
  const pendingFetches=new Set();
  let raw,cdp,source,evidence,root,version='',summary,state='unverified';
  const timeout=AbortSignal.timeout(35_000);
  const abort=signal?AbortSignal.any([signal,timeout]):timeout;
  const stop=()=>{void raw?.close().catch(()=>{});};
  try {
    abort.throwIfAborted();
    if(process.env.PWDEBUG && process.env.PWDEBUG!=='0') throw new Error('请先关闭 Playwright 调试显示模式。');
    root=await selectWebRoot(project);
    source=await snapshot(root,abort);
    abort.throwIfAborted();
    const useElectron=Boolean(BrowserWindow || process.versions?.electron);
    if(useElectron) {
      const WindowCtor=BrowserWindow || require('electron').BrowserWindow;
      raw=await openElectronCdp(WindowCtor,source.blocked,abort);
    } else {
      raw=await openChromeCdp(abort);
    }
    abort.addEventListener('abort',stop,{once:true});
    abort.throwIfAborted();
    version=raw.version;
    cdp=createCdpHelpers(raw,abort);
    await raw.send('Emulation.setDeviceMetricsOverride',{width:1440,height:980,deviceScaleFactor:1,mobile:false});
    await raw.send('Page.enable');
    await raw.send('Runtime.enable');
    await raw.send('Fetch.enable',{patterns:[{urlPattern:'*'}]});
    await raw.send('Page.addScriptToEvaluateOnNewDocument',{source:`(()=>{
      const BlockedWS=function(){console.error('__AGENTDECK_WS_BLOCKED__');throw new Error('WebSocket blocked');};
      try {Object.defineProperty(window,'WebSocket',{value:BlockedWS,configurable:false,writable:false});} catch {window.WebSocket=BlockedWS;}
      try {if(navigator.serviceWorker) Object.defineProperty(navigator.serviceWorker,'register',{value:()=>Promise.reject(new Error('ServiceWorker blocked'))});} catch {}
    })();`});
    raw.on('Runtime.exceptionThrown',params=>{
      if(errors.length<3) errors.push(brief(params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || '页面脚本异常'));
    });
    raw.on('Runtime.consoleAPICalled',params=>{
      if(params.type!=='error') return;
      const text=(params.args || []).map(arg=>arg.value ?? arg.description ?? '').join(' ');
      if(text.includes('__AGENTDECK_WS_BLOCKED__')) {source.blocked.add('WebSocket 已阻止');return;}
      if(errors.length<3 && !text.startsWith('Failed to load resource:')) errors.push(brief(text));
    });
    raw.on('Fetch.requestPaused',params=>{
      const task=(async()=>{
        const {requestId,request}=params;
        try {
          const response=await source.respondAsset(request.method || 'GET',request.url,request.postData);
          if(response) {
            const headers=response.contentType?[{name:'content-type',value:response.contentType}]:[];
            await raw.send('Fetch.fulfillRequest',{
              requestId,
              responseCode:response.status,
              responseHeaders:headers,
              body:response.body.length?response.body.toString('base64'):'',
            });
            return;
          }
        } catch {
          source.blocked.add('本地资源无法安全读取');
        }
        await raw.send('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'}).catch(()=>{});
      })();
      pendingFetches.add(task);
      task.finally(()=>pendingFetches.delete(task));
    });
    let onLoaded;
    const loaded=new Promise(resolve=>{onLoaded=resolve;});
    const offLoad=raw.on('Page.loadEventFired',()=>onLoaded?.());
    try {
      await raw.send('Page.navigate',{url:origin+'/index.html'});
      await withTimeout(loaded,10_000,'页面加载超时。',abort);
    } finally {offLoad();}
    await cdp.evaluate('new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))',2500).catch(()=>{});
    await delay(60,undefined,{signal:abort});
    await Promise.allSettled([...pendingFetches]);
    if(source.scenario) await source.scenario.exercise(cdp,check,checks);
    else await staticSmoke(cdp,checks);
    state='passed';
  } catch(error) {
    state=error instanceof Failure?'failed':'unverified';
    summary=error.name==='TimeoutError' && raw?'未找到预期交互或响应，请核对页面与用例。'+brief(error):brief(error);
  } finally {
    if(raw && !abort.aborted) {
      try {
        const folder=path.join(dataDir,'web-qa');
        if(!path.isAbsolute(dataDir) || within(path.resolve(project),folder)) throw new Error('截图目录必须在项目之外。');
        await fs.mkdir(folder,{recursive:true});
        if(path.relative(folder,await fs.realpath(folder))) throw new Error('截图目录包含链接。');
        const shot=await withTimeout(raw.send('Page.captureScreenshot',{format:'png'}),3200,'截图超时。',abort);
        const image=Buffer.from(shot?.data || '','base64');
        if(!image.length) throw new Error('截图为空。');
        const target=path.join(folder,randomUUID()+'.png');
        await fs.writeFile(target,image,{flag:'wx'});
        evidence=target;
      } catch(error) {
        if(state==='passed') { state='unverified';summary='截图未保存，'+brief(error); }
      }
    }
    abort.removeEventListener('abort',stop);
    await raw?.close().catch(()=>{});
  }
  if(errors.length) { state='failed';summary='页面脚本异常 '+errors.join(' / '); }
  if(source?.blocked.size) {state='unverified';summary=[...source.blocked].join('、')+'。'+(summary||'');}
  if(source) try { await source.verify(); } catch(error) { state='unverified';summary=brief(error); }
  if(abort.aborted) {state='unverified';summary=timeout.aborted?'浏览器验收超时。':'浏览器验收已停止。';}
  const scope=source?.scenario?'真实前端 + 隔离接口模拟，不覆盖真实后端、AI 和完整业务流程。':
    '仅首页冒烟，不覆盖业务流程和后端。';
  const calls=source?.scenario?.calls;
  const statuses=calls?.length?'模拟接口状态码 '+calls.slice(0,16).map(row=>row.split(' ').at(-1)).join(' → '):'';
  return {state,summary:[version,root && path.join(root,'index.html'),source && 'SHA-256 '+source.hash,
    ...checks,statuses,summary,scope].filter(Boolean).join(' · '),...(evidence?{evidence}:{})};
}

module.exports={runWebQA,selectWebRoot,snapshot};
