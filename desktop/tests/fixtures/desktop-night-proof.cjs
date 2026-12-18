'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {identity,digest,beijing,checkScheduledDetail,checkReportSection}=require('./overnight-goal-record.cjs');
const {workbenchFeatures}=require('../../core/workbench-features.cjs');
const minute=60000,day=1440*minute;
const desktop=path.resolve(__dirname,'../..');
const phases=['set','background','report'];
const original="module.exports = function getSearchView(){return 'pending'};\n";
const corrected=original.replace('pending','verified');
const check=[
  "const assert=require('node:assert/strict');",
  "require('node:test')('搜索交付',()=>assert.equal(require('./search.js')(),'verified'));",
].join('\n');

// Choose the actual build's normal configuration whenever it offers the
// feature. An isolated build proves only the isolated route. Never enable
// trial options on the ordinary resident-workbench exercise.
function runtime(entry) {
  assert.ok(entry==='scheduled' || entry==='resident');
  const normal=workbenchFeatures('','',{});
  assert.deepEqual([normal.handoff,normal.mobile,normal.eventSync],[false,false,false]);
  const trial=entry==='scheduled' && !normal.longGoals;
  const features=trial?Object.fromEntries(Object.keys(normal).map(key=>[key,true])):{...normal};
  return {entry,activation:trial?'isolated-trial':'standard',relayTrial:trial?'1':null,features};
}

function verifyRuntime(entry,observed) {
  assert.deepEqual(observed,runtime(entry),'未能绑定实际工作台模式和可用功能。');
}

function observeRuntime(entry,features) {
  const relayTrial=process.env.AGENTDECK_RELAY_TRIAL ?? null;
  const observed={entry,activation:relayTrial===null?'standard':'isolated-trial',relayTrial,features};
  verifyRuntime(entry,observed);
  return observed;
}

function goalScope(goal) {
  assert.ok(goal && !goal.allowMetered && goal.maxCost==null && !goal.billing && !goal.costCurrency);
  const {version,durationMinutes,parallelism,decompose,allowedPaths,prohibited,maxRounds,maxReworks,maxActions}=goal;
  const scope={version,durationMinutes,parallelism,decompose,allowedPaths,prohibited,maxRounds,maxReworks,maxActions};
  assert.deepEqual(scope,{version:2,durationMinutes:10,parallelism:2,decompose:false,allowedPaths:['search.js'],
    prohibited:['不得改动测试'],maxRounds:2,maxReworks:1,maxActions:6});
  return scope;
}

function schedule(start,mode) {
  assert.ok(['quick','overnight'].includes(mode) && Number.isSafeInteger(start) && start>0);
  const midnight=(Math.floor((start+480*minute)/day)+1)*day-480*minute;
  const quick=mode==='quick';
  if(!quick) assert.ok(start>midnight-day+2*minute && start<midnight-2*minute,
    '请在北京时间 00:02 之后、23:58 之前开始。');
  const due=quick?Math.ceil((start+30000)/minute)*minute:midnight+2*minute;
  const wake=quick?start:midnight-minute;
  const reopen=quick?due+3000:midnight+425*minute;
  return {mode,start,wake,due,cutoff:due+10*minute,reopen,deadline:reopen+5*minute};
}

// Include the actual loaded HTML, compiled UI and main process for this
// exercise. Changing the build or a fixture invalidates an in-progress test.
function displayRole(value=process.env.AGENTDECK_NIGHT_DISPLAY_ROLE ?? 'secondary') {
  assert.ok(['primary','secondary'].includes(value),'请明确指定 primary 或 secondary');
  return value;
}

function source() {
  const names=['../package.json','main.cjs','main.cts','preload.cjs','scripts/agentdeck.ico','tests/soak-workbench-night.cjs',
    ...['windows-ui-display','overnight-goal-record','desktop-night-proof','desktop-night-window','night-shutdown']
      .map(file=>'tests/fixtures/'+file+'.cjs')];
  for(const top of ['compiled','core','extensions']) {
    const dir=path.join(desktop,top);
    for(const entry of fs.readdirSync(dir,{recursive:true})) {
      const file=path.join(top,entry),st=fs.lstatSync(path.join(desktop,file));
      assert.ok(!st.isSymbolicLink());
      if(st.isFile()) names.push(file.split(path.sep).join('/'));
    }
  }
  assert.ok(names.includes('compiled/index.html') && names.includes('compiled/ui.js'));
  return digest(JSON.stringify(names.sort().map(name=>[name,digest(fs.readFileSync(path.join(desktop,name)))])));
}

