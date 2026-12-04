'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProjectVerification,requiredTestError,settleRequiredTest}=require('../core/project-verification.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {checkedBrowser,localUrl}=require('../core/local-browser.cjs');
const {unresolvedVerifications}=require('../core/verification-results.cjs');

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
