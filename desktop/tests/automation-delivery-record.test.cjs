'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Automations}=require('../core/automations.cjs');
const {automationDeliveryPlan,saveAutomationDeliveryRecord,saveDeliveryRecord,openAutomationDeliveryRecord}=require('../core/delivery-record.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ProjectVerification}=require('../core/project-verification.cjs');
const {writeUtf8File}=require('../core/manifest-intake.cjs');
const {Store}=require('../core/store.cjs');

async function waitFor(read) {
  for(let i=0;i<400;i++) {
    const value=read();
    if(value) return value;
    await delay(10);
  }
  throw new Error('等待运行完成超时。');
}

async function setup(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-archive-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'project'),destination=path.join(root,'records'),other=path.join(root,'other');
  await Promise.all([project,destination,other].map(folder=>fs.mkdir(folder)));
  return {project:await fs.realpath(project),destination,other,database:path.join(root,'profile.sqlite')};
}

const reply='已核对交付 📄\r\n';
const defaults={name:'CON <每轮/交付>',roleId:'reviewer',text:'给出本轮交付。',schedule:{type:'manual'}};

test('ordinary automation gates the whole round and archives only after actual Node verification and review',async t=>{
  for(const scenario of ['quota','scheduled','manual','failed','still unverified','newer failed','disabled','read only']) {
    await t.test(scenario,async t=>{
      const {project,destination,database}=await setup(t);
      const store=new Store(database);
      const started=Promise.withResolvers(),release=Promise.withResolvers(),calls=[];
      let task;
      const engine=new Engine(store,{runStep:async ({role,schema,prompt,sessionId})=>{
        calls.push({role:role.id,access:role.access,sessionId});
        if(schema?.properties.tasks) return {text:JSON.stringify({reply:'安排开发和审查',tasks:[
          {key:'write',role:'developer',goal:'写入交付文件',after:[]},
          {key:'review',role:'reviewer',goal:'独立核对',after:['write']},
        ]})};
        if(role.id==='developer' && role.access==='write') await fs.writeFile(path.join(project,'delivery.txt'),'ready',{flag:'wx'});
        if(schema?.properties.verdict) {
          if(!sessionId) {started.resolve();await release.promise;}
          else {
            assert.match(prompt,/自动补测 · 通过 · node:test[\s\S]*真实 Node 证据/);
            if(scenario==='newer failed') {
              const latest=await verification.run({...task,kind:'test',scriptId:'node:test'});
              assert.deepEqual([latest.state,latest.exitCode],['failed',1]);
            }
          }
          return {sessionId:'same-review',text:JSON.stringify({verdict:sessionId && scenario!=='still unverified'?'pass':'unverified',
            summary:sessionId?'复审意见':'原始审查意见',checks:[]})};
        }
        return {text:'已核对交付'};
      }});
      const commands=new ProjectCommands();
      const verification=new ProjectVerification({engine,commands,dataDir:project,browser:{close(){}}});
      engine.autoReviewValidation=(...args)=>verification.runAutomaticReviewTest(...args);
      engine.requiredValidation=(...args)=>verification.runRequired(...args);
      const configure=autoReviewTest=>store.saveProjectTeam(project,{roleIds:store.roles.map(role=>role.id),autoReviewTest,
        ...(['scheduled','newer failed'].includes(scenario)?{requiredTest:'node:test'}:{})});
      try {
        await fs.writeFile(path.join(project,'delivery.test.cjs'),`
          const fs=require('node:fs');
          require('node:test')('真实 Node 证据',()=>{
            fs.appendFileSync('test-count.txt','1');
            require('node:assert/strict').equal(fs.readFileSync('delivery.txt','utf8'),${JSON.stringify(scenario==='failed'?'reject':'ready')});
            if(${scenario==='newer failed'}) require('node:assert/strict').equal(fs.readFileSync('test-count.txt','utf8'),'1');
          });
        `);
        configure(scenario==='disabled'?'':'node:test');
        let clock=Date.now(),quotaReads=0;
        const automations=new Automations({store,now:()=>clock,dispatch:job=>engine.dispatchAutomation(job),
          readCodexQuota:async (_signal,reserve)=>{
            quotaReads++;
            const remainingPercent=scenario==='quota'?25:80;
            return {status:'ready',windows:[{remainingPercent}],aboveReserve:remainingPercent>reserve,
              minimumRemainingPercentText:String(remainingPercent)};
          }});
        const rule=await automations.save({...defaults,project,roleId:scenario==='read only'?'reviewer':'manager',
          text:scenario==='read only'?'只读检查，不要修改文件。':'请 @开发工程师 写入交付，再请 @审查员 独立核对。',
          schedule:scenario==='scheduled'?{type:'interval',minutes:1}:defaults.schedule,
          codexReservePercent:25,recoveryPolicy:{maxRetries:1},deliveryDirectory:destination,
          ...(scenario==='read only'?{}:{acceptance:{path:'delivery.txt',freshness:'changed'}})});
        const latest=()=>automations.snapshot().rules[0].history[0];
        if(scenario==='scheduled') {clock=rule.nextAt;await automations.tick();}
        else await automations.run(rule.id);
        assert.equal(quotaReads,1);
        if(scenario==='quota') {
          assert.match(latest().error,/最低剩余额度 25%，保留 25%/);
          assert.deepEqual([latest().state,calls.length,store.threads.size],['skipped',0,0]);
          assert.deepEqual(await fs.readdir(project),['delivery.test.cjs']);
          assert.deepEqual(await fs.readdir(destination),[]);
          return;
        }
        task=latest();
        const {run}=engine.resolve(task);
        if(scenario!=='read only') {
          await waitFor(()=>run.steps.some(step=>step.kind==='review' && step.state==='running'));
          await started.promise;
          // Editing the project during the round cannot change the selected script.
          configure(scenario==='disabled'?'node:test':'npm:test:changed');
          release.resolve();
        }
        await waitFor(()=>run.finishedAt);
        const review=run.steps.find(step=>step.kind==='review');
        const record=run.verifications?.[0];
        const overview=()=>automations.readOverview({range:'week'}).entries.find(entry=>entry.runId===run.id);
        if(scenario==='scheduled' || scenario==='manual') {
          await waitFor(()=>run.deliveryRecord?.state==='saved');
          assert.deepEqual([latest().trigger,run.state,run.autoReviewTest,run.verifications.length],
            [scenario==='scheduled'?'schedule':'manual','completed','node:test',1]);
          assert.deepEqual([record.state,record.exitCode,Boolean(record.required),review.attempt,review.verdict,review.attemptHistory[0].verdict],
            ['passed',0,scenario==='scheduled',2,'pass','unverified']);
          assert.deepEqual(record.reviewContinuation,{stepId:review.id,expectedAttempt:1,state:'resumed'});
          assert.deepEqual(calls.map(({role,access})=>[role,access]),
            [['manager','read'],['developer','write'],['reviewer','read'],['reviewer','read'],['manager','read']]);
          assert.equal(calls[3].sessionId,'same-review');
          const {filename}=run.deliveryRecord;
          assert.deepEqual(await fs.readdir(destination),[filename]);
          assert.match(await fs.readFile(path.join(destination,filename),'utf8'),/自动补测（node:test） · 通过 · 退出码 0/);
          assert.deepEqual(latest().deliveryRecord,overview().deliveryRecord);
          assert.equal(latest().autoReview.state,'resumed');
        } else if(scenario==='failed' || scenario==='still unverified') {
          assert.equal(run.state,'failed');
          assert.deepEqual([run.verifications.length,review.verdict,run.recovery.used],[1,'unverified',0]);
          assert.equal(latest().autoReview.state,'unverified');
          if(scenario==='failed') {
            assert.deepEqual([record.state,record.exitCode,record.reviewContinuation.state,review.attempt || 1],
              ['failed',1,'skipped',1]);
            assert.match(review.output,/原始审查意见/);
            assert.deepEqual(calls.map(call=>call.role),['manager','developer','reviewer']);
          } else {
            assert.deepEqual([record.state,record.reviewContinuation.state,review.attempt],['passed','resumed',2]);
          }
          assert.equal(run.deliveryRecord,undefined);
          assert.deepEqual(await fs.readdir(destination),[]);
        } else if(scenario==='newer failed') {
          assert.deepEqual(run.verifications.map(item=>[item.state,item.exitCode,Boolean(item.required)]),
            [['passed',0,false],['failed',1,false],['failed',1,true]]);
          assert.equal(run.state,'failed');
          assert.match(run.error,/项目必跑测试未通过/);
          assert.equal(run.deliveryRecord,undefined);
          assert.deepEqual(await fs.readdir(destination),[]);
        } else {
          assert.equal(run.verifications,undefined);
          assert.equal(latest().autoReview,undefined);
          assert.equal(run.state,scenario==='read only'?'completed':'failed');
          await assert.rejects(fs.stat(path.join(project,'test-count.txt')),{code:'ENOENT'});
        }
        assert.deepEqual(overview().autoReview,latest().autoReview);
        if(record) {
          assert.match(record.log,/真实 Node 证据/);
          assert.equal(await fs.readFile(path.join(project,'test-count.txt'),'utf8'),scenario==='newer failed'?'111':'1');
        }
      } finally {
        release.resolve();
        await engine.stop();
        await verification.close();
        store.close();
      }
    });
  }
});

