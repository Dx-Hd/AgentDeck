'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Automations}=require('../core/automations.cjs');
const {automationDeliveryPlan,saveAutomationDeliveryRecord,saveDeliveryRecord}=require('../core/delivery-record.cjs');
const {Engine}=require('../core/engine.cjs');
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
    assert.deepEqual(await fs.readdir(destination),[filename]);
    assert.equal((await fs.stat(file)).mtimeMs,published.mtimeMs);
    assert.equal(link.mock.callCount(),2);
    assert.equal(calls,2);
  } finally {finished.resolve();await engine.stop();store.close();}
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