function stamp(file) {
  const st=fs.lstatSync(file,{bigint:true});
  assert.ok(st.isDirectory() && !st.isSymbolicLink() && fs.realpathSync.native(file)===file);
  return digest(identity(st));
}
function rootId(root) {
  assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
  assert.match(path.basename(root),/^ad-night-window-[\w-]{6}$/);
  return stamp(root);
}
function bytes(file,limit=2*1024*1024) {
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1 && stat.size<=limit && fs.realpathSync.native(file)===file);
  return fs.readFileSync(file);
}
function load(root,name) {
  return JSON.parse(bytes(path.join(root,name+'.json')).toString('utf8'));
}
function save(root,name,value) {
  rootId(root);
  const body=JSON.stringify(value);
  const envelope={body:value,sha256:digest(body)};
  fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(envelope,null,2)+'\n',
    {flag:'wx',mode:0o600,flush:true});
  assert.deepEqual(load(root,name),envelope);
  return envelope.sha256;
}
function read(root,name) {
  const envelope=load(root,name);
  assert.equal(digest(JSON.stringify(envelope.body)),envelope.sha256);
  return envelope;
}
function verifyShutdown(root,phase,previous,pid,after,before) {
  assert.ok(phases.includes(phase) || phase==='resident');
  const {body,sha256}=read(root,phase+'-exit');
  assert.deepEqual(body,{phase,previous,pid,at:body.at,databaseClosed:true});
  assert.ok(Number.isSafeInteger(body.at) && body.at>=after && body.at<=before,'关库时间不在本次观测窗口内。');
  return sha256;
}
function settings(root) {
  const id=rootId(root),metadata=read(root,'opened');
  const {plan,display,version}=metadata.body;
  verifyRuntime('scheduled',metadata.body.runtime);
  assert.equal(metadata.body.id,id);
  assert.ok(Number.isSafeInteger(display));
  assert.deepEqual(plan,schedule(plan.start,plan.mode));
  assert.equal(version,source(),'受测程序已变化，请从原始验收副本检查。');
  return metadata;
}
function fixture(root,metadata) {
  const lab=path.join(root,'lab'),profile=path.join(lab,'profile'),project=path.join(lab,'project');
  assert.equal(rootId(root),metadata.body.id);
  assert.deepEqual(fs.readdirSync(lab).sort(),['home','profile','project']);
  for(const folder of [lab,project,profile,path.join(lab,'home')])
    assert.equal(stamp(folder),metadata.body.folders[path.basename(folder)]);
  assert.deepEqual(fs.readdirSync(project).sort(),['search.js','search.test.cjs']);
  assert.equal(bytes(path.join(project,'search.js')).toString('utf8'),original);
  assert.equal(bytes(path.join(project,'search.test.cjs')).toString('utf8'),check);
  return {lab,profile,project};
}