test('required test reuse ignores other scripts and expires after another writer finishes',async ()=>{
  const thread={project:process.cwd()};
  const tested=[];
  const verification=new ProjectVerification({engine:{save(){}},dataDir:thread.project,commands:{
    async runTest(_project,scriptId) {tested.push(scriptId);return {state:'passed',exitCode:0};},
  }});
  const automatic={kind:'test',scriptId:'npm:test:required',automaticReview:true,state:'passed',exitCode:0,startedAt:20,finishedAt:30};
  const laterOther={kind:'test',scriptId:'npm:test:other',state:'failed',exitCode:1,startedAt:31,finishedAt:40};
  const run={source:{kind:'automation'},requiredTest:automatic.scriptId,steps:[{access:'write',finishedAt:10}],
    verifications:[automatic,laterOther]};
  assert.equal(await verification.runRequired(thread,run,thread.project),automatic);
  assert.deepEqual(tested,[]);
  run.steps.push({access:'write',finishedAt:50});
  const fresh=await verification.runRequired(thread,run,thread.project);
  assert.notEqual(fresh,automatic);
  assert.deepEqual([fresh.required,fresh.state,tested],[true,'passed',[automatic.scriptId]]);
});

test('manual rule snapshots its folder, waits for validation and saves once across notifications and restart without hard links',async t=>{
  const {project,destination,other,database}=await setup(t);
  const link=t.mock.method(fs,'link',async()=>{
    throw Object.assign(new Error('硬链接不可用'),{code:'ENOTSUP'});
  });
  let store=new Store(database);
  let calls=0;
  const adapter={runStep:async()=>{calls++;return {text:reply,sessionId:'local'};}};
  let engine=new Engine(store,adapter);
  const finished=Promise.withResolvers();
  try {
    const ruleInput={...defaults,project,acceptance:{replyContains:'已核对交付'}};
    const automations=new Automations({store,dispatch:job=>engine.dispatchAutomation(job)});
    const original=await automations.save(ruleInput);
    const off=await automations.run(original.id);
    await waitFor(()=>engine.resolve(off).run.finishedAt);
    assert.equal(engine.resolve(off).run.state,'completed');
    assert.equal(engine.resolve(off).run.deliveryRecord,undefined);
    assert.deepEqual(await fs.readdir(destination),[]);
    await assert.rejects(automations.save({...ruleInput,deliveryDirectory:'relative'}),/保存目录/);
    await automations.save({...ruleInput,id:original.id,deliveryDirectory:destination});
    const team=await store.saveProjectTeam(project,{roleIds:['reviewer'],requiredTest:'npm:test'});
    assert.equal(team.requiredTest,'npm:test');
    engine.requiredValidation=async(_thread,run)=>{
      const verification={kind:'test',required:true,scriptId:'npm:test',state:'running'};
      run.verifications=[verification];
      await finished.promise;
      Object.assign(verification,{state:'passed',exitCode:0,finishedAt:Date.now()});
    };
    const pending=automations.run(original.id);
    await automations.save({...ruleInput,id:original.id,deliveryDirectory:other});
    const ids=await pending;
    const {thread,run}=engine.resolve(ids);
    assert.equal(run.source.deliveryDirectory,destination);
    await waitFor(()=>run.verifications?.[0]);
    assert.equal(run.deliveryChecks.at(-1).state,'passed');
    engine.save(thread);
    assert.deepEqual(await fs.readdir(destination),[]);
    finished.resolve();
    await waitFor(()=>run.deliveryRecord);
    engine.save(thread);
    engine.save(thread);
    const {filename}=run.deliveryRecord;
    const file=path.join(destination,filename),manual=path.join(other,'手动对照.md');
    assert.match(filename,/^[^<>:"/\\|?*]+-[a-f0-9]{32}\.md$/);
    assert.deepEqual(await fs.readdir(destination),[filename]);
    assert.deepEqual(await fs.readdir(other),[]);
    assert.equal(run.state,'completed');
    assert.equal(automations.snapshot().rules[0].history[0].deliveryRecord.state,'saved');
    assert.equal(automations.readOverview().entries.find(entry=>entry.runId===run.id).deliveryRecord.filename,filename);
    const paths=[];
    const openPath=async value=>{paths.push(value);return '';};
    await openAutomationDeliveryRecord(store,ids,openPath);
    automations.remove(original.id);
    assert.equal(automations.readOverview().entries.find(entry=>entry.runId===run.id).ruleAvailable,false);
    await saveDeliveryRecord(store,{...ids,stepId:run.steps[0].id,attempt:1},()=>({filePath:manual}));
    const body=await fs.readFile(file);
    assert.deepEqual(body,await fs.readFile(manual));
    assert.match(body.toString('utf8'),/必跑测试.*通过/);
    const published=await fs.stat(file);
    assert.equal(link.mock.callCount(),1);
    await engine.stop();
    // Simulate a crash after the file was published and before the receipt reached SQLite.
    delete run.deliveryRecord;
    store.save(thread);
    store.close();
    store=new Store(database);
    engine=new Engine(store,adapter);
    await engine.recoverAutomationDeliveryRecords();
    await engine.recoverAutomationDeliveryRecords();
    assert.deepEqual(engine.resolve(ids).run.deliveryRecord,{state:'saved',filename});
    await openAutomationDeliveryRecord(store,ids,openPath);
    const reloaded=engine.resolve(ids);
    assert.equal(reloaded.run.source.deliveryDirectory,destination);
    assert.deepEqual(paths,[await fs.realpath(file),await fs.realpath(file)]);
    assert.deepEqual(await fs.readdir(destination),[filename]);
    assert.equal((await fs.stat(file)).mtimeMs,published.mtimeMs);
    assert.equal(link.mock.callCount(),2);
    assert.equal(calls,2);
  } finally {finished.resolve();await engine.stop();store.close();}
});

test('opening requires the original saved round and a readable ordinary Markdown file',async t=>{
  let store;
  t.after(()=>store?.close());
  const {project,destination,other,database}=await setup(t);
  store=new Store(database);
  const browserId='17b67038-fe00-4ec0-b4b2-7c7af7d3b879';
  const run={id:'original',state:'completed',finishedAt:Date.now(),source:{kind:'automation',deliveryDirectory:destination},
    steps:[{id:'answer',state:'completed',output:reply}],
    verifications:[{id:browserId,kind:'browser',state:'passed',results:[{state:'passed'},{state:'passed'}]}]};
  const thread={id:'task',project,runs:[run,{...run,id:'other-round'},{...run,id:'failed',deliveryRecord:{state:'failed'}}]};
  const ids={threadId:thread.id,runId:run.id};
  const plan=automationDeliveryPlan(thread,run);
  run.deliveryRecord=await saveAutomationDeliveryRecord(thread,plan);
  assert.equal(run.deliveryRecord.state,'saved');
  store.save(thread);
  const file=path.join(destination,plan.filename);
  const [metadata,finalReply]=(await fs.readFile(file,'utf8')).split('## 最终回复原文\n\n');
  assert.ok(metadata.split('\n').includes('- 浏览器验证 · 通过 · 2 项通过 · 回执 ID ` '+browserId+' `'));
  assert.equal(finalReply,reply);
  const calls=[];
  const openPath=async value=>{calls.push(value);return '';};
  await openAutomationDeliveryRecord(store,{...ids,path:path.join(other,'renderer.md')},openPath);
  assert.deepEqual(calls,[await fs.realpath(file)]);
  calls.length=0;
  if(process.platform==='win32') {
    const historicalDirectory=destination.toUpperCase().replaceAll('\\','/')+'/./';
    assert.notEqual(historicalDirectory,destination);
    assert.equal(path.relative(path.resolve(historicalDirectory),await fs.realpath(destination)),'');
    run.source.deliveryDirectory=historicalDirectory;
    store.save(thread);
    await openAutomationDeliveryRecord(store,ids,openPath);
    assert.equal(path.relative(file,calls[0]),'');
    assert.equal(calls.length,1);
    calls.length=0;
    run.source.deliveryDirectory=destination;
    store.save(thread);
  }

  await assert.rejects(openAutomationDeliveryRecord(store,null,openPath),/缺少原任务或轮次标识/);
  await assert.rejects(openAutomationDeliveryRecord(store,{...ids,threadId:'wrong-task'},openPath),/找不到原任务的这一轮/);
  await assert.rejects(openAutomationDeliveryRecord(store,{...ids,runId:'missing'},openPath),/找不到原任务的这一轮/);
  for(const runId of ['other-round','failed']) {
    await assert.rejects(openAutomationDeliveryRecord(store,{...ids,runId},openPath),/没有成功保存/);
  }
  thread.runs[1].deliveryRecord=run.deliveryRecord;
  store.save(thread);
  await assert.rejects(openAutomationDeliveryRecord(store,{...ids,runId:'other-round'},openPath),/回执已失效/);
  const saved=run.deliveryRecord;
  run.deliveryRecord={state:'saved',filename:'../renderer.md'};
  store.save(thread);
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/回执已失效/);
  run.deliveryRecord=saved;
  run.source={...run.source,deliveryDirectory:''};
  store.save(thread);
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/回执已失效/);
  run.source.deliveryDirectory=destination;
  store.save(thread);

  const moved=path.join(other,plan.filename);
  await fs.rename(file,moved);
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/文件或原保存目录可能已移走/);
  await fs.mkdir(file);
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/不是普通 Markdown 文件/);
  await fs.rmdir(file);
  await fs.symlink(other,file,process.platform==='win32'?'junction':'dir');
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/指向链接/);
  await fs.unlink(file);
  await fs.rename(moved,file);
  const movedDirectory=destination+'-moved';
  await fs.writeFile(moved,'替代目录中的同名记录');
  await fs.rename(destination,movedDirectory);
  try {
    await fs.symlink(other,destination,process.platform==='win32'?'junction':'dir');
    try {
      assert.equal(await fs.readFile(file,'utf8'),'替代目录中的同名记录');
      await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/原保存目录已指向其他位置/);
      assert.deepEqual(calls,[]);
    } finally {await fs.unlink(destination);}
  } finally {await fs.rename(movedDirectory,destination);}
  const open=t.mock.method(fs,'open',async()=>{throw Object.assign(new Error('denied'),{code:'EACCES'});});
  await assert.rejects(openAutomationDeliveryRecord(store,ids,openPath),/没有权限读取/);
  open.mock.restore();
  assert.deepEqual(calls,[]);
  await assert.rejects(openAutomationDeliveryRecord(store,ids,async()=> '关联程序不可用'),/系统无法打开交付记录 · 关联程序不可用/);
});

