'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {isIPv4,BlockList}=require('node:net');
const readline=require('node:readline/promises');
const {deviceNetwork,listDevicePeers}=require('../core/device-network.cjs');
const {Station,wait,verifyFiles,verifyPause}=require('./verify-relay-field-lab.cjs');
const {proof,live,simulation,verifyPair}=require('./verify-relay-field-proof.cjs');

const peerWait=3*60000;
const windowsPeers=peers=>peers.filter(peer=>peer.os?.toLowerCase()==='windows');
const normalize=value=>value.trim().replace(/[ -]/g,'').toUpperCase();
const readInbox=(station,kind)=>wait(()=>{
  const {inbox}=station.link();
  if(!inbox.length) return;
  assert.equal(inbox.length,1);
  assert.equal(inbox[0].kind,kind);
  return inbox[0];
},station.signal,peerWait);

function packetSent(station,kind,id,preview) {
  const record=station.transfer.sent(station.project,id);
  assert.equal(record?.state,'delivered','尚未确认原包已保存。');
  station.proof.notePacket(kind,id,record,preview);
}

async function offer(station,ids,second,io) {
  const {code,peerId}=station.link().session;
  const {preview}=await station.do('prepare',{...ids,code,peerId,direct:true,note:station.proof.marker});
  assert.equal(preview.sendTo,peerId);
  assert.equal(preview.kind,'offer');
  verifyFiles(preview,station.git.base);
  assert.equal(preview.staged,1);
  if(!second) {
    verifyPause(preview);
    station.proof.context(preview);
  }
  await station.do('confirm',{token:preview.token});
  packetSent(station,'offer',preview.id,preview);
  await station.frozen(second?'offered-again':'outbound','outbound',second?3:1);
  io.showProof(second?2:1,preview.fingerprint);
  return preview.id;
}

async function receive(station,second,io) {
  const pending=await readInbox(station,'offer');
  const {id}=pending;
  if(second) await station.frozen('second-pending','returned',2);
  else {
    assert.equal(station.status().transfer,undefined);
    assert.equal(station.calls,0);
    station.checkFiles(0);
    station.proof.step('offer-pending',station);
  }
  const {project}=station;
  const packet=station.transfer.getPacket({project,id});
  const {preview}=await station.do('inspectInbox',{id});
  assert.equal(preview.kind,'receive');
  assert.equal(preview.problem,'');
  assert.equal(preview.fingerprint,pending.fingerprint);
  verifyFiles(preview,station.git.base);
  station.proof.peerMarker(preview.task.note);
  station.proof.notePacket('offer',id,station.transfer.known(project,id),preview);
  if(!second) {
    verifyPause(preview);
    station.proof.context(preview);
  }
  const proof=normalize(await io.readProof(second?2:1));
  // Proof always comes from the opposite console, never from this preview.
  await station.do(second?'decline':'confirm',{token:preview.token,proof});
  assert.equal(station.link().inbox.length,0);
  await assert.rejects(station.do('inspect',{},packet),/交接状态已变化/);
  if(second) {
    packetSent(station,'decline',id);
    assert.equal(station.relay.entry(id).phase,'declined');
    await station.frozen('declined','returned',2);
  } else {
    assert.equal(station.status().transfer.phase,'active');
    assert.equal(station.calls,0,'接管不能自行执行。');
    station.checkFiles(1);
    station.checkGit();
    station.proof.step('accepted',station);
  }
  return id;
}

async function restore(station,id,decline) {
  const {project}=station;
  const packet=station.transfer.getPacket({project,id});
  const {preview}=await station.do('inspectInbox',{id});
  assert.equal(preview.kind,'restore');
  assert.equal(preview.declined,decline);
  station.proof.notePacket(decline?'decline':'return',id,station.transfer.known(project,id),preview);
  if(!decline) {
    verifyFiles(preview,station.git.base);
    assert.equal(preview.result.state,'completed');
    station.proof.peerMarker(preview.result.reply);
    station.proof.result(preview);
  }
  await station.do('confirm',{token:preview.token});
  assert.equal(station.status().transfer,undefined);
  assert.equal(station.relay.entry(id).phase,decline?'rejected':'restored');
  assert.equal(station.link().inbox.length,0);
  await assert.rejects(station.do('inspect',{},packet),/交接状态已变化/);
  station.store.assertProjectAvailable(project);
  station.checkFiles(decline?3:2);
  station.checkGit();
  station.proof.step(decline?'rejected':'restored',station);
}

