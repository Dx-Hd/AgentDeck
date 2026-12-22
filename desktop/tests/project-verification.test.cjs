'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProjectVerification,requiredTestError,settleRequiredTest}=require('../core/project-verification.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {projectTeamKey}=require('../core/project-team.cjs');
const {LocalBrowser,checkedBrowser,localUrl,parseExpectedCount}=require('../core/local-browser.cjs');
const {searchContent}=require('../core/history-search-content.cjs');
const {unresolvedVerifications,interruptedReviewProgress,reviewInterruptionReason,reviewStageTimings}=require('../core/verification-results.cjs');
const {preReviewTestStatus}=require('../core/automation-recovery.cjs');
const {getTaskBoard}=require('../core/task-board.cjs');
const {reviewStageTokenEnv,reviewStageLine}=require('../core/review-stage-progress.cjs');

test('workbench tracks actual rerun stages separately from the old failed receipt and ordinary stdout',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ad-review-stages-'));
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const run={id:'run',state:'running',autoReviewTest:'npm:test:review',autoReviewTiming:'before-review',steps:[
    {id:'write',roleId:'developer',access:'write',state:'completed',finishedAt:2},
    {id:'review',roleId:'reviewer',kind:'review',access:'read',state:'queued'},
  ]};
  const thread={id:'chat',project:folder,runs:[run]};
  const saved=[],labels=[];
  const board=()=>getTaskBoard([thread])[0];
  const engine={store:{threads:new Map([[thread.id,thread]])},resolve:()=>({thread,run}),
    save(thread,options){
      saved.push(structuredClone(run.verifications.at(-1)));
      if(options?.archive===false) this.onChange(thread.id);
    },
    onChange:()=>labels.push(board().runningProgress?.stageLabel)};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await work.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{'test:review':'node progress.cjs'}}));
  await fs.writeFile(path.join(folder,'progress.cjs'),`
    const fs=require('node:fs');
    const {setTimeout:delay}=require('node:timers/promises');
    const token=process.env[${JSON.stringify(reviewStageTokenEnv)}];
    const line=(stage,event)=>${reviewStageLine.toString()}(token,stage,event);
    const wait=async name=>{while(!fs.existsSync(name)) await delay(25);};
    (async()=>{
      if (fs.existsSync('ordinary')) {
        process.stdout.write('[Review] 阶段 1/2：运行 npm test\\n');
        process.stdout.write(${JSON.stringify(reviewStageLine('ordinary-output','windows-ui','start'))});
        await wait('ordinary-finish');
        process.stdout.write(line('node','start ' + Date.now()));
        process.stdout.write(line('node','end ' + Date.now()));
        return;
      }
      if (!fs.existsSync('first-token')) {
        fs.writeFileSync('first-token',token);
        process.stdout.write(line('node','start'));
        await wait('first-finish');
        process.stdout.write(line('node','end'));
        process.exitCode=7;
        return;
      }
      const oldToken=fs.readFileSync('first-token','utf8');
      if (fs.existsSync('interruption')) {
        process.stdout.write(line('node','start'));
        process.stdout.write(line('node','end'));
        process.stdout.write(line('windows-ui','start'));
        process.stdout.write(line('windows-ui','suites 0/3 passed 0 failed 0'));
        process.stdout.write(line('windows-ui','suites 1/3 passed 1 failed 0'));
        process.stdout.write(line('windows-ui','suites 2/3 passed 1 failed 1'));
        process.stdout.write(line('windows-ui','suites 3/3 passed 3 failed 0'));
        process.stdout.write(line('windows-ui','suites 3/3'));
        process.stdout.write(line('windows-ui','suites 3/3 passed 1 failed 0'));
        await wait('interrupted-finish');
        return;
      }
      process.stdout.write(${reviewStageLine.toString()}(oldToken,'windows-ui','start'));
      process.stderr.write(line('windows-ui','start'));
      process.stdout.write('x'.repeat(70000));
      const nodeStart=line('node','start');
      process.stdout.write(nodeStart.slice(0,-4));
      await delay(50);
      process.stdout.write(nodeStart.slice(-4));
      await wait('windows');
      process.stdout.write(line('windows-ui','start'));
      process.stdout.write(line('windows-ui','suites 0/3'));
      await wait('first-suite');
      process.stdout.write(line('windows-ui','suites 1/3'));
      process.stdout.write(line('windows-ui','suites 1/3'));
      process.stdout.write(line('windows-ui','suites 0/3'));
      process.stdout.write(line('windows-ui','suites 3/2'));
      process.stdout.write(line('windows-ui','suites 2/4'));
      await wait('end-node');
      process.stdout.write(line('node','end'));
      process.stdout.write(line('windows-ui','suites 2/3'));
      await wait('finish');
      process.stdout.write(line('windows-ui','suites 3/3'));
      process.stdout.write(line('windows-ui','end'));
      process.stdout.write('ORIGINAL_WINDOWS_OUTPUT\\n');
    })().catch(error=>{console.error(error);process.exitCode=99;});
  `);
  const callbacks=[];
  const runTest=commands.runTest.bind(commands);
  commands.runTest=(project,script,options)=>{
    callbacks.push(options.onReviewStage);
    return runTest(project,script,options);
  };
  const assertStage=async (record,label,previous,completed)=>{
    const matches=()=>{
      const progress=board().runningProgress;
      return progress?.stageLabel===label && progress.windowsSuiteProgress?.completed===completed;
    };
    const deadline=Date.now()+10000;
    while(record.state==='running' && !matches() && Date.now()<deadline) await delay(25);
    const row=board();
    assert.equal(row.runningProgress?.stageLabel,label);
    assert.deepEqual(row.runningProgress.windowsSuiteProgress,completed===undefined?undefined:{completed,total:3});
    assert.equal(row.runningProgress.verificationId,record.id);
    assert.equal(row.recordId,previous?.id || record.id);
    assert.equal(row.status,previous?'review':'running');
    assert.equal(row.verificationReceipt?.recordId,previous?.id);
    assert.equal(record.exitCode,undefined);
    assert.equal(record.workbenchTest,undefined);
    assert.equal(run.steps[1].state,'queued');
  };
  const firstJob=work.runPreReviewTest(thread,run);
  const first=run.verifications[0];
  assert.equal(board().runningProgress.stageLabel,'正在审查前测试');
  await assertStage(first,'正在运行 Node 验证');
  await fs.writeFile(path.join(folder,'first-finish'),'');
  assert.deepEqual(await firstJob,first);
  assert.deepEqual([first.state,first.exitCode,first.workbenchTest],['failed',7,true]);
  assert.equal(first.reviewStages.stages['windows-ui'],undefined);
  assert.deepEqual(reviewStageTimings(first).map(item=>item.id),['node']);

  run.steps[1].preReviewRetryOf=first.id;
  const pending=work.runPreReviewTest(thread,run);
  const beginDeadline=Date.now()+10000;
  while(run.verifications.length<2 && Date.now()<beginDeadline) await delay(25);
  const record=run.verifications[1];
  assert.ok(record && record.id!==first.id);
  assert.equal(board().status,'review');
  await assertStage(record,'正在运行 Node 验证',first);
  const beforeLate=structuredClone([first.reviewStages,record.reviewStages]);
  const changeCount=labels.length;
  callbacks[0]('windows-ui','start');
  assert.deepEqual([first.reviewStages,record.reviewStages],beforeLate);
  assert.equal(labels.length,changeCount);
  await fs.writeFile(path.join(folder,'windows'),'');
  await assertStage(record,'Node 验证与 Windows 界面验证并行中',first,0);
  await fs.writeFile(path.join(folder,'first-suite'),'');
  await assertStage(record,'Node 验证与 Windows 界面验证并行中',first,1);
  await fs.writeFile(path.join(folder,'end-node'),'');
  await assertStage(record,'正在运行 Windows 界面验证',first,2);
  await fs.writeFile(path.join(folder,'finish'),'');
  const final=await pending;
  assert.deepEqual([final.id,final.state,final.exitCode,final.workbenchTest],[record.id,'passed',0,true]);
  assert.deepEqual(saved.at(-1).reviewStages,final.reviewStages);
  assert.equal(final.reviewStages.receiptId,record.id);
  assert.ok(final.reviewStages.stages.node.finishedAt>=final.reviewStages.stages.node.startedAt);
  assert.ok(final.reviewStages.stages['windows-ui'].finishedAt>=final.reviewStages.stages['windows-ui'].startedAt);
  assert.deepEqual(final.reviewStages.stages['windows-ui'].suites,{completed:3,total:3});
  assert.deepEqual(reviewStageTimings(saved.at(-1)).map(item=>item.id),['node','windows-ui']);
  assert.equal(interruptedReviewProgress(final),undefined);
  assert.ok(final.log.includes('ORIGINAL_WINDOWS_OUTPUT'));
  assert.equal(board().runningProgress.stageLabel,'等待只读审查');
  assert.deepEqual([...new Set(labels.filter(Boolean).filter(label=>label!=='正在审查前测试'))],
    ['正在运行 Node 验证','Node 验证与 Windows 界面验证并行中','正在运行 Windows 界面验证']);

  await fs.writeFile(path.join(folder,'ordinary'),'');
  const ordinaryJob=work.run({threadId:thread.id,runId:run.id,kind:'test',scriptId:'npm:test:review'});
  const ordinary=run.verifications.at(-1);
  const ordinaryDeadline=Date.now()+10000;
  while(ordinary.state==='running' && !ordinary.log?.includes('ordinary-output') && Date.now()<ordinaryDeadline) await delay(25);
  assert.ok(ordinary.log?.includes('[Review] 阶段 1/2：运行 npm test'));
  assert.ok(ordinary.log?.includes(reviewStageLine('ordinary-output','windows-ui','start').trim()));
  assert.equal(ordinary.reviewStages,undefined);
  assert.equal(board().runningProgress.stageLabel,'正在项目测试');
  await fs.writeFile(path.join(folder,'ordinary-finish'),'');
  assert.deepEqual(reviewStageTimings(await ordinaryJob).map(item=>item.id),['node']);
  await fs.unlink(path.join(folder,'ordinary'));

  await fs.writeFile(path.join(folder,'interruption'),'');
  run.steps[0].finishedAt=final.finishedAt+1;
  const interruptedJob=work.runPreReviewTest(thread,run);
  const interrupted=run.verifications.at(-1);
  assert.notEqual(interrupted.id,ordinary.id);
  const interruptedDeadline=Date.now()+10000;
  while(board().runningProgress?.windowsSuiteProgress?.completed!==2 &&
      interrupted.state==='running' && Date.now()<interruptedDeadline) await delay(25);
  assert.equal(board().runningProgress?.verificationId,interrupted.id);
  assert.deepEqual(board().runningProgress.windowsSuiteProgress,{completed:2,total:3});
  const expectedCounts={completed:2,total:3,passed:1,failed:1};
  const checkpoint=saved.at(-1);
  assert.equal(checkpoint.id,interrupted.id);
  assert.equal(checkpoint.state,'running');
  assert.deepEqual(checkpoint.reviewStages.stages['windows-ui'].suites,expectedCounts);
  assert.equal(work.cancel({threadId:thread.id,runId:run.id,id:interrupted.id}),true);
  callbacks.at(-1)('windows-ui','suites',3,3,{passed:2,failed:1});
  assert.equal((await interruptedJob).state,'interrupted');
  assert.equal(interrupted.error,'用户取消，审查前测试已停止。');
  assert.equal(reviewInterruptionReason(interrupted),interrupted.error);
  assert.deepEqual(interruptedReviewProgress(saved.at(-1)),expectedCounts);
  assert.deepEqual(interrupted.reviewStages.stages['windows-ui'].suites,expectedCounts);
  assert.equal(interrupted.reviewStages.interruptedAt,undefined);
  assert.equal(interrupted.reviewStages.stages['windows-ui'].finishedAt,undefined);
  const nodeStage=interrupted.reviewStages.stages.node;
  assert.deepEqual(reviewStageTimings(saved.at(-1)),[{
    id:'node',label:'Node',durationMs:nodeStage.finishedAt-nodeStage.startedAt,
  }]);
  assert.equal(board().runningProgress?.windowsSuiteProgress,undefined);

  commands.testTimeoutMs=8000;
  run.steps[0].finishedAt=Date.now();
  const timedOut=await work.runPreReviewTest(thread,run);
  assert.notEqual(timedOut.id,interrupted.id);
  assert.equal(timedOut.state,'failed');
  assert.equal(reviewInterruptionReason(timedOut),'测试已超时并停止。');
  assert.deepEqual(interruptedReviewProgress(timedOut),expectedCounts);
  assert.deepEqual(reviewStageTimings(timedOut).map(item=>item.id),['node']);
  assert.equal(timedOut.reviewStages.stages['windows-ui'].finishedAt,undefined);
});

