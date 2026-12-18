'use strict';

const http=require('node:http');
const {createHash,createPublicKey,randomBytes,timingSafeEqual,verify}=require('node:crypto');
const {page,client,style}=require('./device-browser.cjs');
const {deviceNetwork,networkClient}=require('./device-network.cjs');
const {riskLabels}=require('./device-decisions.cjs');
const {browserFamily,safeDetails}=require('./device-mobile.cjs');

const loopback='127.0.0.1';
const lifetime=15*60*1000;
const codeLifetime=120000;
const maxDevices=4;
const maxBytes=8192;
const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
// Diagnostic observers may correlate overlapping calls without making
// credentials, headers or the IncomingMessage available to the workbench.
const observedRequests=new WeakMap();
function observeDeviceRequest(request) {
  if(!observedRequests.has(request)) observedRequests.set(request,Symbol());
  return observedRequests.get(request);
}
const resources=new Map([
  ['/',['text/html',page]],['/client.js',['text/javascript',client]],['/style.css',['text/css',style]],
]);
const endpoints=new Set(['/api/pair','/api/state','/api/act']);
const operations=['pause','reply','approve','route','resume','rework','cancel','decision'];
const policy=[
  "default-src 'none'","script-src 'self'","style-src 'self'","connect-src 'self'",
  "base-uri 'none'","frame-ancestors 'none'","form-action 'none'","object-src 'none'","worker-src 'none'",
].join('; ');
const headers={
  'Cache-Control':'no-store, max-age=0','Referrer-Policy':'no-referrer','Content-Security-Policy':policy,
  'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY','Cross-Origin-Resource-Policy':'same-origin',
  'Cross-Origin-Opener-Policy':'same-origin','Permissions-Policy':'camera=(), microphone=(), geolocation=(), display-capture=()',
};
const digest=value=>createHash('sha256').update(value).digest();
const identifier=value=>typeof value==='string' && value.length<=256 && value.trim().length>0 && !/[\x00-\x1f\x7f]/.test(value);
const exact=(body,keys)=>body && typeof body==='object' && !Array.isArray(body) &&
  Object.keys(body).length===keys.length && keys.every(key=>Object.hasOwn(body,key));

function send(response,status,value,type='application/json') {
  if(response.destroyed || response.writableEnded) return;
  const content=type==='application/json'?JSON.stringify(value):value;
  response.writeHead(status,{...headers,'Content-Type':type+'; charset=utf-8','Content-Length':Buffer.byteLength(content),
    ...(status>=400?{Connection:'close'}:{})});
  response.end(content);
}

function deny(response,status) {
  send(response,status,{error:status===401?'pair':status===429?'busy':'review'});
}

function take(history,limit,now) {
  while(history.length && history[0]<=now-60000) history.shift();
  if(history.length>=limit) return false;
  history.push(now);
  return true;
}

function decode(value,size) {
  if(typeof value!=='string' || value.length!==Math.ceil(size*4/3)) return null;
  const bytes=Buffer.from(value,'base64url');
  return bytes.length===size && bytes.toString('base64url')===value?bytes:null;
}

function signed(session,request,raw,key,id) {
  const nonce=request.headers['x-device-nonce'];
  const signature=decode(request.headers['x-device-signature'],64);
  if(!signature || !decode(nonce,16)) return false;
  const message=JSON.stringify(['agentdeck-device-v1',session.origin,'POST',request.url,id,nonce,raw]);
  return verify('sha256',Buffer.from(message),{key,dsaEncoding:'ieee-p1363'},signature);
}

function pair(session,request,raw,body,now) {
  const pending=session.pending;
  if(!pending || now>=pending.expiresAt || !session.canPair() || session.devices.size>=maxDevices ||
      request.headers.authorization!==undefined || request.headers['x-device-id']!==undefined ||
      !exact(body,['code','publicKey','tokenHash']) || typeof body.code!=='string') return null;
  const code=body.code.replace(/[-\s]/g,'').toUpperCase();
  if(!timingSafeEqual(digest(code),pending.hash)) return null;
  const point=decode(body.publicKey,65),tokenHash=decode(body.tokenHash,32);
  if(!point || point[0]!==4 || !tokenHash) return null;
  const key=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
    x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')}});
  if(!signed(session,request,raw,key,'')) return null;
  session.pending=null;
  const id=randomBytes(12).toString('hex');
  const device=Object.freeze({id,expiresAt:pending.grantUntil});
  session.devices.set(id,{device,key,tokenHash,seen:new Set(),requests:[],pairedAt:now,lastSeen:now,
    family:session.mobileTrial?browserFamily(request.headers['user-agent']):undefined});
  return device;
}

