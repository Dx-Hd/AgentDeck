'use strict';

const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const minute=60000,hour=60*minute,day=24*hour;
const digest=value=>createHash('sha256').update(value).digest('hex');
const hex=/^[a-f0-9]{64}$/;
const profile='AgentDeck/night/1';
const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join('-');
const beijing=at=>new Date(at+8*hour).toISOString().slice(0,19).replace('T',' ');

function temporary() {
  const dir=fs.realpathSync.native(os.tmpdir());
  assert.ok(process.platform!=='win32' || /^[a-z]:\\/i.test(dir),'验收只使用本机临时目录。');
  const relative=path.relative(fs.realpathSync.native(path.join(__dirname,'../../..')),dir);
  assert.ok(path.isAbsolute(relative) || relative==='..' || relative.startsWith('..'+path.sep),
    '临时目录不能位于受测工作树。');
  return dir;
}

// Today's date in UTC+08:00, then tomorrow at 07:00 Beijing time.
function schedule(start,mode) {
  assert.ok(Number.isSafeInteger(start) && start>0 && ['overnight','quick'].includes(mode));
  const tomorrow=(Math.floor((start+8*hour)/day)+1)*day-8*hour;
  const releaseAt=mode==='overnight'?tomorrow+7*hour:null;
  const deadline=releaseAt?releaseAt+15*minute:start+2*minute;
  return {mode,start,releaseAt,deadline,durationMinutes:Math.ceil((deadline-start)/minute)+1};
}

function sourceHash() {
  const base=path.join(__dirname,'../..');
  const files=['../package.json','tests/soak-goal-overnight.cjs','tests/fixtures/long-goal.cjs',
    'core/windows-job/AgentDeck.ProjectJob.exe','core/windows-job/ProjectJob.cs',
    ...fs.readdirSync(__dirname).filter(file=>/^overnight-goal-[\w-]+\.cjs$/.test(file)).map(file=>'tests/fixtures/'+file),
    ...fs.readdirSync(path.join(base,'core'),{recursive:true}).filter(file=>file.endsWith('.cjs'))
      .map(file=>'core/'+file.split(path.sep).join('/'))];
  return digest(JSON.stringify(files.sort().map(name=>{
    const file=path.join(base,name);
    assert.ok(fs.lstatSync(file).isFile());
    return [name,digest(name.endsWith('.exe')?fs.readFileSync(file):fs.readFileSync(file,'utf8').replaceAll('\r\n','\n'))];
  })));
}

function verifyDirectory(dir,id) {
  assert.equal(path.dirname(dir),temporary());
  assert.match(path.basename(dir),/^ad-goal-night-[\w-]{6}$/);
  const stat=fs.lstatSync(dir,{bigint:true});
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync.native(dir)===dir);
  const actual=identity(stat);
  if(id) assert.equal(actual,id);
  return actual;
}

function read(dir,name) {
  const file=path.join(dir,name),stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink===1 && stat.size<=1024*1024);
  return fs.readFileSync(file,'utf8');
}

function resource() {
  const {rss,heapUsed,external}=process.memoryUsage(),{user,system}=process.cpuUsage();
  return {rss,heapUsed,external,cpuUserUs:user,cpuSystemUs:system,peakRssKiB:process.resourceUsage().maxRSS};
}

function journal(plan) {
  const source=sourceHash();
  const dir=fs.mkdtempSync(path.join(temporary(),'ad-goal-night-'));
  const id=verifyDirectory(dir),rows=[],start=performance.now();
  const fd=fs.openSync(path.join(dir,'events.ndjson'),'wx',0o600);
  function save(name,content) {
    verifyDirectory(dir,id);
    fs.writeFileSync(path.join(dir,name),content,{flag:'wx',mode:0o600,flush:true});
    assert.equal(read(dir,name),content);
    return digest(content);
  }
  function add(event,details={}) {
    verifyDirectory(dir,id);
    const row={event,at:Date.now(),elapsedMs:Math.round(performance.now()-start),resource:resource(),
      previous:rows.at(-1)?.sha256 || null,details};
    const record={...row,sha256:digest(JSON.stringify(row))};
    fs.writeFileSync(fd,JSON.stringify(record)+'\n');
    fs.fsyncSync(fd);
    rows.push(record);
  }
  add('opened',{profile,source,plan,node:process.version,platform:process.platform,provider:'simulated'});
  return {dir,source,rows,add,save,close:()=>fs.closeSync(fd)};
}

