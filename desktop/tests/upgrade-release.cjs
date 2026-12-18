'use strict';

// Create real data with the old release, close it, then open the same database in the candidate.
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID, createHash } = require('node:crypto');
const { existsSync } = require('node:fs');

function open(bundle, root) {
  const load = name => require(path.join(bundle, 'desktop/core', name + '.cjs'));
  const supports = name => require('node:fs').existsSync(path.join(bundle,'desktop/core',name+'.cjs'));
  const store = new (load('store').Store)(path.join(root, 'profile', 'workspace.sqlite'));
  const providers = load('providers');
  const adapters = providers.createProviders(store, { probeBuiltins: async () => [] });
  const engine = new (load('engine').Engine)(store, adapters);
  const plugins = new (load('plugins').Plugins)({ store, builtinDir: path.join(bundle, 'desktop/extensions') });
  const workflows = supports('workflows') ? new (load('workflows').Workflows)({store}) : null;
  const packs = supports('extension-packs') ? new (load('extension-packs').ExtensionPacks)({store,plugins,workflows}) : null;
  const commands=supports('project-commands')?new (load('project-commands').ProjectCommands)():null;
  const verification = supports('project-verification') ? new (load('project-verification').ProjectVerification)({engine,
    commands,browser:{close(){}},dataDir:path.join(root,'profile')}) : null;
  const parallel=supports('parallel-jobs')?new (load('parallel-jobs').ParallelJobs)({engine,commands,
    workspaces:new (load('parallel-workspaces').ParallelWorkspaces)(path.join(root,'profile'))}):null;
  const automations = new (load('automations').Automations)({ store,
    resolveCommand: ref => plugins.resolve(ref), resolveWorkflow:(ref,ctx)=>workflows.resolve(ref,ctx),
    dispatch: job => job.workflow?engine.dispatchWorkflow(job):engine.dispatchAutomation(job) });
  return { store, adapters, providers, engine, plugins, automations, workflows, verification, packs, parallel,
    branchContracts:supports('branch-delivery'),
    recovery:supports('run-recovery'),close: async () => {
    try { await automations.stop(); await parallel?.close(); await verification?.close(); await engine.stop(); } finally { store.close(); }
  } };
}

async function finished(app, ruleId) {
  const end = Date.now() + 10000;
  while (Date.now() < end) {
    const entry = app.automations.snapshot().rules.find(r => r.id === ruleId)?.history[0];
    if (entry && !['dispatching', 'queued', 'running'].includes(entry.state) && !app.engine.active.size) return entry;
    await delay(20);
  }
  throw new Error('等待原规则的真实本地回显程序超时。');
}

