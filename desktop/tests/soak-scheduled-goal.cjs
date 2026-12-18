'use strict';

// Local integration test only. The disposable fixture cannot run a system
// scheduler or access a real provider. No clock adjustment or device control.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {inventory,clean,stamp:objectId}=require('./fixtures/overnight-goal-files.cjs');
const {checkReportSection,checkScheduledDetail}=require('./fixtures/overnight-goal-record.cjs');
const {checkRuntime,scopeLine,checkDispatches,checkScheduledExecution}=require('./fixtures/overnight-goal-execution.cjs');
const minute=60000;
const sha=value=>createHash('sha256').update(value).digest('hex');
const rootDir=()=>fs.realpathSync.native(os.tmpdir());
const identity=dir=>{
  const st=fs.lstatSync(dir,{bigint:true});
  assert.ok(st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync.native(dir)===dir);
  return sha([st.dev,st.ino,st.birthtimeNs].join('-'));
};
const usage='node desktop/tests/soak-scheduled-goal.cjs --quick | --overnight | --check <日志目录>';
function planAt(now,mode) {
  assert.ok(['quick','overnight'].includes(mode) && Number.isSafeInteger(now) && now>0 && Number.isFinite(new Date(now).getTime()));
  const first=mode==='quick'?Math.ceil((now+15000)/minute)*minute:
    (Math.floor((now+480*minute)/(1440*minute))+1)*1440*minute-480*minute+15*minute;
  const second=first+(mode==='quick'?1:380)*minute;
  // The two daily rules must *both* point to tomorrow at creation time.
  if(mode==='overnight') assert.ok(now>second-1440*minute && first-now>15*minute,
    '请在北京时间当天 06:35 之后、跨日前开始，避免误触当日的计划。');
  return {mode,start:now,due:[first,second],deadline:second+6*minute};
}
function version() {
  const desktop=path.join(__dirname,'..');
  const files=['../package.json','tests/soak-scheduled-goal.cjs','tests/fixtures/scheduled-goal-station.cjs',
    'tests/fixtures/long-goal.cjs','tests/fixtures/overnight-goal-files.cjs','tests/fixtures/overnight-goal-record.cjs',
    'tests/fixtures/overnight-goal-execution.cjs',
    'core/windows-job/AgentDeck.ProjectJob.exe','core/windows-job/ProjectJob.cs',
    ...fs.readdirSync(path.join(desktop,'core'),{recursive:true}).filter(name=>name.endsWith('.cjs')).map(name=>'core/'+name.replaceAll('\\','/'))];
  return sha(JSON.stringify(files.sort().map(file=>[file,sha(fs.readFileSync(path.join(desktop,file)))])));
}
function folder(dir) {
  assert.equal(path.dirname(dir),rootDir());
  assert.match(path.basename(dir),/^ad-timed-check-[\w-]{6}$/);
  return identity(dir);
}
function read(dir,name) {
  const file=path.join(dir,name),stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.size<1024*1024);
  return fs.readFileSync(file,'utf8');
}
function journal(dir) {
  const id=folder(dir);
  return (event,fields={})=>{
    assert.equal(folder(dir),id);
    const file=path.join(dir,'trace.ndjson');
    const previous=event==='started'?null:sha(read(dir,'trace.ndjson'));
    const row={event,at:Date.now(),pid:process.pid,...fields,previous};
    fs.appendFileSync(file,JSON.stringify(row)+'\n',{flag:previous?'a':'wx',encoding:'utf8',flush:true});
  };
}

function checkExecution(plan,{armed,sent,recovered,completed,rechecked,verified}) {
  checkRuntime(armed.scope,'Automations.start');
  assert.equal(armed.ruleIds.length,2);
  assert.notEqual(armed.ruleIds[0],armed.ruleIds[1]);
  for(const id of armed.ruleIds) assert.ok(typeof id==='string' && id);
  for(const row of [recovered,rechecked]) {
    assert.deepEqual(row.scope,armed.scope);
    assert.deepEqual(row.dispatches,[]);
  }
  assert.deepEqual(verified.dispatches,[]);
  checkScheduledExecution(recovered,plan,0,armed.ruleIds[0]);
  checkScheduledExecution(completed,plan,1,armed.ruleIds[1]);
  assert.deepEqual(rechecked.execution,recovered.execution);
  assert.deepEqual(verified.execution,completed.execution);
  const before=structuredClone(recovered.execution);
  const review=before.actions.at(-1);
  assert.equal(review.id,sent.action);
  assert.ok(review.dispatchedAt<=sent.at && sent.at<=review.finishedAt);
  review.state='running';
  delete review.finishedAt;
  assert.deepEqual(sent.execution,before);
  for(const [row,run] of [[sent,recovered.execution],[completed,completed.execution]]) {
    checkDispatches(row.dispatches,[run]);
    assert.deepEqual(row.dispatches.map(call=>call.kind),row.calls);
    assert.ok(row.dispatches.every(call=>call.at<=row.at));
  }
}

