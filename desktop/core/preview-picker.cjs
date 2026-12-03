'use strict';

// This function is served as a classic script inside the opaque preview, never in the desktop renderer.
function installPreviewPicker() {
  if(window.parent===window) return;
  const script=document.currentScript;
  const file=decodeURIComponent(script?.dataset.agentdeckPage || '');
  if(!file) return;
  script.remove();

  const channel='agentdeck.preview.picker.v1';
  const doc=Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
  const post=window.parent.postMessage.bind(window.parent);
  const stop=Function.call.bind(Event.prototype.stopImmediatePropagation);
  const capture={capture:true,passive:false};
  const privateText='input,textarea,select,option,script,style,template,noscript,[contenteditable]:not([contenteditable="false"])';
  let pick='', focused=null, focusSpec=null, hover=null, pointer=null, layer=null, updateFrame=0, pendingFocus=null, swallowKey='';
  let watching=false, observed=null;
  const dimensions=new ResizeObserver(repaint);
  const layout=new MutationObserver(records=>{
    if(!records.some(record=>record.target!==layer?.host))return;
    if(focusSpec && !focused?.isConnected) {
      const candidate=unique(focusSpec.selector);
      focused=candidate?.localName.toLowerCase()===focusSpec.tag?candidate:null;
    }
    if(pick && pointer) hover=elementAt(pointer.x,pointer.y);
    repaint();
  });

  function emit(type,request,extra={}) {
    post({channel,direction:'event',doc,type,request,...extra},'*');
  }

  function elementAt(x,y) {
    return document.elementsFromPoint(x,y).find(el=>el!==layer?.host && el instanceof Element) || null;
  }

  function unique(selector,expected) {
    try {
      const nodes=document.querySelectorAll(selector);
      return nodes.length===1 && (!expected || nodes[0]===expected) ? nodes[0] : null;
    } catch {return null;}
  }

  function selectorFor(element) {
    const chain=[];
    for(let el=element;el && el.nodeType===1;el=el.parentElement) {
      const tag=CSS.escape(el.localName);
      let part='';
      if(el.id && el.id.length<=150) {
        const id='#'+CSS.escape(el.id);
        if(unique(id,el)) part=id;
      }
      if(!part) {
        for(const key of ['data-testid','data-test','data-qa']) {
          const value=el.getAttribute(key);
          if(!value || value.length>120) continue;
          const named=tag+'['+key+'='+CSS.escape(value)+']';
          if(unique(named,el)) {part=named;break;}
        }
      }
      if(part) {chain.unshift(part);break;}
      const siblings=el.parentElement?Array.from(el.parentElement.children).filter(other=>other.localName===el.localName && other.namespaceURI===el.namespaceURI):[];
      // A stable class within this parent survives unrelated siblings inserted before the target.
      const stableClass=Array.from(el.classList).slice(0,8).find(cls=>
        cls.length<=70 && !/(?:^|[-_])(?:active|focus|focused|hover|selected|disabled|hidden|open|closing|enter|leave)(?:[-_]|$)/i.test(cls)
        && siblings.length>1 && siblings.filter(other=>other.classList.contains(cls)).length===1);
      chain.unshift(stableClass?tag+'.'+CSS.escape(stableClass):siblings.length>1?tag+':nth-of-type('+(siblings.indexOf(el)+1)+')':tag);
      if(chain.join(' > ').length>2048) return '';
    }
    const result=chain.join(' > ');
    return result.length<=2048 && unique(result,element)?result:'';
  }

  function visibleText(element) {
    if(element.closest(privateText)) return '';
    const nodes=document.createTreeWalker(element,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,{
      acceptNode(node) {
        if(node.nodeType===Node.ELEMENT_NODE) {
          if(node.matches(privateText+', [hidden], [aria-hidden="true"]')) return NodeFilter.FILTER_REJECT;
          const style=getComputedStyle(node);
          return style.display==='none' || style.visibility==='hidden' || style.visibility==='collapse'?NodeFilter.FILTER_REJECT:NodeFilter.FILTER_SKIP;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let text='', count=0, node;
    while(count++<400 && text.length<160 && (node=nodes.nextNode())) {
      const part=node.textContent.slice(0,420).replace(/\s+/g,' ').trim();
      if(part) text+=(text?' ':'')+part;
    }
    return text.replace(/[\x00-\x1f\x7f\s]+/g,' ').trim().slice(0,160);
  }

  function ensureLayer() {
    if(layer?.host.isConnected) return layer;
    const host=document.createElement('div');
    host.setAttribute('aria-hidden','true');
    for(const [key,value] of Object.entries({all:'initial',position:'fixed',inset:'0',display:'block',margin:'0',padding:'0',border:'0','z-index':'2147483647','pointer-events':'none'})) host.style.setProperty(key,value,'important');
    const shadow=host.attachShadow({mode:'closed'});
    const style=document.createElement('style');
    style.textContent=[
      ':host{color-scheme:light}.box{position:absolute;box-sizing:border-box;border:2px solid #008467;outline:1px solid white;border-radius:3px;background:rgba(33,191,141,.16);pointer-events:none}',
      '.box.locked{border-color:#6251ca;background:rgba(126,110,229,.15)}.label,.hint{position:absolute;background:#075d4b;color:white;border:1px solid #fff;border-radius:4px;padding:3px 6px;max-width:calc(100% - 12px);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:600 11px/16px "Segoe UI","Microsoft YaHei",sans-serif;pointer-events:none}',
      '.label.locked{background:#5140ad}.hint{right:6px;top:6px;background:#173b32}.box[hidden],.label[hidden],.hint[hidden]{display:none}',
    ].join('');
    const box=document.createElement('div'),label=document.createElement('div'),hint=document.createElement('div');
    box.className='box';label.className='label';hint.className='hint';
    hint.textContent='点击选择元素 · Esc 取消';
    shadow.append(style,box,label,hint);
    document.documentElement.append(host);
    layer={host,box,label,hint};
    return layer;
  }

  function paint() {
    updateFrame=0;
    if((pick || focusSpec) && !watching) {
      layout.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
      dimensions.observe(document.documentElement);watching=true;
    } else if(!pick && !focusSpec && watching) {
      layout.disconnect();dimensions.disconnect();watching=false;observed=null;
    }
    const active=pick?hover:focused;
    if(watching && observed!==active) {
      if(observed && observed!==document.documentElement) dimensions.unobserve(observed);
      if(active && active!==document.documentElement) dimensions.observe(active);
      observed=active;
    }
    if(!pick && !focused?.isConnected) {
      if(layer) {layer.host.remove();layer=null;}
      return;
    }
    const {host,box,label,hint}=ensureLayer();
    host.setAttribute('data-agentdeck-picker-overlay',pick?'picking':'focused');
    host.style.setProperty('pointer-events',pick?'auto':'none','important');
    host.style.setProperty('cursor',pick?'crosshair':'auto','important');
    hint.hidden=!pick;
    const el=pick?hover:focused;
    const r=el?.isConnected?el.getBoundingClientRect():null;
    const show=Boolean(r && r.width>0 && r.height>0 && r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth);
    box.hidden=!show;label.hidden=!show;
    if(!show)return;
    box.classList.toggle('locked',!pick);label.classList.toggle('locked',!pick);
    Object.assign(box.style,{left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
    label.textContent=el.localName+(el.id?'#'+el.id.slice(0,64):'');
    label.style.left=Math.max(3,Math.min(r.left,innerWidth-label.offsetWidth-4))+'px';
    label.style.top=Math.max(3,Math.min(innerHeight-label.offsetHeight-3,r.top>label.offsetHeight+5?r.top-label.offsetHeight-3:r.top+3))+'px';
  }

  function repaint() {
    if(!updateFrame && (pick || focused || layer)) updateFrame=requestAnimationFrame(paint);
  }

  function stopWaiting() {
    if(pendingFocus) {pendingFocus.observer.disconnect();clearTimeout(pendingFocus.timer);pendingFocus=null;}
  }

  function focus(request,target) {
    stopWaiting();pick='';hover=null;focused=null;focusSpec=null;paint();
    if(!target || target.file!==file || typeof target.selector!=='string' || target.selector.length>2048 || typeof target.tag!=='string') {emit('missing',request);return;}
    function locate() {
      const el=unique(target.selector);
      if(!el || el===layer?.host || el.localName.toLowerCase()!==target.tag) return false;
      const rect=el.getBoundingClientRect();
      if(!rect.width || !rect.height) return false;
      stopWaiting();
      focused=el;focusSpec={selector:target.selector,tag:target.tag};
      if(rect.top<0 || rect.left<0 || rect.bottom>innerHeight || rect.right>innerWidth) el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
      paint();
      return true;
    }
    if(locate()) return;
    let queued=false;
    const observer=new MutationObserver(()=>{
      if(queued) return;
      queued=true;
      requestAnimationFrame(()=>{queued=false;if(pendingFocus?.observer===observer) locate();});
    });
    observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true});
    pendingFocus={observer,timer:setTimeout(()=>{if(!locate()){stopWaiting();emit('missing',request);}},3500)};
  }

  function suppress(e) {if(e.cancelable)e.preventDefault();stop(e);}

  function choose(element) {
    if(!element || element===layer?.host || !element.isConnected) return;
    const selector=selectorFor(element);
    if(!selector) return;
    const request=pick;
    pick='';hover=null;focused=element;
    const target={file,selector,tag:element.localName.toLowerCase(),text:visibleText(element)};
    focusSpec={selector,tag:target.tag};
    paint();emit('selected',request,{target});
  }

  window.addEventListener('message',e=>{
    const data=e.data;
    if(!e.isTrusted || e.source!==window.parent || !data || data.channel!==channel || data.direction!=='command'
      || typeof data.request!=='string' || !/^[0-9a-f]{32}$/.test(data.request))return;
    stop(e);
    if(data.doc && data.doc!==doc) return;
    if(data.type==='hello') emit('ready',data.request,{file});
    if(data.type==='pick') {
      if(data.enabled===true) {stopWaiting();pick=data.request;hover=null;pointer=null;}
      else {pick='';hover=null;}
      paint();
    }
    if(data.type==='focus') focus(data.request,data.target);
    if(data.type==='clear') {stopWaiting();pick='';hover=null;focused=null;focusSpec=null;paint();}
  },true);

  window.addEventListener('pointermove',e=>{
    if(!pick || !e.isTrusted)return;
    pointer={x:e.clientX,y:e.clientY};
    hover=elementAt(pointer.x,pointer.y);stop(e);repaint();
  },capture);
  for(const name of ['pointerdown','pointerup','mousedown','mouseup','dblclick','auxclick','contextmenu','dragstart','submit']) {
    window.addEventListener(name,e=>{if(pick && e.isTrusted)suppress(e);},capture);
  }
  for(const name of ['touchstart','touchmove','touchend','touchcancel']) {
    // Preserve the browser's tap-to-click and scrolling while shielding the project's touch handlers.
    window.addEventListener(name,e=>{if(pick && e.isTrusted)stop(e);},{capture:true,passive:true});
  }
  window.addEventListener('click',e=>{
    if(!pick || !e.isTrusted) return;
    suppress(e);
    if(e.button===0) choose(elementAt(e.clientX,e.clientY));
  },capture);
  window.addEventListener('focusin',e=>{
    if(pick && e.target instanceof Element && e.target!==layer?.host) {pointer=null;hover=e.target;repaint();}
  },true);
  window.addEventListener('keydown',e=>{
    if(!pick || !e.isTrusted)return;
    if(e.key==='Escape') {
      suppress(e);const request=pick;pick='';hover=null;swallowKey=e.key;paint();emit('cancel',request);
    } else if(e.key==='Enter' || e.key===' ') {
      suppress(e);swallowKey=e.key;choose(hover || document.activeElement);
    } else stop(e);
  },capture);
  window.addEventListener('keyup',e=>{
    if(e.isTrusted && swallowKey && e.key===swallowKey) {swallowKey='';suppress(e);}
    else if(pick && e.isTrusted) stop(e);
  },capture);
  function reposition() {
    if(pick && pointer) hover=elementAt(pointer.x,pointer.y);
    repaint();
  }
  window.addEventListener('resize',reposition,{passive:true});
  window.addEventListener('scroll',reposition,{capture:true,passive:true});
  window.addEventListener('pageshow',e=>{if(e.persisted)emit('hello','');});
  window.addEventListener('DOMContentLoaded',()=>emit('hello',''),{once:true});
  emit('hello','');
}

module.exports={pickerSource:'('+installPreviewPicker.toString()+')();'};
