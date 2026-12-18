'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const fs=require('node:fs');
const {rehearse,windowsPeers}=require('../scripts/verify-relay-field.cjs');
const {Station}=require('../scripts/verify-relay-field-lab.cjs');
const {proof,verifyPair,simulation}=require('../scripts/verify-relay-field-proof.cjs');

function loopbackOnly(t) {
  const listen=net.Server.prototype.listen,connect=net.createConnection;
  const seen={listeners:0,connections:0};
  t.mock.method(net.Server.prototype,'listen',function(options,...rest) {
    assert.equal(options.host,'127.0.0.1');
    assert.equal(options.port,0);
    seen.listeners++;
    return listen.call(this,options,...rest);
  });
  t.mock.method(net,'createConnection',function(options,...rest) {
    assert.equal(options.host,'127.0.0.1');
    assert.equal(options.localAddress,'127.0.0.1');
    seen.connections++;
    return connect.call(this,options,...rest);
  });
  return seen;
}

test('双端演练只监听回环地址，核对独立签名、四份密文、原暂存区、断线保护和双端重开',async t=>{
  const seen=loopbackOnly(t);
  const {source,target,summary}=await rehearse();
  assert.deepEqual(seen,{listeners:2,connections:2});
  assert.equal(summary.mode,'loopback');
  assert.equal(summary.provider,'simulated');
  assert.equal(summary.sourceMatches,true);
  assert.equal(summary.base,'81fc4fc6f3f0c15338e8e3ca01c6a9bbe127e472');
  assert.equal(summary.packets,4);
  assert.equal(summary.locks,15);
  assert.equal(summary.projectOpens,6);
  assert.deepEqual([source.data.projectOpens,target.data.projectOpens],[3,3]);
  const standard=require('../core/workbench-features.cjs').workbenchFeatures('','',{});
  const activation=standard.projectHandoff?'standard':'fixture-override';
  assert.equal(summary.activation,activation);
  assert.equal(summary.projectProtocol,'unverified','仅回环核对成功不能作为两台 Windows 直传证据');
  for(const receipt of [source.data,target.data]) {
    assert.equal(receipt.activation,activation);
    assert.deepEqual(receipt.steps.map(item=>item.projectOpens),receipt.side==='source'?
      [1,1,1,1,1,1,2,2,2,2,2,2,2,3,3,3]:[1,1,1,1,1,2,2,2,3,3,3,3,3,3]);
  }
  assert.match(summary.pair,/^[A-F0-9]{16}$/);
  assert.equal(source.data.peerSigner,target.data.signer);
  assert.equal(source.data.signer,target.data.peerSigner);
  assert.notEqual(source.data.signer,target.data.signer);
  assert.deepEqual(source.data.packets,target.data.packets);
  assert.deepEqual([source.data.reopens,target.data.reopens],[2,2]);
  assert.deepEqual([source.data.steps.at(-1).calls,target.data.steps.at(-1).calls],[3,1]);
  assert.deepEqual(source.data.steps.filter(item=>item.guarded).map(item=>item.stage),
    ['pausing','outbound','offline-outbound','reopened-outbound','still-frozen','return-pending',
      'offered-again','decline-pending','reopened-decline']);
  assert.deepEqual(target.data.steps.filter(item=>item.guarded).map(item=>item.stage),
    ['offline-returned','reopened-returned','resent-return','second-pending','declined','disconnected-returned']);
  const serialized=JSON.stringify({source,target});
  for(const privateValue of ['127.0.0.1','simulated-target','simulated-source','ad-field8-','isolated.sqlite',
    'AD1.','SIMULATED_NOT_FOR_TRANSFER','work.txt','模拟写入',os.hostname()])
    assert.ok(!serialized.includes(privateValue),'回执不应含主机、目录、原始接收码或正文');
  assert.doesNotMatch(serialized,/\d{4,5}(?:-[A-Z2-9]{4}){5}|nodekey:|password=|[a-z]:[\\/]/iu);
  assert.throws(()=>verifyPair(source,target),/不能混用/);
  assert.throws(()=>verifyPair(target,source,simulation));
  const changed=structuredClone(source);
  const changedMode=structuredClone(source);
  changedMode.data.activation=activation==='standard'?'fixture-override':'standard';
  assert.throws(()=>verifyPair(changedMode,target,simulation),/签名/);
  const changedStage=structuredClone(target);
  changedStage.data.steps[5].projectOpens=1;
  assert.throws(()=>verifyPair(source,changedStage,simulation),/签名/);
  const altered=structuredClone(target);
  altered.data.projectOpens=2;
  assert.throws(()=>verifyPair(source,altered,simulation),/签名/);
  changed.data.steps.at(-1).calls=2;
  assert.throws(()=>verifyPair(changed,target,simulation),/签名/);
  changed.data.mode='tailscale-windows';
  assert.throws(()=>verifyPair(changed,target),/签名/);
  const again=await rehearse();
  assert.notEqual(again.summary.pair,summary.pair);
  assert.throws(()=>verifyPair(source,again.target,simulation));
  assert.deepEqual(seen,{listeners:4,connections:4});
});