function authenticate(session,request,raw) {
  const id=request.headers['x-device-id'],nonce=request.headers['x-device-nonce'];
  const record=session.devices.get(id);
  const token=decode(/^Bearer ([\w-]+)$/.exec(request.headers.authorization || '')?.[1],32);
  if(!record || !token || !timingSafeEqual(digest(token),record.tokenHash) || record.seen.has(nonce) ||
      !signed(session,request,raw,record.key,id)) return null;
  record.seen.add(nonce);
  return record;
}

function actionBody(body) {
  const action=body?.action;
  if(!operations.includes(action) || !identifier(body.id) ||
      !identifier(body.ref) || !identifier(body.version)) return false;
  const fields=['id','ref','version','action'];
  if(['pause','resume','rework','cancel'].includes(action)) return exact(body,fields);
  return exact(body,[...fields,'text']) && typeof body.text==='string' && body.text.isWellFormed() &&
    body.text.trim().length>0 && body.text.length<=(action==='route'?1000:500);
}

function counts(source,fields) {
  if(!fields.every(field=>Number.isSafeInteger(source?.[field]) && source[field]>=0)) throw new Error('摘要不可用。');
  return Object.fromEntries(fields.map(field=>[field,source[field]]));
}

function taskAction({id,action,item}) {
  if(!operations.includes(action) || !identifier(id)) throw new Error('摘要不可用。');
  if(action!=='approve' && action!=='rework') return {id,action};
  if(!Number.isSafeInteger(item) || item<1) throw new Error('摘要不可用。');
  return {id,action,item};
}

function summary(data,device,mobileTrial) {
  if(data.deviceId!==device.id || !Number.isSafeInteger(data.expiresAt) || data.expiresAt>device.expiresAt ||
      !identifier(data.projectRef) || !Array.isArray(data.tasks)) throw new Error('摘要不可用。');
  const permissions=Object.fromEntries(operations.filter(action=>Object.hasOwn(data.permissions,action))
    .map(action=>[action,data.permissions[action]===true]));
  if(mobileTrial && data.permissions.details===true) permissions.details=true;
  const tasks=data.tasks.map(({ref,version,state,round,kind,checked,actions,progress,changes,risks,details})=>({
    ref,version,state,round,kind,checked:counts(checked,['passed','failed','unverified']),
    ...(progress===undefined?{}:{progress:counts(progress,['completed','total'])}),
    ...(changes===undefined?{}:{changes:counts(changes,['files','added','removed'])}),
    ...(risks===undefined?{}:{risks:risks.filter(label=>riskLabels.includes(label))}),
    ...(permissions.details===true && details?{details:safeDetails(details)}:{}),
    actions:actions.map(taskAction),
  }));
  const result={projectRef:data.projectRef,deviceId:device.id,expiresAt:data.expiresAt,permissions,tasks};
  if(mobileTrial) result.mobileTrial=true;
  if(data.target) {
    const {id,baseline,available,actionId,version}=data.target;
    result.target={id,baseline,available,actionId,version};
  }
  return result;
}

function allowedSocket(session,socket) {
  return socket.localAddress===session.localAddress && socket.remoteAddress===session.remoteAddress;
}

function allowedOrigin(session,request) {
  const {host,origin}=request.headers,site=request.headers['sec-fetch-site'];
  if(!allowedSocket(session,request.socket) || host!==session.host ||
      request.headers['transfer-encoding']!==undefined || request.headers['content-encoding']!==undefined ||
      Object.values(request.headersDistinct).some(values=>values.length!==1)) return false;
  if(request.method==='GET') return (!site || site==='none' || site==='same-origin') &&
    (origin===undefined || origin===session.origin) && !Number(request.headers['content-length']);
  return origin===session.origin && (!site || site==='same-origin');
}

async function readBody(request,length) {
  const chunks=[];
  let total=0;
  for await(const chunk of request) {
    total+=chunk.length;
    if(total>length) throw new Error('请求过长。');
    chunks.push(chunk);
  }
  if(total!==length) throw new Error('请求不完整。');
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(chunks));
}

class DeviceBridge {
  #session=null;
  #network;

  constructor({onState,onAction,now=Date.now,network,mobileTrial=false,iphoneOnly=false,canPair=()=>true}) {
    this.#network=network;
    this.onState=onState;
    this.onAction=onAction;
    this.now=now;
    this.mobileTrial=mobileTrial===true;
    this.iphoneOnly=iphoneOnly===true;
    this.canPair=canPair;
  }

