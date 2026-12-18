'use strict';

// Explicit opt-in integration test. Accept only a disposable, commit-only
// public sample. No checkout, working files, GitHub login or provider.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {stamp,source,bytes}=require('./fixtures/desktop-night-proof.cjs');
const {parseDisplayConfig}=require('./fixtures/windows-ui-display.cjs');
const {parse:pull}=require('../scripts/verify-public-pr.cjs');
const usage='node desktop/tests/observe-public-window.cjs --read|--read-standard <本机临时项目> <公开 PR 地址> <已核对的提交 SHA> | --check <临时窗口目录> <本机摘要文件>';
const sha=data=>createHash('sha256').update(data).digest('hex');
const base=()=>fs.realpathSync.native(os.tmpdir());
function parse(args) {
  if(!args.length || args.length===1 && args[0]==='--help') return null;
  const [mode,dir,url,commit]=args;
  if(mode==='--check' && args.length===3) {
    assert.equal(path.dirname(dir),base());
    assert.match(path.basename(dir),/^ad-public-window-[\w-]{6}$/);
    return {check:dir,receipt:path.resolve(url)};
  }
  assert.ok(args.length===4 && ['--read','--read-standard'].includes(mode) && path.isAbsolute(dir) && /^[0-9a-f]{40}$/.test(commit),usage);
  assert.equal(path.dirname(dir),base());
  assert.match(path.basename(dir),/^ad-public-events-[\w-]{6}$/);
  const scope=pull(['--read',url]);
  return {dir,scope,commit,...(mode==='--read-standard'?{standard:true}:{})};
}

function version() {
  const files=[__filename,path.join(__dirname,'fixtures/public-window.cjs'),
    path.join(__dirname,'../scripts/verify-public-pr.cjs')];
  return sha(JSON.stringify([source(),...files.map(file=>sha(bytes(file)))]));
}
function verifyFolder(dir) {
  const id=stamp(dir);
  assert.deepEqual(fs.readdirSync(dir),['.git']);
  const folder=path.join(dir,'.git');
  const entries=[];
  function visit(root) {
    for(const name of fs.readdirSync(root).sort()) {
      const file=path.join(root,name),stat=fs.lstatSync(file);
      assert.ok(!stat.isSymbolicLink() && entries.length<300 && path.relative(folder,file).split(path.sep).length<10);
      if(stat.isDirectory()) {stamp(file);visit(file);}
      else entries.push([path.relative(folder,file),sha(bytes(file))]);
    }
  }
  stamp(folder);visit(folder);
  return sha(JSON.stringify([id,entries]));
}

function verifyCycle(result,config) {
  assert.equal(result.phase,'live-public-window');
  if(config.standard) {
    assert.equal(config.viewVersion,2);
    assert.equal(result.policyMode,'public-only');
    assert.equal(result.accountSync,false);
    assert.equal(result.initiallyDisabled,true);
    if(config.bannerProof===1) {
      assert.deepEqual(result.banner,{count:result.total,high:result.events['failed-check'],
        otherProjectHidden:true,visible:true,consumed:true});
    }
  } else assert.notEqual(result.policyMode,'public-only');
  assert.equal(result.version,config.version);
  assert.equal(result.project,config.original);
  assert.equal(result.display,config.display);
  assert.equal(result.repository,sha(config.scope.repository));
  assert.equal(result.commit,sha(config.commit));
  assert.equal(result.number,config.scope.prNumber);
  assert.ok([result.opened,result.synced,result.finished].every(at=>Number.isSafeInteger(at) && at>0));
  assert.ok(result.opened<=result.synced && result.synced<=result.finished && result.finished<=Date.now());
  assert.equal(result.reset,true);
  for(const key of ['dispatches','accounts','blocked']) assert.equal(result[key],0);
  assert.equal(result.notices,1);
  const {requests,events}=result;
  assert.ok(Array.isArray(requests) && requests.length<=14);
  assert.equal(requests.length,result.reads);
  let index=0;
  const take=(type,page=1)=>assert.deepEqual(requests[index++],{type,page,status:200});
  take('pr');take('pr');take('check-runs');take('statuses');
  const kinds=['failed-check','pr-comment','review-comment','issue'];
  assert.deepEqual(Object.keys(events).sort(),[...kinds].sort());
  if(config.viewVersion===2) assert.deepEqual(Object.keys(result.pages).sort(),[...kinds].sort());
  for(const rule of kinds) {
    let pages=0;
    if(rule!=='failed-check') {
      do {take(rule,++pages);} while(requests[index]?.type===rule);
      assert.ok(pages<=3);
    }
    assert.ok(Number.isSafeInteger(events[rule]) && events[rule]>=0 && events[rule]<=(pages?pages*30:100));
    if(config.viewVersion===2) {
      assert.equal(result.pages[rule].count,Math.ceil(events[rule]/20) || 1);
      assert.match(result.pages[rule].ids,/^[0-9a-f]{64}$/);
    }
  }
  take('pr');
  assert.equal(index,requests.length);
  assert.equal(result.total,Object.values(events).reduce((a,b)=>a+b,0));
  assert.ok(result.total>0 && result.total<=300);
}