async function source(station,pair,io) {
  await pair(1);
  const first=await offer(station,await station.pause(),false,io);
  await wait(()=>!station.link().session,station.signal,peerWait);
  await station.frozen('offline-outbound','outbound',1);
  await station.restart();
  await station.frozen('reopened-outbound','outbound',1);
  io.progress('来源离线重开后仍冻结。等待目标端完成续做并生成第二个短码。');
  await pair(2);
  assert.equal((await readInbox(station,'return')).id,first);
  await station.frozen('return-pending','outbound',1);
  await restore(station,first,false);
  io.progress('已核对交还文件、原暂存区和模型回执。开始第二次移交，目标端将拒收。');
  const second=await offer(station,await station.write(3),true,io);
  assert.notEqual(first,second);
  assert.equal((await readInbox(station,'decline')).id,second);
  await station.frozen('decline-pending','outbound',3);
  await station.restart();
  await station.frozen('reopened-decline','outbound',3);
  assert.equal(station.link().inbox[0].id,second);
  await restore(station,second,true);
  await station.write(4);
  station.proof.step('writable',station);
}

async function target(station,pair,io) {
  await pair(1);
  const id=await receive(station,false,io);
  await station.do('disconnect');
  assert.equal(station.link().session,null);
  station.store.assertProjectAvailable(station.project);
  station.proof.step('offline-active',station);
  io.progress('交接通道已断开。重开隔离库后将用本机模拟提供方续做。');
  await station.restart();
  assert.equal(station.status().transfer.phase,'active');
  station.proof.step('reopened-active',station);
  await station.resume(id);
  const {preview}=await station.do('prepareReturn',{id});
  assert.equal(preview.kind,'return');
  assert.equal(preview.sendTo,undefined);
  assert.equal(preview.staged,0);
  verifyFiles(preview,station.git.base);
  station.proof.result(preview);
  await station.do('confirm',{token:preview.token});
  assert.equal(station.link().session,null);
  assert.equal(station.transfer.sent(station.project,id),undefined);
  await station.frozen('offline-returned','returned',2);
  await station.restart();
  await station.frozen('reopened-returned','returned',2);
  io.progress('交还包已离线封存，重开后仍冻结。重新配对只重发这一份密文。');
  await pair(2);
  await station.do('resend',{id});
  packetSent(station,'return',id,preview);
  await station.frozen('resent-return','returned',2);
  const second=await receive(station,true,io);
  assert.notEqual(second,id);
  await wait(()=>!station.link().session,station.signal,peerWait);
  await station.frozen('disconnected-returned','returned',2);
  station.checkGit();
}