function checkTimeline(rows) {
  const opening=rows[0]?.details;
  assert.equal(opening?.profile,profile);
  assert.equal(opening.provider,'simulated');
  assert.match(opening.source,hex);
  const {start,mode}=opening.plan;
  assert.deepEqual(opening.plan,schedule(start,mode));
  let previous=null,at=start,elapsedMs=0;
  for(const {sha256,...row} of rows) {
    assert.equal(row.previous,previous);
    assert.equal(sha256,digest(JSON.stringify(row)));
    assert.ok(row.at>=at && row.elapsedMs>=elapsedMs);
    assert.ok(row.resource.rss>0 && row.resource.heapUsed>0 && row.resource.peakRssKiB>0);
    previous=sha256;at=row.at;elapsedMs=row.elapsedMs;
  }
  return opening;
}

// Compare the receipt to the program's projection. Two matching IDs alone
// do not establish that a test ran on the intended draft or in this round.
function checkNodeCase(test,check,{project,file,name,round,exit}) {
  assert.equal(test.kind,'test');
  assert.equal(test.project,project);
  assert.equal(test.scriptId,'node:test');
  assert.equal(test.caseProof,1);
  assert.equal(test.workbenchTest,true);
  assert.ok(test.command.includes('--test') && test.command.includes(file) && test.log.includes(name));
  assert.equal(test.goalRound,round);
  assert.equal(test.exitCode,exit);
  assert.equal(test.state,exit?'failed':'passed');
  assert.match(test.criteriaBinding,hex);
  assert.equal(test.nodeTest.complete,!exit);
  assert.equal(test.nodeTest.skipped,0);
  assert.equal(test.nodeTest.passed,exit?0:1);
  assert.match(test.nodeTest.manifest,hex);
  assert.equal(test.nodeTest.manifest===digest(''),!!exit);
  assert.ok(Number.isSafeInteger(test.startedAt) && Number.isSafeInteger(test.finishedAt) && test.startedAt<=test.finishedAt);
  assert.deepEqual(check,{id:test.id,scriptId:test.scriptId,round,state:test.state,exitCode:exit,trusted:true,
    startedAt:test.startedAt,finishedAt:test.finishedAt});
}

// Both scheduled fixtures save only the fields needed to recheck their
// reports. Do not copy process logs, draft paths or account configuration.
function scheduledDetail(report,run,{directory,file,name,exits}) {
  const {threadId,runId,origin,state,config,phase,round,remaining,elapsedMs,startedAt,finishedAt,endsAt,
    items,changes,checks,rounds,todo,reason,next}=report;
  assert.equal(run.id,runId);
  assert.equal(run.goal.state,state);
  assert.equal(run.goal.directory,path.join(directory,'proposal-workspaces',digest(runId),'project'));
  assert.ok(!run.goal.adoptedAt && !run.goal.retainedAt && !report.adoptedAt && !report.retainedAt);
  assert.equal(report.canResume,false);
  assert.equal(report.canConfirm,false);
  assert.equal(report.canAdopt,state==='passed');
  assert.equal(startedAt,run.startedAt);
  assert.equal(finishedAt,run.finishedAt);
  assert.equal(elapsedMs,finishedAt-startedAt);
  assert.equal(run.verifications.length,exits.length);
  assert.equal(checks.length,exits.length);
  const actions=run.goal.actions.filter(row=>row.kind==='verify');
  assert.equal(actions.length,exits.length);
  const receipts=run.verifications.map((test,index)=>{
    checkNodeCase(test,checks[index],{project:run.goal.directory,file,name,round:index+1,exit:exits[index]});
    const step=actions[index];
    assert.equal(step.round,test.goalRound);
    assert.equal(step.verificationId,test.id);
    assert.equal(step.state,test.state);
    assert.ok(startedAt<=step.startedAt && step.startedAt<=test.startedAt && test.finishedAt<=step.finishedAt && step.finishedAt<=finishedAt);
    return digest(JSON.stringify(test));
  });
  return {threadId,runId,name:report.name,origin,state,phase,round,remaining,elapsedMs,startedAt,finishedAt,endsAt,
    config:{maxActions:config.maxActions,maxRounds:config.maxRounds},items,changes,checks,rounds,todo,reason,next,receipts};
}