test('scheduled multi-role flow saves the selected final reply, and independent save failures never repeat model calls',async t=>{
  const {project,destination,other,database}=await setup(t);
  const store=new Store(database);
  const calls=[];
  const engine=new Engine(store,{runStep:async input=>{
    calls.push(input.role.id);
    return {text:input.role.id==='manager'?reply:'中间结果',sessionId:'local'};
  }});
  let now=Date.now();
  const workflow={id:'flow',name:'交接流程',project,text:'按流程完成交付',steps:[
    {id:'work',roleId:'reviewer',kind:'work',access:'read',goal:'核对项目',dependsOn:[]},
    {id:'final',roleId:'manager',kind:'summary',access:'read',goal:'汇总结果',dependsOn:['work']},
  ]};
  const automations=new Automations({store,now:()=>now,resolveWorkflow:()=>workflow,
    dispatch:job=>job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job)});
  try {
    const input={...defaults,project,schedule:{type:'interval',minutes:1},workflow:{id:workflow.id},deliveryDirectory:destination};
    const rule=await automations.save(input);
    now=rule.nextAt;
    await automations.tick();
    const [entry]=automations.snapshot().rules[0].history;
    const {run}=engine.resolve(entry);
    await waitFor(()=>run.deliveryRecord);
    assert.equal(entry.trigger,'schedule');
    assert.equal(run.deliveryRecord.state,'saved');
    const content=await fs.readFile(path.join(destination,run.deliveryRecord.filename),'utf8');
    assert.ok(content.endsWith('## 最终回复原文\n\n'+run.steps.at(-1).output));
    assert.doesNotMatch(content,/中间结果/);
    const unavailable=await automations.save({...defaults,project,deliveryDirectory:path.join(other,'missing')});
    const missingIds=await automations.run(unavailable.id);
    const missing=engine.resolve(missingIds);
    await waitFor(()=>missing.run.deliveryRecord);
    assert.equal(missing.run.state,'completed');
    assert.match(missing.run.deliveryRecord.error,/目录不存在/);
    assert.ok(missing.run.deliveryRecord.filename.endsWith('.md'));
    engine.save(missing.thread);
    await engine.recoverAutomationDeliveryRecords();
    assert.deepEqual(await fs.readdir(other),[]);

    const collision=await automations.save({...defaults,project,deliveryDirectory:destination});
    const blocked=Promise.withResolvers();
    engine.adapters.runStep=async input=>{calls.push(input.role.id);await blocked.promise;return {text:reply,sessionId:'local'};};
    const colliding=engine.resolve(await automations.run(collision.id));
    const probe={...colliding.run,state:'completed',finishedAt:Date.now(),
      steps:colliding.run.steps.map(step=>({...step,state:'completed',output:reply}))};
    const plan=automationDeliveryPlan(colliding.thread,probe);
    assert.equal(automationDeliveryPlan(colliding.thread,probe,{retry:true}),null);
    const existing=path.join(destination,plan.filename);
    await fs.writeFile(existing,'原有文件');
    blocked.resolve();
    await waitFor(()=>colliding.run.deliveryRecord);
    assert.equal(colliding.run.state,'completed');
    assert.equal(colliding.run.deliveryRecord.state,'failed');
    assert.match(colliding.run.deliveryRecord.error,/同名路径/);
    assert.equal(await fs.readFile(existing,'utf8'),'原有文件');
    assert.deepEqual(calls,['reviewer','manager','reviewer','reviewer']);
    assert.notEqual(run.deliveryRecord.filename,colliding.run.deliveryRecord.filename);
    const legacy={...missing.run};
    delete legacy.deliveryRecordBody;
    assert.ok(automationDeliveryPlan(missing.thread,legacy,{retry:true}));
    assert.equal(automationDeliveryPlan(missing.thread,{...legacy,state:'running'},{retry:true}),null);
  } finally {await engine.stop();store.close();}
});

