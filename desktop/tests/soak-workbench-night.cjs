'use strict';

// Local QA only. No OS task, login item or power setting. The ordinary
// AgentDeck timer must deliver the job, and the real report must survive exit.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {DatabaseSync}=require('node:sqlite');
const {identity,beijing,digest}=require('./fixtures/overnight-goal-record.cjs');
const proof=require('./fixtures/desktop-night-proof.cjs');
const {waitForExit}=require('./fixtures/night-shutdown.cjs');
const usage='node desktop/tests/soak-workbench-night.cjs --quick | --overnight | --check <日志目录>';

function parse(args) {
  if(!args.length || args.length===1 && args[0]==='--help') return {mode:'help'};
  if(args.length===2 && args[0]==='--check' && args[1] && !args[1].startsWith('-'))
    return {mode:'check',root:path.resolve(args[1])};
  if(args.length===1 && ['--quick','--overnight'].includes(args[0])) return {mode:args[0].slice(2)};
  throw Error(usage);
}

function inventory(root,metadata) {
  const {lab}=proof.fixture(root,metadata),files=[];
  let size=0;
  function visit(file,depth) {
    const stat=fs.lstatSync(file,{bigint:true});
    const directory=stat.isDirectory();
    assert.ok(depth<16 && files.length<2000 && !stat.isSymbolicLink() &&
      (directory || stat.isFile() && stat.nlink===1n) && fs.realpathSync.native(file)===file,
      '独立配置中存在无法核对的项目，保留现场。');
    if(!directory) size+=Number(stat.size);
    assert.ok(size<256*1024*1024);
    files.push({file,id:identity(stat),directory,hash:directory?null:digest(fs.readFileSync(file))});
    if(directory) for(const name of fs.readdirSync(file).sort()) visit(path.join(file,name),depth+1);
  }
  visit(lab,0);
  return files;
}
function signature(rows) {return digest(JSON.stringify(rows));}
function clean(root,metadata,expected) {
  const rows=inventory(root,metadata);
  assert.equal(signature(rows),expected);
  for(const {file,directory,id,hash} of rows.reverse()) {
    assert.equal(fs.realpathSync.native(file),file);
    const stat=fs.lstatSync(file,{bigint:true});
    assert.ok(identity(stat)===id && !stat.isSymbolicLink());
    if(directory) fs.rmdirSync(file);
    else {
      assert.ok(stat.isFile() && stat.nlink===1n && digest(fs.readFileSync(file))===hash);
      fs.unlinkSync(file);
    }
  }
}

function environment(lab,profile,display,entry='scheduled') {
  const home=path.join(lab,'home');
  const keys=/^(?:path|pathext|windir|systemroot|systemdrive|comspec|temp|tmp|programfiles(?:\(x86\))?|programdata|processor_architecture|number_of_processors|lang)$/i;
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>keys.test(key)));
  return {...env,HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,
    NODE_DISABLE_COMPILE_CACHE:'1',AGENTDECK_DATA_DIR:profile,AGENTDECK_SAMPLE_ROOT:path.join(home,'unused-sample'),
    ...(proof.runtime(entry).relayTrial?{AGENTDECK_RELAY_TRIAL:'1'}:{}),
    AGENTDECK_UI_TEST_DISPLAY_ID:String(display),AGENTDECK_UI_TEST_PRESERVE_FOCUS:'1'};
}

async function launch(root,phase,metadata,signal) {
  const {lab,profile}=proof.fixture(root,metadata);
  const {plan,display}=metadata.body;
  const setupBy=plan.mode==='overnight'?plan.wake:plan.due;
  const timeout=Math.min(plan.deadline,phase==='report'?plan.deadline:phase==='set'?setupBy:plan.due+5*60000)-Date.now();
  assert.ok(timeout>0);
  const args=[path.join(__dirname,'fixtures/desktop-night-window.cjs'),'--user-data-dir='+profile,
    '--night-phase='+phase,'--night-proof='+metadata.sha256];
  if(phase==='background') args.push('--background');
  const child=spawn(require('electron'),args,{windowsHide:true,stdio:['ignore','pipe','pipe'],
    timeout,signal,env:environment(lab,profile,display)});
  return waitForExit(child,phase);
}