test('real test output updates one live receipt, exposes the pre-review log once, and cannot overwrite the final result',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ad-live-test-'));
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const run={id:'run',autoReviewTest:'npm:test',autoReviewTiming:'before-review',steps:[
    {id:'write',access:'write',state:'completed',startedAt:1,finishedAt:2},
    {id:'review',kind:'review',access:'read',state:'queued'},
  ]};
  const thread={id:'chat',project:folder,runs:[run]};
  const ref={threadId:thread.id,runId:run.id};
  const saved=[],changes=[];
  const database=path.join(folder,'workspace.sqlite'),store=new Store(database);
  store.save(thread);
  const engine={resolve:()=>({thread,run}),store,
    save:()=>{store.save(thread);saved.push(structuredClone(run.verifications.at(-1)));},
    onChange:()=>changes.push(preReviewTestStatus(run))};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  const stderr='AssertionError: 保留断言 🧪\r\n\r\n    at check (fixture.cjs:3:9)\r\n';
  t.after(async()=>{
    await work.close();
    store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node progress.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'progress.cjs'),`
    const fs=require('node:fs');
    const {setTimeout:delay}=require('node:timers/promises');
    const wait=async name=>{while(!fs.existsSync(name)) await delay(30);};
    (async()=>{
      fs.appendFileSync('starts','1');
      console.log('LIVE-HEAD');
      console.log('H'.repeat(4000));
      await wait('emit');
      process.stderr.write(${JSON.stringify(stderr)});
      for(let i=0;i<8;i++) {
        process.stdout.write('M'.repeat(10000));
        process.stderr.write('BLOCK-'+i+'\\n');
        await delay(15);
      }
      await wait('finish');
      console.log('FINAL-TAIL');
      process.exitCode=Number(fs.readFileSync('finish','utf8'));
    })().catch(error=>{console.error(error);process.exitCode=99;});
  `);
  // Keep the real process and exercise the verification boundary with delayed callbacks too.
  const runTest=commands.runTest.bind(commands);
  let late;
  commands.runTest=(project,script,{signal,onLog})=>{
    late=onLog;
    return runTest(project,script,{signal,onLog});
  };
  const info=()=>work.info(folder,ref);
  async function waitForLog(marker) {
    const deadline=Date.now()+8000;
    while(Date.now()<deadline) {
      const record=(await info()).records.at(-1);
      if(record?.log?.includes(marker)) return record;
      assert.equal(record?.state,'running',record?.error);
      await delay(40);
    }
    assert.fail('Missing running log: '+marker);
  }
  for(const [index,mode] of ['passed','failed','cancel','close'].entries()) {
    for(const name of ['emit','finish']) await fs.rm(path.join(folder,name),{force:true});
    const preReview=mode==='failed' || mode==='close';
    if(preReview) run.steps[0].finishedAt=Date.now()-1;
    const start=()=>preReview?work.runPreReviewTest(thread,run):work.run({...ref,kind:'test',scriptId:'npm:test'});
    const pending=start();
    const id=run.verifications.at(-1).id;
    if(preReview) assert.equal(preReviewTestStatus(run).hasLog,false);
    const first=await waitForLog('LIVE-HEAD');
    assert.deepEqual([first.id,first.state,first.exitCode,first.workbenchTest],[id,'running',undefined,undefined]);
    if(preReview) assert.deepEqual(preReviewTestStatus(run),{recordId:id,state:'running',hasLog:true});
    await fs.writeFile(path.join(folder,'emit'),'');
    const long=await waitForLog('BLOCK-7');
    assert.deepEqual([long.id,long.state,long.exitCode,long.workbenchTest],[id,'running',undefined,undefined]);
    assert.equal(long.log.length,65536);
    assert.match(long.log,/^LIVE-HEAD.*中间输出已省略/s);
    assert.doesNotMatch(long.log,/保留断言/);
    assert.equal(Object.hasOwn(long,'stderrExcerpt'),false);
    assert.equal(saved.length,2*index+1);
    assert.equal(changes.length,index<1?0:index<3?1:2);
    assert.equal((await info()).records.length,index+1);
    assert.equal(await fs.readFile(path.join(folder,'starts'),'utf8'),'1'.repeat(index+1));
    const lastRunningLog=long.log;
    if(mode==='cancel') {
      assert.equal(work.cancel({...ref,id}),true);
      late('late on cancel');
      assert.equal(long.log,lastRunningLog);
    } else if(mode==='close') {
      const closing=work.close();
      late('late on close');
      assert.equal(long.log,lastRunningLog);
      await closing;
    } else {
      // Publish the exit code atomically so the child cannot read an empty file.
      await fs.writeFile(path.join(folder,'finish.tmp'),mode==='passed'?'0':'7');
      await fs.rename(path.join(folder,'finish.tmp'),path.join(folder,'finish'));
    }
    const final=await pending;
    assert.equal(final.id,id);
    if(mode==='passed' || mode==='failed') {
      assert.deepEqual([final.state,final.exitCode,final.workbenchTest],[mode,mode==='passed'?0:7,true]);
      assert.ok(final.log.endsWith('FINAL-TAIL\n'));
    } else {
      assert.equal(final.state,'interrupted');
      assert.doesNotMatch(final.log,/late on|FINAL-TAIL/);
    }
    assert.equal(final.log.length,65536);
    assert.match(final.log,/^LIVE-HEAD.*中间输出已省略/s);
    if(mode==='failed') {
      assert.doesNotMatch(final.log,/保留断言/);
      assert.equal(final.stderrExcerpt,stderr+Array.from({length:8},(_,i)=>'BLOCK-'+i+'\n').join(''));
    } else assert.equal(Object.hasOwn(final,'stderrExcerpt'),false);
    const snapshot=structuredClone(final);
    late('late after close');
    assert.deepEqual((await info()).records.at(-1),snapshot);
    assert.deepEqual(saved.at(-1),snapshot);
    assert.equal(saved.length,2*index+2);
  }
  const reopened=new Store(database);
  try {
    const receipt=reopened.threads.get(thread.id).runs[0].verifications.find(record=>record.state==='failed');
    assert.deepEqual(receipt,saved.find(record=>record.id===receipt.id && record.state==='failed'));
    assert.ok(receipt.stderrExcerpt.startsWith(stderr));
  } finally {reopened.close();}
});

test('failed test selection follows real npm receipts and the owning project catalog',async t=>{
  const {failedTestSelection}=await import('../ui/verification-view.mjs');
  const temp=await fs.realpath(os.tmpdir());
  const folder=await fs.realpath(await fs.mkdtemp(path.join(temp,'ad-failed-selection-')));
  const project=path.join(folder,'project'),other=path.join(folder,'other');
  const engine=new Engine(new Store(path.join(folder,'workspace.sqlite')),{});
  const verification=new ProjectVerification({engine,commands:new ProjectCommands(),browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await verification.close();await engine.stop();engine.store.close();
    assert.equal(path.dirname(folder),temp);
    assert.match(path.basename(folder),/^ad-failed-selection-[a-z0-9]{6}$/i);
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  const scripts={'test:search':'node check.cjs search','test:format':'node check.cjs format'};
  const manifest=path.join(project,'package.json');
  for(const dir of [project,other]) {
    await fs.mkdir(dir);
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({scripts}));
  }
  await fs.writeFile(path.join(project,'check.cjs'),
    "const name=process.argv[2]; console.log('receipt '+name); console.error('short stderr'); process.exitCode=require('node:fs').existsSync(name+'.ok')?0:1;");
  const run={id:'run',state:'completed',steps:[]};
  const ref={threadId:'thread',runId:run.id};
  engine.store.save({id:ref.threadId,project,runs:[run],createdAt:1,updatedAt:1});
  const runTest=scriptId=>verification.run({...ref,kind:'test',scriptId});
  const search=await runTest('npm:test:search');
  const format=await runTest('npm:test:format');
  const catalog=await verification.info(project,ref);
  for(const record of [search,format]) {
    assert.equal(record.exitCode,1);
    assert.match(record.log,new RegExp('receipt '+record.scriptId.split(':').at(-1)));
    assert.match(record.log,/short stderr/);
    assert.equal(Object.hasOwn(record,'stderrExcerpt'),false);
    assert.equal(failedTestSelection(catalog.records,record.id,project,catalog),record.scriptId);
  }
  const {id,scriptId,...legacy}=search;
  assert.equal(failedTestSelection([legacy],'index:0',project,catalog),scriptId);
  assert.equal(failedTestSelection([{...legacy,command:legacy.command+' -- --extra'}],'index:0',project,catalog),undefined);
  assert.equal(failedTestSelection(catalog.records,id,project,await verification.info(other)),undefined);
  for(const patch of [{kind:'browser'},{state:'running'},{state:'passed'},{scriptId:'npm:test:removed'}]) {
    assert.equal(failedTestSelection([{...search,...patch}],id,project,catalog),undefined);
  }
  await fs.writeFile(manifest,JSON.stringify({scripts:{'test:format':scripts['test:format']}}));
  assert.equal(failedTestSelection(catalog.records,id,project,await verification.info(project,ref)),undefined);
  await fs.writeFile(manifest,JSON.stringify({scripts}));
  await fs.writeFile(path.join(project,'search.ok'),'');
  assert.equal((await runTest(scriptId)).exitCode,0);
  assert.deepEqual(unresolvedVerifications(catalog.records),[format]);
});

test('browser checks accept loopback pages and preserve ordered operations including an empty input',()=>{
  const steps=[{action:'fill',selector:'#q',value:''},{action:'click',selector:'#go'},{action:'assertText',selector:'.results',value:'找到商品'}];
  for(const url of ['http://localhost:5137/search','http://127.0.0.1:5123/','http://127.0.0.2:5123/','https://[::1]:5137/a']) {
    assert.equal(checkedBrowser({url,steps}).url,url);
    assert.deepEqual(checkedBrowser({url,steps}).steps,steps);
  }
  for(const url of ['file:///C:/app.html','https://example.com','http://user@localhost/','http://localhost.example.com']) assert.throws(()=>localUrl(url));
  assert.throws(()=>checkedBrowser({url:'http://localhost',steps:[]}));
  assert.throws(()=>checkedBrowser({url:'http://localhost',steps:[{action:'assertText',selector:'#q',value:''}]}));
  assert.throws(()=>checkedBrowser({url:'http://localhost',steps:Array(25).fill(steps[0])}));
});

test('the chosen run owns its result and image after a restart; an unknown running job is never reissued',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-verification-'));
  const db=path.join(folder,'workspace.sqlite'),ref={threadId:'a',runId:'a1'},other={threadId:'b',runId:'b1'};
  const open=()=>new Engine(new Store(db),{});
  let engine=open();
  t.after(async()=>{
    if(engine.store.db.isOpen) engine.store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  for(const [id,runId] of [['a','a1'],['b','b1']]) engine.store.save({id,project:folder,createdAt:1,updatedAt:1,runs:[{id:runId,state:'completed',steps:[]}]});
  const gate=Promise.withResolvers();
  let calls=0;
  const commands={catalog:async()=>({tests:[],servers:[]}),serverState:()=>({state:'stopped'}),close:async()=>{}};
  const browser={run:async()=>{calls++;await gate.promise;return {state:'passed',image:Buffer.from([255,216,255,217]),url:'http://localhost/result',results:[]};},close(){}};
  let verification=new ProjectVerification({engine,browser,commands,dataDir:folder});
  const input={...ref,kind:'browser',url:'http://localhost:7137/',steps:[{action:'assertText',selector:'body',value:'done'}]};
  const job=verification.run(input);
  assert.equal(engine.resolve(ref).run.verifications[0].state,'running');
  assert.throws(()=>verification.run(input),/正在验证/);
  gate.resolve();
  const done=await job;
  assert.equal(done.url,input.url);
  assert.equal(done.finalUrl,'http://localhost/result');
  assert.equal(done.hasImage,true);
  assert.match(done.imageSHA256,/^[a-f0-9]{64}$/);
  assert.equal((await verification.info(folder,other)).records.length,0);
  await assert.rejects(verification.image({...other,id:done.id}));
  const interrupted={id:'previous',state:'running',startedAt:2,kind:'test',scriptId:'npm:test'};
  const previous=engine.resolve(other);
  previous.run.verifications=[interrupted];engine.save(previous.thread);
  await verification.close();await engine.stop();engine.store.close();
  engine=open();
  verification=new ProjectVerification({engine,browser,commands,dataDir:folder});
  verification.recover();
  assert.equal((await verification.info(folder,ref)).records[0].state,'passed');
  assert.match(await verification.image({...ref,id:done.id}),/^data:image\/jpeg;base64,/);
  assert.equal((await verification.info(folder,other)).records[0].state,'interrupted');
  assert.equal(calls,1);
  await fs.writeFile(path.join(folder,'verification-images',done.id+'.jpg'),'changed');
  await assert.rejects(verification.image({...ref,id:done.id}),/已发生变化/);
  await verification.close();await engine.stop();
});

test('cancellation is scoped to the active receipt and preserves the next retry',async()=>{
  let saved=0;
  const thread={id:'chat',project:'sample'},run={id:'run'};
  const engine={resolve:()=>({thread,run}),save:()=>{saved++;}};
  const commands={
    async runTest(_project,_id,{signal}){
      if(!run.verifications.at(-1).id) assert.fail();
      if(run.verifications.length===1) await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
      return signal.aborted?{state:'interrupted',exitCode:null}:{state:'passed',exitCode:0};
    },close(){}};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:os.tmpdir()});
  const ref={threadId:thread.id,runId:run.id,kind:'test',scriptId:'npm:test'};
  const job=work.run(ref),id=run.verifications[0].id;
  assert.equal(work.cancel({...ref,id:'older'}),false);
  assert.equal(work.cancel({...ref,id}),true);
  assert.equal((await job).state,'interrupted');
  const next=await work.run(ref);
  assert.equal(next.exitCode,0);assert.notEqual(next.id,id);
  assert.equal(saved,4);
  await work.close();
});

