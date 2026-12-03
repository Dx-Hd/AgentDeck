'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ParallelJobs}=require('../core/parallel-jobs.cjs');
const {ParallelWorkspaces}=require('../core/parallel-workspaces.cjs');
const {createProviders}=require('../core/providers.cjs');
const {normalizeBranchAcceptance,captureBranchBaseline,verifyBranchFile,checkBranchDelivery,branchFilePrompt}=require('../core/branch-delivery.cjs');

const sha=text=>createHash('sha256').update(text).digest('hex');
const literal='保留 "双引号"\n 和  连续空格';
const before='已有的版本 '+literal+'\n';
const exec=promisify(execFile);
async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-branch-file-'));
  const project=path.join(root,'project'),profile=path.join(root,'profile');
  await fs.mkdir(project);await fs.mkdir(profile);
  t.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:60}));
  return {root,project,profile};
}
async function until(predicate) {
  const end=Date.now()+10000;
  while(!predicate()) {if(Date.now()>end) throw new Error('等待受控职位完成超时');await delay(12);}
}

test('branch requirements round-trip exact text and freshness, and reject paths unavailable in a development snapshot',()=>{
  assert.deepEqual(normalizeBranchAcceptance(undefined),null);
  const input={path:' server\\main.py ',contains:literal};
  assert.deepEqual(normalizeBranchAcceptance(input),{path:'server/main.py',contains:literal,freshness:'changed'});
  const any=normalizeBranchAcceptance({...input,freshness:'any'});assert.deepEqual(normalizeBranchAcceptance(any),any);
  assert.ok(branchFilePrompt(any).includes(JSON.stringify(literal)));assert.equal(branchFilePrompt(null),'');
  for(const invalid of ['../sibling.txt','/root/file.js','D:\\temp\\file.go','a//b.py','.env','node_modules/pkg.ts','target/lib.rs','keys.json','tool.exe','CON']) {
    assert.throws(()=>normalizeBranchAcceptance({path:invalid}),undefined,invalid);
  }
  assert.throws(()=>normalizeBranchAcceptance({path:'',replyContains:'口头回答'}));
  assert.throws(()=>normalizeBranchAcceptance({path:'readme.md',replyContains:'口头回答'}));
  assert.throws(()=>normalizeBranchAcceptance({path:'readme.md',freshness:'new'}));
});

test('only an independently readable file can have a baseline or receipt; explicit local checks retain history, repeated unchanged previews reuse it',async t=>{
  const {root,project}=await fixture(t);
  const step={attempt:1,state:'running',branchAcceptance:normalizeBranchAcceptance({path:'nested/result.py',contains:'marker'}),output:'正常回执',rawOutput:'原始正文'};
  assert.equal((await captureBranchBaseline(step,project)).state,'missing');
  const absent=await checkBranchDelivery(step,project,'reply');
  assert.equal(absent.state,'failed');assert.equal(absent.freshness,'missing');assert.equal(step.failure.kind,'delivery');assert.equal(step.branchProviderAttempt,1);
  await fs.mkdir(path.join(project,'nested'));await fs.writeFile(path.join(project,'nested/result.py'),'marker');
  const repaired=await checkBranchDelivery(step,project,'recheck');
  assert.equal(repaired.sha256,sha('marker'));assert.equal(repaired.freshness,'created');assert.equal(step.state,'completed');assert.equal(step.failure,undefined);
  assert.equal(await checkBranchDelivery(step,project,'preview'),repaired);assert.equal(await checkBranchDelivery(step,project,'preview'),repaired);
  const manual=await checkBranchDelivery(step,project,'recheck');assert.ok(manual.checkedAt>repaired.checkedAt);
  assert.deepEqual(step.branchChecks.map(c=>c.reason),['reply','recheck','recheck']);
  assert.equal(step.output,'正常回执');assert.equal(step.rawOutput,'原始正文');assert.equal((await captureBranchBaseline(step,project)).state,'missing');
  const secret=path.join(root,'outside.py');await fs.writeFile(secret,'marker');await fs.unlink(path.join(project,'nested/result.py'));
  await fs.link(secret,path.join(project,'nested/result.py'));
  assert.equal((await verifyBranchFile(step,project)).state,'failed');assert.equal((await checkBranchDelivery(step,project,'preview')).freshness,'unknown');
  const blocked={branchAcceptance:step.branchAcceptance};await assert.rejects(captureBranchBaseline(blocked,project),/运行前基线/);assert.equal(blocked.branchBaseline,undefined);
  await fs.unlink(path.join(project,'nested/result.py'));assert.equal((await captureBranchBaseline(blocked,project)).state,'missing');
  const outside=path.join(root,'directory');await fs.mkdir(outside);await fs.writeFile(path.join(outside,'data.py'),'marker');
  await fs.symlink(outside,path.join(project,'linked'),'junction');
  const linked={branchAcceptance:normalizeBranchAcceptance({path:'linked/data.py',freshness:'any'})};
  assert.equal(await captureBranchBaseline(linked,project),null);assert.equal((await verifyBranchFile(linked,project)).state,'failed');
  assert.equal(await fs.readFile(secret,'utf8'),'marker');
  const failed={...step,attempt:2,state:'failed',failure:{kind:'quota'}};const history=failed.branchChecks.length;
  await assert.rejects(checkBranchDelivery(failed,project,'recheck'),/正常回执/);
  assert.equal(failed.failure.kind,'quota');assert.equal(failed.branchChecks.length,history);
});

