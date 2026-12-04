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
const {LocalBrowser,checkedBrowser,localUrl,parseExpectedCount}=require('../core/local-browser.cjs');
const {searchContent}=require('../core/history-search-content.cjs');
const {unresolvedVerifications}=require('../core/verification-results.cjs');
const {preReviewTestStatus}=require('../core/automation-recovery.cjs');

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
  const engine={resolve:()=>({thread,run}),store:{threads:new Map([[thread.id,thread]])},
    save:()=>saved.push(structuredClone(run.verifications.at(-1))),
    onChange:()=>changes.push(preReviewTestStatus(run))};
  const work=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:folder});
  t.after(async()=>{
    await work.close();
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
      await wait('emit');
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
    const snapshot=structuredClone(final);
    late('late after close');
    assert.deepEqual((await info()).records.at(-1),snapshot);
    assert.deepEqual(saved.at(-1),snapshot);
    assert.equal(saved.length,2*index+2);
  }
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
    "const name=process.argv[2]; console.log('receipt '+name); process.exitCode=require('node:fs').existsSync(name+'.ok')?0:1;");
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

test('LocalBrowser assertCount matches 0/1/multiple elements including hidden nodes, waits on mismatch, fails fast on invalid selector, and preserves old action boundaries',async()=>{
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
  function createHarness(queryFor,onResult) {
    let loadedUrl='about:blank';
    class FakeBrowserWindow {
      constructor() {
        this.destroyed=false;
        this.listeners=new Map();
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
            async sendCommand(){return {};},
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
              elementFromPoint:()=>null,
              execCommand:()=>true,
            };
            const fakeWin={addEventListener(){}};
            const result=new Function('document','window','innerWidth','innerHeight','return ('+code+')')(fakeDoc,fakeWin,1100,740);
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