function checkReports(plan,{armed,sent,recovered,completed,rechecked,verified},markdown) {
  checkExecution(plan,{armed,sent,recovered,completed,rechecked,verified});
  const project={file:'title.txt',before:'待办',after:'完成'};
  for(const {detail} of [recovered,rechecked]) {
    checkScheduledDetail(detail,{...project,runId:sent.run,at:plan.due[0],ruleName:'中断后核对',
      receipts:[{id:sent.receipt,exitCode:0}],interrupted:true});
    assert.equal(detail.receipts[0],sent.receiptHash);
    assert.equal(detail.endsAt,Math.min(plan.deadline,sent.created+30*minute));
  }
  // The original review and test must survive both restarts. The first
  // report's *current* advice changes once its 30-minute limit passes.
  const fixed=({phase,todo,next,...record})=>record;
  assert.deepEqual(fixed(rechecked.detail),fixed(recovered.detail));
  if(plan.mode==='overnight') {
    assert.ok(rechecked.at>=rechecked.detail.endsAt);
    assert.match(rechecked.detail.phase,/已截止/);
    assert.match(rechecked.detail.todo[0],/已截止/);
    assert.match(rechecked.detail.next,/取消/);
  }
  const receipts=completed.receipts.map(([id,exitCode])=>({id,exitCode}));
  assert.deepEqual(verified.detail,completed.detail);
  assert.notEqual(verified.detail.threadId,rechecked.detail.threadId);
  checkScheduledDetail(verified.detail,{...project,runId:completed.run,at:plan.due[1],ruleName:'独立后续任务',receipts});
  assert.equal(verified.detail.endsAt,plan.deadline);
  assert.deepEqual(verified.detail.rounds[0].failed,['answer','regression']);
  const sections=markdown.split('## 持续目标报告');
  assert.equal(sections.length,3);
  assert.ok(sections[0].split(/\r?\n/).includes(scopeLine(armed.scope)));
  checkReportSection(sections[1],rechecked.detail);
  checkReportSection(sections[2],verified.detail);
}