// The renderer deliberately suppresses the next slot after expiry. Read the
// durable row as well, before any manual action could mask a missed shutdown.
function ruleState(db) {
  const row=db.prepare("SELECT body FROM settings WHERE key='automations.v1'").get();
  const rules=JSON.parse(row.body);
  assert.ok(Array.isArray(rules) && rules.length===1);
  const [{id,enabled,updatedAt,nextAt,pending,goal,history}]=rules;
  assert.equal(pending,null);
  return {id,enabled,updatedAt,nextAt,pending,deadline:goal.deadline,scope:goalScope(goal),
    history:history.map(({at,occurrence,trigger,threadId,runId})=>({at,occurrence,trigger,threadId,runId}))};
}
function verifyRule(rule,phase,plan,id,execution,at) {
  assert.ok(phases.includes(phase) || phase==='closed');
  const first=phase==='set',closed=phase==='closed';
  const expired=plan.mode==='overnight' && (phase==='report' || closed);
  assert.equal(rule.id,id);
  goalScope(rule.scope);
  assert.equal(rule.deadline,plan.cutoff);
  assert.equal(rule.pending,null);
  assert.equal(rule.nextAt,first?plan.due:null);
  assert.equal(rule.enabled,!expired && !closed);
  const since=expired || closed?plan.reopen:plan.start;
  assert.ok(Number.isSafeInteger(rule.updatedAt) && rule.updatedAt>=since && rule.updatedAt<=at);
  assert.deepEqual(rule.history,first?[]:[{at:plan.due,occurrence:'schedule:'+plan.due,trigger:'schedule',
    threadId:execution.threadId,runId:execution.runId}]);
}
function verifyView(view,plan,execution) {
  const overnight=plan.mode==='overnight';
  assert.equal(view.period,overnight?'night':'recent');
  assert.equal(view.runDisabled,overnight);
  assert.equal(view.toggleDisabled,overnight);
  assert.equal(view.next,overnight?'已到截止时间，不再触发':'截止前没有下次计划');
  assert.ok(view.range.includes('本机时间'));
  if(overnight) {
    const midnight=plan.due-2*minute;
    for(const at of [midnight-240*minute,midnight+480*minute])
      assert.ok(view.range.includes(new Date(at).toLocaleString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'})),view.range);
  }
  if(execution) {
    const {details}=view;
    assert.ok(details && details.adoptEnabled && details.retainEnabled);
    assert.deepEqual(details.changes,['修改 search.js · SHA-256 '+digest(original).slice(0,12)+' → '+digest(corrected).slice(0,12)]);
    assert.deepEqual(details.todo,execution.detail.todo);
    assert.equal(details.rounds.length,2);
    for(const [i,lines] of details.rounds.entries()) {
      const status=i?'通过':'失败';
      assert.ok(lines[0].startsWith('第 '+(i+1)+' 轮 · '+status+' · '));
      const {id,exitCode}=execution.receipts[i];
      const failed=execution.detail.rounds[i].failedItems;
      assert.deepEqual(lines.slice(1),[
        ...(failed.length?['失败项 · '+failed.join('、')]:[]),
        'node:test · 进程退出码 '+exitCode+' · '+status+' · 回执 '+id,
      ]);
    }
  }
}

function verifyExecution(execution,plan,markdown) {
  const {detail,receipts,threadId,runId}=execution;
  goalScope(execution.scope);
  assert.equal(detail.threadId,threadId);
  assert.equal(detail.endsAt,plan.cutoff);
  assert.deepEqual(detail.rounds[0].failed,['return-value','regression']);
  checkScheduledDetail(detail,{runId,receipts,at:plan.due,ruleName:'跨日交付核对',
    file:'search.js',before:original,after:corrected});
  checkReportSection(markdown,detail);
}

function inspect(root) {
  const metadata=settings(root),{plan,display,version}=metadata.body;
  const base={mode:plan.mode,version,display,displayRole:displayRole(metadata.body.displayRole ?? 'secondary'),due:beijing(plan.due),reopen:beijing(plan.reopen),provider:'simulated',
    runtime:metadata.body.runtime};
  let previous=metadata.sha256,ended=plan.start;
  const entries=[],hashes=[];
  for(const name of [...phases,'closed']) {
    if(!fs.existsSync(path.join(root,name+'.json')))
      return {...base,status:'open',last:entries.at(-1)?.phase || 'opened'};
    const {body,sha256}=read(root,name);
    assert.equal(body.phase,name);
    assert.equal(body.previous,previous);
    assert.ok(Number.isSafeInteger(body.at) && body.at>=ended && body.at<=plan.deadline && body.at<=Date.now());
    previous=sha256;ended=body.at;
    if(name==='closed') {
      assert.ok(Number.isSafeInteger(body.elapsedMs) && Math.abs(body.elapsedMs-(ended-plan.start))<minute);
      assert.deepEqual(body.exits,[0,0,0]);
      assert.deepEqual(body.shutdowns,entries.map((event,index)=>verifyShutdown(root,event.phase,hashes[index],
        event.pid,event.at,entries[index+1]?.ready ?? body.at)));
      assert.equal(body.integrity,'ok');
      const report=entries.at(-1);
      verifyRule(body.rule,name,plan,report.ruleId,report.execution,body.at);
      if(plan.mode==='overnight') assert.deepEqual(body.rule,report.rule);
      assert.equal(fs.existsSync(path.join(root,'lab')),false);
      break;
    }
    verifyRuntime('scheduled',body.runtime);
    assert.ok(Number.isSafeInteger(body.pid) && body.pid>0 && body.platform==='win32' && /^\d+\.\d+\.\d+$/.test(body.electron));
    assert.equal(body.visible,name!=='background');
    assert.equal(body.display,display);
    assert.equal(body.focused,false);
    assert.equal(body.integrity,'ok');
    assert.equal(body.original,digest(original));
    assert.equal(body.test,digest(check));
    assert.ok(Number.isSafeInteger(body.ready) && body.ready>=plan.start && body.ready<=body.at);
    verifyRule(body.rule,name,plan,body.ruleId,body.execution,body.at);
    if(name==='report') {
      assert.ok(body.ready>=plan.reopen);
      assert.equal(body.stoppedBy,plan.mode==='overnight'?'deadline':'quick-cleanup');
      verifyView(body.view,plan,body.execution);
    }
    entries.push(body);
    hashes.push(sha256);
  }
  const [created,run,report]=entries;
  assert.ok(created.at<plan.due && created.nextAt===plan.due);
  assert.deepEqual(created.calls,[]);
  assert.deepEqual(report.calls,[]);
  assert.deepEqual(run.calls,['write','review','write','review']);
  assert.equal(run.tray,true);
  assert.ok(run.ready>=plan.wake && run.ready<plan.due && run.created>=plan.due && run.created<plan.due+5*minute);
  if(plan.mode==='overnight') assert.ok(run.ready<plan.due-2*minute && created.at<plan.wake);
  assert.ok(run.at>run.created && run.at<plan.due+5*minute && report.at>=plan.reopen);
  assert.equal(created.ruleId,run.ruleId);
  assert.equal(report.ruleId,run.ruleId);
  assert.deepEqual(run.execution,report.execution);
  const e=run.execution;
  for(const id of [created.ruleId,e.threadId,e.runId,...e.receipts.map(item=>item.id)])
    assert.match(id,/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(new Set(e.receipts.map(item=>item.id)).size,2);
  assert.deepEqual(e.receipts.map(item=>item.exitCode),[1,0]);
  assert.deepEqual(e.occurrences,['schedule:'+plan.due]);
  assert.equal(e.adopted,false);
  assert.equal(e.canAdopt,true);
  assert.deepEqual(e.rounds,['failed','passed']);
  assert.equal(e.draft,digest(corrected));
  assert.equal(report.paused,true);
  assert.equal(report.rendered,true);
  const markdown=bytes(path.join(root,'report.md'));
  assert.equal(digest(markdown),e.markdown);
  for(const {id} of e.receipts) assert.ok(markdown.includes(id));
  verifyExecution(e,plan,markdown.toString('utf8'));
  const image=bytes(path.join(root,'report.png'),8*1024*1024);
  assert.equal(digest(image),report.image);
  assert.equal(image.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.ok(image.readUInt32BE(16)>=700 && image.readUInt32BE(20)>=500);
  return {...base,status:plan.mode==='quick'?'quick-only':'overnight-observed',electron:run.electron,sha256:previous,
    calls:run.calls.length,created:beijing(run.created),resumed:beijing(report.at),exitCodes:[1,0],adopted:false,
    cutoff:beijing(plan.cutoff),stoppedBy:report.stoppedBy,period:report.view.period,
    report:e.markdown,png:report.image,resources:entries.map(body=>body.resources)};
}
module.exports={runtime,verifyRuntime,observeRuntime,goalScope,verifyShutdown,displayRole,
  schedule,source,stamp,rootId,bytes,save,read,settings,fixture,ruleState,verifyRule,verifyView,verifyExecution,
  inspect,phases,original,check,corrected};