async function run(side,mode,peerId,io,signal) {
  const receipt=proof(side,mode);
  let binding;
  const network=async request=>{
    assert.equal(request.peerId,peerId);
    if(mode===simulation) {
      binding={peerId,localAddress:'127.0.0.1',remoteAddress:'127.0.0.1',verify:async()=>!signal.aborted};
    } else {
      assert.equal(mode,live);
      assert.equal(process.platform,'win32');
      assert.ok(windowsPeers(await listDevicePeers()).some(peer=>peer.id===peerId));
      binding=await deviceNetwork({peerId},{windowsOnly:true});
      const subnet=new BlockList();
      subnet.addSubnet('100.64.0.0',10);
      for(const ip of [binding.localAddress,binding.remoteAddress]) assert.ok(isIPv4(ip) && subnet.check(ip));
      assert.notEqual(binding.localAddress,binding.remoteAddress);
    }
    return binding;
  };
  const station=new Station(side,receipt,network,signal);
  async function pair(round) {
    signal.throwIfAborted();
    if(side==='source') {
      const pin=await io.readPin(round);
      if(round===2) await station.frozen('still-frozen','outbound',1);
      await station.do('connect',{peerId,pin});
    } else {
      const result=await station.do('listen',{peerId});
      io.showPin(round,result.link.session.pin);
      await wait(()=>{
        const {session}=station.link();
        assert.ok(session,'短码过期或对端已离线。');
        return session.state==='connected';
      },signal,120000);
    }
    const {session}=station.link();
    assert.equal(session.state,'connected');
    assert.equal(session.peerId,peerId);
    assert.equal(await binding.verify(),true);
    receipt.bind(station.code,session.code,binding,os.hostname().toLowerCase());
    receipt.step(round===1?'paired':'reconnected',station);
    io.progress('第 '+round+' 次配对成功，共同指纹 '+receipt.fingerprint+'。');
  }
  try {
    await station.start();
    await (side==='source'?source:target)(station,pair,io);
    return receipt.finish(station);
  } finally {await station.clean();}
}

function signalRead(promise,signal) {
  return new Promise((resolve,reject)=>{
    if(signal.aborted) return reject(signal.reason);
    const cancel=()=>reject(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    promise.then(value=>{signal.removeEventListener('abort',cancel);resolve(value);},reject);
  });
}

// Tests can exchange the two user inputs only for a hard-coded loopback pair.
// They cannot inject a network, choose a directory, or emit a live receipt.
async function rehearse({wrongProof=false}={}) {
  const stop=new AbortController();
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(90000)]);
  const pins=new Map(),proofs=new Map();
  for(const round of [1,2]) {
    pins.set(round,Promise.withResolvers());
    proofs.set(round,Promise.withResolvers());
  }
  const io={
    progress(){},
    readPin:n=>signalRead(pins.get(n).promise,signal),
    showPin:(n,pin)=>pins.get(n).resolve(pin),
    readProof:n=>signalRead(proofs.get(n).promise,signal),
    showProof:(n,value)=>proofs.get(n).resolve(wrongProof?'INVALID':value),
  };
  const tasks=['source','target'].map(side=>
    run(side,simulation,side==='source'?'simulated-target':'simulated-source',io,signal).catch(error=>{
      if(!stop.signal.aborted) stop.abort(error);
      throw error;
    }));
  const results=await Promise.allSettled(tasks);
  if(stop.signal.aborted) throw stop.signal.reason;
  const [a,b]=results.map(result=>result.value);
  return {source:a,target:b,summary:verifyPair(a,b,simulation)};
}

async function interactive(side) {
  assert.ok(process.platform==='win32' && process.stdin.isTTY && process.stdout.isTTY,'需要 Windows 交互终端。');
  const stop=new AbortController();
  const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(12*60000)]);
  const input=readline.createInterface({input:process.stdin,output:process.stdout});
  input.once('SIGINT',()=>stop.abort());
  const ask=label=>input.question(label,{signal});
  try {
    console.log('隔离双机验收 · '+(side==='source'?'来源电脑':'目标电脑')+' · 仅合成文件和模拟提供方。');
    const peers=windowsPeers(await listDevicePeers());
    if(!peers.length) throw new Error('没有在线 Windows 对端。');
    for(const [index,peer] of peers.entries()) console.log((index+1)+' · '+peer.name+' · '+peer.id.slice(-6));
    const chosen=(await ask('选择对端序号，回车后开始本次定向验收。输入其他内容退出 > ')).trim();
    if(!/^[1-9]\d{0,3}$/.test(chosen) || !peers[Number(chosen)-1]) throw new Error('未选择对端。');
    const peer=peers[Number(chosen)-1];
    const io={
      progress:text=>console.log(text),
      readPin:n=>ask('输入目标端第 '+n+' 个短码 > '),
      showPin:(n,pin)=>console.log('第 '+n+' 个短码（两分钟有效，仅交给来源电脑） '+pin),
      readProof:n=>ask('从来源端核对第 '+n+' 个 16 位包指纹，输入以'+(n===1?'接管':'拒收')+' > '),
      showProof:(n,value)=>console.log('第 '+n+' 个交接包指纹（交给目标电脑核对） '+value),
    };
    return await run(side,live,peer.id,io,signal);
  } finally {input.close();}
}