async function legacyParallel(app,root,project) {
  const tools=path.join(root,'tools'),rendezvous=path.join(root,'rendezvous'),script=path.join(tools,'writer.cjs');
  await fs.mkdir(tools);await fs.mkdir(rendezvous);
  await fs.copyFile(path.join(__dirname,'fixtures','parallel-1.5-cli.cjs'),script);
  const assignments=[];
  for(const side of ['left','right']) {
    const id='inventory-'+side,model=id+'-v1';
    await app.adapters.installProvider({schemaVersion:1,protocol:'agentdeck-cli-v1',id,name:id,executable:process.execPath,args:[script,side],access:['read','write']});
    const role=app.engine.createRole({name:side==='left'?'北架盘点':'南架盘点',prompt:'更新属于本架的交付文件。',provider:id,model,access:'write'});
    const shelf=side==='left'?'北架':'南架';
    assignments.push({roleId:role.id,goal:'SHELF15-COMBINE 更新库存中分配给本职位的货架。',
      ...(app.branchContracts?{acceptance:{path:shelf+'新增.txt',contains:shelf+'已点 15',freshness:'changed'}}:{})});
  }
  const bytes=JSON.stringify({north:'尚未盘点',south:'尚未盘点',note:'工作树中的手改说明 15'},null,2)+'\n';
  await fs.writeFile(path.join(project,'库存.json'),bytes);
  await fs.writeFile(path.join(project,'值班便笺.txt'),'只在工作区的便笺 15\n');
  await fs.writeFile(path.join(project,'fixture.json'),JSON.stringify({scenario:'combine',nonce:path.basename(root),projectName:path.basename(project)}));
  await fs.writeFile(path.join(project,'parallel-upgrade.test.cjs'),`
    const assert=require('node:assert/strict'),fs=require('node:fs'),inventory=require('./库存.json');
    require('node:test')('1.5 merged both real CLI writes',()=>{
      assert.deepEqual([inventory.north,inventory.south],['北架已点 15','南架已点 15']);
      for(const [file,value] of [['北架新增.txt',inventory.north],['南架新增.txt',inventory.south]]) assert.equal(fs.readFileSync(file,'utf8').trim(),value);
    });
  `);
  const ref=await app.parallel.start({project,title:'旧版并行盘点',assignments});
  const {run}=app.engine.resolve(ref);
  const wait=async predicate=>{
    const end=Date.now()+12000;
    while(!predicate()) {
      assert.ok(!['failed','interrupted','cancelled'].includes(run.state),run.error || '旧版并行写入未完成');
      if(Date.now()>=end) throw new Error('等待旧版两个职位完成实际并行写入超时。');
      await delay(30);
    }
  };
  try {
    await wait(()=>['left','right'].every(side=>existsSync(path.join(rendezvous,'combine-'+side+'.ready'))));
    assert.equal(await fs.readFile(path.join(project,'库存.json'),'utf8'),bytes);
    await fs.writeFile(path.join(rendezvous,'combine.release'),'ready');
    await wait(()=>run.state==='completed' && !app.engine.active.has(run.id));
  } finally {await fs.writeFile(path.join(rendezvous,'stop'),'finished');}
  assert.equal(run.parallel.state,'ready',run.parallel.error);
  const reviewKey=run.parallel.review.reviewKey;
  const verification=await app.parallel.verify({...ref,reviewKey,phase:'combined',scriptId:'node:test'});
  assert.equal(verification.state,'passed',verification.error || verification.log);
  const receipt=await app.parallel.accept({...ref,reviewKey});
  assert.deepEqual(receipt.files,['北架新增.txt','南架新增.txt','库存.json'].sort());
  assert.deepEqual(run.parallel.checks.map(check=>[check.phase,check.state]),[['combined','passed'],['project','passed']]);
  const ledger=await fs.readFile(path.join(root,'writers.jsonl'),'utf8');
  const writes=ledger.trim().split('\n').map(line=>JSON.parse(line)).filter(event=>event.event==='leave');
  assert.equal(writes.length,2);assert.equal(new Set(writes.map(event=>event.pid)).size,2);assert.equal(new Set(writes.map(event=>event.cwd)).size,2);
  const output=await fs.readFile(path.join(project,'库存.json'),'utf8');
  const visible=app.engine.snapshot().threads.find(thread=>thread.id===ref.threadId).runs.find(item=>item.id===ref.runId);
  // Historical records are persisted as JSON, excluding transient undefined fields.
  return {ref,reviewKey,receipt:structuredClone(receipt),visible:JSON.parse(JSON.stringify(visible)),output,ledger};
}