test('exclusive copy preserves a conflicting file when the directory does not support hard links',async t=>{
  const {destination}=await setup(t);
  t.mock.method(fs,'link',async()=>{
    throw Object.assign(new Error('硬链接不可用'),{code:'ENOTSUP'});
  });
  const run={id:'round',state:'completed',finishedAt:Date.now(),source:{kind:'automation',deliveryDirectory:destination},
    steps:[{id:'answer',state:'completed',output:reply}]};
  const thread={id:'thread',runs:[run]};
  const plan=automationDeliveryPlan(thread,run);
  const file=path.join(destination,plan.filename);
  await fs.writeFile(file,'原有文件');
  const receipt=await saveAutomationDeliveryRecord(thread,plan);
  assert.equal(receipt.state,'failed');
  assert.equal(receipt.filename,plan.filename);
  assert.match(receipt.error,/同名路径/);
  assert.equal(await fs.readFile(file,'utf8'),'原有文件');
  assert.deepEqual(await fs.readdir(destination),[plan.filename]);
});

test('retry writes only the original completed delivery after a rule change, deletion and restart',async t=>{
  const {project,destination,other,database}=await setup(t);
  let store=new Store(database),modelCalls=0;
  const adapters={runStep:async()=>{modelCalls++;return {text:reply};}};
  let engine=new Engine(store,adapters);
  const scheduler=()=>new Automations({store,dispatch:job=>engine.dispatchAutomation(job)});
  let automations=scheduler();
  try {
    const rule=await automations.save({...defaults,project,deliveryDirectory:destination});
    await fs.rmdir(destination);
    const ids=await automations.run(rule.id);
    const {run}=engine.resolve(ids);
    const original=await waitFor(()=>run.deliveryRecord);
    const originalBody=run.deliveryRecordBody;
    assert.match(original.error,/目录不存在/);
    assert.match(originalBody,/最终回复原文/);
    assert.equal(automations.snapshot().rules[0].history[0].canRetryDelivery,true);
    const attention=()=>automations.readOverview({category:'attention'});
    const before=attention();
    assert.equal(before.counts.attention,1);
    assert.equal(before.entries[0].state,'completed');

    await automations.save({...rule,deliveryDirectory:other});
    await fs.symlink(other,destination,process.platform==='win32'?'junction':'dir');
    try {
      const redirected=await engine.retryAutomationDeliveryRecord(ids);
      assert.match(redirected.retryError,/原保存目录已指向其他位置/);
      assert.deepEqual(await fs.readdir(other),[]);
    } finally {await fs.unlink(destination);}
    await fs.mkdir(destination);
    const file=path.join(destination,original.filename);
    await fs.writeFile(file,'原有内容');
    const collision=await engine.retryAutomationDeliveryRecord(ids);
    assert.equal(collision.error,original.error);
    assert.match(collision.retryError,/同名路径/);
    assert.equal(await fs.readFile(file,'utf8'),'原有内容');
    await fs.unlink(file);

    run.verifications=[{kind:'test',state:'passed',scriptId:'node:test',exitCode:0}];
    engine.save(engine.resolve(ids).thread);
    automations.remove(rule.id);
    await engine.stop();
    store.close();
    store=new Store(database);
    engine=new Engine(store,adapters);
    automations=scheduler();
    await engine.recoverAutomationDeliveryRecords();
    assert.deepEqual(await fs.readdir(destination),[]);
    assert.equal(attention().entries[0].ruleAvailable,false);
    assert.deepEqual(attention().entries[0].deliveryRecord,collision);

    const link=t.mock.method(fs,'link');
    const first=engine.retryAutomationDeliveryRecord(ids);
    const second=engine.retryAutomationDeliveryRecord(ids);
    assert.equal(first,second);
    const saved=await first;
    assert.equal(saved.state,'saved');
    assert.equal(saved.filename,original.filename);
    assert.equal(saved.originalError,original.error);
    assert.deepEqual(await engine.retryAutomationDeliveryRecord(ids),saved);
    assert.equal(link.mock.callCount(),1);
    assert.deepEqual(await fs.readdir(destination),[original.filename]);
    assert.equal(await fs.readFile(file,'utf8'),originalBody);
    assert.deepEqual(await fs.readdir(other),[]);
    assert.equal(attention().total,0);
    assert.equal(attention().counts.attention,0);
    assert.equal(automations.readOverview({category:'delivered'}).entries[0].canRetryDelivery,false);
    assert.equal(engine.resolve(ids).run.state,'completed');
    assert.equal(modelCalls,1);
    assert.equal(store.threads.size,1);
    assert.equal(store.threads.get(ids.threadId).runs.length,1);
    const opened=[];
    await openAutomationDeliveryRecord(store,ids,async target=>{opened.push(target);return '';});
    assert.deepEqual(opened,[await fs.realpath(file)]);
  } finally {await engine.stop();store.close();}
});