function checkScheduledDetail(detail,{runId,at,ruleName,file,before,after,receipts,interrupted=false}) {
  assert.equal(detail.runId,runId);
  assert.deepEqual(detail.origin,{kind:'schedule',ruleName,at});
  assert.ok(at<=detail.startedAt && detail.finishedAt<=detail.endsAt && detail.finishedAt>=detail.startedAt);
  assert.equal(detail.elapsedMs,detail.finishedAt-detail.startedAt);
  assert.deepEqual(detail.config,{maxRounds:2,maxActions:6});
  assert.deepEqual([detail.state,detail.round,detail.remaining],interrupted?['paused',1,3]:['passed',2,0]);
  assert.deepEqual(detail.changes,[{path:file,action:'modified',before:digest(before),after:digest(after)}]);
  assert.ok(detail.items.every(item=>item.required && item.state==='passed'));
  assert.equal(detail.items.find(item=>item.kind==='file')?.sha256,digest(after));
  assert.equal(detail.items.find(item=>item.kind==='test')?.verificationId,receipts.at(-1).id);
  assert.deepEqual(detail.rounds.map(row=>row.state),interrupted?['passed']:['failed','passed']);
  assert.deepEqual(detail.checks.map(({id,exitCode})=>({id,exitCode})),receipts);
  assert.equal(detail.receipts.length,receipts.length);
  detail.receipts.forEach(value=>assert.match(value,hex));
  assert.ok(detail.checks.every((row,i)=>row.round===i+1 && row.trusted && row.scriptId==='node:test' &&
    row.state===detail.rounds[i].state && row.startedAt>=detail.startedAt && row.finishedAt<=detail.finishedAt));
  if(interrupted) assert.match(detail.reason,/不自动重发/);
  else assert.match(detail.todo[0],/决定是否采纳/);
}

// These fixtures contain a single changed file and at most one real test
// per round. Read back the user-facing report separately from its JSON source.
function checkReportSection(section,report) {
  const {name,runId,state,config,round,remaining,elapsedMs,checks,rounds,changes,todo,next}=report;
  const lines=section.split(/\r?\n/);
  const matching=prefix=>lines.filter(line=>line.startsWith(prefix));
  const title={passed:'通过',failed:'失败',paused:'已暂停',unverified:'未验证'};
  assert.deepEqual(matching('流程 · '),['流程 · '+name+' · 运行号 '+runId]);
  const source=matching('来源 · ');
  if(report.origin.kind==='schedule') {
    assert.equal(source.length,1);
    assert.ok(source[0].startsWith('来源 · 定时运行 · '+report.origin.ruleName+' · '));
  } else assert.deepEqual(source,['来源 · 工作流']);
  assert.deepEqual(matching('状态 · '),['状态 · '+title[state]+' · 第 '+round+' / '+config.maxRounds+' 轮 · 用时 '+
    elapsedMs+' 毫秒 · 剩余 '+remaining+' / '+config.maxActions+' 次动作']);
  assert.deepEqual(matching('位置 · '),['位置 · 隔离草稿 · 修改 '+changes[0].path]);
  assert.deepEqual(matching('- 修改 '),changes.map(row=>'- 修改 '+row.path+' · SHA-256 '+row.before+' → '+row.after));
  assert.deepEqual(matching('- 必需 · '),report.items.filter(item=>item.required).map(item=>'- 必需 · '+
    item.text+' · '+title[item.state]+' · '+item.detail+(item.verificationId?' · 回执 '+item.verificationId:'')));
  assert.deepEqual(matching('第 '),rounds.map(row=>'第 '+row.number+' 轮 · '+title[row.state]+' · '+row.detail+' · '+row.durationMs+' 毫秒'));
  for(const [field,prefix] of [['failedItems','- 失败项 · '],['missingItems','- 缺证项 · ']])
    assert.deepEqual(matching(prefix),rounds.filter(row=>row[field].length).map(row=>prefix+row[field].join('、')));
  assert.deepEqual(matching('- 第 '),checks.map(row=>'- 第 '+row.round+' 轮 · '+row.scriptId+' · '+row.id+
    ' · 进程退出码 '+row.exitCode+' · '+title[row.state]));
  assert.equal(matching('### 待处理').length,1);
  assert.deepEqual(lines.slice(lines.indexOf('### 待处理')+1).filter(line=>line.startsWith('- ')),todo.map(text=>'- '+text));
  assert.deepEqual(matching('停止原因 · '),report.reason?['停止原因 · '+report.reason]:[]);
  assert.deepEqual(matching('下一步 · '),['下一步 · '+next]);
}

