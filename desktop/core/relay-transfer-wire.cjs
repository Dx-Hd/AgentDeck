'use strict';

// This socket only carries already sealed AgentDeck packets. Browser grants and
// browser routes cannot create it or issue workbench commands through it.
const net=require('node:net');
const {once}=require('node:events');
const {createHmac,randomBytes,timingSafeEqual}=require('node:crypto');
const {seal,open,hash,limit}=require('./relay-envelope.cjs');

const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const pinLifetime=120000,sessionLifetime=900000;
const pairingError='无法与所选电脑配对，请核对两端设备、配对码及有效期。';
const expired='交接连接已关闭或授权失效。请重新配对，核对记录后再发送。';
const incomplete='未收到对端保存凭据。请核对对端收件箱，可重新发送原包。';
const reject=()=>{throw new Error(pairingError);};
const derive=(key,...values)=>createHmac('sha256',key).update(JSON.stringify(['AgentDeck-Transfer/1',...values])).digest();
const nonce=()=>randomBytes(32).toString('hex');

function parsePin(pin) {
  if(typeof pin!=='string' || pin.length>64 || !/^[a-zA-Z0-9 -]+$/.test(pin)) reject();
  const normalized=pin.toUpperCase().replace(/[ -]/g,'');
  const secret=normalized.slice(-20),number=normalized.slice(0,-20);
  if(!/^[1-9]\d{3,4}$/.test(number) || +number<1024 || +number>65535 ||
     ![...secret].every(character=>alphabet.includes(character))) reject();
  return {port:Number(number),secret};
}

// The direction, message number and type are included in the MAC. A replay,
// reflection, truncation or unexpected frame closes the link. Limit allocation
// before reading a body, including on a fragmented TCP stream.
function channel(socket,server,key) {
  const chunks=socket[Symbol.asyncIterator]();
  let chunk=Buffer.alloc(0),received=0,sent=0,bytes=0;
  const decode=new TextDecoder('utf8',{fatal:true,ignoreBOM:true});
  async function read(size) {
    const result=Buffer.allocUnsafe(size);
    for(let offset=0;offset<size;) {
      if(!chunk.length) {
        const next=await chunks.next();
        if(next.done) reject();
        chunk=next.value;
      }
      const used=chunk.copy(result,offset,0,Math.min(chunk.length,size-offset));
      chunk=chunk.subarray(used);
      offset+=used;
    }
    return result;
  }
  function mac(sender,index,tag,data) {
    return createHmac('sha256',key).update(JSON.stringify([sender,index,tag])).update(data).digest();
  }
  return {
    next(...parts) {const prior=key;key=derive(key,...parts);prior.fill(0);},
    clear() {key.fill(0);},
    write(tag,raw='') {
      const data=Buffer.from(raw);
      if(socket.destroyed || !socket.writable || data.length>limit || ++sent>128) reject();
      const header=Buffer.allocUnsafe(37);
      header.writeUInt32BE(data.length,0);
      header.writeUInt8(tag.charCodeAt(0),4);
      mac(server,sent,tag,data).copy(header,5);
      socket.cork();
      socket.write(header);
      if(data.length) socket.write(data);
      socket.uncork();
    },
    async read(allowed) {
      const header=await read(37);
      const size=header.readUInt32BE(),tag=String.fromCharCode(header[4]);
      if(!allowed.includes(tag) || size>(tag==='D'?limit:2048) || ++received>128 || (bytes+=size)>4*limit) reject();
      const data=await read(size);
      if(!timingSafeEqual(mac(!server,received,tag,data),header.subarray(5))) reject();
      return {tag,raw:decode.decode(data)};
    },
  };
}

// The PIN never crosses the network. Each side contributes a fresh nonce. A
// challenge sealed with the existing project keys proves the recipient owns
// the key before either party can send a handoff.
async function accept(link,local) {
  const first=nonce();
  link.write('H',first);
  link.next('challenge',first);
  const {raw}=await link.read('P');
  const second=raw.slice(0,64),peer=raw.slice(64);
  if(!/^[a-f0-9]{64}$/.test(second) || peer.length!==59) reject();
  link.next('reply',second,peer);
  const challenge=nonce();
  link.write('R',seal(local,peer,{kind:'relay-channel',challenge}));
  link.next('traffic',challenge,local.code,peer);
  if((await link.read('F')).raw!=='') reject();
  return peer;
}

async function join(link,local) {
  const {raw:first}=await link.read('H');
  if(!/^[a-f0-9]{64}$/.test(first)) reject();
  link.next('challenge',first);
  const second=nonce();
  link.write('P',second+local.code);
  link.next('reply',second,local.code);
  const {from,payload}=open(local,(await link.read('R')).raw);
  if(payload?.kind!=='relay-channel' || !/^[a-f0-9]{64}$/.test(payload.challenge)) reject();
  link.next('traffic',payload.challenge,from,local.code);
  link.write('F');
  if((await link.read('A')).raw!=='') reject();
  return from;
}

