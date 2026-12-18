'use strict';

const {createHash,createPublicKey,timingSafeEqual,verify}=require('node:crypto');

function decode(text,size) {
  if(typeof text!=='string' || text.length!==Math.ceil(size*4/3)) return;
  const bytes=Buffer.from(text,'base64url');
  if(bytes.length===size && bytes.toString('base64url')===text) return bytes;
}

// Observe only the accepted pairing's public key and token digest, then
// independently check that a post-revocation 401 rejected a new signed read.
// No key material, token, body or nonce is added to the receipt.
class ReadWitness {
  #key;
  #tokenHash;
  #seen=new Set();
  observe(request,entry) {
    const pairing=entry.route==='/api/pair';
    const {headers}=request,nonce=headers['x-device-nonce'];
    if(!decode(nonce,16) || this.#seen.has(nonce) || this.#seen.size>=8192) return;
    this.#seen.add(nonce);
    if(!pairing && !(entry.afterRevocation && entry.route==='/api/state')) return;
    const size=Number(headers['content-length']);
    if(!Number.isSafeInteger(size) || size<2 || size>(pairing?8192:2)) return;
    const chunks=[];
    let bytes=0;
    request.on('data',chunk=>{
      bytes+=chunk.length;
      if(bytes<=size) chunks.push(chunk);
    });
    request.once('end',()=>{
      if(bytes!==size) return;
      try {
        const raw=Buffer.concat(chunks).toString('utf8');
        if(pairing) {
          const {publicKey,tokenHash}=JSON.parse(raw);
          const point=decode(publicKey,65),hash=decode(tokenHash,32);
          if(point?.[0]!==4 || !hash) return;
          const key=createPublicKey({format:'jwk',key:{kty:'EC',crv:'P-256',
            x:point.subarray(1,33).toString('base64url'),y:point.subarray(33).toString('base64url')}});
          entry.pair={key,hash};
          return;
        }
        const token=decode(/^Bearer ([\w-]+)$/.exec(headers.authorization || '')?.[1],32);
        const signature=decode(headers['x-device-signature'],64);
        if(raw!=='{}' || !this.#key || !token || !signature || headers.origin!=='http://'+headers.host ||
           !timingSafeEqual(createHash('sha256').update(token).digest(),this.#tokenHash)) return;
        const message=JSON.stringify(['agentdeck-device-v1',headers.origin,'POST',entry.route,entry.id,nonce,raw]);
        entry.signed=verify('sha256',Buffer.from(message),{key:this.#key,dsaEncoding:'ieee-p1363'},signature);
      } catch { /* Malformed requests cannot establish a paired identity or a refusal. */ }
      finally {chunks.length=0;}
    });
  }
  paired(entry) {
    if(!entry.pair || this.#key) throw new Error('未核对配对身份。');
    this.#key=entry.pair.key;
    this.#tokenHash=entry.pair.hash;
    delete entry.pair;
  }
  clear() {
    this.#key=undefined;
    this.#tokenHash?.fill(0);
    this.#tokenHash=undefined;
    this.#seen.clear();
  }
}

module.exports={ReadWitness};
