'use strict';

const {PartitionPool}=require('./partition-pool.cjs');
const observePartitions=new PartitionPool('agentdeck-observe');
const liveReads=new WeakMap();
const world='AgentDeck.ReadOnlyGeometry';
const withoutFragment=url=>String(url).split('#',1)[0];

function checked(target) {
  if(typeof target?.file!=='string' || target.file.length>2048 || !/\.html?$/i.test(target.file) ||
    !target.file.split('/').every(p=>p && !p.startsWith('.') && !/[\\:\x00-\x1f]/.test(p)) ||
    typeof target.selector!=='string' || !target.selector.trim() || target.selector.length>2048 || /[\x00-\x1f]/.test(target.selector)) throw new Error('元素观测目标无效。');
  return {file:target.file,selector:target.selector};
}

function previewPage(raw) {
  const url=new URL(raw);
  if(url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !url.port || url.username || url.password) throw new Error('观测只支持本机项目预览。');
  const [,token,...items]=url.pathname.split('/');
  if(!/^[\w-]{43}$/.test(token) || !items.length) throw new Error('预览地址无效。');
  if(items.at(-1)==='') items[items.length-1]='index.html';
  return {file:items.map(decodeURIComponent).join('/'),base:url.origin+'/'+token+'/'};
}

async function timed(work,millis) {
  let timer;
  try {
    return await Promise.race([work,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Chromium 渲染观测超时。')),millis);})]);
  } finally {clearTimeout(timer);}
}

// This is evaluated in a Chromium isolated world. All strings read from the DOM stay untrusted data.
async function measure(args) {
  const round=value=>Math.round(value*10)/10;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
  const privateNodes='input,textarea,select,option,script,style,template,noscript,[contenteditable]:not([contenteditable="false"]),[data-agentdeck-picker-overlay]';
  if(args.settle) {
    const until=performance.now()+1500;
    while(!document.querySelector(args.selector) && performance.now()<until) await sleep(75);
    await Promise.race([document.fonts?.ready || Promise.resolve(),sleep(450)]);
    await Promise.race([nextFrame().then(nextFrame),sleep(180)]);
  }
  const hits=document.querySelectorAll(args.selector);
  const viewport={width:innerWidth,height:innerHeight,scrollX:round(window.scrollX),scrollY:round(window.scrollY),devicePixelRatio};
  function renders(el) {
    if(!el || el.closest('[hidden],[data-agentdeck-picker-overlay]')) return false;
    if(!el.checkVisibility({opacityProperty:true,visibilityProperty:true})) return false;
    const r=el.getBoundingClientRect();
    return r.width>0 && r.height>0;
  }
  function text(el,limit=140) {
    if(el.closest(privateNodes+', [aria-hidden="true"]') || !renders(el)) return '';
    const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT|NodeFilter.SHOW_ELEMENT,{acceptNode(n){
      if(n.nodeType===Node.ELEMENT_NODE) {
        if(n.matches(privateNodes+', [hidden], [aria-hidden="true"]')) return NodeFilter.FILTER_REJECT;
        const s=getComputedStyle(n);
        if(s.display==='none' || s.visibility==='hidden' || s.visibility==='collapse' || s.opacity==='0') return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    }});
    let result='',n,count=0;
    while(result.length<limit && count++<250 && (n=walker.nextNode())) {
      const value=n.nodeValue.slice(0,limit*3).replace(/[\s\x00-\x1f\x7f]+/g,' ').trim();
      if(value) result+=(result?' ':'')+value;
    }
    return result.slice(0,limit);
  }
  function box(rect) {
    return Object.fromEntries(['x','y','top','right','bottom','left','width','height'].map(k=>[k,round(rect[k])]));
  }
  function brief(el) {
    const r=el.getBoundingClientRect();
    return {tag:el.localName,id:el.id.slice(0,90),text:text(el),rect:box(r),inViewport:r.right>0&&r.bottom>0&&r.top<innerHeight&&r.left<innerWidth};
  }
  const liveRegions=[];
  for(const item of document.querySelectorAll('[aria-live],[role="status"],[role="alert"],[role="log"]')) {
    if(liveRegions.length>=5) break;
    if(item.getAttribute('aria-live')==='off' || !renders(item) || item.closest(privateNodes+', [aria-hidden="true"]')) continue;
    liveRegions.push({tag:item.localName,id:item.id.slice(0,90),role:(item.getAttribute('role') || '').slice(0,30),live:(item.getAttribute('aria-live') || '').slice(0,20),text:text(item,150)});
  }
  const nearest={above:null,below:null,left:null,right:null};
  const result={file:args.file,selector:args.selector,viewport,units:'CSS px',matchCount:hits.length,unique:hits.length===1,element:null,parent:null,
    siblings:{previous:null,next:null},nearest,liveRegions,initiatedInteraction:false};
  if(hits.length!==1) return result;
  const el=hits[0], r=el.getBoundingClientRect(), css=getComputedStyle(el);
  const element=result.element={...brief(el),rendered:renders(el),
    css:Object.fromEntries(['display','position','boxSizing','width','height','margin','padding','borderWidth','fontSize','lineHeight','color','backgroundColor','visibility','opacity','gap'].map(k=>[k,css[k]]))};
  if(el.matches('button,input,select,textarea')) {
    element.type=el.type;element.disabled=el.matches(':disabled');element.inForm=Boolean(el.form);
  }
  if(el.parentElement) {
    const parent=el.parentElement,s=getComputedStyle(parent);
    result.parent={tag:parent.localName,id:parent.id.slice(0,90),display:s.display,flexDirection:s.flexDirection,rowGap:s.rowGap,columnGap:s.columnGap,
      padding:s.padding,alignItems:s.alignItems,justifyContent:s.justifyContent};
  }
  function gaps(cr) {
    const x=Math.max(cr.left-r.right,r.left-cr.right,0);
    const y=Math.max(cr.top-r.bottom,r.top-cr.bottom,0);
    return {horizontalGapPx:round(x),verticalGapPx:round(y),gapPx:round(Math.hypot(x,y))};
  }
  for(const [key,link] of [['previous','previousElementSibling'],['next','nextElementSibling']]) {
    let item=el[link];
    while(item && !renders(item)) item=item[link];
    if(item) result.siblings[key]={...brief(item),...gaps(item.getBoundingClientRect())};
  }
  if(!element.rendered) return result;
  const candidates=document.body?.querySelectorAll('*') || [];
  const index=Array.prototype.indexOf.call(candidates,el), limit=4500;
  const start=Math.max(0,Math.min(candidates.length-limit,index-Math.floor(limit/2))), end=Math.min(start+limit,candidates.length);
  result.neighborScan={examined:end-start,complete:end-start===candidates.length};
  const best={};
  function offer(dir,item,distance,cross) {
    const old=best[dir];
    if(!old || distance<old.distance || (distance===old.distance && cross<old.cross)) best[dir]={item,distance,cross};
  }
  for(let j=start;j<end;j++) {
    const node=candidates[j];
    if(el.contains(node) || node.contains(el) || !renders(node)) continue;
    const nr=node.getBoundingClientRect();
    if(nr.left<r.right && nr.right>r.left) {
      const cross=Math.abs((nr.left+nr.right)-(r.left+r.right));
      if(nr.bottom<=r.top) offer('above',node,r.top-nr.bottom,cross);
      if(nr.top>=r.bottom) offer('below',node,nr.top-r.bottom,cross);
    }
    if(nr.top<r.bottom && nr.bottom>r.top) {
      const cross=Math.abs((nr.top+nr.bottom)-(r.top+r.bottom));
      if(nr.right<=r.left) offer('left',node,r.left-nr.right,cross);
      if(nr.left>=r.right) offer('right',node,nr.left-r.right,cross);
    }
  }
  for(const [direction,match] of Object.entries(best)) nearest[direction]={...brief(match.item),gapPx:round(match.distance)};
  return result;
}

function expression(target,settle) {
  return '('+measure.toString()+')('+JSON.stringify({...target,settle})+')';
}

async function observeVisualTarget({BrowserWindow,preview,project,target}) {
  const item=checked(target);
  let window, partition='', session=null, closed=false;
  try {
    partition=observePartitions.acquire();
    return await timed((async()=>{
      const opened=await preview.open(project,item.file);
      const scoped=previewPage(opened.url);
      if(closed || scoped.file!==item.file) throw new Error('预览文件已切换。');
      window=new BrowserWindow({show:false,width:640,height:720,useContentSize:true,skipTaskbar:true,paintWhenInitiallyHidden:true,
        webPreferences:{partition,nodeIntegration:false,nodeIntegrationInSubFrames:false,contextIsolation:true,
          sandbox:true,webSecurity:true,webviewTag:false,backgroundThrottling:false,disableDialogs:true,devTools:false}});
      const wc=window.webContents;
      session=wc.session;
      try {if(typeof session?.removeAllListeners==='function') session.removeAllListeners('will-download');} catch {}
      session.setPermissionCheckHandler(()=>false);
      session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
      session.on('will-download',event=>event.preventDefault());
      session.webRequest.onBeforeRequest({urls:['<all_urls>']},(details,callback)=>{
        const local=details.url.startsWith(scoped.base) && ['GET','HEAD'].includes(details.method);
        const inert=/^(?:data|blob):/.test(details.url) && ['image','font','media'].includes(details.resourceType);
        callback({cancel:!(local || inert)});
      });
      wc.setWindowOpenHandler(()=>({action:'deny'}));
      wc.on('will-attach-webview',event=>event.preventDefault());
      wc.on('will-frame-navigate',event=>{if(!event.isMainFrame || event.url!==opened.url)event.preventDefault();});
      await wc.loadURL(opened.url);
      if(withoutFragment(wc.getURL())!==withoutFragment(opened.url)) throw new Error('观测页面已跳转。');
      const data=await wc.executeJavaScriptInIsolatedWorld(1421,[{code:expression(item,true)}],false);
      if(withoutFragment(wc.getURL())!==withoutFragment(opened.url)) throw new Error('观测页面已跳转。');
      return {...data,source:'hidden-chromium'};
    })(),12000);
  } finally {
    closed=true;
    if(window && !window.isDestroyed()) window.destroy();
    if(partition) void observePartitions.release(partition,session);
  }
}

function findFrame(tree,url) {
  if(!tree) return [];
  return [...(withoutFragment(tree.frame.url)===withoutFragment(url)?[tree.frame.id]:[]),...(tree.childFrames || []).flatMap(child=>findFrame(child,url))];
}

async function inspectChild(contents,frame,url,code) {
  const dbg=contents.debugger;
  const own=!dbg.isAttached();
  if(own) dbg.attach('1.3');
  let session;
  try {
    const send=(method,params={},id)=>dbg.sendCommand(method,params,id);
    const run=async(frameId,id)=>{
      const {executionContextId}=await send('Page.createIsolatedWorld',{frameId,worldName:world},id);
      const reply=await send('Runtime.evaluate',{expression:code,contextId:executionContextId,awaitPromise:true,returnByValue:true,timeout:4000},id);
      if(reply.exceptionDetails || !reply.result?.value) throw new Error('无法读取该预览的实际 DOM。');
      return reply.result.value;
    };
    const tree=await send('Page.getFrameTree');
    const matches=findFrame(tree.frameTree,url);
    if(matches.length>1) throw new Error('存在多个相同的预览框。');
    let frameId=matches[0];
    if(frameId) {
      try {return await run(frameId);} catch(error) {
        if(!/frame|context|target/i.test(error.message)) throw error;
      }
    } else {
      // A cross-process sandboxed iframe can be absent from the parent's Page.getFrameTree.
      if(frame.parent!==contents.mainFrame) throw new Error('无法唯一定位嵌套的预览框。');
      const {root}=await send('DOM.getDocument',{depth:0});
      let {nodeIds}=await send('DOM.querySelectorAll',{nodeId:root.nodeId,selector:'iframe[data-testid="preview-frame"]'});
      if(!nodeIds.length) ({nodeIds}=await send('DOM.querySelectorAll',{nodeId:root.nodeId,selector:'iframe'}));
      if(nodeIds.length!==1) throw new Error('无法唯一定位预览框。');
      const {node}=await send('DOM.describeNode',{nodeId:nodeIds[0],depth:0});
      frameId=node.frameId;
    }
    if(!frameId) throw new Error('预览框尚未就绪。');
    // Chromium publishes an OOPIF target lazily. Only attach the frame identified by this window's DOM.
    const deadline=Date.now()+800;
    let found=false;
    while(!found && Date.now()<deadline) {
      const {targetInfos}=await send('Target.getTargets',{filter:[{type:'iframe'},{exclude:true}]});
      found=targetInfos.some(t=>t.targetId===frameId && withoutFragment(t.url)===withoutFragment(url));
      if(!found) await new Promise(resolve=>setTimeout(resolve,40));
    }
    if(!found) throw new Error('当前预览框的渲染进程尚未就绪。');
    ({sessionId:session}=await send('Target.attachToTarget',{targetId:frameId,flatten:true}));
    const child=await send('Page.getFrameTree',{},session);
    if(withoutFragment(child.frameTree.frame.url)!==withoutFragment(url)) throw new Error('预览框已经切换页面。');
    return await run(child.frameTree.frame.id,session);
  } finally {
    if(session && dbg.isAttached()) await dbg.sendCommand('Target.detachFromTarget',{sessionId:session}).catch(()=>{});
    if(own && dbg.isAttached())dbg.detach();
  }
}

async function observeFrame(frame,target) {
  const item=checked(target);
  if(!frame || frame.isDestroyed() || frame.detached) throw new Error('当前预览框已关闭。');
  const url=frame.url, page=previewPage(url);
  if(page.file!==item.file) throw new Error('当前预览框显示的文件与选区不同。');
  const contents=require('electron').webContents.fromFrame(frame);
  if(!contents || contents.isDestroyed()) throw new Error('当前预览框已关闭。');
  const start=async()=>{
    if(frame.detached || frame.url!==url) throw new Error('预览框已经切换页面。');
    if(contents.mainFrame.framesInSubtree.filter(f=>withoutFragment(f.url)===withoutFragment(url)).length!==1) throw new Error('无法唯一定位当前预览框。');
    const code=expression(item,false);
    const data=frame===contents.mainFrame?await contents.executeJavaScriptInIsolatedWorld(1421,[{code}],false):await inspectChild(contents,frame,url,code);
    if(frame.detached || frame.url!==url) throw new Error('预览框已经切换页面。');
    return {...data,source:'live-preview'};
  };
  const job=Promise.resolve(liveReads.get(contents)).catch(()=>{}).then(start);
  liveReads.set(contents,job);
  job.finally(()=>{if(liveReads.get(contents)===job)liveReads.delete(contents);}).catch(()=>{});
  return timed(job,7000);
}

module.exports={observeVisualTarget,observeFrame};