async function savedManualBeforeUpgrade(app,root,project) {
  const rendezvous=path.join(root,'rendezvous'),file='上架标签.txt',alternate='归架位置.txt';
  const original='待定标签\n',text='北架与南架联合归档\n复核后上架\n';
  await fs.unlink(path.join(rendezvous,'stop'));
  await fs.writeFile(path.join(project,file),original);
  await fs.writeFile(path.join(project,alternate),'待定位置\n');
  await fs.writeFile(path.join(project,'fixture.json'),JSON.stringify({scenario:'conflict',nonce:path.basename(root),projectName:path.basename(project)}));
  const roles=['inventory-left','inventory-right'].map(provider=>app.store.roles.find(role=>role.provider===provider));
  const ref=await app.parallel.start({project,title:'升级前保存的手工合并',assignments:roles.map(role=>({roleId:role.id,goal:'SHELF15-CONFLICT 在副本填写上架标签和归架位置。'}))});
  const {run}=app.engine.resolve(ref),end=Date.now()+15000;
  async function until(ready) {
    while(!ready()) {
      assert.ok(!['failed','interrupted','cancelled'].includes(run.state),run.error);
      if(Date.now()>=end) throw new Error('等待旧版手工合并测试超时。');
      await delay(25);
    }
  }
  try {
    await until(()=>['left','right'].every(side=>existsSync(path.join(rendezvous,'conflict-'+side+'.ready'))));
    await fs.writeFile(path.join(rendezvous,'conflict.release'),'ready');
    await until(()=>run.state==='completed' && !app.engine.active.has(run.id));
  } finally {await fs.writeFile(path.join(rendezvous,'stop'),'finished');}
  assert.equal(run.parallel.state,'conflicts');
  const review=await app.parallel.saveConflictText({...ref,file,reviewKey:run.parallel.review.reviewKey,text,eol:'crlf',bom:true,choices:{[alternate]:run.steps[0].id}});
  const bytes=Buffer.from('\uFEFF'+text.replaceAll('\n','\r\n'));
  assert.equal(review.choices[file],'manual:'+createHash('sha256').update(bytes).digest('hex'));
  assert.equal(run.parallel.state,'ready');assert.equal(await fs.readFile(path.join(project,file),'utf8'),original);
  return {ref,file,alternate,text,original,review,bytes,ledger:await fs.readFile(path.join(root,'writers.jsonl'),'utf8')};
}

