'use strict';

// A bounded, isolated UI exercise. One Windows process stays open through
// every sample. It creates no login entry, timer rule or external request.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {spawn}=require('node:child_process');
const {beijing,digest}=require('./fixtures/overnight-goal-record.cjs');
const {parse,environment,inventory,signature,clean}=require('./soak-workbench-night.cjs');
const proof=require('./fixtures/desktop-night-proof.cjs');
const {waitForExit}=require('./fixtures/night-shutdown.cjs');
const {schedule,check}=require('./fixtures/resident-evidence.cjs');
const usage='node desktop/tests/soak-workbench-resident.cjs --quick | --overnight | --check <日志目录>';
const name=i=>'resident-'+String(i).padStart(3,'0');
const request=i=>'@开发工程师 请只读核对本轮编号 '+(i+1)+'，不要修改文件。禁止二次委派。';
const answer=i=>'本机模拟核对完成 · '+(i+1);

function assertDue(plan,index,first,at) {
  assert.ok(Number.isInteger(index) && index>=0 && index<plan.count);
  const due=first+index*plan.intervalMs;
  const allowance=plan.mode==='quick'?(index?3000:20000):90000;
  assert.ok(at>=due && at<=due+allowance && at<plan.deadline,'错过观测窗口，不补发。');
}

// Write and read back the whole record before publishing without replacement.
// A reader that saw the staging name uses the already published prefix.
function publish(root,label,body) {
  assert.match(label,/^resident-(?:open|closed|\d{3})$/u);
  const id=proof.rootId(root),staged=label+'.pending';
  const from=path.join(root,staged+'.json'),to=path.join(root,label+'.json');
  assert.ok(!fs.existsSync(to),'观测记录已存在，不能覆盖。');
  const sha=proof.save(root,staged,body);
  assert.equal(proof.rootId(root),id);
  fs.linkSync(from,to);
  const before=fs.lstatSync(from,{bigint:true}),after=fs.lstatSync(to,{bigint:true});
  assert.ok(before.isFile() && after.isFile() && before.ino===after.ino && before.dev===after.dev && after.nlink===2n);
  fs.unlinkSync(from);
  assert.equal(proof.read(root,label).sha256,sha);
  return sha;
}

function version() {
  const inputs=[__filename,require.resolve('./fixtures/resident-evidence.cjs'),require.resolve('./fixtures/resident-window.cjs')];
  return digest(JSON.stringify([proof.source(),...inputs.map(file=>digest(proof.bytes(file)))]));
}

function settings(root) {
  const id=proof.rootId(root),record=proof.read(root,'resident-open');
  const {kind,plan,display,source}=record.body;
  assert.equal(id,record.body.id);
  assert.equal(kind,'resident-v1');
  proof.verifyRuntime('resident',record.body.runtime);
  assert.equal(source,version(),'须在实际观测版本中核对驻留记录。');
  assert.ok(Number.isSafeInteger(display));
  assert.deepEqual(plan,schedule(plan.start,plan.mode));
  return record;
}

function verifyTask(thread,row,project) {
  assert.equal(thread?.id,row.threadId);
  assert.equal(thread.project,project);
  assert.equal(thread.runs.length,1);
  const [run]=thread.runs;
  assert.equal(run.prompt,request(row.index));
  assert.equal(run.state,'completed');
  assert.equal(run.reviewOnly,true);
  assert.equal(run.noDelegation,true);
  assert.equal(run.id,row.runId);
  assert.equal(run.steps.length,1);
  const [step]=run.steps;
  assert.equal(step.id,row.stepId);
  assert.equal(step.roleId,'developer');
  assert.equal(step.access,'read');
  assert.equal(step.state,'completed');
  assert.equal(step.attempt,1);
  assert.equal(step.output,answer(row.index));
  assert.ok(row.at<=run.createdAt && run.createdAt<=step.startedAt && step.startedAt<=step.finishedAt &&
    step.finishedAt<=run.finishedAt && run.finishedAt<=row.finishedAt,'任务时间与观测不一致');
}

function ledger(root,meta) {
  const rows=[],entries=new Set(fs.readdirSync(root));
  const published=label=>entries.has(label+'.json') && !entries.has(label+'.pending.json');
  let previous=meta.sha256;
  for(let index=0;index<meta.body.plan.count;index++) {
    if(!published(name(index))) break;
    const record=proof.read(root,name(index));
    assert.equal(record.body.previous,previous);
    previous=record.sha256;
    rows.push(record.body.row);
  }
  const files=[...entries].filter(file=>/^resident-\d+\.json$/u.test(file) && published(file.slice(0,-5))).sort();
  assert.deepEqual(files,rows.map((_,index)=>name(index)+'.json'));
  return {rows,previous,complete:published('resident-closed')};
}