test('Windows EISDIR falls back to exclusive copy and preserves existing files and directories',{skip:process.platform!=='win32'},async t=>{
  const {destination}=await setup(t);
  t.mock.method(fs,'link',async()=>{throw Object.assign(new Error('硬链接不可用'),{code:'EISDIR'});});
  const copy=t.mock.method(fs,'copyFile');
  const file=path.join(destination,'记录.md');
  const directory=path.join(destination,'同名目录.md');
  const original=path.join(directory,'原有文件.txt');
  await fs.mkdir(directory);
  await fs.writeFile(original,'原有内容');
  await writeUtf8File(file,reply,{exclusive:true});
  await assert.rejects(writeUtf8File(file,'覆盖内容',{exclusive:true}),{code:'EEXIST'});
  await assert.rejects(writeUtf8File(directory,'覆盖内容',{exclusive:true}));
  assert.equal(copy.mock.callCount(),3);
  for(const call of copy.mock.calls) assert.equal(call.arguments[2],fs.constants.COPYFILE_EXCL);
  assert.equal(await fs.readFile(file,'utf8'),reply);
  assert.equal(await fs.readFile(original,'utf8'),'原有内容');
  assert.deepEqual(await fs.readdir(directory),['原有文件.txt']);
  assert.deepEqual((await fs.readdir(destination)).sort(),[file,directory].map(entry=>path.basename(entry)).sort());
});

