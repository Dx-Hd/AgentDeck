'use strict';

// The parent never requests power or creates a desktop rule. Only the
// isolated, foreground UI can start the three bounded native requests.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {parse,environment,inventory,signature,clean}=require('./soak-workbench-night.cjs');
const {waitForExit}=require('./fixtures/night-shutdown.cjs');
const {beijing,digest}=require('./fixtures/overnight-goal-record.cjs');
const proof=require('./fixtures/desktop-night-proof.cjs');
const {schedule,phases,standard,check,checkExit,checkClosed}=require('./fixtures/night-power-evidence.cjs');
const usage='node desktop/tests/soak-night-power.cjs --quick | --overnight | --check <日志目录>';
const name=index=>'power-'+String(index).padStart(3,'0');

function version() {
  const files=[__filename,require.resolve('./fixtures/night-power-window.cjs'),require.resolve('./fixtures/night-power-evidence.cjs')];
  return digest(JSON.stringify([proof.source(),...files.map(file=>digest(proof.bytes(file)))]));
}

function settings(root) {
  const id=proof.rootId(root),meta=proof.read(root,'power-open');
  const {kind,source,runtime,display,plan}=meta.body;
  assert.equal(meta.body.id,id);
  assert.equal(kind,'night-power-v1');
  standard(runtime);
  proof.verifyRuntime('resident',runtime);
  assert.ok(Number.isSafeInteger(display));
  assert.deepEqual(plan,schedule(plan.start,plan.mode));
  assert.equal(source,version(),'请使用实际受测的接电观测版本复核。');
  return meta;
}

// Publish a complete file without replacing earlier evidence. A concurrent
// --check can see only the finished prefix of the observation chain.
function publish(root,label,body) {
  const staged=label+'.pending',id=proof.rootId(root);
  const from=path.join(root,staged+'.json'),to=path.join(root,label+'.json');
  assert.ok(!fs.existsSync(to),'同一观测不能再次写入。');
  const sha=proof.save(root,staged,body);
  assert.equal(proof.rootId(root),id);
  fs.linkSync(from,to);
  const a=fs.lstatSync(from,{bigint:true}),b=fs.lstatSync(to,{bigint:true});
  assert.ok(a.isFile() && b.isFile() && b.nlink===2n && a.dev===b.dev && a.ino===b.ino);
  fs.unlinkSync(from);
  assert.equal(proof.read(root,label).sha256,sha);
  return sha;
}

function record(root,index,previous,row) {
  assert.ok(Number.isInteger(index) && index>=0 && index<1000);
  proof.rootId(root);
  assert.equal(proof.read(root,index?name(index-1):'power-open').sha256,previous);
  return publish(root,name(index),{index,previous,row});
}

function ledger(root,meta) {
  assert.equal(proof.rootId(root),meta.body.id);
  const files=fs.readdirSync(root),rows=[];
  const published=file=>files.includes(file+'.json') && !files.includes(file+'.pending.json');
  const complete=published('power-closed');
  if(complete) assert.ok(!files.some(file=>file.endsWith('.pending.json')));
  let previous=meta.sha256;
  for(let index=0;index<phases(meta.body.plan).length && published(name(index));index++) {
    const entry=proof.read(root,name(index));
    assert.equal(entry.body.index,index);
    assert.equal(entry.body.previous,previous);
    rows.push(entry.body.row);
    previous=entry.sha256;
  }
  assert.deepEqual(files.filter(file=>/^power-\d+\.json$/.test(file) && published(file.slice(0,-5))).sort(),
    rows.map((_,i)=>name(i)+'.json'));
  return {rows,previous,complete};
}

function observations(root,meta,finished=false) {
  const {plan,runtime,display}=meta.body;
  const log=ledger(root,meta);
  const summary=check(plan,log.rows,{runtime,display,complete:finished || log.complete});
  if(summary.image) {
    const png=proof.bytes(path.join(root,'power.png'),8*1024*1024);
    assert.equal(digest(png),summary.image);
    assert.equal(png.subarray(0,16).toString('hex'),'89504e470d0a1a0a0000000d49484452');
    assert.ok(png.readUInt32BE(16)>=700 && png.readUInt32BE(20)>=500);
    assert.equal(png.subarray(-12).toString('hex'),'0000000049454e44ae426082');
  }
  const now=Date.now();
  assert.ok(plan.start<=now && log.rows.every(row=>row.at<=now));
  return {...log,summary,now};
}

function shutdown(root,previous,rows,latest) {
  const exit=proof.read(root,'power-exit');
  checkExit(exit.body,previous,rows,latest);
  return exit.sha256;
}

function inspect(root) {
  const meta=settings(root),{plan,runtime,display,source}=meta.body;
  const {rows,previous,complete,summary,now}=observations(root,meta);
  const state={source,displayRole:proof.displayRole(meta.body.displayRole ?? 'secondary'),runtime,display,mode:plan.mode,until:beijing(plan.until),...summary,
    status:now>plan.deadline?'incomplete':'open',overnightVerified:false};
  if(!complete) return state;
  const {body,sha256}=proof.read(root,'power-closed');
  checkClosed(body,plan,summary,previous,shutdown(root,previous,rows,body.at),now);
  assert.ok(!fs.existsSync(path.join(root,'lab')));
  const overnight=plan.mode==='overnight';
  return {...state,sha256,exitCode:body.exitCode,integrity:body.integrity,threads:body.threads,rules:body.rules,
    calls:body.calls,projectUnchanged:body.projectUnchanged,shutdown:body.shutdown,
    status:overnight?'overnight-observed':'quick-only',overnightVerified:overnight};
}