function checkResult(result,proof,manual) {
  const {actions,tasks,config}=result;
  const {file,check,manual:user}=require('./long-goal.cjs');
  assert.equal(config.version,2);
  assert.equal(config.parallelism,2);
  assert.deepEqual(config.prohibited,['不得覆盖其他配置']);
  assert.deepEqual(result.origin,{kind:'workflow'});
  for(const field of ['allowMetered','billing','costCurrency']) assert.equal(config[field],undefined);
  assert.deepEqual(config.acceptance,{version:1,items:[file,manual?user:check]});
  assert.deepEqual([config.maxRounds,config.maxReworks,config.maxActions,config.decompose],manual?[1,0,4,false]:[2,1,8,true]);
  assert.equal(result.retainedAt,undefined);
  assert.equal(result.elapsedMs,result.finishedAt-result.startedAt);
  assert.ok(result.queuedAt<=result.startedAt && result.startedAt<=result.finishedAt);
  assert.deepEqual(result.changes,[{path:'title.txt',action:'modified',before:digest('待办'),after:digest('完成')}]);
  assert.deepEqual(result.items.map(({id,state,sha256,verificationId})=>({id,state,
    ...(sha256?{sha256}:{}),...(verificationId?{verificationId}:{})})),proof.at(-1).items);
  assert.deepEqual(result.items.map(({id,text,kind,required})=>({id,text,kind,required})),
    config.acceptance.items.map(({id,text,kind,required})=>({id,text,kind,required})));
  assert.equal(result.rounds.length,proof.length);
  for(const [i,row] of result.rounds.entries()) {
    assert.equal(row.number,i+1);
    assert.equal(row.state,proof[i].state);
    assert.deepEqual(row.files,['title.txt']);
    assert.ok(row.durationMs>=0 && row.durationMs<=result.elapsedMs);
    for(const [key,state] of [['failed','failed'],['missing','unverified']]) {
      const ids=proof[i].items.filter(item=>item.state===state).map(item=>item.id);
      assert.deepEqual(row[key],ids);
      assert.deepEqual(row[key+'Items'],ids.map(id=>result.items.find(item=>item.id===id).text));
    }
  }
  assert.deepEqual(tasks.map(item=>item.kind),manual?['work']:['plan','plan','work','review','rework','review']);
  const dispatches=actions.filter(row=>row.kind!=='verify');
  assert.equal(new Set(dispatches.map(item=>item.stepId)).size,dispatches.length);
  assert.equal(dispatches.length,tasks.length);
  for(const row of actions) {
    assert.ok(row.startedAt>=result.startedAt && row.finishedAt<=result.finishedAt);
    if(row.kind==='verify') continue;
    const step=tasks.find(task=>task.id===row.stepId);
    assert.ok(step && step.kind===row.kind && step.state==='completed' && step.attempt===row.attempt);
    assert.equal(row.state,'passed');
    assert.ok(row.startedAt<=row.dispatchedAt && row.dispatchedAt<=row.finishedAt);
    if(row.kind==='review') assert.equal(step.verdict,'pass');
    if(['work','rework'].includes(row.kind)) {
      assert.ok(step.writer && row.dispatchedAt<=row.applyingAt && row.applyingAt<=row.appliedAt && row.appliedAt<=row.finishedAt);
      assert.equal(row.fileCount,1);
      const content=manual || row.kind==='rework'?'完成':'初稿';
      assert.equal(row.editKey,digest(JSON.stringify([{path:'title.txt',content}])));
    }
  }
}

