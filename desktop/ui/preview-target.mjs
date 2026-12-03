const channel='agentdeck.preview.picker.v1';
const frames=new WeakMap();

function windowFor(frame) {
  if(frame?.tagName!=='IFRAME' || !frame.isConnected || !frame.contentWindow) return null;
  try {
    const url=new URL(frame.src);
    if(url.protocol!=='http:' || url.hostname!=='127.0.0.1' || !/^\/[\w-]{43}\//.test(url.pathname)) return null;
    if(!frame.sandbox.contains('allow-scripts') || frame.sandbox.contains('allow-same-origin')) return null;
    return frame.contentWindow;
  } catch {return null;}
}

function stateFor(frame) {
  if(!frames.has(frame)) frames.set(frame,{doc:'',helloDoc:'',file:'',enabled:false,pick:'',hello:'',focus:''});
  return frames.get(frame);
}

function nonce() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
}

function command(child,type,request,details={}) {
  // An opaque sandbox has no addressable origin. Only this frame's WindowProxy receives the command.
  child.postMessage({channel,direction:'command',type,request,...details},'*');
}

function validFile(file) {
  return typeof file==='string' && file.length>0 && file.length<=2048 && /\.html?$/i.test(file)
    && file.split('/').every(part=>part && !part.startsWith('.') && !/[\\:\x00-\x1f\x7f]/.test(part));
}

function targetOf(data) {
  if(!data || !validFile(data.file) || typeof data.selector!=='string' || !data.selector.trim()
    || data.selector.length>2048 || /[\x00-\x1f\x7f]/.test(data.selector)
    || typeof data.tag!=='string' || !/^[a-z][a-z0-9-]{0,63}$/.test(data.tag)
    || typeof data.text!=='string' || data.text.length>160) return null;
  return {file:data.file,selector:data.selector,tag:data.tag,text:data.text.replace(/[\x00-\x1f\x7f\s]+/g,' ').trim()};
}

export function setPicking(frame,enabled) {
  const child=windowFor(frame);
  if(!child) return false;
  const state=stateFor(frame);
  if(!state.file && !state.hello) {state.hello=nonce();command(child,'hello',state.hello);}
  state.enabled=enabled===true;
  state.pick=nonce();
  if(state.enabled) {
    state.focus='';
    frame.focus({preventScroll:true});
  }
  command(child,'pick',state.pick,{enabled:state.enabled,doc:state.doc});
  return true;
}

export function focusTarget(frame,value) {
  const child=windowFor(frame);
  if(!child) return false;
  const state=stateFor(frame);
  if(value===null) {
    state.enabled=false;state.pick='';state.focus='';
    command(child,'clear',nonce(),{doc:state.doc});
    return true;
  }
  const target=targetOf(value);
  if(!target) return false;
  state.enabled=false;state.pick='';state.focus=nonce();
  command(child,'focus',state.focus,{target,doc:state.doc});
  return true;
}

export function readPickerMessage(event,frame) {
  const child=windowFor(frame);
  if(!child || !event?.isTrusted || event.origin!=='null' || event.source!==child) return null;
  const data=event.data;
  if(!data || data.channel!==channel || data.direction!=='event' || typeof data.doc!=='string' || !/^[0-9a-f]{32}$/.test(data.doc)) return null;
  const state=stateFor(frame);
  if(data.type==='hello') {
    if(state.doc===data.doc && state.file) return null;
    state.doc='';state.file='';state.pick='';state.focus='';
    state.helloDoc=data.doc;
    state.hello=nonce();
    command(child,'hello',state.hello,{doc:data.doc});
    return null;
  }
  if(typeof data.request!=='string' || !/^[0-9a-f]{32}$/.test(data.request)) return null;
  if(data.type==='ready' && state.hello===data.request && (!state.helloDoc || state.helloDoc===data.doc) && validFile(data.file)) {
    state.hello='';state.helloDoc='';state.doc=data.doc;state.file=data.file;
    if(state.enabled) {state.pick=nonce();command(child,'pick',state.pick,{enabled:true,doc:state.doc});}
    return {type:'ready',file:data.file};
  }
  if(data.doc!==state.doc)return null;
  if(data.type==='missing' && state.focus===data.request) {state.focus='';return {type:'missing'};}
  if(!state.enabled || state.pick!==data.request) return null;
  if(data.type==='cancel') {state.enabled=false;state.pick='';return {type:'cancel'};}
  if(data.type==='selected') {
    const target=targetOf(data.target);
    if(!target || state.file!==target.file) return null;
    state.enabled=false;state.pick='';
    return {type:'selected',target};
  }
  return null;
}