test('the required test uses the selected project script and can recheck the same run independently of roles and file acceptance',async t=>{
  const temp=await fs.realpath(os.tmpdir());
  const folder=await fs.realpath(await fs.mkdtemp(path.join(temp,'agentdeck-required-verification-')));
  const engine=new Engine(new Store(path.join(folder,'workspace.sqlite')),{runStep(){assert.fail('required test must not dispatch a role');}});
  const commands=new ProjectCommands();
  const verification=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await verification.close();await engine.stop();engine.store.close();
    assert.equal(path.dirname(folder),temp);
    assert.match(path.basename(folder),/^agentdeck-required-verification-[a-z0-9]{6}$/i);
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  await fs.writeFile(path.join(folder,'required.test.cjs'),String.raw`
const {test}=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs');
test('project receipt',()=>{
  console.log('actual required test result');
  assert.ok(fs.existsSync('ready.txt'));
});
`);
  const requiredTest=(await commands.catalog(folder)).tests[0].id;
  await verification.validateRequiredTest(folder,requiredTest);
  await assert.rejects(verification.validateRequiredTest(folder,'npm:missing'),/不在项目测试清单/);
  const thread={id:'project-team-test',title:'本轮编码',project:folder,createdAt:1,updatedAt:1,runs:[{
    id:'with-test',state:'running',requiredTest,steps:[{id:'worker',state:'completed'}],
    verifications:[{kind:'test',scriptId:requiredTest,state:'passed'}],
  }]};
  engine.store.save(thread);
  const [run]=thread.runs,ref={threadId:thread.id,runId:run.id};
  assert.match(requiredTestError(run),/尚待完成/);
  const failed=await verification.runRequired(thread,run,folder,new AbortController().signal);
  assert.ok(failed.required);
  assert.equal(failed.state,'failed');assert.equal(failed.exitCode,1);
  assert.match(failed.log,/actual required test result/);
  settleRequiredTest(run);
  assert.equal(run.state,'failed');

  await fs.writeFile(path.join(folder,'ready.txt'),'fixed by user');
  run.acceptance={path:'delivery.txt'};
  run.deliveryChecks=[{state:'failed',detail:'文件仍待交付。'}];
  const passed=await verification.recheckRequired({...ref,id:failed.id});
  assert.equal(passed.state,'passed');assert.equal(passed.exitCode,0);
  assert.equal(run.state,'failed');assert.match(run.error,/文件仍待交付/);
  assert.equal(requiredTestError(run),'');
  assert.equal(engine.busyProjects.size,0);

  run.deliveryChecks.push({state:'passed'});
  settleRequiredTest(run);
  assert.equal(run.state,'completed');
  assert.deepEqual(run.verifications.map(record=>record.state),['passed','failed','passed']);
  await assert.rejects(verification.recheckRequired({...ref,id:'someone-elses-receipt'}),/找不到本轮/);
});

test('runPreReviewTest reruns when retried review already used prior receipt, safely reuses for untouched reviews and in-flight jobs, and handles interrupted or legacy records',async t=>{
  const temp=await fs.realpath(os.tmpdir());
  const folder=await fs.realpath(await fs.mkdtemp(path.join(temp,'ad-prereview-retry-')));
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'check.cjs'),`
    const fs=require('node:fs');
    fs.appendFileSync('count.txt','x');
    if(fs.existsSync('slow.lock')) {
      const wait=()=>{if(fs.existsSync('slow.lock')) setTimeout(wait,20); else process.exit(fs.existsSync('pass.ok')?0:1);};
      wait();
    } else {
      process.exitCode=fs.existsSync('pass.ok')?0:1;
    }
  `);
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const review1={id:'rev1',kind:'review',access:'read',state:'queued',attempt:1};
  const review2={id:'rev2',kind:'review',access:'read',state:'queued',attempt:1};
  const run={id:'run',autoReviewTest:'npm:test',autoReviewTiming:'before-review',steps:[
    {id:'write',access:'write',state:'completed',startedAt:100,finishedAt:200},
    review1,
    review2,
  ]};
  const thread={id:'chat',project:folder,runs:[run]};
  const engine={resolve:()=>({thread,run}),store:{threads:new Map([[thread.id,thread]])},save(){},onChange(){}};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await work.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });

  // 1. 首次运行：失败回执 R1
  const r1=await work.runPreReviewTest(thread,run,undefined,[review1]);
  assert.equal(r1.state,'failed');
  assert.equal(r1.exitCode,1);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,1);

  // 2. 同写入阶段另一未运行审查 review2 安全复用 R1（不重复运行测试）
  const reusedForPeer=await work.runPreReviewTest(thread,run,undefined,[review2]);
  assert.equal(reusedForPeer.id,r1.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,1);

  // 3. 隔离探针复现：review1 手动重试（attempt=2，attemptHistory 引用旧失败回执 R1）-> 必须重跑，外部修复后得到 R2(passed)
  await fs.writeFile(path.join(folder,'pass.ok'),'1');
  review1.attempt=2;
  review1.attemptHistory=[{attempt:1,state:'failed',startedAt:r1.finishedAt+1,preReviewVerificationId:r1.id}];
  const r2=await work.runPreReviewTest(thread,run,undefined,[review1]);
  assert.notEqual(r2.id,r1.id);
  assert.equal(r2.state,'passed');
  assert.equal(r2.exitCode,0);
  assert.equal(r1.state,'failed');
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,2);

  // 4. 首次通过后再次手动重试（attempt=3，attemptHistory 引用旧通过回执 R2）-> 仍须重跑得到 R3
  review1.attempt=3;
  review1.attemptHistory.push({attempt:2,state:'failed',startedAt:r2.finishedAt+1,preReviewVerificationId:r2.id});
  const r3=await work.runPreReviewTest(thread,run,undefined,[review1]);
  assert.notEqual(r3.id,r2.id);
  assert.equal(r3.state,'passed');
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,3);

  // 5. 不传 targets 时按 queued 审查判断：此时仅 review2 为 queued 且未用过 R3，安全复用 R3
  review1.state='completed';
  const reusedDefault=await work.runPreReviewTest(thread,run);
  assert.equal(reusedDefault.id,r3.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,3);

  // 6. 中断回执：同阶段未重试审查仍复用 interrupted 避免循环重跑；手动重试审查则重跑新测试
  r3.state='interrupted';
  const reusedInterrupted=await work.runPreReviewTest(thread,run,undefined,[review2]);
  assert.equal(reusedInterrupted.id,r3.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,3);

  review2.attempt=2;
  review2.attemptHistory=[{attempt:1,state:'cancelled'}];
  review2.preReviewRetryOf=r3.id;
  const r4=await work.runPreReviewTest(thread,run,undefined,[review2]);
  assert.notEqual(r4.id,r3.id);
  assert.equal(r4.state,'passed');
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,4);

  // 7. 在途请求安全复用：并发调用共享同一在途测试，不重复启动进程
  review2.attempt=3;
  review2.attemptHistory.push({attempt:2,state:'failed',startedAt:r4.finishedAt+1,preReviewVerificationId:r4.id});
  await fs.writeFile(path.join(folder,'slow.lock'),'1');
  const pA=work.runPreReviewTest(thread,run,undefined,[review2]);
  const pB=work.runPreReviewTest(thread,run,undefined,[review2]);
  await delay(60);
  await fs.rm(path.join(folder,'slow.lock'),{force:true});
  const [r5a,r5b]=await Promise.all([pA,pB]);
  assert.equal(r5a.id,r5b.id);
  assert.notEqual(r5a.id,r4.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,5);

  // 8. 兼容旧项目数据：attemptHistory 无 preReviewVerificationId，但 startedAt >= r5a.startedAt 仍触发重跑
  review2.attempt=4;
  review2.attemptHistory.push({attempt:3,state:'failed',startedAt:r5a.finishedAt+1});
  const r6=await work.runPreReviewTest(thread,run,undefined,[review2]);
  assert.notEqual(r6.id,r5a.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,6);
});

test('runPreReviewTest treats custom review steps (kind=review, access=read) identically to built-in reviewer while ignoring non-review read roles',async t=>{
  const temp=await fs.realpath(os.tmpdir());
  const folder=await fs.realpath(await fs.mkdtemp(path.join(temp,'ad-custom-prereview-')));
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'check.cjs'),"require('node:fs').appendFileSync('count.txt','1');");
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const customReview={id:'rev-custom',roleId:'role_custom_reviewer',kind:'review',access:'read',state:'queued',attempt:1};
  const plainReader={id:'read-plain',roleId:'role_plain_reader',kind:'work',access:'read',state:'queued',attempt:2,attemptHistory:[{attempt:1,state:'completed',startedAt:999}]};
  const run={id:'run',autoReviewTest:'npm:test',autoReviewTiming:'before-review',steps:[
    {id:'write',access:'write',state:'completed',startedAt:100,finishedAt:200},
    customReview,
    plainReader,
  ]};
  const thread={id:'chat',project:folder,runs:[run]};
  const engine={resolve:()=>({thread,run}),store:{threads:new Map([[thread.id,thread]])},save(){},onChange(){}};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await work.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });

  const r1=await work.runPreReviewTest(thread,run,undefined,[customReview]);
  assert.equal(r1.state,'passed');
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,1);

  // 普通非审查 read 职位不被当成重试审查
  const rSame=await work.runPreReviewTest(thread,run,undefined,[plainReader]);
  assert.equal(rSame.id,r1.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,1);

  // 自定义审查步骤手动重试时重新运行测试
  customReview.attempt=2;
  customReview.attemptHistory=[{attempt:1,state:'failed',startedAt:r1.finishedAt+1,preReviewVerificationId:r1.id}];
  const r2=await work.runPreReviewTest(thread,run,undefined,[customReview]);
  assert.notEqual(r2.id,r1.id);
  assert.equal((await fs.readFile(path.join(folder,'count.txt'),'utf8')).length,2);
});

test('assertCount validation stays consistent between backend and frontend and rejects invalid counts without defaulting to zero',async()=>{
  const {verificationSteps}=await import('../ui/verification-view.mjs');
  for(const [raw,expected] of [
    [0,0],['0',0],[' 0 ',0],[1,1],['1',1],[3,3],['3',3],
    [Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER],[String(Number.MAX_SAFE_INTEGER),Number.MAX_SAFE_INTEGER],
  ]) {
    assert.equal(parseExpectedCount(raw),expected);
    assert.deepEqual(
      checkedBrowser({url:'http://localhost:5173/',steps:[{action:'assertCount',selector:' .card ',value:raw}]}),
      {url:'http://localhost:5173/',steps:[{action:'assertCount',selector:'.card',value:expected}]},
    );
    assert.deepEqual(
      verificationSteps([{action:'assertCount',selector:' .card ',value:raw}]),
      [{action:'assertCount',selector:'.card',value:expected}],
    );
  }
  for(const invalid of [
    '','   ',null,undefined,false,true,[],{},-1,'-1','-0',1.5,'1.5','1.0','0.0',
    NaN,Infinity,-Infinity,'abc','1e2','0x1','+1',Number.MAX_SAFE_INTEGER+1,'9007199254740992',
  ]) {
    assert.equal(parseExpectedCount(invalid),null,'expected null for '+String(invalid));
    assert.throws(
      ()=>checkedBrowser({url:'http://localhost:5173/',steps:[{action:'assertCount',selector:'.card',value:invalid}]}),
      /非负安全整数/,
      'backend should reject '+String(invalid),
    );
    assert.equal(
      verificationSteps([{action:'assertCount',selector:'.card',value:invalid}]),
      null,
      'frontend should reject '+String(invalid),
    );
  }
  assert.deepEqual(
    verificationSteps([{action:'fill',selector:'#q',value:''},{action:'click',selector:'#go'},{action:'assertText',selector:'#msg',value:'空结果'}]),
    [{action:'fill',selector:'#q',value:''},{action:'click',selector:'#go'},{action:'assertText',selector:'#msg',value:'空结果'}],
  );
  assert.equal(verificationSteps([{action:'assertText',selector:'#msg',value:'   '}]),null);
  assert.throws(()=>checkedBrowser({url:'https://example.com/',steps:[{action:'assertCount',selector:'.card',value:0}]}));
});

