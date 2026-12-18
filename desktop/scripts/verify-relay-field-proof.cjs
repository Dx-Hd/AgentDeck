'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash,generateKeyPairSync,createPublicKey,sign,verify}=require('node:crypto');
const {workbenchFeatures}=require('../core/workbench-features.cjs');

const format='AgentDeck-RelayField/1';
const live='tailscale-windows',simulation='loopback';
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=(...values)=>hash(JSON.stringify(values));
const hex=/^[a-f0-9]{64}$/;
const keyPattern=/^[a-f0-9]{88}$/;
const stages={
  source:['baseline','paired','pausing','paused','outbound','offline-outbound','reopened-outbound',
    'still-frozen','reconnected','return-pending','restored','offered-again','decline-pending',
    'reopened-decline','rejected','writable'],
  target:['baseline','paired','offer-pending','accepted','offline-active','reopened-active','continued',
    'offline-returned','reopened-returned','reconnected','resent-return','second-pending','declined',
    'disconnected-returned'],
};
const blocked={
  source:['pausing','outbound','offline-outbound','reopened-outbound','still-frozen','return-pending',
    'offered-again','decline-pending','reopened-decline'],
  target:['offline-returned','reopened-returned','resent-return','second-pending','declined','disconnected-returned'],
};

function sourceHash() {
  const desktop=path.resolve(__dirname,'..'),core=path.join(desktop,'core');
  const files=['../package.json',...fs.readdirSync(__dirname).filter(name=>/^verify-relay-field(?:-[a-z-]+)?\.cjs$/.test(name))
    .map(name=>'scripts/'+name),...fs.readdirSync(core,{recursive:true}).filter(name=>name.endsWith('.cjs'))
      .map(name=>'core/'+name.split(path.sep).join('/'))];
  return digest(files.sort().map(name=>{
    const file=path.resolve(desktop,name);
    assert.ok(fs.lstatSync(file).isFile());
    return [name,hash(fs.readFileSync(file,'utf8').replaceAll('\r\n','\n'))];
  }));
}

const pairOf=(salt,mode,code)=>digest(format,salt,mode,code);
const fingerprint=pair=>pair.slice(0,16).toUpperCase();

function proof(side,mode) {
  assert.ok(Object.hasOwn(stages,side) && [live,simulation].includes(mode));
  const {publicKey,privateKey}=generateKeyPairSync('ed25519');
  const signer=publicKey.export({type:'spki',format:'der'}).toString('hex');
  const code=sourceHash();
  const start=performance.now();
  const data={format,mode,side,provider:'simulated',code,signer,started:new Date().toISOString(),
    node:process.versions.node,packets:[],steps:[]};
  const prefix=[format,mode,code].join(' ')+' ';
  return {
    marker:prefix+signer,
    get fingerprint(){return fingerprint(data.pair);},
    peerMarker(value) {
      assert.ok(typeof value==='string' && value.startsWith(prefix),'对端的传输模式或源码版本不符。');
      const peer=value.slice(prefix.length);
      assert.ok(keyPattern.test(peer) && peer!==signer);
      if(data.peerSigner) assert.equal(peer,data.peerSigner);
      data.peerSigner=peer;
    },
    baseline(base,version) {
      assert.match(base,/^[0-9a-f]{40}$/);
      assert.match(version,/^\d[\d.]+$/);
      data.base=base;data.git=version;
    },
    bind(local,peer,network,hostname) {
      const codes=side==='source'?[local,peer]:[peer,local];
      assert.notEqual(local,peer);
      // Both projects use fresh X25519 identities. They provide a different
      // salt every run, and neither identity nor a raw address is exported.
      const salt=digest(format,...codes);
      const tags={pair:pairOf(salt,mode,code),host:digest(salt,'host',network.localAddress,hostname),
        local:digest(salt,'ip',network.localAddress),remote:digest(salt,'ip',network.remoteAddress),
        device:digest(salt,'selected',network.peerId)};
      if(data.pair) for(const [key,value] of Object.entries(tags)) assert.equal(data[key],value,'重连身份已变化。');
      else Object.assign(data,tags);
    },
    notePacket(kind,id,packet,summary) {
      assert.equal(packet.kind,kind);
      assert.equal(packet.id,id);
      assert.match(packet.digest,hex);
      if(summary) assert.equal(fingerprint(packet.digest),summary.fingerprint);
      data.packets.push({kind,transfer:hash(id),sha256:packet.digest});
    },
    context(preview) {
      const paused=preview.task.progress.paused;
      assert.equal(paused,true);
      data.evidence=preview.task.progress.evidenceKey;
      data.initial=preview.digest;
    },
    result(preview) {data.completed=preview.digest;},
    step(stage,station,guarded=false) {
      assert.equal(stages[side][data.steps.length],stage);
      assert.equal(guarded,blocked[side].includes(stage));
      if(!data.activation) data.activation=station.activation;
      assert.equal(data.activation,station.activation);
      assert.equal(station.projectOpens,station.reopens+1);
      data.steps.push({stage,ms:Math.round(performance.now()-start),guarded,calls:station.calls,
        projectOpens:station.projectOpens});
    },
    finish(station) {
      assert.equal(sourceHash(),code,'验收期间源码变化。');
      assert.equal(station.projectOpens,3);
      Object.assign(data,{reopens:station.reopens,projectOpens:station.projectOpens,checks:station.guards,finished:new Date().toISOString()});
      const signature=sign(null,Buffer.from(JSON.stringify(data)),privateKey).toString('base64url');
      const receipt={data,signature};
      verifySide(receipt,mode,side);
      return receipt;
    },
  };
}