class RelayWire {
  constructor({peerId,network,local,now,current,onPacket}) {
    Object.assign(this,{peerId,network,local,now,current,onPacket});
    this.stop=new AbortController();
    this.attempts=0;
    this.expire(pinLifetime);
  }
  expire(ms) {
    clearTimeout(this.timer);
    this.expiresAt=this.now()+ms;
    this.timer=setTimeout(()=>this.close(),ms);
    this.timer.unref();
  }
  active() {
    if(!this.stop.signal.aborted && this.now()<this.expiresAt && this.current()) return true;
    this.close();
    return false;
  }
  async verify() {
    try {
      if(this.active() && await this.binding.verify()===true && this.active()) return;
    } catch {}
    this.close();
    throw new Error(expired);
  }
  async start(pin) {
    const target=pin===undefined?null:parsePin(pin);
    this.binding=await this.network({peerId:this.peerId});
    const {peerId,localAddress,remoteAddress}=this.binding;
    if(peerId!==this.peerId || !net.isIPv4(localAddress) || !net.isIPv4(remoteAddress)) reject();
    await this.verify();
    const signal=this.stop.signal;
    if(!target) {
      const server=this.server=net.createServer({pauseOnConnect:true},socket=>this.incoming(socket));
      server.maxConnections=2;
      server.on('error',()=>this.close());
      server.listen({host:localAddress,port:0,exclusive:true,signal});
      await once(server,'listening',{signal});
      server.unref();
      await this.verify();
      const port=server.address().port;
      this.secret=Array.from(randomBytes(20),byte=>alphabet[byte & 31]).join('');
      this.pin=port+'-'+this.secret.match(/.{4}/g).join('-');
      this.port=port;
      this.state='listening';
    } else {
      this.port=target.port;
      this.secret=target.secret;
      const socket=this.socket=net.createConnection({host:remoteAddress,port:this.port,localAddress,family:4});
      await once(socket,'connect',{signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])});
      await this.pair(socket,false);
    }
    this.monitor=setInterval(()=>{void this.verify().catch(()=>this.close());},5000);
    this.monitor.unref();
  }
  incoming(socket) {
    if(!this.active() || this.socket || this.state!=='listening' || !this.match(socket)) {
      socket.destroy();
      return;
    }
    this.socket=socket;
    this.attempts++;
    this.pair(socket,true).catch(()=>{
      socket.destroy();
      if(this.socket===socket) this.socket=null;
      if(this.attempts>=6 || this.state==='connected') this.close();
    });
  }
  match(socket) {
    return socket.localAddress===this.binding.localAddress && socket.remoteAddress===this.binding.remoteAddress;
  }
  async pair(socket,server) {
    socket.on('error',()=>{});
    const timeout=setTimeout(()=>socket.destroy(),15000);
    timeout.unref();
    let link;
    try {
      if(!this.match(socket)) reject();
      await this.verify();
      if(socket.destroyed) reject();
      const destination=server?socket.localAddress:socket.remoteAddress;
      const source=server?socket.remoteAddress:socket.localAddress;
      link=channel(socket,server,derive(this.secret,destination,source,this.port));
      const peer=await (server?accept(link,this.local):join(link,this.local));
      await this.verify();
      if(socket.destroyed || !this.match(socket)) reject();
      if(server) {
        this.server.close();
        link.write('A');
      }
      this.peer=peer;
      this.link=link;
      this.secret=this.pin=undefined;
      this.expire(sessionLifetime);
      this.state='connected';
      this.receive(link).catch(()=>this.close());
    } catch(error) {
      link?.clear();
      throw error;
    } finally {clearTimeout(timeout);}
  }
  async receive(link) {
    while(this.active()) {
      const {tag,raw}=await link.read('DYX');
      await this.verify();
      if(tag==='D') {
        // Commit locally before acknowledging. No task inspection, dispatch,
        // workspace write or release of ownership is performed on this path.
        let saved=false;
        try {this.onPacket(raw,this.peer);saved=true;} catch {}
        link.write(saved?'Y':'X',hash(raw));
      } else {
        const request=this.pending;
        if(!request || raw!==request.digest) reject();
        this.pending=null;
        if(tag==='Y') request.resolve();
        else request.reject(new Error('对端未保存交接包，请核对设备、项目及待查收列表。'));
      }
    }
  }
  async send(packet,check) {
    await this.verify();
    if(this.state!=='connected' || this.pending) throw new Error(expired);
    check();
    const request=this.pending={...Promise.withResolvers(),digest:hash(packet)};
    const timer=setTimeout(()=>this.close(),30000);
    timer.unref();
    try {
      try {this.link.write('D',packet);} catch {this.close();}
      await request.promise;
    } finally {clearTimeout(timer);}
  }
  close() {
    if(this.stop.signal.aborted) return;
    this.stop.abort();
    this.pending?.reject(new Error(incomplete));
    this.pending=null;
    this.socket?.destroy();
    if(this.server?.listening) this.server.close();
    this.link?.clear();
    this.secret=this.pin=undefined;
    clearTimeout(this.timer);
    clearInterval(this.monitor);
  }
}

module.exports={RelayWire,pairingError};