test('LocalBrowser assertCount matches 0/1/multiple elements including hidden nodes, waits on mismatch, fails fast on invalid selector, and preserves old action boundaries',async context=>{
  const node=(opts={})=>({
    checkVisibility:()=>opts.visible!==false,
    innerText:opts.text ?? '',
    textContent:opts.text ?? '',
    matches:selector=>{
      if(selector===':disabled') return Boolean(opts.disabled);
      if(selector.startsWith('textarea,input')) return Boolean(opts.editable);
      return false;
    },
    getAttribute:name=>name==='aria-disabled' && opts.ariaDisabled?'true':null,
    readOnly:Boolean(opts.readOnly),
    value:opts.value ?? '',
    focus(){},
    select(){},
    scrollIntoView(){},
    getBoundingClientRect:()=>({left:10,top:10,right:90,bottom:40,width:80,height:30}),
    contains:target=>target===this,
  });
  function createHarness(queryFor,onResult,interaction) {
    let loadedUrl='about:blank';
    class FakeBrowserWindow {
      constructor() {
        this.destroyed=false;
        this.listeners=new Map();
        const world={};
        let clickListener;
        const session={
          webRequest:{onBeforeRequest(){}},
          setPermissionRequestHandler(){},
          setPermissionCheckHandler(){},
          on(){},
          async setProxy(){},
        };
        this.webContents={
          session,
          setWindowOpenHandler(){},
          on(){},
          debugger:{
            attached:false,
            attach(){this.attached=true;},
            isAttached(){return this.attached;},
            async sendCommand(method,params){
              if(method==='Input.dispatchMouseEvent' && params.type==='mouseReleased') interaction?.release(clickListener);
              return {};
            },
          },
          getURL:()=>loadedUrl,
          getTitle:()=>'Test Page',
          async capturePage(){return {isEmpty:()=>true};},
          executeJavaScriptInIsolatedWorld:async(_world,[{code}])=>{
            if(code.includes('requestAnimationFrame')) return undefined;
            const fakeDoc={
              activeElement:null,
              querySelectorAll:selector=>queryFor(selector),
              querySelector:selector=>queryFor(selector)[0] ?? null,
              elementFromPoint:()=>interaction?.target || null,
              execCommand:()=>true,
            };
            const fakeWin={addEventListener(type,listener){if(type==='click') clickListener=listener;}};
            const result=new Function('document','window','innerWidth','innerHeight','globalThis','return ('+code+')')(fakeDoc,fakeWin,1100,740,world);
            onResult?.(result);
            return result;
          },
        };
      }
      removeMenu(){}
      once(event,fn){this.listeners.set(event,fn);}
      isDestroyed(){return this.destroyed;}
      destroy(){
        this.destroyed=true;
        this.listeners.get('closed')?.();
      }
      async loadURL(url){loadedUrl=url;}
    }
    return new LocalBrowser(FakeBrowserWindow);
  }

  await context.test('a delayed click must reach its original target exactly once and be trusted',async()=>{
    for(const scenario of ['trusted','other-target','synthetic']) {
      const target=node();
      let releases=0;
      const browser=createHarness(()=>[target],undefined,{
        target,
        release(listener) {
          releases++;
          setImmediate(()=>listener({isTrusted:scenario!=='synthetic',composedPath:()=>[scenario==='other-target'?node():target]}));
        },
      });
      const result=await browser.run({url:'http://localhost:5173/',steps:[{action:'click',selector:'#start'}]},new AbortController().signal);
      assert.equal(releases,1);
      assert.equal(result.state,scenario==='trusted'?'passed':'failed',scenario);
      if(scenario!=='trusted') assert.match(result.error,/没有收到浏览器点击/);
    }
  });

  // 1. 0, 1 (hidden), and multiple (visible + hidden) matches all pass
  const visibleNode=node({visible:true,text:'hello'});
  const hiddenNode=node({visible:false,text:'secret'});
  const browserPass=createHarness(selector=>{
    if(selector==='.empty') return [];
    if(selector==='.hidden-one') return [hiddenNode];
    if(selector==='.cards') return [visibleNode,hiddenNode,hiddenNode];
    return [];
  });
  const passed=await browserPass.run({
    url:'http://localhost:5173/',
    steps:[
      {action:'assertCount',selector:'.empty',value:0},
      {action:'assertCount',selector:'.hidden-one',value:1},
      {action:'assertCount',selector:'.cards',value:3},
    ],
  },new AbortController().signal);
  assert.equal(passed.state,'passed');
  assert.equal(passed.results.length,3);
  assert.deepEqual(passed.results.map(r=>[r.action,r.selector,r.state,r.expectedCount,r.actualCount]),[
    ['assertCount','.empty','passed',0,0],
    ['assertCount','.hidden-one','passed',1,1],
    ['assertCount','.cards','passed',3,3],
  ]);

  // 2. Dynamic convergence waits until count matches 0
  let polls=0;
  const browserWaitPass=createHarness(()=>++polls<3?[visibleNode,hiddenNode]:[]);
  const converged=await browserWaitPass.run({
    url:'http://127.0.0.1:5173/',
    steps:[{action:'assertCount',selector:'.loading',value:0}],
  },new AbortController().signal);
  assert.equal(converged.state,'passed');
  assert.equal(polls,3);
  assert.equal(converged.results[0].expectedCount,0);
  assert.equal(converged.results[0].actualCount,0);

  // 3. Invalid CSS selector fails immediately without waiting 5s
  const browserInvalid=createHarness(()=>{throw new SyntaxError('invalid selector');});
  const invalidReport=await browserInvalid.run({
    url:'http://localhost:5173/',
    steps:[{action:'assertCount',selector:'???',value:0}],
  },new AbortController().signal);
  assert.equal(invalidReport.state,'failed');
  assert.match(invalidReport.error,/CSS 选择器格式无效/);
  assert.equal(invalidReport.results[0].expectedCount,0);
  assert.equal(invalidReport.results[0].actualCount,undefined);
  assert.ok(invalidReport.results[0].finishedAt-invalidReport.results[0].startedAt<1000);

  // 4. Mismatch waits and fails recording both expected and actual counts
  const browserMismatch=createHarness(()=>[visibleNode,hiddenNode]);
  const mismatch=await browserMismatch.run({
    url:'http://localhost:5173/',
    steps:[{action:'assertCount',selector:'.cards',value:0}],
  },new AbortController().signal);
  assert.equal(mismatch.state,'failed');
  assert.match(mismatch.error,/期望 0.*实际 2/);
  assert.equal(mismatch.results[0].state,'failed');
  assert.equal(mismatch.results[0].expectedCount,0);
  assert.equal(mismatch.results[0].actualCount,2);
  assert.match(mismatch.results[0].detail,/期望 0.*实际 2/);

  // 5. Old action boundaries remain intact (visibility, unique match, disabled, non-editable)
  const seenWaits=[];
  const browserBoundaries=createHarness(selector=>{
    if(selector==='.hidden-text') return [hiddenNode];
    if(selector==='.dup') return [visibleNode,visibleNode];
    if(selector==='.disabled-btn') return [node({visible:true,disabled:true})];
    if(selector==='.readonly-div') return [node({visible:true,editable:false})];
    return [];
  },result=>{if(result?.wait) seenWaits.push(result.wait);});

  const nonEditable=await browserBoundaries.run({
    url:'http://localhost:5173/',
    steps:[{action:'fill',selector:'.readonly-div',value:'abc'}],
  },new AbortController().signal);
  assert.equal(nonEditable.state,'failed');
  assert.match(nonEditable.error,/无法填写普通文字/);

  for(const [step,expectedWait] of [
    [{action:'assertText',selector:'.hidden-text',value:'secret'},'元素当前不可见。'],
    [{action:'assertText',selector:'.dup',value:'hello'},'选择器匹配了多个元素。'],
    [{action:'click',selector:'.disabled-btn'},'元素已禁用。'],
  ]) {
    seenWaits.length=0;
    const ac=new AbortController();
    setTimeout(()=>ac.abort(),180);
    const outcome=await browserBoundaries.run({url:'http://localhost:5173/',steps:[step]},ac.signal);
    assert.equal(outcome.state,'interrupted');
    assert.ok(seenWaits.includes(expectedWait),'expected wait reason '+expectedWait);
  }
});

