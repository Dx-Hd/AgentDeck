'use strict';

// No operating-system power actions. Observe passive Electron events only.
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawn}=require('node:child_process');

const usage='node desktop/tests/observe-windows-power.cjs --state | --self-test | --observe <1–1440 分钟> | --locked-start <1–1440 分钟> | --check <日志目录>';
const sha=data=>createHash('sha256').update(data).digest('hex');
const temp=()=>fs.realpathSync.native(os.tmpdir());
function identity(root) {
  const stat=fs.lstatSync(root,{bigint:true});
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync.native(root)===root);
  assert.equal(path.dirname(root),temp());
  assert.match(path.basename(root),/^ad-power-log-[\w-]{6}$/);
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
}
function sourceHash() {
  const files=[__filename,require.resolve('./fixtures/windows-power-observer.cjs'),...[
    'power-lifecycle','store','event-inbox','event-policy'].map(name=>require.resolve('../core/'+name+'.cjs'))];
  return sha(JSON.stringify(files.map(file=>[path.basename(file),sha(fs.readFileSync(file))])));
}
function parse(args) {
  if(args.length===1 && args[0]==='--state') return {mode:'state'};
  if(args.length===1 && args[0]==='--self-test') return {mode:'simulated',minutes:1};
  if(args.length===2 && ['--observe','--locked-start'].includes(args[0]) && /^[1-9]\d{0,3}$/.test(args[1]) && +args[1]<=1440)
    return {mode:args[0]==='--observe'?'windows':'locked-start',minutes:+args[1]};
  if(args.length===2 && args[0]==='--check') return {dir:args[1]};
  throw Error(usage);
}
function check(root) {
  identity(root);
  const file=path.join(root,'checks.ndjson');
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.size>0 && stat.size<=8192);
  const raw=fs.readFileSync(file,'utf8');
  const rows=raw.trimEnd().split('\n').map(line=>JSON.parse(line));
  const [opened,...events]=rows;
  assert.equal(opened.kind,'opened');
  assert.equal(opened.format,1);
  assert.ok(['windows','simulated','locked-start'].includes(opened.mode) && opened.platform==='win32' && /^\d+\.\d+\.\d+/.test(opened.electron));
  assert.ok(Number.isSafeInteger(opened.minutes) && opened.minutes>=1 && opened.minutes<=1440);
  assert.equal(opened.source,sourceHash(),'脚本或被测模块已变更，请用原快照核对。');
  const completed=events.at(-1)?.kind==='closed';
  if(completed) assert.deepEqual(events.pop(),{kind:'closed',integrity:'ok'});
  if(opened.mode==='locked-start') {
    assert.ok(events.length<=2);
    const [initial,resumed]=events;
    if(initial) {
      assert.equal(initial.kind,'startup');
      assert.ok(Number.isSafeInteger(initial.at) && initial.at>0 && initial.at<=Date.now());
      assert.deepEqual(initial.result,{suspended:true,stopped:1,watching:false});
    }
    if(resumed) {
      assert.equal(resumed.kind,'unlock');
      assert.deepEqual(resumed.result,{suspended:false,watching:true,unlocked:true});
      assert.ok(Number.isSafeInteger(resumed.at) && resumed.at>=initial.at && resumed.at<=Date.now() &&
        resumed.at-initial.at<=opened.minutes*60000);
    }
    return {...opened,status:!completed?'open':resumed?'observed':'incomplete',
      blockedAt:initial?.at,readyAt:resumed?.at,sha256:sha(raw)};
  }
  const seen=new Set();
  for(const {kind,result} of events) {
    assert.ok(['lock','sleep'].includes(kind) && !seen.has(kind));
    assert.deepEqual(result,{suspended:true,revoked:true,operationAborted:true,pollingResumed:true,
      previousGuardRejected:true,...(kind==='sleep'?{schedulerNotified:true}:{})});
    seen.add(kind);
  }
  const label=kind=>!seen.has(kind)?'unverified':opened.mode==='windows'?'observed':'simulated';
  return {mode:opened.mode,source:opened.source,minutes:opened.minutes,platform:opened.platform,electron:opened.electron,
    status:!completed?'open':seen.size<2?'incomplete':opened.mode==='windows'?'observed':'self-test-only',
    lockUnlock:label('lock'),suspendResume:label('sleep'),powerFailure:'unverified',
    sha256:sha(raw)};
}
async function child() {
  const {app,powerMonitor}=require('electron');
  const profile=app.commandLine.getSwitchValue('user-data-dir');
  const root=path.dirname(profile),id=identity(root);
  assert.equal(sha(id),app.commandLine.getSwitchValue('observation-id'));
  assert.equal(profile,path.join(root,'electron'));
  assert.equal(fs.realpathSync.native(profile),profile);
  app.setPath('userData',profile);
  app.disableHardwareAcceleration();
  const options=parse(JSON.parse(app.commandLine.getSwitchValue('observation-args')));
  assert.ok(options.mode && process.platform==='win32');
  await app.whenReady();
  if(options.mode==='state') {
    const value=powerMonitor.getSystemIdleState(1);
    const state=value==='locked'?'locked':['idle','active'].includes(value)?'unlocked':'unknown';
    assert.equal(identity(root),id);
    fs.writeFileSync(path.join(root,'desktop-state.json'),JSON.stringify({
      state,at:Date.now(),electron:process.versions.electron,source:sourceHash(),
    }),{flag:'wx',flush:true});
    return;
  }
  const {observe,simulation}=require('./fixtures/windows-power-observer.cjs');
  const monitor=options.mode==='simulated'?simulation():powerMonitor;
  const source=sourceHash(),finished=Promise.withResolvers();
  const fd=fs.openSync(path.join(root,'checks.ndjson'),'wx');
  const append=row=>{fs.writeFileSync(fd,JSON.stringify(row)+'\n');fs.fsyncSync(fd);};
  const deadline=setTimeout(()=>finished.resolve(),options.minutes*60000);
  const closeSignal=error=>error?finished.reject(error):finished.resolve();
  let close;
  try {
    append({kind:'opened',format:1,...options,source,platform:process.platform,electron:process.versions.electron});
    if(options.mode==='locked-start') {
      assert.equal(monitor.getSystemIdleState(1),'locked','电脑当前未锁定，不能作为锁屏启动验收。');
      close=observe(monitor,()=>{},closeSignal,result=>{
        if(!result.unlocked) assert.deepEqual(result,{suspended:true,stopped:1,watching:false});
        append({kind:result.unlocked?'unlock':'startup',at:Date.now(),result});
        if(result.unlocked) closeSignal();
      });
    } else close=observe(monitor,(kind,result)=>append({kind,result}),closeSignal);
    if(options.mode==='simulated') {
      for(const name of ['lock-screen','suspend','resume','unlock-screen']) monitor.emit(name);
    }
    await finished.promise;
    await close();close=null;
    assert.equal(identity(root),id);
    assert.equal(sourceHash(),source);
    append({kind:'closed',integrity:'ok'});
  } finally {
    clearTimeout(deadline);
    fs.closeSync(fd);
    if(close) await close();
  }
}

