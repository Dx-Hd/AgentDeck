'use strict';

const {PartitionPool}=require('./partition-pool.cjs');
const {setTimeout:delay}=require('node:timers/promises');
const {checkedBrowserSteps,parseExpectedCount}=require('./browser-steps.cjs');

function localUrl(raw) {
  if(typeof raw!=='string' || !raw.trim() || raw.length>2048) throw new Error('请输入本机开发服务地址。');
  let url;
  try {url=new URL(raw);} catch {throw new Error('请输入完整的本机 HTTP 或 HTTPS 地址。');}
  const loopback=['localhost','[::1]'].includes(url.hostname) || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if(!['http:','https:'].includes(url.protocol) || !loopback || url.username || url.password) {
    throw new Error('请输入本机回环地址，例如 http://localhost:5173/。');
  }
  return url;
}

function checkedBrowser(input) {return {url:localUrl(input?.url).href,steps:checkedBrowserSteps(input.steps)};}

// Runs inside a separate Chromium world and returns only the result of the chosen test step.
function locate(step) {
  let nodes;
  try {nodes=document.querySelectorAll(step.selector);} catch {return {error:'CSS 选择器格式无效。'};}
  if(step.action==='assertCount') {
    const actual=nodes.length;
    return actual===step.value
      ? {actualCount:actual,detail:'期望 '+step.value+' 个，实际 '+actual+' 个。'}
      : {wait:'匹配元素数量与预期不符（期望 '+step.value+'，实际 '+actual+'）。',actualCount:actual};
  }
  if(nodes.length!==1) return {wait:nodes.length?'选择器匹配了多个元素。':'未找到指定元素。'};
  const node=nodes[0];
  if(!node.checkVisibility({opacityProperty:true,visibilityProperty:true})) return {wait:'元素当前不可见。'};
  if(step.action==='assertText') {
    const text=String(node.innerText ?? node.textContent ?? '');
    return text.includes(step.value)?{detail:text.trim().slice(0,360)}:{wait:'页面文字未包含预期内容。',detail:text.trim().slice(0,220)};
  }
  if(node.matches(':disabled') || node.getAttribute('aria-disabled')==='true') return {wait:'元素已禁用。'};
  if(step.action==='fill') {
    if(!node.matches('textarea,input:not([type]),input:is([type=text],[type=search],[type=email],[type=url],[type=tel])') || node.readOnly) return {error:'这个元素无法填写普通文字。'};
    node.focus(); node.select();
    return {editable:document.activeElement===node,empty:node.value===''};
  }
  node.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
  const rect=node.getBoundingClientRect();
  const x=Math.floor((Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2);
  const y=Math.floor((Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2);
  const hit=document.elementFromPoint(x,y);
  if(!rect.width || !rect.height || !hit || (hit!==node && !node.contains(hit))) return {wait:'目标元素尚不能点击。'};
  globalThis.__agentDeckClickReceived=new Promise(resolve=>{
    window.addEventListener('click',event=>resolve(event.isTrusted && event.composedPath().includes(node)),{once:true,capture:true});
  });
  return {x,y};
}

function surface(BrowserWindow,href,visible,partition) {
  const origin=localUrl(href).origin;
  const win=new BrowserWindow({width:1100,height:740,useContentSize:true,show:false,skipTaskbar:!visible,paintWhenInitiallyHidden:true,backgroundColor:'#ffffff',title:'AgentDeck · 开发服务',
    webPreferences:{partition,offscreen:!visible,sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,disableDialogs:true,backgroundThrottling:false}});
  win.removeMenu();
  const wc=win.webContents, session=wc.session;
  try {if(typeof session?.removeAllListeners==='function') session.removeAllListeners('will-download');} catch {}
  const allowed=value=>{
    if (value==='about:blank') return true;
    try {const url=new URL(value);return url.origin===origin && !url.username && !url.password;} catch {return false;}
  };
  session.webRequest.onBeforeRequest((details,cb)=>{
    let permitted=allowed(details.url);
    if (!permitted && !['mainFrame','subFrame'].includes(details.resourceType)) {
      if (/^(?:data:|blob:)/.test(details.url)) permitted=true;
      else if (details.resourceType==='webSocket') permitted=allowed(details.url.replace(/^ws/,'http'));
    }
    cb({cancel:!permitted});
  });
  wc.setWindowOpenHandler(()=>({action:'deny'}));
  wc.on('will-navigate',event=>{if(!allowed(event.url)) event.preventDefault();});
  wc.on('will-attach-webview',event=>event.preventDefault());
  session.setPermissionRequestHandler((_contents,_perm,callback)=>callback(false));
  session.setPermissionCheckHandler(()=>false);
  session.on('will-download',event=>event.preventDefault());
  if(visible) win.once('ready-to-show',()=>{if(!win.isDestroyed()) win.show();});
  return win;
}

async function bounded(promise,ms,message,signal) {
  Promise.resolve(promise).catch(()=>{});
  if(signal?.aborted) throw signal.reason ?? new Error(message);
  let timer,onAbort;
  const guards=[new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})];
  if(signal) guards.push(new Promise((_,reject)=>{
    onAbort=()=>reject(signal.reason ?? new Error(message));
    signal.addEventListener('abort',onAbort,{once:true});
  }));
  try {return await Promise.race([promise,...guards]);}
  finally {
    clearTimeout(timer);
    if(onAbort) signal.removeEventListener('abort',onAbort);
  }
}