test('ProjectVerification persists assertCount steps and results (including 0) and indexes them in history search',async t=>{
  const folder=await fs.mkdtemp(path.join(os.tmpdir(),'ad-assert-count-persist-'));
  const db=path.join(folder,'workspace.sqlite'),ref={threadId:'t1',runId:'r1'};
  let engine=new Engine(new Store(db),{});
  t.after(async()=>{
    if(engine.store.db.isOpen) engine.store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  engine.store.save({id:'t1',project:folder,title:'数量断言持久化',createdAt:1,updatedAt:1,runs:[{id:'r1',state:'completed',steps:[]}]});
  const commands={catalog:async()=>({tests:[],servers:[]}),serverState:()=>({state:'stopped'}),close:async()=>{}};
  let runIndex=0;
  const browser={
    run:async record=>{
      runIndex++;
      const step=record.steps[0];
      if(runIndex===1) {
        return {state:'passed',url:record.url,results:[{action:'assertCount',selector:step.selector,expectedCount:step.value,actualCount:0,state:'passed',detail:'期望 0 个，实际 0 个。',startedAt:10,finishedAt:15}]};
      }
      return {state:'failed',url:record.url,error:'匹配元素数量与预期不符（期望 0，实际 2）。',results:[{action:'assertCount',selector:step.selector,expectedCount:step.value,actualCount:2,state:'failed',detail:'匹配元素数量与预期不符（期望 0，实际 2）。',startedAt:20,finishedAt:5020}]};
    },
    close(){},
  };
  let verification=new ProjectVerification({engine,commands,browser,dataDir:folder});
  const passRecord=await verification.run({...ref,kind:'browser',url:'http://localhost:5173/',steps:[{action:'assertCount',selector:'.empty-list',value:'0'}]});
  const failRecord=await verification.run({...ref,kind:'browser',url:'http://localhost:5173/',steps:[{action:'assertCount',selector:'.result-item',value:0}]});
  assert.deepEqual(passRecord.steps,[{action:'assertCount',selector:'.empty-list',value:0}]);
  assert.deepEqual(failRecord.steps,[{action:'assertCount',selector:'.result-item',value:0}]);
  await verification.close();await engine.stop();engine.store.close();

  engine=new Engine(new Store(db),{});
  const reloaded=engine.store.threads.get('t1');
  const [savedPass,savedFail]=reloaded.runs[0].verifications;
  assert.deepEqual(savedPass.steps,[{action:'assertCount',selector:'.empty-list',value:0}]);
  assert.equal(savedPass.results[0].expectedCount,0);
  assert.equal(savedPass.results[0].actualCount,0);
  assert.deepEqual(savedFail.steps,[{action:'assertCount',selector:'.result-item',value:0}]);
  assert.equal(savedFail.results[0].expectedCount,0);
  assert.equal(savedFail.results[0].actualCount,2);

  const entries=searchContent(reloaded);
  const hasEntry=(recordId,tail,value)=>entries.some(entry=>
    entry.location.scope==='verification' && entry.location.recordId===recordId &&
    JSON.stringify(entry.location.valuePath.slice(-tail.length))===JSON.stringify(tail) && entry.value===value);
  assert.ok(hasEntry(savedPass.id,['results',0,'selector'],'.empty-list'));
  assert.ok(hasEntry(savedPass.id,['steps',0,'value'],'0'));
  assert.ok(hasEntry(savedPass.id,['results',0,'actualCount'],'0'));
  assert.ok(hasEntry(savedPass.id,['results',0,'detail'],'期望 0 个，实际 0 个。'));
  assert.ok(hasEntry(savedFail.id,['results',0,'selector'],'.result-item'));
  assert.ok(hasEntry(savedFail.id,['steps',0,'value'],'0'));
  assert.ok(hasEntry(savedFail.id,['results',0,'actualCount'],'2'));
});

test('ordinary pre-review test reuses receipt on model-unavailable empty retry with model switch, and reruns on external edit, script change, or ordinary manual retry',async t=>{
  const tempRoot=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-model-switch-prereview-')));
  const folder=path.join(tempRoot,'project');
  const countFile=path.join(tempRoot,'count.txt');
  await fs.mkdir(folder);
  await fs.writeFile(countFile,'');
  await fs.writeFile(path.join(folder,'app.txt'),'v1\n');
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'check.cjs'),`
    const fs=require('node:fs');
    fs.appendFileSync(${JSON.stringify(countFile)},'x');
  `);

  const seen=[];
  let reviewBehavior=null;
  const runStep=async({role,prompt})=>{
    seen.push({roleId:role.id,provider:role.provider,model:role.model,access:role.access,prompt});
    if(role.id==='developer') return {text:'已完成开发改动。',sessionId:'dev-1',model:role.model};
    return reviewBehavior({role,prompt});
  };

  const db=path.join(tempRoot,'workspace.sqlite');
  const store=new Store(db);
  const engine=new Engine(store,{runStep,probeTools:async()=>[]});
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const verification=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:tempRoot});
  engine.preReviewValidation=(thread,run,signal,targets,opts)=>verification.runPreReviewTest(thread,run,signal,targets,opts);
  await engine.setProject(folder);
  t.after(async()=>{
    await verification.close();
    await engine.stop();
    if(store.db.isOpen) store.close();
    await fs.rm(tempRoot,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });

  const settleRun=async(threadId,runId)=>{
    for(let i=0;i<600;i++) {
      const {run}=engine.resolve({threadId,runId});
      if(!['queued','running'].includes(run.state) && !engine.active.has(run.id)) return run;
      await delay(10);
    }
    throw new Error('run did not settle');
  };
  const testRuns=async()=>(await fs.readFile(countFile,'utf8')).length;
  const makeRun=(id,model='model-a')=>({
    id,
    state:'queued',
    createdAt:Date.now(),
    prompt:'请完成开发并审查',
    autoReviewTest:'npm:test',
    autoReviewTiming:'before-review',
    steps:[
      {id:'dev',roleId:'developer',roleName:'开发工程师',provider:'codex',model:'gpt-5',effort:'',
        role:{id:'developer',name:'开发工程师',provider:'codex',model:'gpt-5',effort:'',access:'write',prompt:''},
        kind:'work',goal:'修改代码',access:'write',dependsOn:[],state:'queued',detail:'',output:'',error:'',sessionId:'',files:[],diff:'',attempt:1},
      {id:'rev',roleId:'reviewer',roleName:'审查员',provider:'antigravity',model,effort:'',
        role:{id:'reviewer',name:'审查员',provider:'antigravity',model,effort:'',access:'read',prompt:''},
        kind:'review',goal:'只读审查',access:'read',dependsOn:['dev'],state:'queued',detail:'',output:'',error:'',sessionId:'',files:[],diff:'',attempt:1},
    ],
  });

  // 1. 同一文件版本：首次审查因模型不可用且无正文失败，明确换模型后不再重跑测试
  const r1=makeRun('r1');
  const thread={id:'t1',project:folder,title:'换模型复用测试',createdAt:1,updatedAt:1,runs:[r1]};
  store.save(thread);
  reviewBehavior=async()=>{throw new Error('当前模型不可用');};
  engine.enqueue(thread,r1);
  await settleRun('t1','r1');
  assert.equal(r1.state,'failed');
  assert.equal(await testRuns(),1);
  assert.equal(r1.verifications.length,1);
  const firstReceiptId=r1.verifications[0].id;
  assert.match(r1.verifications[0].preReview.workspace,/^[a-f0-9]{64}$/);
  assert.equal(r1.steps[1].failure.kind,'model');
  assert.equal(r1.steps[1].output,'');

  reviewBehavior=async({role})=>({
    text:JSON.stringify({verdict:'pass',summary:'换模型审查通过',checks:['核对工作台回执']}),
    sessionId:'rev-2',
    model:role.model,
  });
  engine.retry({threadId:'t1',runId:'r1',stepId:'rev',expectedAttempt:1,modelOverride:{provider:'antigravity',model:'model-b',effort:''}});
  await settleRun('t1','r1');
  assert.equal(r1.state,'completed');
  assert.equal(await testRuns(),1);
  assert.equal(r1.verifications.length,1);
  assert.equal(r1.verifications[0].id,firstReceiptId);
  const rev1=r1.steps[1];
  assert.equal(rev1.access,'read');
  assert.equal(rev1.attempt,2);
  assert.equal(rev1.attemptHistory.length,1);
  assert.equal(rev1.attemptHistory[0].model,'model-a');
  assert.equal(rev1.attemptHistory[0].failure.kind,'model');
  assert.equal(rev1.preReviewVerificationId,firstReceiptId);
  assert.ok(seen.at(-1).prompt.includes(firstReceiptId));

  // 2. 外部修改项目文件后，换模型重试必须重跑测试
  const r2=makeRun('r2');
  thread.runs.push(r2);
  store.save(thread);
  reviewBehavior=async()=>{throw new Error('model unavailable');};
  engine.enqueue(thread,r2);
  await settleRun('t1','r2');
  assert.equal(await testRuns(),2);
  await fs.writeFile(path.join(folder,'app.txt'),'v2-external\n');
  reviewBehavior=async({role})=>({
    text:JSON.stringify({verdict:'pass',summary:'外部改动重测后通过',checks:['重新测试']}),
    sessionId:'rev-3',
    model:role.model,
  });
  engine.retry({threadId:'t1',runId:'r2',stepId:'rev',expectedAttempt:1,modelOverride:{provider:'antigravity',model:'model-b',effort:''}});
  await settleRun('t1','r2');
  assert.equal(r2.state,'completed');
  assert.equal(await testRuns(),3);
  assert.equal(r2.verifications.length,2);
  assert.notEqual(r2.steps[1].preReviewVerificationId,r2.verifications[0].id);
  assert.equal(r2.steps[1].preReviewVerificationId,r2.verifications[1].id);

  // 3. 测试脚本变更后，换模型重试必须重跑测试
  const r3=makeRun('r3');
  thread.runs.push(r3);
  store.save(thread);
  reviewBehavior=async()=>{throw new Error('model unavailable');};
  engine.enqueue(thread,r3);
  await settleRun('t1','r3');
  assert.equal(await testRuns(),4);
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs --updated'}}));
  reviewBehavior=async({role})=>({
    text:JSON.stringify({verdict:'pass',summary:'脚本变更重测后通过',checks:['脚本更新重测']}),
    sessionId:'rev-4',
    model:role.model,
  });
  engine.retry({threadId:'t1',runId:'r3',stepId:'rev',expectedAttempt:1,modelOverride:{provider:'antigravity',model:'model-b',effort:''}});
  await settleRun('t1','r3');
  assert.equal(r3.state,'completed');
  assert.equal(await testRuns(),5);
  assert.equal(r3.verifications.length,2);
  assert.equal(r3.steps[1].access,'read');
  assert.notEqual(r3.steps[1].preReviewVerificationId,r3.verifications[0].id);
  assert.equal(r3.steps[1].preReviewVerificationId,r3.verifications[1].id);

  // 4. 普通手动重试（非模型不可用无正文）仍遵循已有回归，必须重跑测试
  const r4=makeRun('r4');
  thread.runs.push(r4);
  store.save(thread);
  reviewBehavior=async()=>{throw new Error('ECONNRESET');};
  engine.enqueue(thread,r4);
  await settleRun('t1','r4');
  assert.equal(r4.steps[1].failure.kind,'network');
  assert.equal(await testRuns(),6);
  reviewBehavior=async({role})=>({
    text:JSON.stringify({verdict:'pass',summary:'普通手动重试重测后通过',checks:['普通重试重测']}),
    sessionId:'rev-5',
    model:role.model,
  });
  engine.retry({threadId:'t1',runId:'r4',stepId:'rev',expectedAttempt:1,modelOverride:{provider:'antigravity',model:'model-b',effort:''}});
  await settleRun('t1','r4');
  assert.equal(r4.state,'completed');
  assert.equal(await testRuns(),7);
  assert.equal(r4.verifications.length,2);
  assert.equal(r4.steps[1].access,'read');
  assert.notEqual(r4.steps[1].preReviewVerificationId,r4.verifications[0].id);
  assert.equal(r4.steps[1].preReviewVerificationId,r4.verifications[1].id);
});

test('canReusePreReviewOnModelSwitch rechecks concurrency and writes after async checks, and runPreReviewTest merges passed records still finishing in active',async t=>{
  const tempRoot=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-prereview-concurrency-')));
  const folder=path.join(tempRoot,'project');
  const countFile=path.join(tempRoot,'count.txt');
  await fs.mkdir(folder);
  await fs.writeFile(countFile,'');
  await fs.writeFile(path.join(folder,'app.txt'),'v1\n');
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'check.cjs'),`
    const fs=require('node:fs');
    fs.appendFileSync(${JSON.stringify(countFile)},'x');
  `);

  const store=new Store(path.join(tempRoot,'workspace.sqlite'));
  const engine=new Engine(store,{runStep:async()=>({text:'ok'}),probeTools:async()=>[]});
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:tempRoot});
  await engine.setProject(folder);
  t.after(async()=>{
    await work.close();
    await engine.stop();
    if(store.db.isOpen) store.close();
    await fs.rm(tempRoot,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });

  const testRuns=async()=>(await fs.readFile(countFile,'utf8')).length;
  const makeReadyRun=runId=>{
    const writeStep={id:'dev',roleId:'developer',roleName:'开发工程师',provider:'codex',model:'gpt-5',effort:'',
      role:{id:'developer',name:'开发工程师',provider:'codex',model:'gpt-5',effort:'',access:'write',prompt:''},
      kind:'work',goal:'修改代码',access:'write',dependsOn:[],state:'completed',startedAt:100,finishedAt:200,attempt:1};
    const revStep={id:'rev',roleId:'reviewer',roleName:'审查员',provider:'antigravity',model:'model-a',effort:'',
      role:{id:'reviewer',name:'审查员',provider:'antigravity',model:'model-a',effort:'',access:'read',prompt:''},
      kind:'review',goal:'只读审查',access:'read',dependsOn:['dev'],state:'queued',attempt:1};
    const run={id:runId,state:'running',createdAt:50,prompt:'开发并审查',autoReviewTest:'npm:test',autoReviewTiming:'before-review',steps:[writeStep,revStep]};
    return {run,writeStep,revStep};
  };

  // 命令查询期间启动同项目验证，旧回执即使文件身份相同也不能复用。
  const {run:r1,revStep:rev1}=makeReadyRun('r1');
  const thread={id:'t1',project:folder,title:'并发复现',createdAt:1,updatedAt:1,runs:[r1]};
  store.save(thread);
  const first=await work.runPreReviewTest(thread,r1,undefined,[rev1]);
  assert.equal(first.state,'passed');
  assert.match(first.preReview.workspace,/^[a-f0-9]{64}$/);
  assert.equal(await testRuns(),1);

  rev1.state='failed';
  rev1.startedAt=first.finishedAt+1;
  rev1.finishedAt=first.finishedAt+2;
  rev1.output='';
  rev1.failure={kind:'model',title:'当前模型不可用',hint:''};
  rev1.preReviewVerificationId=first.id;
  r1.state='failed';
  engine.enqueue=()=>{};
  engine.retry({threadId:'t1',runId:'r1',stepId:'rev',expectedAttempt:1,modelOverride:{provider:'antigravity',model:'model-b',effort:''}});
  r1.state='running';

  let injectedConcurrency=false;
  const concurrent=Promise.withResolvers();
  const realEntry=commands.entry.bind(commands);
  commands.entry=async(root,id,group)=>{
    const entry=await realEntry(root,id,group);
    injectedConcurrency=true;
    work.active.set('concurrent-job',{
      controller:new AbortController(),
      runId:'other-run',
      project:projectTeamKey(folder),
      job:concurrent.promise,
    });
    return entry;
  };
  try {
    assert.equal(await work.canReusePreReviewOnModelSwitch(thread,r1,first,[rev1]),false);
    assert.equal(injectedConcurrency,true);
  } finally {
    commands.entry=realEntry;
    work.active.delete('concurrent-job');
    concurrent.resolve();
  }

  // 异步核对已通过，调用方接收结果前出现后续写入，重测必须绑定新写入时间。
  const checkReuse=work.canReusePreReviewOnModelSwitch.bind(work);
  const lastWriteAt=first.finishedAt+1;
  work.canReusePreReviewOnModelSwitch=async(...args)=>{
    const canReuse=await checkReuse(...args);
    assert.equal(canReuse,true);
    thread.runs.push({
      id:'other-write-run',
      state:'completed',
      steps:[{id:'w2',access:'write',state:'completed',startedAt:lastWriteAt,finishedAt:lastWriteAt}],
    });
    return canReuse;
  };
  const rerunAfterWrite=await work.runPreReviewTest(thread,r1,undefined,[rev1]);
  work.canReusePreReviewOnModelSwitch=checkReuse;
  assert.notEqual(rerunAfterWrite.id,first.id);
  assert.equal(rerunAfterWrite.state,'passed');
  assert.equal(rerunAfterWrite.preReview.lastWriteAt,lastWriteAt);
  assert.equal(await testRuns(),2);

  // 回执已标为 passed，但验证任务仍在收尾，重试应等同一任务完成。
  const {run:r2,revStep:rev2}=makeReadyRun('r2');
  const thread2={id:'t2',project:folder,title:'收尾合并',createdAt:1,updatedAt:1,runs:[r2]};
  store.save(thread2);
  const reachedTail=Promise.withResolvers();
  const tailGate=Promise.withResolvers();
  const realComplete=work.complete.bind(work);
  work.complete=async(...args)=>{
    const record=await realComplete(...args);
    reachedTail.resolve(record);
    await tailGate.promise;
    return record;
  };
  const job1=work.runPreReviewTest(thread2,r2,undefined,[rev2]);
  let job2;
  const tailRecord=await Promise.race([reachedTail.promise,job1]);
  try {
    assert.equal(tailRecord.state,'passed');
    assert.ok(work.active.get(tailRecord.id)?.job);
    rev2.preReviewRetryOf=tailRecord.id;
    job2=work.runPreReviewTest(thread2,r2,undefined,[rev2]);
    const pending=Symbol('pending');
    assert.equal(await Promise.race([job2,delay(0,pending)]),pending);
    assert.equal(r2.verifications.length,1);
  } finally {
    tailGate.resolve();
  }
  const [res1,res2]=await Promise.all([job1,job2]);
  assert.equal(res1.id,res2.id);
  assert.equal(res1.id,tailRecord.id);
  assert.equal(await testRuns(),3);
});

