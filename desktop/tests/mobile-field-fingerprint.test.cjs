'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');

// Always change disposable copies. No device, listener, account or user
// profile is needed to check which inputs the verifier actually binds.
function isolated(t) {
  const temp=fs.realpathSync.native(os.tmpdir());
  const root=fs.mkdtempSync(path.join(temp,'ad-mobile-hash-'));
  const id=fs.lstatSync(root,{bigint:true});
  t.after(()=>{
    const info=fs.lstatSync(root,{bigint:true});
    assert.ok(info.isDirectory() && path.dirname(root)===temp && fs.realpathSync.native(root)===root &&
      id.dev===info.dev && id.ino===info.ino && id.birthtimeNs===info.birthtimeNs);
    fs.rmSync(root,{recursive:true,maxRetries:5});
  });
  const desktop=path.resolve(__dirname,'..');
  const files=['../package.json','../package-lock.json','main.cts','preload.cjs','scripts/build-device-network.mjs',
    'ui/src.jsx','ui/ProjectModelsDialog.jsx','ui/DeviceControl.jsx','ui/device-control.css','ui/device-pairing.mjs',
    ...fs.readdirSync(path.join(desktop,'scripts')).filter(name=>name.startsWith('verify-mobile-field') && name.endsWith('.cjs'))
      .map(name=>'scripts/'+name),
    ...fs.readdirSync(path.join(desktop,'core')).filter(name=>/^[a-z][a-z0-9-]*\.cjs$/.test(name)).map(name=>'core/'+name)];
  for(const name of files) {
    const source=path.resolve(desktop,name),dest=path.join(root,'desktop',name);
    assert.ok(fs.lstatSync(source).isFile());
    fs.mkdirSync(path.dirname(dest),{recursive:true});
    fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
  }
  const file=name=>path.join(root,'desktop',name);
  return {root,file,tool:require(file('scripts/verify-mobile-field-session.cjs'))};
}

// An incomplete loopback document is sufficient to exercise both readers.
// Never manufacture a successful trace or change the transport to Tailscale.
function incomplete(source) {
  const body={schema:'agentdeck-mobile-field-v1',id:randomUUID(),transport:'loopback',physical:'unverified',
    source,sameSource:true,grants:{details:true,approve:true,decision:true},protocol:'incomplete',
    devices:[{family:'iPhone',browser:'unverified',item:1,events:[],observed:{},problem:'incomplete',applied:{}}]};
  return {body,sha256:createHash('sha256').update(JSON.stringify(body)).digest('hex')};
}

test('手机验收 · 时钟、报告、验收证据与设备授权的源码变化使原摘要失配',t=>{
  const {file,tool}=isolated(t),initial=tool.sourceHash();
  assert.match(initial,/^[0-9a-f]{64}$/);
  const omitted=[];
  for(const name of ['goal-clock','goal-plan','goal-report-page','goal-performance','workflow-goal',
    'project-evidence-view','permission-policy','task-board','device-hub','device-actions','device-decisions',
    'device-mobile','device-network','device-bridge','power-lifecycle','workbench-features']) {
    const target=file('core/'+name+'.cjs'),prior=fs.readFileSync(target);
    fs.appendFileSync(target,'\n// isolated change\n');
    if(tool.sourceHash()===initial) omitted.push(name);
    fs.writeFileSync(target,prior);
  }
  assert.deepEqual(omitted,[]);
  assert.equal(tool.sourceHash(),initial);
  fs.writeFileSync(file('core/additional-report.cjs'),'// additional module',{flag:'wx'});
  assert.notEqual(tool.sourceHash(),initial);
});

test('手机验收 · 同源码换目录、缓存、数据库和无关脚本不改摘要，启用签名客户端则必须变化',t=>{
  const {file,tool}=isolated(t),other=isolated(t);
  const initial=tool.sourceHash();
  assert.equal(other.tool.sourceHash(),initial);
  for(const name of ['core/.cache/nested.cjs','core/temporary.sqlite','core/temporary.sqlite-wal',
    'core/device-network-licenses.txt','compiled/ui.js','scripts/unrelated.cjs','tests/local.json']) {
    fs.mkdirSync(path.dirname(file(name)),{recursive:true});
    fs.writeFileSync(file(name),'disposable cache',{flag:'wx'});
  }
  assert.equal(tool.sourceHash(),initial);
  fs.writeFileSync(file('core/device-network-client.js'),'// active client',{flag:'wx'});
  assert.notEqual(tool.sourceHash(),initial);
  assert.equal(other.tool.sourceHash(),initial);
});

test('手机验收 · 旧试验记录可读，当前与历史版本清晰区分，缺少受测文件时不认同版',t=>{
  const {file,tool,root}=isolated(t),receipt=incomplete(tool.sourceHash());
  const before=JSON.stringify(receipt);
  const read=()=>tool.validateReceipt(receipt,{iphone:true});
  assert.equal(read().checks.sameSource,true);
  assert.equal(read().sourceStatus,'current');
  fs.appendFileSync(file('core/goal-clock.cjs'),'\n// independent revision\n');
  const history=tool.validateReceipt(receipt);
  assert.equal(history.profile,'mobile-trial');
  assert.equal(history.sourceStatus,'historical');
  assert.equal(history.protocol,'incomplete');
  assert.equal(read().checks.sameSource,false);
  assert.equal(read().iphoneProtocol,'incomplete');
  assert.ok(!JSON.stringify(history).includes(JSON.stringify(root).slice(1,-1)));
  fs.unlinkSync(file('ui/device-control.css'));
  assert.equal(read().sourceStatus,'unavailable');
  assert.equal(read().checks.sameSource,false);
  assert.equal(JSON.stringify(receipt),before);
});