function inspect(dir) {
  dir=path.resolve(dir);
  const id=folder(dir),source=version();
  const raw=read(dir,'trace.ndjson');
  assert.ok(raw.endsWith('\n'));
  let prefix='';
  const rows=raw.slice(0,-1).split('\n').map(line=>{
    const row=JSON.parse(line);
    assert.equal(row.previous,prefix?sha(prefix):null);
    prefix+=line+'\n';
    return row;
  });
  const order=['started','armed','sent','interrupted','recovered','completed','rechecked','verified','closed'];
  assert.deepEqual(rows.map(row=>row.event),order.slice(0,rows.length));
  const [start,armed,sent,exited,recovered,completed,rechecked,verified,closed]=rows;
  assert.equal(start.source,source);
  assert.equal(start.id,id);
  const plan=planAt(start.plan.start,start.plan.mode);
  assert.deepEqual(start.plan,plan);
  assert.ok(rows.every((row,i)=>Number.isSafeInteger(row.pid) && row.pid>0 && Number.isSafeInteger(row.at) && row.at>=plan.start && row.at<=plan.deadline &&
    (!i || row.at>=rows[i-1].at)));
  const base={source,mode:plan.mode,due:plan.due,events:rows.length,latest:rows.at(-1).event,sha256:sha(raw)};
  if(verified) checkReports(plan,{armed,sent,recovered,completed,rechecked,verified},read(dir,'report.md'));
  if(!closed) return {...base,status:'open'};
  assert.equal(closed.source,source);
  assert.ok(Number.isSafeInteger(closed.elapsedMs) && Math.abs(closed.at-plan.start-closed.elapsedMs)<minute);
  assert.ok(closed.at<=Date.now());
  assert.equal(exited.pid,start.pid);
  assert.equal(exited.code,73);
  assert.ok(armed.pid===sent.pid && sent.pid!==recovered.pid && recovered.pid===completed.pid &&
    completed.pid!==rechecked.pid && rechecked.pid===verified.pid && closed.pid===start.pid);
  assert.equal(armed.provider,'simulated');
  assert.deepEqual(armed.due,plan.due);
  assert.ok(armed.at<plan.due[0] && sent.at>=plan.due[0] && sent.at<plan.due[1] && recovered.at<plan.due[1]);
  for(const [i,row] of [sent,completed].entries()) {
    assert.equal(row.due,plan.due[i]);
    assert.ok(row.created>=row.due && row.created<=row.at && row.at-row.due<5*minute);
  }
  assert.deepEqual(sent.calls,['write','review']);assert.equal(sent.exit,0);
  const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
  assert.match(sent.run,uuid);assert.match(completed.run,uuid);
  assert.match(sent.action,/^[a-f0-9]{64}$/);
  for(const row of [recovered,rechecked]) {
    assert.equal(row.run,sent.run);assert.equal(row.action,sent.action);
    assert.equal(row.canResume,false);assert.equal(row.calls,0);
  }
  assert.notEqual(completed.run,sent.run);
  assert.equal(completed.run,verified.run);
  assert.equal(completed.due,verified.due);assert.equal(completed.created,verified.created);
  assert.deepEqual(completed.calls,['write','review','write','review']);
  assert.deepEqual(verified.calls,[]);
  assert.deepEqual(completed.receipts,verified.receipts);
  assert.deepEqual(completed.receipts.map(row=>row[1]),[1,0]);
  assert.equal(new Set([sent.receipt,...completed.receipts.map(row=>row[0])]).size,3);
  for(const row of [completed,verified]) assert.ok(row.occurrences===2 && row.adopted===false);
  for(const row of [sent,recovered,completed,rechecked,verified]) assert.equal(row.integrity,true);
  const report=read(dir,'report.md');
  assert.equal(closed.report,sha(report));
  for(const receipt of [sent.receipt,...completed.receipts.map(row=>row[0])]) {
    assert.match(receipt,uuid);assert.ok(report.includes(receipt));
  }
  return {...base,status:plan.mode==='quick'?'quick-only':'overnight-observed',processExit:73,
    scope:armed.scope,goalVersions:[rechecked.execution.config.version,verified.execution.config.version],
    provider:'simulated',occurrences:2,modelCalls:6,interruptedResent:false,tests:[0,1,0],adopted:false,report:closed.report};
}
async function worker(phase,dir,id,stamp) {
  assert.ok(['interrupt','resume','verify'].includes(phase) && folder(dir)===id);
  const lab=path.join(dir,'lab');
  assert.equal(identity(lab),stamp);
  const start=JSON.parse(read(dir,'trace.ndjson').split('\n')[0]);
  assert.ok(start.source===version() && start.id===id && start.stamp===stamp && start.event==='started');
  const plan=planAt(start.plan.start,start.plan.mode);
  assert.ok(Date.now()<plan.deadline);
  const {station}=require('./fixtures/scheduled-goal-station.cjs');
  await station(phase,lab,plan,journal(dir));
}
function exercise(mode) {
  const clock=performance.now();
  const plan=planAt(Date.now(),mode);
  if(mode==='overnight') assert.equal(new Date().getTimezoneOffset(),-480,'仅在北京时间的 Windows 环境实测跨夜。');
  const source=version();
  const dir=fs.mkdtempSync(path.join(rootDir(),'ad-timed-check-')),id=folder(dir),lab=path.join(dir,'lab');
  fs.mkdirSync(lab);
  const stamp=identity(lab);
  const fixture={root:lab,guards:[[lab,objectId(lab)]]};
  const record=journal(dir);
  console.log('本机计划任务验证记录 '+dir);
  console.log('实际触发时刻 '+plan.due.map(at=>new Date(at).toLocaleString('zh-CN',{hour12:false})).join('、'));
  record('started',{id,stamp,plan,source});
  for(const phase of ['interrupt','resume','verify']) {
    assert.equal(folder(dir),id);assert.equal(identity(lab),stamp);
    inventory(fixture);
    const result=spawnSync(process.execPath,[__filename,'--worker',phase,dir,id,stamp],
      {windowsHide:true,encoding:'utf8',timeout:Math.max(1,plan.deadline-Date.now()),env:{...process.env,
        HOME:dir,USERPROFILE:dir,APPDATA:dir,LOCALAPPDATA:dir,NODE_OPTIONS:'',NODE_DISABLE_COMPILE_CACHE:'1'}});
    assert.equal(result.status,phase==='interrupt'?73:0,result.stderr || String(result.error));
    if(phase==='interrupt') {
      for(const name of ['jobs.sqlite','project','project/title.txt','project/check.test.cjs']) {
        const item=path.join(lab,name);
        fixture.guards.push([item,objectId(item)]);
      }
      record('interrupted',{code:result.status});
    }
  }
  assert.equal(folder(dir),id);
  assert.equal(identity(lab),stamp);
  assert.equal(source,version());
  const report=sha(read(dir,'report.md'));
  assert.equal(inspect(dir).latest,'verified');
  clean({...fixture,closed:true});
  record('closed',{source,report,elapsedMs:Math.round(performance.now()-clock)});
  return inspect(dir);
}
if(require.main===module) {
  const args=process.argv.slice(2);
  if(args[0]==='--worker' && args.length===5) worker(...args.slice(1)).catch(error=>{console.error(error);process.exit(1);});
  else if(!args.length || args[0]==='--help') console.log(usage);
  else {
    const result=args[0]==='--check' && args.length===2?inspect(args[1]):
      args.length===1 && ['--quick','--overnight'].includes(args[0])?exercise(args[0].slice(2)):null;
    assert.ok(result,usage);
    console.log(JSON.stringify(result,null,2));
    if(result.status==='open') process.exitCode=2;
  }
}
module.exports={planAt,inspect,checkExecution};