test('LocalBrowser.run and ProjectVerification abort during native capturePage or CDP screenshot fallback immediately close window, mark interrupted, preserve passed steps, and write no image',async t=>{
  const temp=await fs.realpath(os.tmpdir());
  const folder=await fs.realpath(await fs.mkdtemp(path.join(temp,'ad-browser-capture-abort-')));
  const db=path.join(folder,'workspace.sqlite');
  const store=new Store(db);
  const engine=new Engine(store,{});
  const commands={catalog:async()=>({tests:[],servers:[]}),serverState:()=>({state:'stopped'}),close:async()=>{}};

  let mode='native-pass';
  let captureEntered,captureGate,cdpEntered,cdpGate;
  const windows=[];
  const jpegBytes=Buffer.from([255,216,255,217]);

  class FakeBrowserWindow {
    constructor() {
      this.destroyed=false;
      this.destroyCount=0;
      this.listeners=new Map();
      windows.push(this);
      const session={
        webRequest:{onBeforeRequest(){}},
        setPermissionRequestHandler(){},
        setPermissionCheckHandler(){},
        on(){},
        async setProxy(){},
      };
      this.webContents={
        session,
        setWindowOpenHandler(){},
        on(){},
        debugger:{
          attached:false,
          attach(){this.attached=true;},
          isAttached(){return this.attached;},
          async sendCommand(method){
            if(method==='Page.captureScreenshot') {
              if(mode==='cdp-abort') {
                cdpEntered?.resolve();
                return cdpGate.promise;
              }
              if(mode==='both-fail') throw new Error('cdp capture failed');
              return {data:jpegBytes.toString('base64')};
            }
            return {};
          },
        },
        getURL:()=>'http://localhost:5173/done',
        getTitle:()=>'Done Page',
        async capturePage(){
          if(mode==='native-abort') {
            captureEntered?.resolve();
            return captureGate.promise;
          }
          if(mode==='cdp-abort' || mode==='both-fail') return {isEmpty:()=>true};
          return {isEmpty:()=>false,resize:()=>({toJPEG:()=>jpegBytes})};
        },
        executeJavaScriptInIsolatedWorld:async(_world,[{code}])=>{
          if(code.includes('requestAnimationFrame')) return undefined;
          return {detail:'已渲染完成'};
        },
      };
    }
    removeMenu(){}
    once(event,fn){this.listeners.set(event,fn);}
    isDestroyed(){return this.destroyed;}
    destroy(){
      this.destroyCount++;
      this.destroyed=true;
      this.listeners.get('closed')?.();
    }
    async loadURL(){}
  }

  const browser=new LocalBrowser(FakeBrowserWindow);
  const verification=new ProjectVerification({engine,commands,browser,dataDir:folder});
  t.after(async()=>{
    await verification.close();
    await engine.stop();
    if(store.db.isOpen) store.close();
    await fs.rm(folder,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });

  const input={url:'http://localhost:5173/',steps:[{action:'assertText',selector:'#status',value:'完成'}]};

  // 1. LocalBrowser.run 在原生 capturePage 等待期间收到停止请求
  mode='native-abort';
  captureEntered=Promise.withResolvers();
  captureGate=Promise.withResolvers();
  const ac1=new AbortController();
  const run1=browser.run(input,ac1.signal);
  await captureEntered.promise;
  const win1=windows.at(-1);
  assert.equal(win1.isDestroyed(),false);
  ac1.abort();
  assert.equal(win1.isDestroyed(),true);
  assert.equal(win1.destroyCount,1);
  const report1=await Promise.race([run1,delay(500,'timeout')]);
  assert.notEqual(report1,'timeout');
  assert.equal(report1.state,'interrupted');
  assert.equal(report1.error,'已停止浏览器验收。');
  assert.equal(report1.image,undefined);
  assert.equal(report1.evidenceError,undefined);
  assert.equal(report1.results.length,1);
  assert.equal(report1.results[0].state,'passed');
  assert.equal(report1.results[0].detail,'已渲染完成');
  assert.ok(Number.isFinite(report1.results[0].finishedAt));
  captureGate.resolve({isEmpty:()=>false,resize:()=>({toJPEG:()=>jpegBytes})});
  await delay(20);
  assert.equal(report1.state,'interrupted');
  assert.equal(report1.image,undefined);

  // 2. LocalBrowser.run 在 CDP Page.captureScreenshot 回退等待期间收到停止请求
  mode='cdp-abort';
  cdpEntered=Promise.withResolvers();
  cdpGate=Promise.withResolvers();
  const ac2=new AbortController();
  const run2=browser.run(input,ac2.signal);
  await cdpEntered.promise;
  const win2=windows.at(-1);
  assert.equal(win2.isDestroyed(),false);
  ac2.abort();
  assert.equal(win2.isDestroyed(),true);
  assert.equal(win2.destroyCount,1);
  const report2=await Promise.race([run2,delay(500,'timeout')]);
  assert.notEqual(report2,'timeout');
  assert.equal(report2.state,'interrupted');
  assert.equal(report2.error,'已停止浏览器验收。');
  assert.equal(report2.image,undefined);
  assert.equal(report2.evidenceError,undefined);
  assert.equal(report2.results.length,1);
  assert.equal(report2.results[0].state,'passed');
  assert.equal(report2.results[0].detail,'已渲染完成');
  cdpGate.resolve({data:jpegBytes.toString('base64')});
  await delay(20);
  assert.equal(report2.state,'interrupted');
  assert.equal(report2.image,undefined);

  // 3. ProjectVerification 端到端回归：正常保存截图、原生/CDP 停止不写图、截图失败保留原语义
  const run={id:'r1',state:'completed',steps:[]};
  const thread={id:'t1',project:folder,title:'浏览器停止回归',createdAt:1,updatedAt:1,runs:[run]};
  store.save(thread);
  const ref={threadId:'t1',runId:'r1'};

  mode='native-pass';
  const passedRecord=await verification.run({...ref,kind:'browser',...input});
  assert.equal(passedRecord.state,'passed');
  assert.equal(passedRecord.hasImage,true);
  assert.match(await verification.image({...ref,id:passedRecord.id}),/^data:image\/jpeg;base64,/);

  mode='native-abort';
  captureEntered=Promise.withResolvers();
  captureGate=Promise.withResolvers();
  const vJob1=verification.run({...ref,kind:'browser',...input});
  const vId1=run.verifications.at(-1).id;
  await captureEntered.promise;
  const vWin1=windows.at(-1);
  assert.equal(vWin1.isDestroyed(),false);
  assert.equal(verification.cancel({...ref,id:vId1}),true);
  assert.equal(vWin1.isDestroyed(),true);
  const vRes1=await Promise.race([vJob1,delay(500,'timeout')]);
  assert.notEqual(vRes1,'timeout');
  assert.equal(vRes1.state,'interrupted');
  assert.equal(vRes1.error,'已停止浏览器验收。');
  assert.notEqual(vRes1.hasImage,true);
  assert.equal(vRes1.results[0].state,'passed');
  await assert.rejects(fs.access(path.join(folder,'verification-images',vId1+'.jpg')));
  captureGate.resolve({isEmpty:()=>false,resize:()=>({toJPEG:()=>jpegBytes})});
  await delay(20);
  assert.equal((await verification.info(folder,ref)).records.find(r=>r.id===vId1).state,'interrupted');
  await assert.rejects(verification.image({...ref,id:vId1}));

  mode='cdp-abort';
  cdpEntered=Promise.withResolvers();
  cdpGate=Promise.withResolvers();
  const vJob2=verification.run({...ref,kind:'browser',...input});
  const vId2=run.verifications.at(-1).id;
  await cdpEntered.promise;
  const vWin2=windows.at(-1);
  assert.equal(vWin2.isDestroyed(),false);
  assert.equal(verification.cancel({...ref,id:vId2}),true);
  assert.equal(vWin2.isDestroyed(),true);
  const vRes2=await Promise.race([vJob2,delay(500,'timeout')]);
  assert.notEqual(vRes2,'timeout');
  assert.equal(vRes2.state,'interrupted');
  assert.equal(vRes2.error,'已停止浏览器验收。');
  assert.notEqual(vRes2.hasImage,true);
  assert.equal(vRes2.results[0].state,'passed');
  await assert.rejects(fs.access(path.join(folder,'verification-images',vId2+'.jpg')));
  cdpGate.resolve({data:jpegBytes.toString('base64')});
  await delay(20);
  assert.equal((await verification.info(folder,ref)).records.find(r=>r.id===vId2).state,'interrupted');
  await assert.rejects(verification.image({...ref,id:vId2}));

  mode='both-fail';
  const noImagePassed=await verification.run({...ref,kind:'browser',...input});
  assert.equal(noImagePassed.state,'passed');
  assert.equal(noImagePassed.evidenceError,'Chromium 未返回页面截图。');
  assert.notEqual(noImagePassed.hasImage,true);
  assert.equal((await verification.info(folder,ref)).records.find(r=>r.id===passedRecord.id).state,'passed');
});

test('read-only review evidence continuation reuses matching passed pre-review test once and reruns on changes or invalid claims',async t=>{
  const tempRoot=await fs.mkdtemp(path.join(os.tmpdir(),'ad-review-evidence-reuse-'));
  const folder=path.join(tempRoot,'project');
  const countFile=path.join(tempRoot,'test-runs.log');
  await fs.mkdir(folder,{recursive:true});
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs'}}));
  await fs.writeFile(path.join(folder,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(folder,'src.cjs'),'module.exports = 1;\n');
  await fs.writeFile(path.join(folder,'check.cjs'),`
    const fs=require('node:fs');
    fs.appendFileSync(${JSON.stringify(countFile)},'x');
  `);

  const store=new Store(path.join(tempRoot,'workspace.sqlite'));
  const reviewPrompts=[];
  const reviewAccesses=[];
  let reviewRound=0;
  const engine=new Engine(store,{
    probeTools:async()=>[],
    runStep:async({role,prompt,schema})=>{
      if(role.id==='manager' && schema) return {text:JSON.stringify({reply:'分派开发和审查',tasks:[
        {key:'dev',role:'developer',goal:'更新源码',after:[]},
        {key:'rev',role:'reviewer',goal:'只读审查',after:['dev']},
      ]})};
      if(role.id==='developer') return {text:'开发已完成'};
      if(role.id==='reviewer') {
        reviewRound++;
        reviewPrompts.push(prompt);
        reviewAccesses.push(role.access);
        if(reviewRound===1) {
          return {text:JSON.stringify({verdict:'unverified',summary:'历史证据尚未复核',checks:['待补证']})};
        }
        return {text:JSON.stringify({verdict:'pass',summary:'补证后审查通过',checks:['证据与回执一致']})};
      }
      return {text:'汇总完成'};
    },
  });
  const commands=new ProjectCommands({testTimeoutMs:25000});
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:tempRoot});
  engine.preReviewValidation=(...args)=>work.runPreReviewTest(...args);
  t.after(async()=>{
    await work.close();
    await engine.stop();
    if(store.db.isOpen) store.close();
    await fs.rm(tempRoot,{recursive:true,force:true,maxRetries:4,retryDelay:40});
  });
  await engine.setProject(folder);
  await engine.saveProjectTeam(folder,{roleIds:store.roles.map(role=>role.id),autoReviewTest:'npm:test',autoReviewTiming:'before-review'});

  const testRuns=async()=>(await fs.readFile(countFile,'utf8').catch(()=>'')).length;
  const until=async predicate=>{
    const deadline=Date.now()+10000;
    while(!predicate()) {
      if(Date.now()>deadline) throw new Error('Run timed out');
      await delay(20);
    }
  };

  const ids=await engine.send({text:'请 @开发工程师 修改 src.cjs，由 @审查员 只读核对。'});
  const {thread,run}=engine.resolve(ids);
  await until(()=>run.state==='failed' && !engine.active.has(run.id));

  const review=run.steps.find(s=>s.kind==='review');
  assert.equal(review.state,'failed');
  assert.equal(review.verdict,'unverified');
  assert.equal(review.access,'read');
  assert.equal(await testRuns(),1);
  const firstId=review.preReviewVerificationId;
  assert.ok(firstId);
  assert.match(run.verifications[0].preReview.workspace,/^[a-f0-9]{64}$/);

  // 1. 错误回执和旧尝试无法冒用
  assert.throws(()=>engine.retry({...ids,stepId:review.id,expectedAttempt:1,reviewEvidence:'   ',verificationId:firstId}),/补充/);
  assert.throws(()=>engine.retry({...ids,stepId:review.id,expectedAttempt:1,reviewEvidence:'证据'}),/同时提供/);
  assert.throws(()=>engine.retry({...ids,stepId:review.id,expectedAttempt:1,reviewEvidence:'证据',verificationId:'wrong-id'}),/不匹配/);
  assert.throws(()=>engine.retry({...ids,stepId:review.id,expectedAttempt:2,reviewEvidence:'证据',verificationId:firstId}),/已有新的执行记录/);

  // 2. 同一工作区补证并继续审查：只跑一次，旧证据与新证据在新尝试可见，且只读不获得写权限
  const evidenceRequest={
    ...ids,
    stepId:review.id,
    expectedAttempt:1,
    reviewEvidence:'已核对第 336 轮基线回执，工作区一致',
    verificationId:firstId,
  };
  const summary=run.steps.find(step=>step.kind==='summary');
  summary.state='cancelled';
  run.supplements=[{id:'earlier-evidence',text:'早先提供的历史证据',createdAt:run.createdAt}];
  store.save(thread);
  const beforeSave=structuredClone(thread);
  const beforePending=engine.pending.length;
  t.mock.method(store,'save',()=>{
    assert.equal(run.state,'queued');
    assert.equal(review.state,'queued');
    assert.equal(summary.state,'queued');
    throw new Error('fixture: write failed');
  },{times:1});
  assert.throws(()=>engine.retry(evidenceRequest),/fixture: write failed/);
  assert.deepEqual(thread,beforeSave);
  assert.equal(engine.pending.length,beforePending);
  assert.equal(engine.active.has(run.id),false);
  assert.equal(await testRuns(),1);

  engine.retry(evidenceRequest);
  // 排队前即写入 supplements，避免审查者抢先启动看不到证据
  assert.equal(run.supplements?.length,2);
  assert.equal(run.supplements[1].text,evidenceRequest.reviewEvidence);
  await until(()=>run.state==='completed' && !engine.active.has(run.id));
  assert.equal(await testRuns(),1);
  assert.equal(review.preReviewVerificationId,firstId);
  assert.equal(review.access,'read');
  assert.deepEqual(reviewAccesses,['read','read']);
  assert.match(reviewPrompts[1],/已核对第 336 轮基线回执，工作区一致/);
  assert.match(reviewPrompts[1],/历史证据尚未复核/);
  assert.match(reviewPrompts[1],/早先提供的历史证据/);

  // 3. 源码变化、命令变化、回执不完整、存在正在执行的其他任务时重新验证
  const makeUnverifiedRun=async(runId)=>{
    const w={id:'w-'+runId,roleId:'developer',roleName:'开发工程师',provider:'codex',model:'m',effort:'',
      role:{id:'developer',name:'开发工程师',provider:'codex',model:'m',effort:'',access:'write',prompt:''},
      kind:'work',goal:'修改',access:'write',dependsOn:[],state:'completed',startedAt:10,finishedAt:20,attempt:1};
    const r={id:'r-'+runId,roleId:'reviewer',roleName:'审查员',provider:'codex',model:'m',effort:'',
      role:{id:'reviewer',name:'审查员',provider:'codex',model:'m',effort:'',access:'read',prompt:''},
      kind:'review',goal:'审查',access:'read',dependsOn:[w.id],state:'failed',verdict:'unverified',
      startedAt:30,finishedAt:40,attempt:1,
      attemptHistory:[],output:'先前待验证'};
    const testRun={id:runId,state:'failed',createdAt:1,prompt:'开发并审查',autoReviewTest:'npm:test',autoReviewTiming:'before-review',steps:[w,r]};
    const th={id:'th-'+runId,project:folder,title:runId,createdAt:1,updatedAt:1,runs:[testRun]};
    store.save(th);
    const rec=await work.runPreReviewTest(th,testRun,undefined,[r]);
    r.preReviewVerificationId=rec.id;
    return {th,testRun,r,rec};
  };

  // 3a. 源码变化
  const c1=await makeUnverifiedRun('src-change');
  const beforeSrcRuns=await testRuns();
  engine.enqueue=()=>{};
  engine.retry({threadId:c1.th.id,runId:c1.testRun.id,stepId:c1.r.id,expectedAttempt:1,reviewEvidence:'补证1',verificationId:c1.rec.id});
  await fs.writeFile(path.join(folder,'src.cjs'),'module.exports = 2;\n');
  const rerunSrc=await work.runPreReviewTest(c1.th,c1.testRun,undefined,[c1.r]);
  assert.notEqual(rerunSrc.id,c1.rec.id);
  assert.equal(await testRuns(),beforeSrcRuns+1);
  c1.testRun.state='completed';

  // 3b. 命令变化
  const c2=await makeUnverifiedRun('cmd-change');
  const beforeCmdRuns=await testRuns();
  engine.retry({threadId:c2.th.id,runId:c2.testRun.id,stepId:c2.r.id,expectedAttempt:1,reviewEvidence:'补证2',verificationId:c2.rec.id});
  const commandLookup=t.mock.method(commands,'entry',async()=>({command:'changed command'}),{times:1});
  assert.equal(await work.canReusePreReviewOnModelSwitch(c2.th,c2.testRun,c2.rec,[c2.r]),false);
  assert.equal(commandLookup.mock.callCount(),1);
  await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({scripts:{test:'node check.cjs --changed'}}));
  const rerunCmd=await work.runPreReviewTest(c2.th,c2.testRun,undefined,[c2.r]);
  assert.notEqual(rerunCmd.id,c2.rec.id);
  assert.equal(await testRuns(),beforeCmdRuns+1);
  c2.testRun.state='completed';

  // 3c. 回执不完整（缺少 workspace 指纹）
  const c3=await makeUnverifiedRun('incomplete-receipt');
  const beforeIncRuns=await testRuns();
  delete c3.rec.preReview.workspace;
  engine.retry({threadId:c3.th.id,runId:c3.testRun.id,stepId:c3.r.id,expectedAttempt:1,reviewEvidence:'补证3',verificationId:c3.rec.id});
  const rerunInc=await work.runPreReviewTest(c3.th,c3.testRun,undefined,[c3.r]);
  assert.notEqual(rerunInc.id,c3.rec.id);
  assert.equal(await testRuns(),beforeIncRuns+1);
  c3.testRun.state='completed';

  // 3d. 存在正在执行的其他任务
  const c4=await makeUnverifiedRun('concurrent-job');
  const beforeConRuns=await testRuns();
  engine.retry({threadId:c4.th.id,runId:c4.testRun.id,stepId:c4.r.id,expectedAttempt:1,reviewEvidence:'补证4',verificationId:c4.rec.id});
  const gate=Promise.withResolvers();
  work.active.set('other-job',{controller:new AbortController(),runId:'other',project:projectTeamKey(folder),job:gate.promise});
  const rerunConPromise=work.runPreReviewTest(c4.th,c4.testRun,undefined,[c4.r]);
  work.active.delete('other-job');
  gate.resolve();
  const rerunCon=await rerunConPromise;
  assert.notEqual(rerunCon.id,c4.rec.id);
  assert.equal(await testRuns(),beforeConRuns+1);
  c4.testRun.state='completed';

  // 3e. 普通重试默认行为不复用
  const c5=await makeUnverifiedRun('plain-retry');
  const beforePlainRuns=await testRuns();
  engine.retry({threadId:c5.th.id,runId:c5.testRun.id,stepId:c5.r.id,expectedAttempt:1});
  assert.equal(c5.r.preReviewEvidenceReuse,undefined);
  const rerunPlain=await work.runPreReviewTest(c5.th,c5.testRun,undefined,[c5.r]);
  assert.notEqual(rerunPlain.id,c5.rec.id);
  assert.equal(await testRuns(),beforePlainRuns+1);
  c5.testRun.state='completed';

  const c6=await makeUnverifiedRun('different-receipt');
  const other=await work.begin(c6.th,c6.testRun,{kind:'test',scriptId:c6.rec.scriptId,preReview:{...c6.rec.preReview}});
  assert.equal(other.state,'passed');
  delete c6.rec.preReview.writeVersion;
  const beforeDifferentRuns=await testRuns();
  engine.retry({threadId:c6.th.id,runId:c6.testRun.id,stepId:c6.r.id,expectedAttempt:1,reviewEvidence:'补证6',verificationId:c6.rec.id});
  const rerunDifferent=await work.runPreReviewTest(c6.th,c6.testRun,undefined,[c6.r]);
  assert.equal(rerunDifferent.state,'passed');
  assert.notEqual(rerunDifferent.id,c6.rec.id);
  assert.notEqual(rerunDifferent.id,other.id);
  assert.equal(await testRuns(),beforeDifferentRuns+1);
});