test('接管端必须独立核对来源包指纹，输错不能接管、续做或形成通过回执',async t=>{
  const seen=loopbackOnly(t);
  await assert.rejects(rehearse({wrongProof:true}),/从来源设备核对并输入交接指纹/);
  assert.deepEqual(seen,{listeners:1,connections:1});
});

test('设备列表排除其他系统、手机和未知类型，实际在线身份仍由原有 Tailscale 通道复核',()=>{
  const rows=['windows','iOS','Windows','Android','macOS','unknown',undefined].map((os,i)=>({os,id:String(i)}));
  assert.deepEqual(windowsPeers(rows).map(row=>row.id),['0','2']);
});

test('同路径替换、意外文件和数据库边车都会阻止重开或清理，保留后来出现的内容',async t=>{
  const station=new Station('source',proof('source',simulation),()=>assert.fail('本例不得打开网络'),new AbortController().signal);
  await station.start();
  t.after(()=>station.clean());
  await station.close();
  const {root,project,database}=station;
  assert.equal(fs.realpathSync.native(root),root);
  assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
  assert.match(path.basename(root),/^ad-field8-[a-z0-9_-]{6}$/i);
  assert.equal(path.dirname(project),root);
  assert.equal(path.dirname(database),root);
  const archived=path.join(root,'archived-project');
  const fixture=path.join(project,'unrelated.txt');
  const original='synthetic unrelated content';
  fs.renameSync(project,archived);
  fs.mkdirSync(project);
  fs.writeFileSync(fixture,original,{flag:'wx'});
  await assert.rejects(station.clean(),/已变化/);
  await assert.rejects(station.open(),/已变化/);
  assert.equal(fs.readFileSync(fixture,'utf8'),original);
  fs.unlinkSync(fixture);
  fs.rmdirSync(project);
  fs.renameSync(archived,project);
  fs.writeFileSync(fixture,original,{flag:'wx'});
  await assert.rejects(station.clean(),/已变化/);
  assert.equal(fs.readFileSync(fixture,'utf8'),original);
  fs.unlinkSync(fixture);
  const backup=path.join(root,'prior.sqlite');
  fs.renameSync(database,backup);
  fs.writeFileSync(database,original,{flag:'wx'});
  await assert.rejects(station.open(),/已变化/);
  await assert.rejects(station.clean(),/已变化/);
  assert.equal(fs.readFileSync(database,'utf8'),original);
  fs.unlinkSync(database);
  fs.renameSync(backup,database);
  fs.linkSync(database,backup);
  await assert.rejects(station.open(),/已变化/);
  fs.unlinkSync(backup);
  for(const suffix of ['-wal','-shm','-journal']) {
    const file=database+suffix;
    fs.writeFileSync(file,original,{flag:'wx'});
    await assert.rejects(station.open(),/已变化/);
    await assert.rejects(station.clean(),/已变化/);
    assert.equal(fs.readFileSync(file,'utf8'),original);
    fs.unlinkSync(file);
  }
  await station.open();
  assert.equal(station.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
});