  #active(session) {
    return session && this.#session===session && !session.offline && this.now()<session.expiresAt;
  }

  online() {
    return Boolean(this.#active(this.#session));
  }

  #prune(session) {
    const now=this.now();
    for(const [id,record] of session.devices) {
      if(record.device.expiresAt<=now) session.devices.delete(id);
    }
  }

  #arm(session) {
    clearTimeout(session.timer);
    session.timer=setTimeout(()=>{if(this.#session===session) void this.close();},session.expiresAt-this.now());
    session.timer.unref();
  }

  // Local IPC only. Other grants, pending codes, approval scope and replay
  // protection retain their original limits when one browser is renewed.
  renew(deviceId,expectedExpiry) {
    const session=this.#session;
    if(!this.mobileTrial || !this.valid(deviceId)) throw new Error('设备已过期或已撤销。');
    const record=session.devices.get(deviceId);
    const expiresAt=Math.min(record.device.expiresAt+lifetime,session.limit);
    if(record.device.expiresAt!==expectedExpiry || record.renewed || expiresAt<=expectedExpiry)
      throw new Error('设备授权已变化，请重新核对。');
    record.device=Object.freeze({id:deviceId,expiresAt});
    record.renewed=true;
    session.expiresAt=Math.max(session.expiresAt,expiresAt);
    this.#arm(session);
    return {expiresAt,sessionExpiresAt:session.expiresAt};
  }

  verifyNetwork() {
    return this.#verify(this.#session);
  }

  async #verify(session) {
    if(!this.#active(session)) return false;
    if(!session.network) return true;
    const valid=await session.network.verify();
    if(!this.#active(session)) return false;
    if(valid) return true;
    session.offline=true;
    session.pending=null;
    session.devices.clear();
    clearInterval(session.monitor);
    session.server.close();
    return false;
  }

  async #listen(session) {
    const {server}=session;
    if(this.#network!==undefined) {
      const network=await deviceNetwork(this.#network,this.iphoneOnly?{iosOnly:true}:undefined);
      session.localAddress=network.localAddress;
      session.remoteAddress=network.remoteAddress;
      session.network=network;
      session.client=await networkClient().catch(()=>{throw new Error('设备签名脚本加载失败。');});
      if(!await network.verify()) throw new Error('Tailscale 连接或设备身份已变化，请重新选择。');
      if(this.#session!==session) throw new Error('设备服务已停止。');
      server.on('connection',socket=>{
        if(!allowedSocket(session,socket)) socket.destroy();
      });
    }
    await new Promise((resolve,reject)=>{
      server.once('error',reject);
      server.listen(0,session.localAddress,()=>{
        server.off('error',reject);
        server.unref();
        resolve();
      });
    }).catch(()=>{throw new Error('本机设备服务启动失败。');});
  }

  async open() {
    if(this.#session) throw new Error('设备服务已启用。');
    const session={devices:new Map(),requests:[],pairings:[],expiresAt:0,localAddress:loopback,remoteAddress:loopback,
      mobileTrial:this.mobileTrial,canPair:this.canPair};
    const server=http.createServer({maxHeaderSize:8192,headersTimeout:5000,requestTimeout:10000,
      connectionsCheckingInterval:1000,keepAliveTimeout:3000},(request,response)=>{
      this.#serve(session,request,response).catch(()=>deny(response,400));
    });
    server.maxConnections=32;
    server.on('checkContinue',(request,response)=>deny(response,400));
    server.on('clientError',(error,socket)=>socket.destroy());
    session.server=server;
    this.#session=session;
    session.ready=this.#listen(session);
    try {
      await session.ready;
    } catch(error) {
      if(this.#session===session) this.#session=null;
      throw error;
    }
    if(this.#session!==session) throw new Error('设备服务已停止。');
    session.host=session.localAddress+':'+server.address().port;
    session.origin='http://'+session.host;
    session.expiresAt=this.now()+lifetime;
    session.limit=session.expiresAt+lifetime;
    this.#arm(session);
    if(session.network) {
      session.monitor=setInterval(()=>{void this.#verify(session);},5000);
      session.monitor.unref();
    }
    return {url:session.origin+'/',expiresAt:session.expiresAt,...this.issue(),
      ...(session.network?{network:{peerId:session.network.peerId}}:{})};
  }

  issue() {
    const session=this.#session;
    if(!this.#active(session)) throw new Error('请先启用设备服务。');
    this.#prune(session);
    if(this.iphoneOnly && session.devices.size) throw new Error('本次只授权一台 iPhone，请先撤销已配对设备。');
    if(session.devices.size>=maxDevices || !this.canPair()) throw new Error('已授权 4 台设备，请先撤销一台。');
    const code=Array.from(randomBytes(24),byte=>alphabet[byte & 31]).join('');
    const codeExpiresAt=Math.min(session.expiresAt,this.now()+codeLifetime);
    session.pending={hash:digest(code),expiresAt:codeExpiresAt,grantUntil:Math.min(session.expiresAt,this.now()+lifetime)};
    return {code:code.match(/.{4}/g).join('-'),codeExpiresAt};
  }

  devices() {
    const session=this.#session;
    if(!this.#active(session)) return [];
    this.#prune(session);
    return Array.from(session.devices.values(),record=>({
      ...record.device,...(this.mobileTrial?{family:record.family,pairedAt:record.pairedAt,lastSeen:record.lastSeen,
        renewUntil:record.renewed || record.device.expiresAt>=session.limit?null:
          Math.min(record.device.expiresAt+lifetime,session.limit)}:{}),
    }));
  }

  valid(deviceId) {
    const session=this.#session;
    return Boolean(this.#active(session) && session.devices.get(deviceId)?.device.expiresAt>this.now());
  }

  revoke(deviceId) {
    return this.#session?.devices.delete(deviceId) ?? false;
  }

  async close() {
    const session=this.#session;
    if(!session) return;
    this.#session=null;
    session.devices.clear();
    session.pending=null;
    clearTimeout(session.timer);
    clearInterval(session.monitor);
    await session.ready.catch(()=>{});
    if(!session.server.listening) return session.server.closeAllConnections();
    await new Promise(resolve=>{
      session.server.close(resolve);
      session.server.closeAllConnections();
    });
  }

  async #serve(session,request,response) {
    if(!this.#active(session)) return deny(response,401);
    if(!allowedOrigin(session,request)) return deny(response,403);
    if(request.method==='GET') {
      const resource=resources.get(request.url);
      if(!resource) return deny(response,404);
      if(session.network) {
        if(!take(session.requests,240,this.now())) return deny(response,429);
        if(!await this.#verify(session) || !this.#active(session)) return deny(response,401);
        if(request.url==='/client.js') return send(response,200,session.client,resource[0]);
      }
      return send(response,200,resource[1],resource[0]);
    }
    if(request.method!=='POST' || !endpoints.has(request.url)) return deny(response,404);
    if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(request.headers['content-type'] || '')) return deny(response,415);
    const length=Number(request.headers['content-length']);
    if(!Number.isSafeInteger(length) || length<2 || length>maxBytes) return deny(response,413);
    const pairing=request.url==='/api/pair',started=this.now();
    if(!take(session.requests,240,started) || pairing && !take(session.pairings,12,started)) return deny(response,429);
    const raw=await readBody(request,length);
    if(session.network && !await this.#verify(session)) return deny(response,401);
    if(!this.#active(session)) return deny(response,401);
    this.#prune(session);
    if(this.iphoneOnly) {
      // Compatibility only. Never treat a browser declaration as identity.
      // The peer, one-time code, signed body and device grant still apply.
      const agent=String(request.headers['user-agent'] || '').slice(0,512);
      if(browserFamily(agent)!=='iPhone' || !/Version\//i.test(agent) || !/Safari\//i.test(agent) ||
          /CriOS|FxiOS|EdgiOS|OPiOS|Android/i.test(agent) || pairing && session.devices.size) return deny(response,401);
    }
    if(pairing) {
      const device=pair(session,request,raw,JSON.parse(raw),this.now());
      if(!device) return deny(response,401);
      // Keep the established two-field pairing payload. This hint only
      // permits retrying an interrupted first read with the same grant.
      if(this.mobileTrial) response.setHeader('X-AgentDeck-Mobile-Recovery','read-v1');
      return send(response,200,device);
    }
    const record=authenticate(session,request,raw);
    if(!record) return deny(response,401);
    if(!take(record.requests,90,this.now())) return deny(response,429);
    record.lastSeen=this.now();
    const {device}=record,body=JSON.parse(raw),reading=request.url==='/api/state';
    if(reading?!exact(body,[]):!actionBody(body)) return deny(response,400);
    let result;
    try {
      if(reading) {
        result=summary(await this.onState(device,observedRequests.get(request)),device,this.mobileTrial);
      } else {
        const {state,duplicate}=await this.onAction(device,body,observedRequests.get(request));
        if(!['applied','pending'].includes(state) || typeof duplicate!=='boolean') return deny(response,409);
        result={state,duplicate};
      }
    } catch {
      return deny(response,reading?401:409);
    }
    if(session.network && !await this.#verify(session)) return deny(response,401);
    if(!this.#active(session) || session.devices.get(device.id)!==record || device.expiresAt<=this.now() ||
        reading && result.expiresAt<=this.now())
      return deny(response,401);
    send(response,200,result);
  }
}

module.exports={DeviceBridge,observeDeviceRequest};