function readReceipt(file) {
  const full=path.resolve(file);
  assert.ok(process.platform!=='win32' || /^[a-z]:\\/i.test(full));
  const stat=fs.lstatSync(full);
  assert.ok(path.extname(full)==='.json' && stat.isFile() && stat.size<=65536 && !path.relative(full,fs.realpathSync.native(full)));
  return JSON.parse(fs.readFileSync(full,'utf8'));
}

async function main(args) {
  const [command,...rest]=args;
  if((command==='check' || command==='check-project') && rest.length===2) {
    const report=verifyPair(...rest.map(readReceipt));
    console.log('双机回执配对成功。'+(report.sourceMatches?'源码一致。':'本机源码与验收版本不同，当前版本仍未验证。'));
    console.log(JSON.stringify(report));
    if(!report.sourceMatches) process.exitCode=2;
    if(command==='check-project' && report.projectProtocol!=='passed') {
      console.error('未验证标准项目交接。须用同版候选和两台 Windows 分别核对重开、项目开启与写权。');
      process.exitCode=1;
    }
  } else if(command==='rehearse' && !rest.length) {
    console.log('本机回环演练，不能作为双机通过证据。');
    console.log(JSON.stringify((await rehearse()).summary));
  } else if(['source','target'].includes(command) && !rest.length) {
    const receipt=await interactive(command);
    const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-field8-receipt-'));
    const file=path.join(dir,command+'.json');
    fs.writeFileSync(file,JSON.stringify(receipt,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log('本端完成。配对指纹 '+receipt.data.pair.slice(0,16).toUpperCase()+'，仍须核对双端回执。');
    console.log(file);
  } else {
    console.log('node desktop/scripts/verify-relay-field.cjs target | source | rehearse | check <source.json> <target.json> | check-project <source.json> <target.json>');
    if(args.length && command!=='--help') process.exitCode=2;
  }
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{
  const publicMessages=['需要 Windows 交互终端。','没有在线 Windows 对端。','未选择对端。','请检查已安装的 Tailscale 客户端和本机连接。',
    '无法与所选电脑配对，请核对两端设备、配对码及有效期。','请从来源设备核对并输入交接指纹。','验收步骤超时。',
    '短码过期或对端已离线。','尚未确认原包已保存。','对端的传输模式或源码版本不符。','验收期间源码变化。',
    '实机回执和本机演练不能混用。','回执签名不符。','请核对两台电脑的独立身份。','验收目录或数据库已变化，已保留现场。'];
  console.error('未通过。'+(publicMessages.includes(error?.message)?error.message:'请检查两端源码、Node、Git、对端、访问权限和回执。'));
  process.exitCode=1;
});

// A local, operator-controlled panel can act as the source console. The
// receiving console must still supply its own short codes and compare proofs.
async function panelSource(peerId,io,signal) {
  assert.ok(process.platform==='win32' && signal instanceof AbortSignal);
  assert.ok(windowsPeers(await listDevicePeers()).some(peer=>peer.id===peerId));
  return run('source',live,peerId,io,AbortSignal.any([signal,AbortSignal.timeout(12*60000)]));
}

async function panelTarget(peerId,io,signal) {
  assert.ok(process.platform==='win32' && signal instanceof AbortSignal);
  assert.ok(windowsPeers(await listDevicePeers()).some(peer=>peer.id===peerId));
  return run('target',live,peerId,io,AbortSignal.any([signal,AbortSignal.timeout(12*60000)]));
}

module.exports={rehearse,windowsPeers,panelSource,panelTarget};
