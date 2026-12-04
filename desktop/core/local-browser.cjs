'use strict';

const {randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {parseExpectedCount}=require('./verification-results.cjs');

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

function checkedBrowser(input) {
  const url=localUrl(input?.url).href;
  if(!Array.isArray(input.steps) || !input.steps.length || input.steps.length>24) throw new Error('请添加 1 至 24 个浏览器验收步骤。');
  const steps=input.steps.map(step=>{
    if(!step || !['fill','click','assertText','assertCount'].includes(step.action)) throw new Error('浏览器步骤类型无效。');
    const {action,selector,value}=step;
    if(typeof selector!=='string' || !selector.trim() || selector.length>512 || /[\x00-\x1f]/.test(selector)) throw new Error('请填写有效的 CSS 选择器。');
    if(action==='click') return {action,selector:selector.trim()};
    if(action==='assertCount') {
      const count=parseExpectedCount(value);
      if(count===null) throw new Error('请填写非负安全整数的期望元素数量。');
      return {action,selector:selector.trim(),value:count};
    }
    if(typeof value!=='string' || value.length>2000 || (action==='assertText' && !value.trim())) throw new Error('请填写要输入或核对的文字。');
    return {action,selector:selector.trim(),value};
  });
  return {url,steps};
}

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
  globalThis.__agentDeckClickReceived=false;
  window.addEventListener('click',event=>{globalThis.__agentDeckClickReceived=event.isTrusted && event.composedPath().includes(node);},{once:true,capture:true});
  return {x,y};
}

function surface(BrowserWindow,href,visible) {
  const origin=localUrl(href).origin;
  const win=new BrowserWindow({width:1100,height:740,useContentSize:true,show:false,skipTaskbar:!visible,paintWhenInitiallyHidden:true,backgroundColor:'#ffffff',title:'AgentDeck · 开发服务',
    webPreferences:{partition:'agentdeck-local-'+randomUUID(),offscreen:!visible,sandbox:true,nodeIntegration:false,contextIsolation:true,webSecurity:true,disableDialogs:true,backgroundThrottling:false}});
  win.removeMenu();
  const wc=win.webContents, session=wc.session;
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

async function bounded(promise,ms,message) {
  let timer;
  try {return await Promise.race([promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error(message)),ms);})]);}
  finally {clearTimeout(timer);}
}

async function loadLocal(win,url) {
  await win.webContents.session.setProxy({mode:'direct'});
  await bounded(win.loadURL(url),15000,'开发服务没有在 15 秒内响应。');
}

class LocalBrowser {
  constructor(BrowserWindow) {this.BrowserWindow=BrowserWindow;this.windows=new Set();}
  create(href,visible) {
    const win=surface(this.BrowserWindow,href,visible);
    this.windows.add(win);
    win.once('closed',()=>this.windows.delete(win));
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
      signal.throwIfAborted();
      await loadLocal(win,url);
      wc.debugger.attach('1.3');
      const send=(method,params)=>bounded(wc.debugger.sendCommand(method,params),5000,'浏览器没有确认操作。');
      for (const step of steps) {
        signal.throwIfAborted();
        const row={action:step.action,selector:step.selector,...(step.action==='assertCount'?{expectedCount:step.value}:{}),state:'failed',startedAt:Date.now()};
        report.results.push(row);
        const code='('+locate.toString()+')('+JSON.stringify(step)+')';
        let found;
        do {
          signal.throwIfAborted();
          found=await bounded(wc.executeJavaScriptInIsolatedWorld(1013,[{code}]),4500,'页面没有响应。');
          if(step.action==='assertCount' && Number.isSafeInteger(found.actualCount)) row.actualCount=found.actualCount;
          if(found.error) throw new Error(found.error);
          if(!found.wait) break;
          if(Date.now()-row.startedAt>=5000) throw new Error(found.wait+(found.detail?' 当前文字为「'+found.detail+'」。':''));
          await delay(90,undefined,{signal});
        } while(true);
        if(step.action==='click') {
          const point={x:found.x,y:found.y};
          const pageBefore=navigation;
          await send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
          await send('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',buttons:1,clickCount:1});
          await send('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',buttons:0,clickCount:1});
          if(pageBefore===navigation) {
            const received=await bounded(wc.executeJavaScriptInIsolatedWorld(1013,[{code:'globalThis.__agentDeckClickReceived'}]),2500,'页面没有确认点击。').catch(()=>false);
            if(!received && pageBefore===navigation) throw new Error('指定元素没有收到浏览器点击。');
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
    } finally {
      signal.removeEventListener('abort',abort);
      if(!win.isDestroyed()) {
        report.url=wc.getURL() || url;
        report.title=wc.getTitle().slice(0,200);
        try {
          await bounded(wc.executeJavaScriptInIsolatedWorld(1013,[{code:'new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done)))'}]),600,'等待页面绘制。').catch(()=>{});
          const img=await bounded(wc.capturePage(undefined,{stayHidden:true,stayAwake:true}),3000,'截图超时。');
          if(!img.isEmpty()) report.image=img.resize({width:1000}).toJPEG(80);
        } catch { /* The test result remains available if Chromium cannot capture a frame. */ }
        if(!report.image && wc.debugger.isAttached()) {
          try {
            const frame=await bounded(wc.debugger.sendCommand('Page.captureScreenshot',{format:'jpeg',quality:80}),3000,'截图超时。');
            if(frame.data) report.image=Buffer.from(frame.data,'base64');
          } catch {report.evidenceError='Chromium 未返回页面截图。';}
        }
        win.destroy();
      }
    }
    return report;
  }
  close() {for(const win of this.windows) if(!win.isDestroyed()) win.destroy();}
}
module.exports={LocalBrowser,localUrl,checkedBrowser,parseExpectedCount};