test('preReviewContext and real reviewer/manager prompts include verified total duration only for matching workbench receipts',()=>{
  const {workerPrompt,preReviewContext}=require('../core/planning.cjs');
  const {reviewWriteVersion}=require('../core/project-verification.cjs');
  const receiptId='7483999e-b2d6-4289-92d7-b1d440b37ab9';
  const startedAt=1700000000000;
  const finishedAt=startedAt+107388;
  const roles=[
    {id:'manager',name:'项目经理',access:'read',provider:'codex',prompt:'汇总'},
    {id:'developer',name:'开发工程师',access:'write',provider:'codex',prompt:'开发'},
    {id:'reviewer',name:'审查员',access:'read',provider:'antigravity',prompt:'审查'},
  ];
  const devStep={id:'s-dev',roleId:'developer',roleName:'开发工程师',role:roles[1],kind:'work',access:'write',dependsOn:[],state:'completed',startedAt:startedAt-200,finishedAt:startedAt-100,output:'done'};
  const receipt={
    id:receiptId,
    kind:'test',
    scriptId:'npm:test:review',
    command:'npm run test:review',
    state:'passed',
    exitCode:0,
    workbenchTest:true,
    startedAt,
    finishedAt,
    log:'[Review] 阶段 1/2 npm test 状态 通过（退出码 0）\n[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）\n耗时 999.9 秒',
    preReview:{writeVersion:reviewWriteVersion({steps:[devStep]}),lastWriteAt:startedAt-100},
  };
  const revStep={id:'s-rev',roleId:'reviewer',roleName:'审查员',role:roles[2],kind:'review',access:'read',dependsOn:['s-dev'],state:'completed',startedAt:finishedAt+10,finishedAt:finishedAt+50,preReviewVerificationId:receiptId,verdict:'pass',output:'ok'};
  const sumStep={id:'s-sum',roleId:'manager',roleName:'项目经理',role:roles[0],kind:'summary',access:'read',dependsOn:['s-rev'],state:'running'};
  const run={id:'run-341',prompt:'测试',autoReviewTest:'npm:test:review',autoReviewTiming:'before-review',roles,verifications:[receipt],steps:[devStep,revStep,sumStep]};
  const thread={id:'t-341',project:'D:\\Repo',runs:[run]};

  const reviewerPrompt=workerPrompt(thread,run,revStep,undefined,[],receipt);
  const managerPrompt=workerPrompt(thread,run,sumStep,undefined,[],undefined);
  for(const prompt of [reviewerPrompt,managerPrompt]) {
    assert.match(prompt,/npm:test:review · 通过 · 退出码 0 · 回执 7483999e-b2d6-4289-92d7-b1d440b37ab9 · 总耗时 107\.4 秒（107388 ms）/);
    assert.match(prompt,/阶段 1\/2 npm test 状态 通过（退出码 0）/);
    assert.match(prompt,/阶段 2\/2 npm run test:windows-ui 状态 通过（退出码 0）/);
  }

  // Old record without timestamps, foreign/mismatched receipt, non-workbench receipt, invalid/unordered timestamps, and log self-reported numbers must not generate duration.
  const withoutTime={...receipt,startedAt:undefined,finishedAt:undefined};
  assert.doesNotMatch(preReviewContext(withoutTime,{verifications:[withoutTime]},receiptId),/总耗时/);
  assert.match(preReviewContext(withoutTime,{verifications:[withoutTime]},receiptId),/npm:test:review · 通过 · 退出码 0 · 回执 7483999e/);

  assert.doesNotMatch(preReviewContext(receipt,run,'other-receipt-id'),/总耗时/);
  assert.doesNotMatch(preReviewContext(receipt,{verifications:[]},receiptId),/总耗时/);
  const nonWorkbench={...receipt,workbenchTest:false};
  assert.doesNotMatch(preReviewContext(nonWorkbench,{verifications:[nonWorkbench]},receiptId),/总耗时/);
  for(const bad of [
    {...receipt,startedAt:finishedAt+1},
    {...receipt,startedAt:Number.NaN},
    {...receipt,finishedAt:Number.POSITIVE_INFINITY},
    {...receipt,startedAt:'1000'},
  ]) {
    assert.doesNotMatch(preReviewContext(bad,{verifications:[bad]},receiptId),/总耗时/);
  }
});