function database(profile,project) {
  const file=path.join(profile,'workspace.sqlite');
  for(const name of [file,file+'-wal',file+'-shm']) {
    const stat=fs.lstatSync(name,{throwIfNoEntry:false});
    if(!stat && name!==file) continue;
    assert.ok(stat?.isFile() && stat.nlink===1 && fs.realpathSync.native(name)===name);
  }
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    const get=db.prepare('SELECT body FROM settings WHERE key=?');
    assert.equal(JSON.parse(get.get('project').body),project);
    const rules=JSON.parse(get.get('automations.v1')?.body ?? '[]');
    assert.deepEqual(rules,[]);
    const counts={integrity:db.prepare('PRAGMA integrity_check').get().integrity_check,
      foreignKeys:db.prepare('PRAGMA foreign_key_check').all().length,
      threads:db.prepare('SELECT COUNT(*) AS n FROM threads').get().n,
      streams:db.prepare('SELECT COUNT(*) AS n FROM thread_stream_v1').get().n,rules:rules.length};
    assert.deepEqual(counts,{integrity:'ok',foreignKeys:0,threads:0,streams:0,rules:0});
    return counts;
  } finally {db.close();}
}

async function launch(root,meta,signal) {
  const {lab,profile}=proof.fixture(root,meta);
  const env=environment(lab,profile,meta.body.display,'resident');
  assert.equal(env.AGENTDECK_RELAY_TRIAL,undefined);
  const timeout=meta.body.plan.deadline-Date.now();
  assert.ok(timeout>0);
  const args=[require.resolve('./fixtures/night-power-window.cjs'),'--user-data-dir='+profile,'--power-proof='+meta.sha256];
  const child=spawn(require('electron'),args,{stdio:['ignore','pipe','pipe'],windowsHide:true,env,signal,timeout});
  return {pid:child.pid,exitCode:await waitForExit(child,'接电观测')};
}

async function exercise(mode,signal) {
  assert.equal(process.platform,'win32');
  const runtime=proof.runtime('resident');
  standard(runtime);
  const {displayId:display,preserveFocus}=require('./fixtures/windows-ui-display.cjs').parseDisplayConfig();
  assert.ok(preserveFocus && Number.isSafeInteger(display),'请先指定非激活测试屏幕。');
  const source=version(),clock=performance.now(),plan=schedule(Date.now(),mode);
  if(mode==='overnight') for(const at of [plan.start,plan.until]) assert.equal(new Date(at).getTimezoneOffset(),-480);
  const temp=fs.realpathSync.native(os.tmpdir());
  assert.match(temp,/^[a-z]:\\/i);
  const root=fs.mkdtempSync(path.join(temp,'ad-night-window-')),id=proof.rootId(root),folders={};
  for(const sub of ['lab','lab/home','lab/profile','lab/project']) {
    const entry=path.join(root,sub);
    fs.mkdirSync(entry);
    folders[path.basename(entry)]=proof.stamp(entry);
  }
  const project=path.join(root,'lab/project');
  fs.writeFileSync(path.join(project,'search.js'),proof.original,{flag:'wx'});
  fs.writeFileSync(path.join(project,'search.test.cjs'),proof.check,{flag:'wx'});
  publish(root,'power-open',{displayRole:proof.displayRole(),kind:'night-power-v1',id,source,plan,folders,runtime,display});
  console.log('接电观测记录 '+root+'\n北京时间结束保持运行 '+beijing(plan.until)+'，中间采样 '+plan.due.length+' 次');
  const meta=settings(root),result=await launch(root,meta,signal);
  assert.equal(settings(root).sha256,meta.sha256);
  const {rows,previous,summary,now}=observations(root,meta,true);
  assert.equal(summary.pid,result.pid);
  const exit=shutdown(root,previous,rows,now);
  const fixture=proof.fixture(root,meta);
  const counts=database(fixture.profile,fixture.project);
  const body={previous,shutdown:exit,...result,...counts,calls:rows.at(-1).calls,projectUnchanged:true,image:summary.image};
  const stamp=()=>({...body,at:Date.now(),elapsedMs:Math.round(performance.now()-clock)});
  checkClosed(stamp(),plan,summary,previous,exit,Date.now());
  signal.throwIfAborted();
  clean(root,meta,signature(inventory(root,meta)));
  const closed=stamp();
  checkClosed(closed,plan,summary,previous,exit,Date.now());
  publish(root,'power-closed',closed);
  return inspect(root);
}

async function main(args) {
  let options;
  try {options=parse(args);} catch {throw Error(usage);}
  if(options.mode==='help') return console.log(usage);
  const controller=new AbortController(),stop=()=>controller.abort();
  process.once('SIGINT',stop);
  try {
    const result=options.mode==='check'?inspect(options.root):await exercise(options.mode,controller.signal);
    console.log(JSON.stringify(result,null,2));
    if(result.status==='open' || result.status==='incomplete') process.exitCode=2;
  } finally {process.off('SIGINT',stop);}
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{console.error(error.stack);process.exitCode=1;});
module.exports={settings,record,ledger,inspect,database};