async function main(args) {
  if(!args.length || args[0]==='--help') return console.log(usage);
  const options=parse(args);
  let root=options.dir;
  if(!root) {
    assert.equal(process.platform,'win32');
    root=fs.mkdtempSync(path.join(temp(),'ad-power-log-'));
    const id=identity(root),profile=path.join(root,'electron');
    fs.mkdirSync(profile);
    const info=fs.lstatSync(profile,{bigint:true});
    console.log('隔离电源事件记录 '+root);
    const env={...process.env};
    for(const name of ['ELECTRON_RUN_AS_NODE','ELECTRON_NO_ASAR','NODE_OPTIONS']) delete env[name];
    const proc=spawn(require('electron'),[__filename,'--user-data-dir='+profile,'--observation-id='+sha(id),
      '--observation-args='+JSON.stringify(args)],{windowsHide:true,env,stdio:['ignore','ignore','inherit']});
    const limit=setTimeout(()=>proc.kill(),['windows','locked-start'].includes(options.mode)?options.minutes*60000+90000:30000);
    const result=await new Promise((resolve,reject)=>{proc.on('error',reject);proc.on('exit',resolve);})
      .finally(()=>clearTimeout(limit));
    assert.equal(result,0);
    const current=fs.lstatSync(profile,{bigint:true});
    assert.ok(identity(root)===id && fs.realpathSync.native(profile)===profile && current.isDirectory() &&
      info.dev===current.dev && info.ino===current.ino && info.birthtimeNs===current.birthtimeNs);
    fs.rmSync(profile,{recursive:true,maxRetries:6,retryDelay:200});
  }
  if(options.mode==='state') {
    const result=JSON.parse(fs.readFileSync(path.join(root,'desktop-state.json'),'utf8'));
    assert.equal(result.source,sourceHash());
    assert.ok(['locked','unlocked','unknown'].includes(result.state));
    console.log(JSON.stringify(result));
    if(result.state!=='unlocked') process.exitCode=2;
    return;
  }
  const result=check(root);
  console.log(JSON.stringify(result,null,2));
  if(!['observed','self-test-only'].includes(result.status)) process.exitCode=2;
}

// Electron may have loaded this script through default_app instead of using
// it as require.main. Only the dedicated child has an observation id.
if(process.versions.electron && require('electron').app.commandLine.hasSwitch('observation-id')) {
  child().then(()=>require('electron').app.exit(0))
    .catch(error=>{console.error(error);require('electron').app.exit(1);});
} else if(require.main===module && !process.versions.electron)
  main(process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});

module.exports={parse,check};