// This native child runs only in the temporary profile's copies and records the
// actual requested model, prompt, PID and cwd. No online service is contacted.
async function installWriter(root,engine,adapters) {
  const script=path.join(root,'writer.cjs'),ledger=path.join(root,'ledger.jsonl');
  const source=`
    const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
    const parent=fs.realpathSync(path.dirname(__filename)),profile=fs.realpathSync(path.join(parent,'profile'));
    const msg=JSON.parse(fs.readFileSync(0,'utf8')),protocol='agentdeck-cli-v1',id='branch-proof',model='offline-writer';
    try {
      assert.equal(msg.protocol,protocol);
      let result;
      if(msg.method==='describe') result={id,access:['read','write'],defaultModel:model,models:[{id:model,label:model}]};
      else {
        const p=msg.params,cwd=fs.realpathSync(process.cwd());
        assert.equal(msg.method,'run');assert.equal(p.model,model);assert.equal(fs.realpathSync(p.project),cwd);
        const rel=path.relative(profile,cwd);assert.ok(rel && !rel.startsWith('..') && !path.isAbsolute(rel));
        const side=p.prompt.includes('TASK_LEFT')?'left':'right',ledger=path.join(parent,'ledger.jsonl');
        const old=fs.existsSync(ledger)?fs.readFileSync(ledger,'utf8').trim().split('\\n').filter(Boolean).map(JSON.parse):[];
        const attempt=old.filter(x=>x.side===side).length+1;
        fs.appendFileSync(ledger,JSON.stringify({side,attempt,pid:process.pid,cwd,prompt:p.prompt})+'\\n');
        if(side==='left' && attempt===2) throw Error('429 fixture quota');
        if(side==='right') fs.writeFileSync('shared.txt',${JSON.stringify('右侧 '+literal)});
        else if(attempt===3) fs.writeFileSync('shared.txt',${JSON.stringify(before)});
        result={text:'已处理 '+side+' '+attempt,model,access:'write'};
      }
      process.stdout.write(JSON.stringify({protocol,ok:true,result})+'\\n');
    } catch(error) {process.stdout.write(JSON.stringify({protocol,ok:false,error:error.message})+'\\n');}
  `;
  await fs.writeFile(script,source);
  await adapters.installProvider({id:'branch-proof',schemaVersion:1,protocol:'agentdeck-cli-v1',name:'离线文件试验',
    executable:process.execPath,args:[script],access:['read','write']});
  const role=engine.createRole({name:'离线写者',provider:'branch-proof',model:'offline-writer',access:'write',prompt:'只处理所分配的文件。'});
  return {role,entries:async()=>String(await fs.readFile(ledger,'utf8')).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line))};
}

test('an existence-only branch records the real SHA of a binary resource larger than 4 MiB',async t=>{
  const {project}=await fixture(t),bytes=Buffer.alloc(5*1024*1024+1,0xac);
  await fs.writeFile(path.join(project,'large.png'),bytes);
  const step={attempt:1,state:'running',branchAcceptance:{path:'large.png',freshness:'any'}};
  assert.equal(await captureBranchBaseline(step,project),null);
  const evidence=await checkBranchDelivery(step,project,'reply');
  assert.equal(evidence.state,'passed');assert.equal(evidence.sha256,sha(bytes));assert.equal(evidence.bytes,bytes.length);
  const legacy=await require('../core/delivery-check.cjs').verifyDelivery(project,{path:'large.png'});
  assert.equal(legacy.state,'passed');assert.equal(legacy.sha256,'');
});