function checkProof(rows,data,markdown) {
  const {checkRuntime,checkDispatches,scopeLine}=require('./overnight-goal-execution.cjs');
  const {plan,source}=checkTimeline(rows);
  assert.equal(data.source,source);
  assert.equal(data.mode,plan.mode);
  assert.equal(data.provider,'simulated');
  assert.equal(data.reopened,true);
  assert.equal(data.integrity,'ok');
  assert.deepEqual(rows.map(row=>row.event),['opened','ready','waiting','active','released','verified','pending','reopened','closed']);
  assert.ok(rows.at(-1).at<plan.deadline);
  assert.ok(rows.at(-1).at<=Date.now());
  const [,ready,waiting,active,released,verified,pending,reopened,closed]=rows;
  checkRuntime(data.scope,'Engine.dispatchWorkflow');
  assert.deepEqual(ready.details.scope,data.scope);
  assert.deepEqual(reopened.details.scope,data.scope);
  const target=waiting.details.target;
  if(plan.mode==='overnight') {
    assert.equal(target,plan.releaseAt);
    const midpoint=target-3.5*hour;
    assert.ok(waiting.at<target-7*hour && active.at>=midpoint && active.at<=midpoint+5*minute);
    assert.ok(released.elapsedMs-waiting.elapsedMs>=6*hour);
  } else assert.ok(target>=waiting.at+500 && target<plan.deadline);
  assert.ok(active.at>waiting.at && active.at<target && released.at>=target);
  const drift=(released.at-waiting.at)-(released.elapsedMs-waiting.elapsedMs);
  assert.ok(Math.abs(drift)<60000,'墙钟与进程计时相差超过一分钟。');
  const {work,manual,receipts}=data;
  assert.notEqual(work.runId,manual.runId);
  assert.notEqual(work.threadId,manual.threadId);
  assert.match(ready.details.workspace,/^ad-long-goal-[\w-]{6}$/);
  const root=path.join(temporary(),ready.details.workspace);
  assert.equal(work.project,path.join(root,'fixture'));
  assert.equal(manual.project,work.project);
  assert.ok(ready.at<=work.queuedAt && work.finishedAt<=verified.at && verified.at<=manual.queuedAt && manual.finishedAt<=pending.at);
  assert.equal(ready.details.initial,digest('待办'));
  for(const event of [waiting,active,released]) {
    assert.equal(event.details.action,work.actions[5].id);
    assert.equal(event.details.runId,work.runId);
    assert.equal(event.details.state,'running');
    assert.equal(event.details.firstReceipt,receipts[0].id);
    assert.equal(event.details.draft,digest('初稿'));
    assert.equal(event.details.sqlite,'ok');
  }
  assert.equal(work.state,'passed');
  assert.equal(work.canAdopt,true);
  assert.equal(work.remaining,0);
  assert.equal(work.round,2);
  assert.equal(work.canConfirm,false);
  assert.equal(work.todo.length,1);
  assert.match(work.todo[0],/决定是否采纳/);
  assert.equal(work.endsAt,plan.deadline);
  assert.ok(work.elapsedMs>=released.at-waiting.at);
  assert.deepEqual(work.rounds.map(row=>row.state),['failed','passed']);
  assert.deepEqual(work.rounds[0].failed,['answer','regression']);
  assert.deepEqual(work.tasks.find(item=>item.kind==='rework').targets,['answer','regression']);
  assert.deepEqual(work.actions.map(row=>row.kind),['plan','plan','work','verify','review','rework','verify','review']);
  assert.equal(new Set(work.actions.map(row=>row.id)).size,8);
  assert.deepEqual(work.actions.map(row=>row.state),['passed','passed','passed','failed','passed','passed','passed','passed']);
  assert.deepEqual(work.actions.map(row=>row.round),[1,1,1,1,1,2,2,2]);
  assert.ok(work.actions[5].dispatchedAt<=waiting.at && work.actions[5].appliedAt>=released.at);
  assert.equal(work.checks.length,2);
  assert.equal(receipts.length,2);
  assert.equal(data.rounds.length,2);
  assert.notEqual(receipts[0].id,receipts[1].id);
  assert.equal(receipts[0].command,receipts[1].command);
  assert.notEqual(receipts[0].criteriaBinding,receipts[1].criteriaBinding);
  // The registered test is at line 5, column 1 in the immutable fixture.
  assert.equal(receipts[1].nodeTest.manifest,digest(digest(JSON.stringify(['check.test.cjs',5,1,'overnight-title']))));
  for(const [i,test] of receipts.entries()) {
    const check=work.checks[i],step=work.actions[i?6:3];
    checkNodeCase(test,check,{project:path.join(root,'proposal-workspaces',digest(work.runId),'project'),
      file:'check.test.cjs',name:'overnight-title',round:i+1,exit:i?0:1});
    assert.ok(step.startedAt<=test.startedAt && step.finishedAt>=test.finishedAt);
    assert.equal(step.scriptId,test.scriptId);
    assert.equal(test.id,check.id);
    assert.equal(test.id,step.verificationId);
    assert.equal(test.goalRound,i+1);
    assert.equal(test.state,i?'passed':'failed');
    assert.equal(test.exitCode,i?0:1);
    assert.equal(test.scriptId,'node:test');
    assert.equal(test.workbenchTest,true);
    assert.equal(test.nodeTest.complete,Boolean(i));
    assert.equal(test.nodeTest.passed,i);
    assert.equal(test.nodeTest.skipped,0);
    assert.match(test.nodeTest.manifest,hex);
    assert.match(test.criteriaBinding,hex);
    assert.match(test.log,/overnight-title/);
    assert.ok(test.startedAt<=test.finishedAt && (i?test.startedAt>=released.at:test.finishedAt<=waiting.at));
    assert.equal(check.exitCode,test.exitCode);
    assert.equal(check.trusted,true);
    assert.equal(check.state,test.state);
    assert.deepEqual(data.rounds[i],{state:test.state,items:[
      {id:'answer',state:test.state,sha256:digest(i?'完成':'初稿')},
      {id:'regression',state:test.state,verificationId:test.id},
    ]});
  }
  assert.equal(work.items.find(item=>item.id==='regression').verificationId,receipts[1].id);
  assert.equal(manual.state,'paused');
  assert.equal(manual.canConfirm,true);
  assert.equal(manual.canAdopt,false);
  assert.equal(manual.items.find(item=>item.id==='user').state,'unverified');
  assert.deepEqual(data.manualProof,[{state:'unverified',items:[
    {id:'answer',state:'passed',sha256:digest('完成')},{id:'user',state:'unverified'},
  ]}]);
  assert.equal(manual.actions.length,1);
  assert.equal(manual.actions[0].kind,'work');
  assert.equal(manual.round,1);
  assert.deepEqual(manual.checks,[]);
  assert.deepEqual(manual.todo,['由用户确认显示']);
  checkResult(work,data.rounds,false);
  checkResult(manual,data.manualProof,true);
  for(const result of [work,manual]) {
    assert.equal(result.adoptedAt,undefined);
    assert.equal(result.interventions.length,0);
    assert.equal(result.spent,0);
    assert.equal(result.config.maxCost,1);
    assert.equal(result.config.durationMinutes,plan.durationMinutes);
    assert.equal(result.config.deadline,plan.deadline);
    assert.deepEqual(result.config.allowedPaths,['title.txt']);
    assert.ok(result.actions.every(item=>item.finishedAt<=plan.deadline && item.finishedAt>=item.startedAt &&
      (item.kind==='verify' || item.costBound===0)));
    assert.equal(result.actions.length+result.remaining,result.config.maxActions);
    assert.equal(result.endsAt,plan.deadline);
    assert.deepEqual(result.files,['title.txt']);
    assert.equal(result.changes[0].before,digest('待办'));
    assert.equal(result.changes[0].after,digest('完成'));
  }
  assert.deepEqual(data.calls,['analysis','analysis','write','review','write','review','write']);
  checkDispatches(data.dispatches,[work,manual]);
  assert.deepEqual(data.dispatches.map(row=>row.kind),data.calls);
  assert.equal(verified.details.runId,work.runId);
  assert.equal(verified.details.threadId,work.threadId);
  assert.deepEqual(verified.details.receipts,receipts.map(test=>[test.id,test.exitCode]));
  assert.equal(pending.details.runId,manual.runId);
  assert.equal(pending.details.threadId,manual.threadId);
  assert.deepEqual(pending.details.missing,manual.todo);
  assert.equal(reopened.details.calls,data.calls.length);
  assert.equal(reopened.details.integrity,'ok');
  assert.equal(closed.details.original,digest('待办'));
  assert.equal(closed.details.jobs,0);
  assert.equal(closed.details.timers,0);
  assert.equal(closed.details.active,0);
  if(markdown!==undefined) {
    const [header,first,second,...others]=markdown.split('## 持续目标报告');
    assert.ok(first && second && !others.length);
    assert.ok(header.includes(plan.mode==='quick'?'短时自测。跨夜运行未验证。':'真实时钟跨夜运行。'));
    assert.ok(header.split(/\r?\n/).includes(scopeLine(data.scope)));
    checkReportSection(first,work);
    checkReportSection(second,manual);
  }
  return plan;
}