async function loadLocal(win,url,signal) {
  await win.webContents.session.setProxy({mode:'direct'});
  await bounded(win.loadURL(url),15000,'开发服务没有在 15 秒内响应。',signal);
}

function waitForLayout(contents,timeout,signal) {
  const code='new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))';
  return bounded(contents.executeJavaScriptInIsolatedWorld(1013,[{code}]),timeout,'等待页面绘制超时。',signal);
}

class LocalBrowser {
  constructor(BrowserWindow) {this.BrowserWindow=BrowserWindow;this.windows=new Set();this.partitions=new PartitionPool('agentdeck-local');}
  create(href,visible) {
    const partition=this.partitions.acquire();
    let win;
    try {win=surface(this.BrowserWindow,href,visible,partition);}
    catch(error) {void this.partitions.release(partition,null);throw error;}
    const session=win.webContents?.session;
    let released=false;
    this.windows.add(win);
    win.once('closed',()=>{
      this.windows.delete(win);
      if(!released) {released=true;void this.partitions.release(partition,session);}
    });
    return win;
  }
  async preview(raw) {
    const url=localUrl(raw).href,win=this.create(url,true);
    try {
      await loadLocal(win,url);
      return {url:win.webContents.getURL(),title:win.webContents.getTitle()};
    } catch(error) {if(!win.isDestroyed())win.destroy();throw error;}
  }
  async run(input,signal) {
    const {url,steps}=checkedBrowser(input),win=this.create(url,false),wc=win.webContents;
    const report={state:'passed',results:[]};
    let navigation=0;
    wc.on('did-navigate',()=>navigation++);
    const abort=()=>{if(!win.isDestroyed())win.destroy();};
    signal.addEventListener('abort',abort,{once:true});
    try {
      try {
        signal.throwIfAborted();
        await loadLocal(win,url,signal);
        wc.debugger.attach('1.3');
        const send=(method,params)=>bounded(wc.debugger.sendCommand(method,params),5000,'浏览器没有确认操作。',signal);
        for (const step of steps) {
          signal.throwIfAborted();
          const row={action:step.action,selector:step.selector,...(step.action==='assertCount'?{expectedCount:step.value}:{}),state:'failed',startedAt:Date.now()};
          report.results.push(row);
          const code='('+locate.toString()+')('+JSON.stringify(step)+')';
          if(step.action==='click') await waitForLayout(wc,4500,signal);
          let found;
          do {
            signal.throwIfAborted();
            found=await bounded(wc.executeJavaScriptInIsolatedWorld(1013,[{code}]),4500,'页面没有响应。',signal);
            if(step.action==='assertCount' && Number.isSafeInteger(found.actualCount)) row.actualCount=found.actualCount;
            if(found.error) throw new Error(found.error);
            if(!found.wait) break;
            if(Date.now()-row.startedAt>=5000) {
              if(step.action==='assertText' && typeof found.detail==='string') row.textMismatch=true;
              throw new Error(found.wait+(found.detail?' 当前文字为「'+found.detail+'」。':''));
            }
            await delay(90,undefined,{signal});
          } while(true);
          if(step.action==='click') {
            const point={x:found.x,y:found.y};
            const pageBefore=navigation;
            await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
            await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
            await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
            if(pageBefore===navigation) {
              const received=await bounded(wc.executeJavaScriptInIsolatedWorld(1013,[{code:'globalThis.__agentDeckClickReceived'}]),2500,'页面没有确认点击。',signal).catch(()=>false);
              if(received!==true && pageBefore===navigation) throw new Error('指定元素没有收到浏览器点击。');
            }
          } else if(step.action==='fill') {
            if(!found.editable) throw new Error('无法把输入焦点移到这个元素。');
            if(step.value) await send('Input.insertText',{text:step.value});
            else if(!found.empty) await wc.executeJavaScriptInIsolatedWorld(1013,[{code:"document.execCommand('delete')"}]);
            const read='document.querySelector('+JSON.stringify(step.selector)+')?.value';
            if(await wc.executeJavaScriptInIsolatedWorld(1013,[{code:read}])!==step.value) throw new Error('页面中的实际输入值与预期不符。');
          }
          Object.assign(row,{state:'passed',finishedAt:Date.now(),detail:found.detail || ''});
        }
      } catch(error) {
        report.state=signal.aborted?'interrupted':'failed';report.error=signal.aborted?'已停止浏览器验收。':String(error.message || error).slice(0,1200);
        const last=report.results.at(-1);
        if(last?.state==='failed') Object.assign(last,{detail:report.error,finishedAt:Date.now()});
      }
      if(!signal.aborted && !win.isDestroyed()) {
        report.url=wc.getURL() || url;
        report.title=wc.getTitle().slice(0,200);
        try {
          await waitForLayout(wc,600,signal).catch(()=>{});
          if(!signal.aborted && !win.isDestroyed()) {
            const img=await bounded(wc.capturePage(undefined,{stayHidden:true,stayAwake:true}),3000,'截图超时。',signal);
            if(!signal.aborted && !img.isEmpty()) report.image=img.resize({width:1000}).toJPEG(80);
          }
        } catch { /* The test result remains available if Chromium cannot capture a frame. */ }
        if(!signal.aborted && !win.isDestroyed() && !report.image && wc.debugger.isAttached()) {
          try {
            const frame=await bounded(wc.debugger.sendCommand('Page.captureScreenshot',{format:'jpeg',quality:80}),3000,'截图超时。',signal);
            if(!signal.aborted && frame.data) report.image=Buffer.from(frame.data,'base64');
          } catch {if(!signal.aborted) report.evidenceError='Chromium 未返回页面截图。';}
        }
      }
      if(signal.aborted) {
        report.state='interrupted';
        report.error='已停止浏览器验收。';
        delete report.image;
        delete report.evidenceError;
      }
    } finally {
      signal.removeEventListener('abort',abort);
      if(!win.isDestroyed()) win.destroy();
    }
    return report;
  }
  close() {for(const win of this.windows) if(!win.isDestroyed()) win.destroy();}
}
module.exports={LocalBrowser,localUrl,checkedBrowser,checkedBrowserSteps,parseExpectedCount};