test('one native CLI runs two isolated jobs of the same role; retries keep the first baseline and only the delivered attempt can be rechecked locally',async t=>{
  const {root,project,profile}=await fixture(t),database=path.join(profile,'workspace.sqlite');
  await fs.writeFile(path.join(project,'shared.txt'),before);
  const store=new Store(database),adapters=createProviders(store,{probeBuiltins:async()=>[]}),pending=[];
  store.set('project',project);
  const engine=new Engine(store,adapters,id=>{
    if(!id) return;
    // Inspect the disk-backed body at notification time, not the mutable step.
    const body=store.db.prepare('SELECT body FROM threads WHERE id=?').get(id)?.body;
    if(body) for(const s of JSON.parse(body).runs.at(-1).steps) if(s.branchCheckPending) pending.push(s);
  });
  const parallel=new ParallelJobs({engine,workspaces:new ParallelWorkspaces(profile),commands:{catalog:async()=>({tests:[]})}});
  try {
    const {role,entries}=await installWriter(root,engine,adapters);
    const acceptance={path:'shared.txt',contains:literal};
    await assert.rejects(parallel.start({project,title:'只读检查',assignments:['A','B'].map(goal=>({roleId:role.id,goal,acceptance}))}),/只读/);
    assert.equal(store.threads.size,0);
    const ref=await parallel.start({project,title:'两位分别处理副本',assignments:['TASK_LEFT','TASK_RIGHT'].map(goal=>({roleId:role.id,goal,acceptance}))});
    const {run}=engine.resolve(ref),[left,right]=run.steps;
    const settled=()=>until(()=>run.state==='failed' && !engine.active.has(run.id));
    await settled();
    assert.equal(left.failure.kind,'delivery');assert.equal(left.output,'已处理 left 1');assert.equal(left.rawOutput,left.output);
    assert.equal(left.branchProviderAttempt,1);assert.equal(left.branchChecks.at(-1).freshness,'unchanged');assert.equal(right.state,'completed');
    assert.equal(right.branchChecks.at(-1).sha256,sha('右侧 '+literal));
    assert.equal(right.roleId,left.roleId);assert.notEqual(left.id,right.id);
    const first=await entries();assert.deepEqual(first.map(x=>x.side).sort(),['left','right']);assert.equal(new Set(first.map(x=>x.pid)).size,2);
    assert.equal(new Set(first.map(x=>x.cwd)).size,2);
    for(const call of first) {assert.ok(call.prompt.includes(JSON.stringify(literal)));assert.ok(call.prompt.includes('"shared.txt"'));}
    assert.ok(pending.some(s=>s.id===left.id && s.state==='completed' && s.branchProviderAttempt===1 && !s.branchChecks?.length && s.rawOutput==='已处理 left 1'));
    const unchanged=structuredClone(left.branchBaseline);assert.equal(unchanged.sha256,sha(before));
    const work=await parallel.branchLocation({...ref,stepId:left.id});await fs.writeFile(path.join(work,'shared.txt'),'手工中间版 '+literal);
    engine.retry({...ref,stepId:left.id,expectedAttempt:1});await settled();
    assert.equal(left.failure.kind,'quota');assert.notEqual(left.branchProviderAttempt,2);
    assert.deepEqual(left.branchChecks.map(c=>c.attempt),[1]);assert.equal(left.attemptHistory[0].failure.kind,'delivery');
    await assert.rejects(parallel.recheckBranch({...ref,stepId:left.id,expectedAttempt:2}),/正常回执/);
    assert.equal(left.failure.kind,'quota');assert.deepEqual(left.branchBaseline,unchanged);
    engine.retry({...ref,stepId:left.id,expectedAttempt:2});await settled();
    assert.equal(left.failure.kind,'delivery');assert.equal(left.branchProviderAttempt,3);assert.equal(left.branchChecks.at(-1).freshness,'unchanged');
    assert.deepEqual(left.branchBaseline,unchanged);assert.deepEqual(left.attemptHistory.map(a=>a.failure.kind),['delivery','quota']);
    assert.ok(pending.some(s=>s.id===left.id && s.branchProviderAttempt===3 && !s.branchChecks?.some(c=>c.attempt===3)));
    await fs.writeFile(path.join(work,'shared.txt'),'左侧 '+literal);
    const rechecking=parallel.recheckBranch({...ref,stepId:left.id,expectedAttempt:3});
    assert.throws(()=>engine.retry({...ref,stepId:left.id,expectedAttempt:3}),/正在复核/);
    const fixed=await rechecking;assert.equal(fixed.sha256,sha('左侧 '+literal));assert.equal(fixed.freshness,'changed');
    assert.deepEqual(left.branchChecks.map(c=>[c.attempt,c.reason,c.state]),[[1,'reply','failed'],[3,'reply','failed'],[3,'recheck','passed']]);
    assert.deepEqual(right.branchChecks.map(c=>c.reason),['reply']);assert.equal(run.state,'completed');assert.equal(run.parallel.state,'conflicts');
    assert.equal(await fs.readFile(path.join(project,'shared.txt'),'utf8'),before);
    assert.deepEqual((await entries()).filter(c=>c.side==='left').map(c=>c.attempt),[1,2,3]);
    assert.equal((await entries()).filter(c=>c.side==='right').length,1);
    const saved=new Store(database);
    try {const old=saved.threads.get(ref.threadId).runs.at(-1).steps[0];assert.deepEqual(old.branchChecks,left.branchChecks);assert.deepEqual(old.branchBaseline,unchanged);}
    finally {saved.close();}
  } finally {await parallel.close();await engine.stop();store.close();}
});