test('manager summary uses compact reviewReceiptSummary for trusted 65536-char passed npm:test:review receipts and falls back on failures or untrusted receipts',()=>{
  const {workerPrompt}=require('../core/planning.cjs');
  const {reviewWriteVersion}=require('../core/project-verification.cjs');
  const {collectTestLog}=require('../core/project-test-log.cjs');
  const windowsUiSuites=require('../core/windows-ui-suites.cjs');

  const receiptId='34400000-b2d6-4289-92d7-b1d440b37ab9';
  const startedAt=1700000000000;
  const finishedAt=startedAt+107066;
  const roles=[
    {id:'manager',name:'项目经理',access:'read',provider:'codex',prompt:'汇总'},
    {id:'developer',name:'开发工程师',access:'write',provider:'codex',prompt:'开发'},
    {id:'reviewer',name:'审查员',access:'read',provider:'antigravity',prompt:'审查'},
  ];
  const devStep={id:'s-dev',roleId:'developer',roleName:'开发工程师',role:roles[1],kind:'work',access:'write',dependsOn:[],state:'completed',startedAt:startedAt-200,finishedAt:startedAt-100,output:'done'};
  const revStep={id:'s-rev',roleId:'reviewer',roleName:'审查员',role:roles[2],kind:'review',access:'read',dependsOn:['s-dev'],state:'completed',startedAt:finishedAt+10,finishedAt:finishedAt+50,preReviewVerificationId:receiptId,verdict:'pass',output:'ok'};
  const sumStep={id:'s-sum',roleId:'manager',roleName:'项目经理',role:roles[0],kind:'summary',access:'read',dependsOn:['s-rev'],state:'running'};

  const windowsSummary=exitCode=>[
    '[Review] 阶段 2/2：运行 npm run test:windows-ui',
    '> node desktop/scripts/test-windows-ui.mjs',
    '[Windows UI] 检查汇总（'+windowsUiSuites.length+' 套）',
    ...windowsUiSuites.map(([name])=>name+' · '+(exitCode && name==='smoke-readonly-result-ui.cjs'
      ?'失败 · 退出码 1 · 3338ms':'通过 · 退出码 0 · 12ms')),
    '[Windows UI] 测试前源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 测试后源文件 SHA-256 '+'a'.repeat(64),
    '[Windows UI] 总退出码 '+exitCode,
    '[Review] 阶段 2/2（npm run test:windows-ui）'+(exitCode?'未通过（退出码 1）。':'通过（退出码 0）。'),
  ];
  const passedFooter=[
    '[Review] 分项摘要',
    '[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
    '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
    '[Review] 阶段 2/2 npm run test:windows-ui 状态 通过（退出码 0）',
    `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
    '[Review] 审查前组合测试全部通过（npm:test + npm:test:windows-ui，总退出码 0）。',
  ];

  const collector=collectTestLog();
  collector.append('HEAD-MARKER\n'+'ok 1 - first test\n'.repeat(250));
  collector.append('MIDDLE-NOISE\n'.repeat(5000));
  collector.append([...windowsSummary(0),...passedFooter].join('\n'));
  const longPassedLog=collector.read();
  assert.equal(longPassedLog.length,65536);

  const writeVersion=reviewWriteVersion({steps:[devStep]});
  const baseReceipt={
    id:receiptId,
    kind:'test',
    scriptId:'npm:test:review',
    command:'npm run test:review',
    state:'passed',
    exitCode:0,
    workbenchTest:true,
    startedAt,
    finishedAt,
    log:longPassedLog,
    preReview:{writeVersion,lastWriteAt:startedAt-100},
  };
  const makeRun=(receipt,autoReviewTest='npm:test:review',reviewReceiptId=receiptId)=>({
    id:'run-344',
    prompt:'测试汇总',
    autoReviewTest,
    autoReviewTiming:'before-review',
    roles,
    verifications:receipt?[receipt]:[],
    steps:[devStep,{...revStep,preReviewVerificationId:reviewReceiptId},sumStep],
  });

  const run=makeRun(baseReceipt);
  const thread={id:'t-344',project:'D:\\Repo',runs:[run]};
  const managerPrompt=workerPrompt(thread,run,sumStep,undefined,[],undefined);
  const reviewerPrompt=workerPrompt(thread,run,{...revStep,state:'running'},undefined,[],baseReceipt);
  const quickRun={...makeRun(baseReceipt),quickDevelopReview:true,requiredTest:'npm:test:review'};
  const antigravity={provider:'antigravity',model:'astra-6.2-max'};
  const summaryPrompt=run=>workerPrompt(thread,run,sumStep,undefined,[],undefined,antigravity);
  const direct=summaryPrompt(quickRun);

  // Source receipt remains intact for audit.
  assert.equal(baseReceipt.log.length,65536);

  // Manager prompt keeps verification policy, receipt metadata, Node & Windows UI counts, and omits raw log excerpt.
  for(const prompt of [managerPrompt,direct]) {
    assert.match(prompt,/项目测试只由工作台执行，以下工作台测试证据仅供只读汇总核对/);
    assert.match(prompt,/工作台审查前测试 · npm:test:review · 通过 · 退出码 0 · 回执 34400000-b2d6-4289-92d7-b1d440b37ab9 · 总耗时 107\.1 秒（107066 ms）/);
    assert.match(prompt,/\nnpm run test:review\n/);
    assert.match(prompt,/\[Review\] 阶段 1\/2 npm test 状态 通过（退出码 0）/);
    assert.match(prompt,/\[Review\] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0/);
    assert.match(prompt,/\[Review\] 阶段 2\/2 npm run test:windows-ui 状态 通过（退出码 0）/);
    assert.match(prompt,new RegExp(`\\[Review\\] Windows UI 统计 共 ${windowsUiSuites.length} 套 · 通过 ${windowsUiSuites.length} · 失败 0 · 未执行 0`));
    assert.doesNotMatch(prompt,/实际输出（仅供核对|HEAD-MARKER|MIDDLE-NOISE/);
  }

  // Reviewer prompt keeps raw log clues.
  assert.match(reviewerPrompt,/实际输出（仅供核对/);
  assert.match(reviewerPrompt,/HEAD-MARKER/);
  assert.match(reviewerPrompt,/中间输出已省略，见验证记录/);

  // Compact manager section is dramatically shorter than the raw excerpt path.
  const managerTail=managerPrompt.slice(managerPrompt.indexOf('工作台审查前测试'));
  const reviewerTail=reviewerPrompt.slice(reviewerPrompt.indexOf('工作台审查前测试'));
  assert.ok(managerTail.length<700,`expected compact tail < 700, got ${managerTail.length}`);
  assert.ok(reviewerTail.length>6000,`expected reviewer tail > 6000, got ${reviewerTail.length}`);

  // Failed receipt keeps error, stdout excerpt, and stderr excerpt.
  const failedReceipt={
    ...baseReceipt,
    state:'failed',
    exitCode:1,
    error:'npm:test:review 退出码 1',
    log:[...windowsSummary(1),'[Review] 分项摘要','[Review] 阶段 1/2 npm test 状态 通过（退出码 0）',
      '[Review] Node 统计 总数 773 · 通过 773 · 失败 0 · 跳过 0',
      '[Review] 阶段 2/2 npm run test:windows-ui 状态 未通过（退出码 1）',
      `[Review] Windows UI 统计 ${windowsUiSuites.length} 套`,
      '[Review] 审查前组合测试未通过（总退出码 1）。'].join('\n'),
    stderrExcerpt:'AssertionError: failed UI check',
  };
  const failedPrompt=workerPrompt(thread,makeRun(failedReceipt),sumStep,undefined,[],undefined);
  assert.match(failedPrompt,/npm:test:review · 失败 · 退出码 1/);
  assert.match(failedPrompt,/实际输出（仅供核对/);
  assert.match(failedPrompt,/标准错误（仅供核对/);
  assert.match(failedPrompt,/AssertionError: failed UI check/);

  // Interrupted receipt keeps preReviewContext.
  const interruptedReceipt={...baseReceipt,state:'interrupted',exitCode:undefined,error:'已停止测试'};
  const interruptedPrompt=workerPrompt(thread,makeRun(interruptedReceipt),sumStep,undefined,[],undefined);
  assert.match(interruptedPrompt,/npm:test:review · 中断/);
  assert.match(interruptedPrompt,/实际输出（仅供核对/);

  // Other/custom script keeps preReviewContext.
  const otherScript={...baseReceipt,scriptId:'npm:test',command:'npm test'};
  const otherPrompt=workerPrompt(thread,makeRun(otherScript,'npm:test'),sumStep,undefined,[],undefined);
  assert.match(otherPrompt,/npm:test · 通过 · 退出码 0/);
  assert.match(otherPrompt,/实际输出（仅供核对/);

  // Missing Node or Windows UI stats fall back to preReviewContext.
  const missingNodeStats={...baseReceipt,log:longPassedLog.replace('总数 773 · 通过 773 · 失败 0 · 跳过 0','总数 未取得 · 通过 773 · 失败 0 · 跳过 0')};
  assert.match(workerPrompt(thread,makeRun(missingNodeStats),sumStep,undefined,[],undefined),/实际输出（仅供核对/);
  const missingWinSuites={...baseReceipt,log:longPassedLog.replace(`Windows UI 统计 ${windowsUiSuites.length} 套`,'Windows UI 统计 套数 未取得')};
  assert.match(workerPrompt(thread,makeRun(missingWinSuites),sumStep,undefined,[],undefined),/实际输出（仅供核对/);

  // Unparseable trailing output falls back to preReviewContext.
  const trailingJunk={...baseReceipt,log:passedFooter.join('\n')+'\nunexpected trailing output'};
  assert.match(workerPrompt(thread,makeRun(trailingJunk),sumStep,undefined,[],undefined),/实际输出（仅供核对/);

  // Untrusted receipts (non-workbench, stale writeVersion, mismatched id, forged fields) report 待验证.
  const forged={...baseReceipt,workbenchTest:false,node:{state:'passed',exitCode:0,completeStats:{tests:999,pass:999,fail:0,skipped:0}},windowsUi:{state:'passed',exitCode:0,suites:99}};
  const forgedPrompt=workerPrompt(thread,makeRun(forged),sumStep,undefined,[],undefined);
  assert.match(forgedPrompt,/工作台审查前测试：待验证/);
  assert.doesNotMatch(forgedPrompt,/999|99 套/);

  const stale={...baseReceipt,preReview:{writeVersion:'stale-version',lastWriteAt:startedAt-100}};
  assert.match(workerPrompt(thread,makeRun(stale),sumStep,undefined,[],undefined),/工作台审查前测试：待验证/);

  assert.match(workerPrompt(thread,makeRun(baseReceipt,'npm:test:review','wrong-id'),sumStep,undefined,[],undefined),/工作台审查前测试：待验证/);

  assert.match(direct,/快速派活汇总条件已满足/);
  assert.match(direct,/直接依据上游交付和上述回执回复用户，无需调用工具、重新打开文件或查阅长日志/);
  assert.match(direct,/\[开发工程师 · .*\]\ndone/);
  assert.match(direct,/\[审查员 · .*\]\nok/);
  assert.doesNotMatch(direct,/请直接使用可用的读取与搜索能力/);

  const historicalRun={...makeRun(baseReceipt),quickDevelopReview:true};
  const finalReview=historicalRun.steps[1];
  finalReview.attemptHistory=[{attempt:1,preReviewVerificationId:receiptId}];
  delete finalReview.preReviewVerificationId;
  const historicalPrompt=summaryPrompt(historicalRun);
  assert.match(historicalPrompt,/工作台审查前测试：待验证/);
  assert.ok(!historicalPrompt.includes(receiptId));
  for(const fallback of [
    run,
    {...quickRun,requiredTest:'npm:test'},
    historicalRun,
    {...makeRun(null),quickDevelopReview:true},
    {...makeRun(stale),quickDevelopReview:true},
    {...makeRun(failedReceipt),quickDevelopReview:true},
    {...makeRun(interruptedReceipt),quickDevelopReview:true},
    {...makeRun(missingNodeStats),quickDevelopReview:true},
    {...makeRun(otherScript,'npm:test'),quickDevelopReview:true},
    ...['fail','unverified',undefined].map(verdict=>({...quickRun,steps:[devStep,{...revStep,verdict},sumStep]})),
  ]) {
    const prompt=summaryPrompt(fallback);
    assert.doesNotMatch(prompt,/快速派活汇总条件已满足/);
    assert.match(prompt,/请直接使用可用的读取与搜索能力/);
  }
});