function inspect(input) {
  const dir=path.resolve(input);
  verifyDirectory(dir);
  const lines=read(dir,'events.ndjson');
  const tail=lines.lastIndexOf('\n'),partialWrite=tail!==lines.length-1;
  assert.ok(tail>0,'尚无完整的检查点。');
  const rows=lines.slice(0,tail).split('\n').map(row=>JSON.parse(row));
  const {source,plan}=checkTimeline(rows);
  const last=rows.at(-1);
  const result={dir,mode:plan.mode,last:last.event,at:beijing(last.at),sourceMatches:sourceHash()===source,
    deadline:beijing(plan.deadline),status:'incomplete',overnightVerified:false};
  if(last.event!=='closed' || partialWrite) {
    const workspace=rows.find(row=>row.event==='ready')?.details.workspace;
    if(workspace) assert.match(workspace,/^ad-long-goal-[\w-]{6}$/);
    return {...result,workspace,partialWrite,lastCheckpoint:(last.event==='incomplete'?rows.at(-2):last)?.event,
      ...(plan.releaseAt?{releaseAt:beijing(plan.releaseAt)}:{}),
      ...(last.event==='incomplete'?{reason:last.details.message}:{})};
  }
  const proof=read(dir,'proof.json'),markdown=read(dir,'report.md');
  assert.equal(digest(proof),last.details.proof);
  assert.equal(digest(markdown),last.details.markdown);
  const data=JSON.parse(proof);
  checkProof(rows,data,markdown);
  for(const row of data.receipts) assert.ok(markdown.includes(row.id));
  return {...result,status:result.sourceMatches?'passed':'source-changed',
    scope:data.scope,goalVersions:[data.work.config.version,data.manual.config.version],
    modelCalls:data.dispatches.length,
    overnightVerified:result.sourceMatches && plan.mode==='overnight',provider:'simulated',
    elapsedMs:last.elapsedMs,exitCodes:data.receipts.map(row=>row.exitCode),
    peakRssKiB:last.resource.peakRssKiB,pending:data.manual.todo,adopted:false};
}

module.exports={beijing,digest,identity,schedule,sourceHash,journal,inspect,checkProof,checkNodeCase,checkReportSection,
  scheduledDetail,checkScheduledDetail};