function verifyDatabase(db,config,result) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  assert.equal(db.prepare('SELECT count(*) n FROM threads').get().n,0);
  const policies=db.prepare('SELECT enabled,nextAt,project,body FROM event_policy_v1').all();
  assert.equal(policies.length,1);
  const [policy]=policies,settings=JSON.parse(policy.body);
  assert.equal(policy.project,config.dir);
  assert.ok(policy.enabled===0 && policy.nextAt===0 && !settings.publicPull && !settings.account);
  assert.deepEqual(settings.repositories,[]);
  const pending=db.prepare(`SELECT e.id,e.project,e.rule,e.remoteId,e.repository,e.commitId,e.prNumber,e.priority,
    e.state,e.taskThreadId,e.taskRunId,n.revision AS noticed,e.revision FROM event_inbox_v1 e
    LEFT JOIN event_notices_v1 n ON n.eventId=e.id AND n.revision=e.revision`).all();
  assert.equal(pending.length,result.total);
  assert.equal(db.prepare('SELECT count(*) n FROM event_notices_v1').get().n,result.total);
  const ids=new Set(),seen=new Set();
  for(const entry of pending) {
    assert.ok(entry.project===config.dir && entry.repository===config.scope.repository &&
      entry.commitId===config.commit && entry.prNumber===config.scope.prNumber);
    assert.ok(entry.state==='pending' && !entry.taskThreadId && !entry.taskRunId);
    assert.equal(entry.priority,entry.rule==='failed-check'?'high':'normal');
    assert.ok(entry.remoteId && entry.id && entry.noticed===entry.revision && /^[0-9a-f]{64}$/.test(entry.revision));
    ids.add(entry.id);
    seen.add(entry.rule+'/'+entry.remoteId);
  }
  assert.equal(ids.size,result.total);
  assert.equal(seen.size,result.total);
  for(const [kind,count] of Object.entries(result.events)) {
    const group=pending.filter(row=>row.rule===kind).map(row=>row.id);
    assert.equal(group.length,count);
    if(config.viewVersion===2) assert.equal(result.pages[kind].ids,sha(JSON.stringify(group.sort())));
  }
}

function inspect(work) {
  const config=JSON.parse(bytes(path.join(work,'config.json'),4096));
  assert.equal(stamp(work),config.id);
  const profile=path.join(work,'profile');
  assert.equal(stamp(profile),config.profile);
  const parsed=parse(['--read',config.dir,config.scope.url,config.commit]);
  assert.deepEqual(parsed.scope,config.scope);
  assert.equal(verifyFolder(config.dir),config.original);
  const result=JSON.parse(bytes(path.join(work,'result.json'),32000));
  verifyCycle(result,config);
  const {DatabaseSync}=require('node:sqlite');
  const file=path.join(profile,'workspace.sqlite');
  for(const suffix of ['','-wal','-shm','-journal']) {
    const name=file+suffix;
    if(suffix && !fs.existsSync(name)) continue;
    const stat=fs.lstatSync(name);
    assert.ok(stat.isFile() && stat.nlink===1 && fs.realpathSync.native(name)===name);
  }
  const db=new DatabaseSync(file,{readOnly:true});
  try {verifyDatabase(db,config,result);} finally {db.close();}
  const body={...result,integrity:true,closed:true,readOnlyProject:true};
  return {body,sha256:sha(JSON.stringify(body))};
}
async function main(input) {
  if(!input) return console.log(usage);
  if(input.check) {
    const checked=inspect(input.check);
    assert.deepEqual(JSON.parse(bytes(input.receipt,32000)),checked);
    const sameSource=version()===checked.body.version;
    console.log(JSON.stringify({status:sameSource?'matched':'historical',sameSource,sha256:checked.sha256,
      number:checked.body.number,events:checked.body.events,reads:checked.body.reads}));
    if(!sameSource) process.exitCode=2;
    return;
  }
  assert.equal(process.platform,'win32');
  const {displayId:display,preserveFocus}=parseDisplayConfig();
  assert.ok(Number.isInteger(display) && preserveFocus,'请选择副屏并启用不激活模式。');
  const original=verifyFolder(input.dir);
  const work=fs.mkdtempSync(path.join(base(),'ad-public-window-'));
  const profile=path.join(work,'profile'),home=path.join(work,'home');
  for(const dir of [profile,home]) fs.mkdirSync(dir);
  const config={...input,display,viewVersion:2,version:version(),original,id:stamp(work),profile:stamp(profile),home:stamp(home)};
  if(input.standard) config.bannerProof=1;
  const raw=JSON.stringify(config);
  fs.writeFileSync(path.join(work,'config.json'),raw,{flag:'wx'});
  const env={...require('./soak-workbench-night.cjs').environment(work,profile,display),
    GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:''};
  // Select the event reader independently of the long-goal build default.
  if(input.standard) delete env.AGENTDECK_RELAY_TRIAL;
  else env.AGENTDECK_RELAY_TRIAL='1';
  console.error('临时核对目录 '+path.basename(work));
  try {
    await promisify(execFile)(require('electron'),[path.join(__dirname,'fixtures/public-window.cjs'),
      '--user-data-dir='+profile,'--watch-proof='+sha(raw)],{windowsHide:true,timeout:120000,env});
  } catch(error) {
    // Only report the named local step. The window may contain public text.
    const phase=/PHASE [a-z-]{1,48} at \d+ counts \d+\/\d+\/\d+\/\d+/g;
    console.error(String(error.stderr || '').match(phase)?.at(-1) || '窗口未进入验收');
    throw Error('窗口未完成，保留隔离现场。');
  }
  assert.equal(stamp(work),config.id);
  assert.equal(stamp(profile),config.profile);
  assert.equal(version(),config.version);
  assert.equal(verifyFolder(input.dir),original);
  assert.equal(sha(bytes(path.join(work,'config.json'),4096)),sha(raw));
  console.log(JSON.stringify(inspect(work),null,2));
}
if(require.main===module) main(parse(process.argv.slice(2))).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={parse,version,verifyFolder,sha,verifyCycle,verifyDatabase,inspect};
