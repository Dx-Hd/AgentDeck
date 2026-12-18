'use strict';

const crypto=require('node:crypto');
const limit=48*1024*1024;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const failure='无法验证交接包，请确认接收项目、来源和文件完整性。';

function identity() {
  const {publicKey,privateKey}=crypto.generateKeyPairSync('x25519');
  return {code:publicKey.export({type:'spki',format:'der'}).toString('base64url'),
    secret:privateKey.export({type:'pkcs8',format:'der'}).toString('base64url')};
}

function receiveCode(code) {
  return 'AD1.'+code+'.'+hash(code).slice(0,12);
}

function peerCode(input) {
  const value=String(input || '').trim();
  const code=value.split('.')[1];
  if(!code || receiveCode(code)!==value) throw new Error('接收码不完整或已被改动，请从目标电脑重新复制。');
  return code;
}

function keyFor(local,header) {
  const peer=header.from===local.code?header.to:header.from;
  if(typeof peer!=='string' || peer.length!==59 || peer===local.code) throw new Error(failure);
  const publicKey=crypto.createPublicKey({key:Buffer.from(peer,'base64url'),type:'spki',format:'der'});
  if(publicKey.asymmetricKeyType!=='x25519' || publicKey.export({type:'spki',format:'der'}).toString('base64url')!==peer)
    throw new Error(failure);
  const privateKey=crypto.createPrivateKey({key:Buffer.from(local.secret,'base64url'),type:'pkcs8',format:'der'});
  const shared=crypto.diffieHellman({publicKey,privateKey});
  return crypto.hkdfSync('sha256',shared,Buffer.from(header.iv,'base64url'),JSON.stringify(header),32);
}

function seal(local,to,data) {
  const iv=crypto.randomBytes(12);
  const header={format:'AgentDeck/1',from:local.code,to,iv:iv.toString('base64url')};
  const cipher=crypto.createCipheriv('aes-256-gcm',keyFor(local,header),iv);
  cipher.setAAD(Buffer.from(JSON.stringify(header)));
  const body=Buffer.concat([cipher.update(JSON.stringify(data),'utf8'),cipher.final(),cipher.getAuthTag()]);
  const packet=JSON.stringify({header,body:body.toString('base64url')});
  if(packet.length>limit) throw new Error('交接包过大。');
  return packet;
}

function open(local,packet) {
  try {
    if(typeof packet!=='string' || packet.length>limit) throw new Error();
    const {header,body}=JSON.parse(packet);
    if(header.format!=='AgentDeck/1' || header.to!==local.code || header.iv.length!==16 ||
       JSON.stringify({header,body})!==packet) throw new Error();
    const data=Buffer.from(body,'base64url');
    if(data.length<=16 || data.toString('base64url')!==body) throw new Error();
    const cipher=crypto.createDecipheriv('aes-256-gcm',keyFor(local,header),Buffer.from(header.iv,'base64url'));
    cipher.setAAD(Buffer.from(JSON.stringify(header)));
    cipher.setAuthTag(data.subarray(-16));
    const payload=JSON.parse(Buffer.concat([cipher.update(data.subarray(0,-16)),cipher.final()]).toString('utf8'));
    return {from:header.from,payload};
  } catch {throw new Error(failure);}
}

module.exports={identity,seal,open,hash,limit,receiveCode,peerCode};