function inspect(root) {
  const meta=settings(root),{plan,display,source}=meta.body;
  const {rows,previous,complete}=ledger(root,meta);
  for(const row of rows) proof.verifyRuntime('resident',row.runtime);
  const resources=check(plan,rows,{complete,display});
  const now=Date.now();
  assert.ok(plan.start<=now && rows.every(row=>row.finishedAt<=now));
  const state={source,displayRole:proof.displayRole(meta.body.displayRole ?? 'secondary'),mode:plan.mode,observed:rows.length,planned:plan.count,display,runtime:meta.body.runtime,
    first:rows.length?beijing(rows[0].at):null,last:rows.length?beijing(rows.at(-1).finishedAt):null,
    provider:'simulated',resources,status:now>plan.deadline?'incomplete':'open'};
  if(!complete) return state;
  const {body,sha256}=proof.read(root,'resident-closed');
  assert.equal(body.previous,previous);
  assert.equal(body.exitCode,0);
  assert.equal(body.integrity,'ok');
  assert.equal(body.foreignKeys,0);
  assert.equal(body.threads,plan.count);
  assert.equal(body.projectUnchanged,true);
  assert.ok(Number.isSafeInteger(body.at) && body.at>=rows.at(-1).finishedAt && body.at<=plan.deadline && body.at<=now);
  assert.equal(body.shutdown,proof.verifyShutdown(root,'resident',previous,rows[0].pid,rows.at(-1).finishedAt,body.at));
  assert.ok(!fs.existsSync(path.join(root,'lab')));
  return {...state,sha256,pid:rows[0].pid,rendererPid:rows[0].rendererPid,
    status:plan.mode==='overnight'?'overnight-observed':'quick-only'};
}

function launch(root,meta,signal) {
  const {lab,profile}=proof.fixture(root,meta);
  const env=environment(lab,profile,meta.body.display,'resident');
  assert.equal(env.AGENTDECK_RELAY_TRIAL,undefined);
  const timeout=meta.body.plan.deadline-Date.now();
  assert.ok(timeout>0);
  const args=[require.resolve('./fixtures/resident-window.cjs'),'--user-data-dir='+profile,'--resident-proof='+meta.sha256];
  const child=spawn(require('electron'),args,{stdio:['ignore','pipe','pipe'],windowsHide:true,env,signal,timeout});
  return waitForExit(child,'驻留');
}

async function exercise(mode,signal) {
  assert.equal(process.platform,'win32');
  const {displayId:display,preserveFocus}=require('./fixtures/windows-ui-display.cjs').parseDisplayConfig();
  assert.ok(preserveFocus && Number.isSafeInteger(display),'需要非激活测试屏幕配置。');
  if(mode==='overnight') assert.equal(new Date().getTimezoneOffset(),-480);
  const plan=schedule(Date.now(),mode);
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-night-window-'));
  const id=proof.rootId(root),folders={};
  for(const sub of ['lab','lab/home','lab/profile','lab/project']) {
    const entry=path.join(root,sub);
    fs.mkdirSync(entry);
    folders[path.basename(entry)]=proof.stamp(entry);
  }
  const project=path.join(root,'lab/project');
  fs.writeFileSync(path.join(project,'search.js'),proof.original,{flag:'wx'});
  fs.writeFileSync(path.join(project,'search.test.cjs'),proof.check,{flag:'wx'});
  publish(root,'resident-open',{displayRole:proof.displayRole(),kind:'resident-v1',id,folders,display,source:version(),plan,runtime:proof.runtime('resident')});
  console.log('工作台驻留记录 '+root+'\n观测 '+plan.count+' 次，北京时间截止 '+beijing(plan.deadline));
  const meta=settings(root),exitCode=await launch(root,meta,signal);
  assert.equal(settings(root).sha256,meta.sha256);
  const {rows,previous}=ledger(root,meta);
  for(const row of rows) proof.verifyRuntime('resident',row.runtime);
  check(plan,rows,{display,complete:true});
  const shutdown=proof.verifyShutdown(root,'resident',previous,rows[0].pid,rows.at(-1).finishedAt,Date.now());
  const {profile}=proof.fixture(root,meta);
  const dbFile=path.join(profile,'workspace.sqlite');
  assert.equal(fs.realpathSync.native(dbFile),dbFile);
  assert.equal(fs.statSync(dbFile).nlink,1);
  const db=new DatabaseSync(dbFile,{readOnly:true});
  let integrity,foreignKeys,threads;
  try {
    integrity=db.prepare('PRAGMA integrity_check').get().integrity_check;
    foreignKeys=db.prepare('PRAGMA foreign_key_check').all().length;
    threads=db.prepare('SELECT COUNT(*) AS n FROM threads').get().n;
    assert.equal(integrity,'ok');
    assert.equal(foreignKeys,0);
    assert.equal(threads,plan.count);
    const get=db.prepare('SELECT body FROM threads WHERE id=?');
    for(const row of rows) verifyTask(JSON.parse(get.get(row.threadId).body),row,project);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM thread_stream_v1').get().n,0);
  } finally {db.close();}
  const snapshot=signature(inventory(root,meta));
  clean(root,meta,snapshot);
  publish(root,'resident-closed',{previous,shutdown,exitCode,at:Date.now(),integrity,foreignKeys,threads,projectUnchanged:true});
  return inspect(root);
}

async function main(args) {
  const {mode,root}=parse(args);
  if(mode==='help') return console.log(usage);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.once('SIGINT',stop);
  try {
    const state=mode==='check'?inspect(root):await exercise(mode,controller.signal);
    console.log(JSON.stringify(state,null,2));
    if(state.status==='open' || state.status==='incomplete') process.exitCode=2;
  } finally {process.off('SIGINT',stop);}
}

if(require.main===module) main(process.argv.slice(2)).catch(error=>{console.error(error.stack);process.exitCode=1;});
module.exports={request,answer,settings,name,verifyTask,inspect,assertDue,publish,ledger};