async function exercise(mode,signal) {
  assert.equal(process.platform,'win32');
  const {parseDisplayConfig}=require('./fixtures/windows-ui-display.cjs');
  const {displayId:display,preserveFocus}=parseDisplayConfig();
  assert.ok(Number.isSafeInteger(display) && preserveFocus,'请指定测试屏幕并开启非激活测试。');
  if(mode==='overnight') assert.equal(new Date().getTimezoneOffset(),-480);
  const clock=performance.now(),plan=proof.schedule(Date.now(),mode),version=proof.source();
  const temp=fs.realpathSync.native(os.tmpdir());
  assert.match(temp,/^[a-z]:\\/i);
  const root=fs.mkdtempSync(path.join(temp,'ad-night-window-')),id=proof.rootId(root),lab=path.join(root,'lab');
  console.log('工作台实窗记录 '+root+'\n北京时间到点 '+beijing(plan.due)+'，复查 '+beijing(plan.reopen)+' 以后');
  const folders={};
  for(const item of ['lab','lab/home','lab/profile','lab/project']) {
    const file=path.join(root,item);
    fs.mkdirSync(file);
    folders[path.basename(file)]=proof.stamp(file);
  }
  fs.writeFileSync(path.join(lab,'project','search.js'),proof.original,{flag:'wx'});
  fs.writeFileSync(path.join(lab,'project','search.test.cjs'),proof.check,{flag:'wx'});
  let previous=proof.save(root,'opened',{displayRole:proof.displayRole(),id,plan,version,display,folders,runtime:proof.runtime('scheduled')});
  const metadata=proof.settings(root);
  let snapshot=signature(inventory(root,metadata));
  const exits=[],shutdowns=[];
  for(const phase of proof.phases) {
    const due=phase==='background'?plan.wake:phase==='report'?plan.reopen:plan.start;
    while(Date.now()<due) await delay(due-Date.now(),null,{signal});
    signal.throwIfAborted();
    assert.ok(Math.abs(Date.now()-plan.start-(performance.now()-clock))<60000);
    assert.equal(proof.settings(root).sha256,metadata.sha256);
    assert.equal(signature(inventory(root,metadata)),snapshot,'关闭后的临时工作区有变化。');
    exits.push(await launch(root,phase,metadata,signal));
    const event=proof.read(root,phase);
    assert.equal(event.body.previous,previous);
    assert.equal(event.body.phase,phase);
    proof.verifyRuntime('scheduled',event.body.runtime);
    shutdowns.push(proof.verifyShutdown(root,phase,event.sha256,event.body.pid,event.body.at,Date.now()));
    previous=event.sha256;
    snapshot=signature(inventory(root,metadata));
    console.log(beijing(Date.now())+' '+phase+' 已关闭，提供方模拟调用 '+event.body.calls.length+' 次');
  }
  const {profile}=proof.fixture(root,metadata);
  const file=path.join(profile,'workspace.sqlite');
  assert.ok(fs.lstatSync(file).isFile() && fs.realpathSync.native(file)===file);
  const db=new DatabaseSync(file,{readOnly:true});
  let rule;
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0);
    const report=proof.read(root,'report').body;
    const {execution}=report;
    rule=proof.ruleState(db);
    proof.verifyRule(rule,'closed',plan,report.ruleId,execution,Date.now());
    if(plan.mode==='overnight') assert.deepEqual(rule,report.rule);
    const [row,...others]=db.prepare('SELECT body FROM threads').all();
    assert.deepEqual(others,[]);
    const thread=JSON.parse(row.body);
    assert.equal(thread.id,execution.threadId);
    assert.equal(thread.runs.length,1);
    assert.equal(thread.runs[0].id,execution.runId);
    assert.equal(thread.runs[0].goal.adoptedAt,undefined);
    assert.deepEqual(proof.goalScope(thread.runs[0].goal.config),execution.scope);
    assert.deepEqual(thread.runs[0].verifications.map(({id,exitCode})=>({id,exitCode})),execution.receipts);
  } finally {db.close();}
  assert.equal(proof.settings(root).sha256,metadata.sha256);
  // Opening a WAL database read-only can create transient -shm/-wal files.
  const final=inventory(root,metadata);
  clean(root,metadata,signature(final));
  proof.save(root,'closed',{phase:'closed',at:Date.now(),exits,shutdowns,integrity:'ok',previous,rule,
    elapsedMs:Math.round(performance.now()-clock)});
  return proof.inspect(root);
}
async function main(args) {
  const {mode,root}=parse(args);
  if(mode==='help') return console.log(usage);
  const controller=new AbortController();
  const stop=()=>controller.abort();
  process.once('SIGINT',stop);
  try {
    const state=mode==='check'?proof.inspect(root):await exercise(mode,controller.signal);
    console.log(JSON.stringify(state,null,2));
    if(state.status==='open') process.exitCode=2;
  } finally {process.off('SIGINT',stop);}
}
if(require.main===module) main(process.argv.slice(2)).catch(error=>{console.error(error.message);process.exitCode=1;});
module.exports={parse,environment,inventory,signature,clean};