async function verify() {
  const [oldBundle, newBundle] = process.argv.slice(2);
  if (!oldBundle || !newBundle || !path.isAbsolute(oldBundle) || !path.isAbsolute(newBundle)) {
    throw new Error('Usage: node desktop/tests/upgrade-release.cjs OLD_RESOURCES_APP NEW_RESOURCES_APP');
  }
  const parent = await fs.realpath(os.tmpdir());
  const withParallel=existsSync(path.join(oldBundle,'desktop/core/parallel-jobs.cjs'));
  // The original two CLI fixtures only operate in a randomly marked local trial.
  const root = withParallel?path.join(parent,'agentdeck-par-15-'+randomUUID().replaceAll('-','')):await fs.mkdtemp(path.join(parent,'agentdeck-upgrade-'));
  if(withParallel) await fs.mkdir(root,{mode:0o700});
  const project = path.join(root, '工程');
  const acceptance = { path: 'review.txt', contains: '已有交付' };
  const appearance = { mode: 'dark', accent: 'teal', fontSize: 'large' };
  let roleId, rule, first, originalCheck, originalOutput, flow, projectTest, installedPack,parallelResult,manual,oldHit;
  const verified=['原项目与外观','职位与模型','外部 CLI 与插件绑定','周规则与下次执行时间','旧对话和验收凭据','升级后原规则实际派活'];
  try {
    await fs.mkdir(project);
    await fs.writeFile(path.join(project, acceptance.path), acceptance.contains);
    const old = open(oldBundle, root);
    try {
      await old.engine.setProject(project);
      old.store.set('appearance', appearance);
      const manifestFile = await old.providers.exportProviderExample(root, path.join(oldBundle, 'desktop/cli-examples'));
      const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8'));
      await old.adapters.installProvider(manifest);
      const role = old.engine.createRole({ name: '升级验收员', prompt: '只读核对现有交付。', provider: manifest.id, model: 'local-echo', access: 'read' });
      roleId = role.id;
      const plugin = old.plugins.install(old.plugins.example());
      rule = await old.automations.save({ name: '旧版定时复核', project, roleId, text: '核对报告', command: {
        pluginId: plugin.id, commandId: plugin.commands[0].id, values: { target: acceptance.path } },
        acceptance, ...(old.recovery?{recoveryPolicy:{maxRetries:2,fallback:{provider:'local-demo',model:'local-echo'}}}:{}),
        schedule: { type: 'weekly', weekday: 4, time: '08:25' } });
      await old.automations.run(rule.id);
      first = await finished(old, rule.id);
      assert.equal(first.state, 'completed', first.error);
      const run = old.engine.resolve(first).run;
      originalCheck = structuredClone(run.deliveryChecks.at(-1));
      originalOutput = run.steps.at(-1).output;
      assert.ok(originalCheck.sha256);
      if(old.workflows) flow=old.workflows.save({source:first,name:'升级前的复核流程'});
      if(old.verification) {
        await fs.writeFile(path.join(project,'upgrade.test.cjs'),"require('node:test')('existing project test',()=>{});\n");
        projectTest=await old.verification.run({...first,kind:'test',scriptId:'node:test'});
        assert.equal(projectTest.state,'passed',projectTest.error);
      }
      if(old.packs) {
        const raw=old.packs.export({id:'upgrade-team',name:'原工作台团队包',version:'1.0.0',pluginIds:[plugin.id],workflowIds:[flow.id]});
        old.packs.install(raw);old.packs.install({...raw,version:'1.1.0'});installedPack=old.packs.pin(raw.id,true);
      }
      if(old.parallel) parallelResult=await legacyParallel(old,root,project);
      if(typeof old.parallel?.saveConflictText==='function') manual=await savedManualBeforeUpgrade(old,root,project);
      const searchFile=path.join(oldBundle,'desktop/core/history-search.cjs');
      if(projectTest && existsSync(searchFile)) {
        const {HistorySearch}=require(searchFile),history=new HistorySearch({database:path.join(root,'profile','workspace.sqlite')});
        try {
          const hits=await history.query({query:'existing project test',kind:'verification',project});
          oldHit=hits.results.find(hit=>hit.recordId===projectTest.id);
          assert.ok(oldHit,'旧版本的项目日志应当可以从检索入口打开。');
        } finally {await history.close();}
      }
    } finally { await old.close(); }
    const profile=path.join(root,'profile'),backup=path.join(root,'before-upgrade');
    await fs.cp(profile,backup,{recursive:true,errorOnExist:true,force:false});
    const checkDatabase=store=>assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const next = open(newBundle, root);
    try {
      await next.engine.recoverDeliveries();
      assert.equal(next.engine.project, project);
      assert.deepEqual(next.store.settings.get('appearance'), appearance);
      assert.equal(next.store.findRole(roleId).model, 'local-echo');
      assert.ok(next.adapters.hasProvider('local-demo'));
      const migrated = next.automations.snapshot().rules.find(r => r.id === rule.id);
      assert.deepEqual(migrated.schedule, rule.schedule);
      assert.deepEqual(migrated.acceptance, acceptance);
      assert.equal(migrated.history[0].runId, first.runId);
      assert.equal(migrated.nextAt, rule.nextAt);
      assert.equal(next.plugins.find(migrated.command.pluginId).version, '1.0.0');
      const historic = next.engine.resolve(first).run;
      assert.deepEqual(historic.deliveryChecks.at(-1), originalCheck);
      assert.equal(historic.steps.at(-1).output, originalOutput);
      if(flow) {
        const values=flow.parameters.some(p=>p.id==='filename')?{filename:acceptance.path}:{};
        const plan=next.workflows.resolve({id:flow.id,values},{project});
        assert.equal(plan.project,project);assert.deepEqual(plan.steps.map(s=>s.roleId),flow.steps.map(s=>s.roleId));
        verified.push('旧流程在原项目重新解析');
      }
      if(rule.recoveryPolicy) {
        assert.deepEqual(migrated.recoveryPolicy,rule.recoveryPolicy);
        assert.ok(next.automations.readOverview({range:'week'}).entries.some(entry=>entry.runId===first.runId && entry.category==='delivered'));
        verified.push('夜间规则的备用 CLI 与历史交付');
      }
      if(projectTest) {
        const records=(await next.verification.info(project,first)).records;
        assert.deepEqual(records.find(item=>item.id===projectTest.id),projectTest);
        assert.equal(projectTest.exitCode,0);assert.match(projectTest.log,/existing project test/);
        verified.push('原项目测试的退出码和完整日志');
      }
      if(installedPack) {
        const current=next.packs.snapshot().find(p=>p.id===installedPack.id);
        assert.equal(current.pinned,true);assert.equal(current.version,'1.1.0');assert.deepEqual(current.versions,['1.0.0']);
        assert.equal(next.plugins.resolve({pluginId:current.plugins[0].id,commandId:'check-delivery',values:{target:acceptance.path}}).packVersion,'1.1.0');
        verified.push('扩展包版本锁定和可回退版本');
      }
      if(parallelResult) {
        const {ref,receipt,visible,output,ledger,reviewKey}=parallelResult;
        const summary=next.engine.threadSummary(ref.threadId);
        assert.equal(summary.firstRun.id,ref.runId);assert.equal(summary.runCount,1);assert.equal(summary.active,false);assert.ok(!('runs' in summary));
        assert.deepEqual(next.engine.threadIndex().find(item=>item.id===ref.threadId),summary);
        const light=next.engine.threadDetail(ref.threadId).runs[0],full=next.engine.threadDetail(ref.threadId,false).runs[0];
        assert.deepEqual(JSON.parse(JSON.stringify(full)),visible);assert.ok(!('diff' in light.parallel.review));assert.ok(!('log' in light.parallel.checks[0]));
        assert.match(full.parallel.checks[0].log,/1\.5 merged both real CLI writes/);
        if(visible.steps.some(step=>step.branchAcceptance)) {
          assert.ok(full.steps.every(step=>step.branchChecks.at(-1)?.freshness==='created' && step.branchChecks.at(-1).sha256.length===64));
          assert.deepEqual(full.parallel.checks[0].deliveries.map(item=>item.sha256),full.parallel.checks[1].deliveries.map(item=>item.sha256));
          verified.push('各职位的交付文件、运行前基线以及合并和原项目的文件回执');
        }
        assert.deepEqual(await next.parallel.accept({...ref,reviewKey}),receipt);
        assert.equal(await fs.readFile(path.join(project,'库存.json'),'utf8'),output);
        assert.equal(await fs.readFile(path.join(root,'writers.jsonl'),'utf8'),manual?.ledger ?? ledger);
        verified.push('旧版双 CLI 并行工作、合并验收和原项目测试完整保留；重复采纳未再派活');
      }
      if(manual) {
        const {ref,file,alternate,text,original,bytes,review,ledger}=manual,reviewKey=review.reviewKey;
        const {run}=next.engine.resolve(ref);
        assert.equal(run.parallel.state,'ready');assert.deepEqual(run.parallel.choices,review.choices);
        const draft=await next.parallel.conflictText({...ref,reviewKey,file});
        assert.deepEqual(draft.manual,{choice:review.choices[file],text,eol:'crlf',bom:true});
        assert.equal(await fs.readFile(path.join(project,file),'utf8'),original);
        assert.equal((await next.parallel.verify({...ref,reviewKey,phase:'combined',scriptId:'node:test'})).state,'passed');
        await next.parallel.accept({...ref,reviewKey});
        assert.deepEqual(await fs.readFile(path.join(project,file)),bytes);
        assert.equal(await fs.readFile(path.join(project,alternate),'utf8'),'位置在北架\n');
        assert.equal(await fs.readFile(path.join(root,'writers.jsonl'),'utf8'),ledger);
        verified.push('升级前未采纳的手工合并保留原文、编码、其他文件选择，升级后验证并原样采纳');
      }
      if (migrated.projectReviewRequired) {
        // The old rule has a path but no grant bound to this directory.
        const count = next.store.threads.size;
        await assert.rejects(next.automations.run(rule.id), { code: 'AUTOMATION_PROJECT_CHANGED' });
        assert.equal(next.store.threads.size, count);
        const pending = next.automations.snapshot().rules.find(r => r.id === rule.id);
        assert.equal(pending.project, project);
        assert.equal(pending.projectReviewRequired, true);
        const proof = next.automations.reviewProject(pending);
        assert.equal(proof.needsReview, true);
        await assert.rejects(next.automations.save({ ...pending,
          projectReview: { version: proof.version, confirmed: false } }), { code: 'AUTOMATION_PROJECT_CHANGED' });
        const restored = await next.automations.save({ ...pending,
          projectReview: { version: proof.version, confirmed: true } });
        assert.ok(!restored.projectReviewRequired);
        assert.equal(restored.id, rule.id);
        assert.equal(restored.roleId, roleId);
        assert.deepEqual(restored.schedule, rule.schedule);
        assert.deepEqual(restored.acceptance, acceptance);
        assert.ok(restored.history.some(entry => entry.runId === first.runId));
        verified.push('旧授权不能直接派发，明确核对原目录后保留规则和历史');
      }
      await next.automations.run(rule.id);
      const second = await finished(next, rule.id);
      assert.equal(second.state, 'completed', second.error);
      assert.notEqual(second.runId, first.runId);
      assert.equal(next.engine.resolve(second).run.deliveryChecks.at(-1).sha256, originalCheck.sha256);
      const searchFile=path.join(newBundle,'desktop/core/history-search.cjs');
      if(projectTest && existsSync(searchFile)) {
        const {HistorySearch}=require(searchFile);
        const history=new HistorySearch({database:path.join(root,'profile','workspace.sqlite')});
        try {
          const query='existing project test',page=await history.query({query,kind:'verification',project});
          const hit=page.results.find(item=>item.threadId===first.threadId && item.runId===first.runId && item.recordId===projectTest.id);
          assert.ok(hit);assert.equal(hit.scope,'verification');
          assert.equal(hit.snippet.slice(hit.matchStart,hit.matchEnd),query);
          const original=hit.valuePath.reduce((value,key)=>value?.[key],next.store.threads.get(hit.threadId));
          assert.equal(original.slice(hit.matchOffset,hit.matchOffset+query.length),query);
          verified.push('新搜索能定位升级前的项目测试，片段、记录编号和原文位置一致');
          if(oldHit) {
            assert.deepEqual(hit,oldHit);
            verified.push('升级前已经建立的搜索索引及原文定位在新版继续可用');
          }
        } finally {await history.close();}
      }
      checkDatabase(next.store);
    } finally { await next.close(); }
    // Never let the older build open a migrated database. Keep the project
    // identity unchanged and check that recovery does not launch a writer.
    await fs.rename(profile,path.join(root,'after-upgrade'));
    await fs.cp(backup,profile,{recursive:true,errorOnExist:true,force:false});
    const ledger=path.join(root,'writers.jsonl');
    const writes=existsSync(ledger)?await fs.readFile(ledger):null;
    const restored=open(oldBundle,root);
    try {
      await restored.engine.recoverDeliveries();
      checkDatabase(restored.store);
      const previous=restored.automations.snapshot().rules.find(r=>r.id===rule.id);
      assert.deepEqual(previous.history.map(item=>item.runId),[first.runId]);
      assert.equal(previous.nextAt,rule.nextAt);
      assert.equal(restored.store.findRole(roleId).access,'read');
      assert.equal(restored.engine.active.size,0);
      const run=restored.engine.resolve(first).run;
      assert.equal(run.steps.at(-1).output,originalOutput);
      assert.deepEqual(run.deliveryChecks.at(-1),originalCheck);
    } finally {await restored.close();}
    assert.deepEqual(existsSync(ledger)?await fs.readFile(ledger):null,writes);
    verified.push('升级库完整，旧版从关闭时的独立备份恢复，权限、历史和交付一致，无新增并行写入');
    console.log(JSON.stringify({from:require(path.join(oldBundle,'package.json')).version,
      to:require(path.join(newBundle,'package.json')).version,passed:true,checked:verified}));
  } finally {
    const real = await fs.realpath(root);
    if (path.dirname(real) === parent && real===root && /^(?:agentdeck-upgrade-[\w-]+|agentdeck-par-15-[a-f\d]{32})$/.test(path.basename(real))) {
      await fs.rm(real, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}

verify().catch(error => { console.error(error); process.exitCode = 1; });