function verifySide(receipt,mode,side) {
  assert.ok([live,simulation].includes(mode) && Object.hasOwn(stages,side));
  const {data,signature}=receipt;
  assert.equal(data.format,format);
  assert.equal(data.mode,mode,'实机回执和本机演练不能混用。');
  assert.equal(data.side,side);
  assert.equal(data.provider,'simulated');
  assert.match(data.signer,keyPattern);
  assert.match(data.peerSigner,keyPattern);
  assert.notEqual(data.signer,data.peerSigner);
  const key=createPublicKey({format:'der',type:'spki',key:Buffer.from(data.signer,'hex')});
  assert.equal(key.asymmetricKeyType,'ed25519');
  assert.equal(key.export({format:'der',type:'spki'}).toString('hex'),data.signer);
  assert.match(signature,/^[a-zA-Z0-9_-]{86}$/);
  const raw=Buffer.from(signature,'base64url');
  assert.equal(raw.toString('base64url'),signature);
  assert.ok(verify(null,Buffer.from(JSON.stringify(data)),key,raw),'回执签名不符。');
  assert.match(data.base,/^[0-9a-f]{40}$/);
  for(const field of ['code','pair','host','local','remote','device','initial','completed','evidence'])
    assert.match(data[field],hex);
  assert.notEqual(data.initial,data.completed);
  assert.equal(data.local===data.remote,mode===simulation);
  assert.ok(Date.parse(data.finished)>=Date.parse(data.started));
  assert.equal(data.reopens,2);
  if(Object.hasOwn(data,'projectOpens')) assert.equal(data.projectOpens,3);
  if(Object.hasOwn(data,'activation')) {
    assert.ok(['standard','fixture-override'].includes(data.activation));
    assert.equal(data.projectOpens,3);
  }
  assert.equal(data.checks,blocked[side].length);
  assert.deepEqual(data.steps.map(row=>row.stage),stages[side]);
  assert.deepEqual(data.steps.filter(row=>row.guarded).map(row=>row.stage),blocked[side]);
  let last=0,calls=0,opens=1;
  for(const item of data.steps) {
    assert.ok(Number.isSafeInteger(item.ms) && item.ms>=last);
    if(item.stage.startsWith('reopened-')) opens++;
    if(data.activation) assert.equal(item.projectOpens,opens);
    if(['pausing','offered-again','writable','continued'].includes(item.stage)) calls++;
    assert.equal(item.calls,calls);
    last=item.ms;
  }
  assert.deepEqual(data.packets.map(row=>row.kind),['offer','return','offer','decline']);
  for(const row of data.packets) {
    assert.match(row.transfer,hex);
    assert.match(row.sha256,hex);
  }
  const [first,returned,next,declined]=data.packets;
  assert.equal(first.transfer,returned.transfer);
  assert.equal(next.transfer,declined.transfer);
  assert.notEqual(first.transfer,next.transfer);
  assert.equal(new Set(data.packets.map(row=>row.sha256)).size,4);
  return data;
}

// The CLI accepts real-device receipts only. Loopback has a separate test API.
function verifyPair(source,target,mode=live) {
  const a=verifySide(source,mode,'source'),b=verifySide(target,mode,'target');
  assert.equal(a.signer,b.peerSigner);
  assert.equal(a.peerSigner,b.signer);
  assert.equal(a.local,b.remote);
  assert.equal(a.remote,b.local);
  assert.equal(a.host===b.host,mode===simulation,'请核对两台电脑的独立身份。');
  assert.notEqual(a.device,b.device);
  for(const field of ['base','code','pair','initial','completed','evidence']) assert.equal(a[field],b[field],field);
  assert.deepEqual(a.packets,b.packets);
  const sourceMatches=sourceHash()===a.code;
  assert.equal(a.projectOpens,b.projectOpens);
  assert.equal(a.activation,b.activation);
  const standard=workbenchFeatures('','',{});
  // Older signatures remain readable, but cannot attest to the new entry.
  if(sourceMatches) {
    assert.equal(a.projectOpens,3);
    assert.equal(a.activation,standard.projectHandoff?'standard':'fixture-override');
  }
  const eligible=sourceMatches && mode===live && a.activation==='standard' &&
    standard.handoff===false && standard.projectHandoff===true;
  return {mode,pair:fingerprint(a.pair),code:a.code,base:a.base,packets:a.packets.length,
    locks:a.checks+b.checks,provider:a.provider,sourceMatches,
    activation:a.activation || 'historical',projectProtocol:eligible?'passed':'unverified',
    ...(a.projectOpens?{projectOpens:a.projectOpens+b.projectOpens}:{})};
}

module.exports={proof,verifyPair,live,simulation,hash};