test('process exit after a real provider receipt recovers the pending file check from SQLite without running either CLI again',async t=>{
  const {root,project,profile}=await fixture(t),database=path.join(profile,'workspace.sqlite');
  await fs.writeFile(path.join(project,'shared.txt'),before);
  const setup=new Store(database),providers=createProviders(setup,{probeBuiltins:async()=>[]}),prepare=new Engine(setup,providers);
  let role;
  try {setup.set('project',project);({role}=await installWriter(root,prepare,providers));}
  finally {await prepare.stop();setup.close();}
  const child=`
    const path=require('node:path'),[core,profile,project,roleId]=process.argv.slice(1);
    const load=name=>require(path.join(core,name+'.cjs')),store=new (load('store').Store)(path.join(profile,'workspace.sqlite'));
    const cli=load('providers').createProviders(store,{probeBuiltins:async()=>[]}),actualRun=cli.runStep;
    const sibling=Promise.withResolvers();
    cli.runStep=async options=>{
      const result=await actualRun(options);
      if(options.prompt.includes('TASK_LEFT')) await sibling.promise;
      return result;
    };
    const engine=new (load('engine').Engine)(store,cli,id=>{
      const run=store.threads.get(id)?.runs.at(-1);
      if(!run) return;
      const [left,right]=run.steps;
      if(right?.branchChecks?.length) sibling.resolve();
      if(left?.branchCheckPending && left.branchProviderAttempt===1 && right?.branchChecks?.length) process.exit(79);
    });
    const parallel=new (load('parallel-jobs').ParallelJobs)({engine,workspaces:new (load('parallel-workspaces').ParallelWorkspaces)(profile),commands:{catalog:async()=>({tests:[]})}});
    setTimeout(()=>process.exit(78),10000);
    parallel.start({project,title:'崩溃恢复',assignments:['TASK_LEFT','TASK_RIGHT'].map(goal=>({roleId,goal,acceptance:{path:'shared.txt'}}))})
      .catch(error=>{console.error(error);process.exit(1);});
  `;
  await assert.rejects(exec(process.execPath,['-e',child,path.dirname(require.resolve('../core/engine.cjs')),profile,project,role.id],{windowsHide:true,timeout:13000}),e=>e.code===79);
  const ledger=await fs.readFile(path.join(root,'ledger.jsonl'),'utf8');
  assert.equal(ledger.trim().split('\n').length,2);
  const store=new Store(database),engine=new Engine(store,{runStep(){throw new Error('unexpected repeated CLI request');}});
  const parallel=new ParallelJobs({engine,workspaces:new ParallelWorkspaces(profile),commands:{catalog:async()=>({tests:[]})}});
  try {
    const run=[...store.threads.values()][0].runs[0],[left,right]=run.steps;
    assert.equal(left.state,'completed');assert.equal(left.branchProviderAttempt,1);assert.equal(left.branchCheckPending,true);
    assert.equal(left.output,'已处理 left 1');assert.equal(right.branchChecks.length,1);
    await parallel.recover();
    assert.equal(run.state,'failed');assert.equal(left.failure.kind,'delivery');assert.equal(left.branchCheckPending,undefined);
    assert.deepEqual(left.branchChecks.map(c=>[c.attempt,c.reason,c.freshness]),[[1,'preview','unchanged']]);
    assert.equal(left.branchChecks[0].sha256,sha(before));assert.equal(right.state,'completed');assert.equal(right.branchChecks.length,1);
    await parallel.recover();assert.equal(left.branchChecks.length,1);
    assert.equal(await fs.readFile(path.join(root,'ledger.jsonl'),'utf8'),ledger);
  } finally {await parallel.close();await engine.stop();store.close();}
});