test('permission and path failures are reported without attempting an exclusive copy',async t=>{
  const {destination}=await setup(t);
  const copy=t.mock.method(fs,'copyFile');
  let code;
  t.mock.method(fs,'link',async()=>{throw Object.assign(new Error(code),{code});});
  const failures=['EACCES','EPERM','ENOENT','ENOTDIR'];
  if(process.platform!=='win32') failures.push('EISDIR');
  for(const failure of failures) {
    code=failure;
    await assert.rejects(writeUtf8File(path.join(destination,'记录.md'),reply,{exclusive:true}),{code:failure});
  }
  assert.equal(copy.mock.callCount(),0);
  assert.deepEqual(await fs.readdir(destination),[]);
});

test('partial, cancelled, interrupted, failed and empty rounds are never planned for archival',()=>{
  const thread={id:'thread'};
  const completed={id:'round',state:'completed',finishedAt:Date.now(),source:{kind:'automation',deliveryDirectory:process.cwd()},
    steps:[{id:'answer',state:'completed',output:reply}]};
  assert.ok(automationDeliveryPlan(thread,completed));
  for(const patch of [
    {state:'cancelled'},{state:'interrupted'},{state:'failed'},{finishedAt:undefined},
    {deliveryCheckPending:true},{acceptance:{replyContains:'receipt'}},
    {requiredTest:'npm:test'},{requiredTest:'npm:test',verifications:[{kind:'test',required:true,scriptId:'npm:test',state:'failed'}]},
    {steps:[{id:'answer',state:'completed',output:'  '}]},
  ]) assert.equal(automationDeliveryPlan(thread,{...completed,...patch}),null);
});
