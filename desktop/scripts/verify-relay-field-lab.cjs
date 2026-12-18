'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {TaskRelay}=require('../core/task-relay.cjs');
const {RelayTransfer}=require('../core/relay-transfer.cjs');
const {RelayWorkbench}=require('../core/relay-workbench.cjs');
const {workbenchFeatures}=require('../core/workbench-features.cjs');
const {hash}=require('./verify-relay-field-proof.cjs');

const prompt='@开发工程师 请修改 work.txt，保持现有暂存改动。禁止二次委派。';
const instruction='请继续修改 work.txt 并核对已交接的文件，禁止二次委派。';
const acceptance={version:1,items:[{id:'receipt',text:'核对模拟任务的实际文件内容',kind:'manual',required:true}]};
const content=version=>'Synthetic AgentDeck relay '+version+'\n';
const sideFiles={'staged.txt':'Already staged.\n','extra.txt':'Untracked note.\n'};
const onlyHere='SIMULATED_NOT_FOR_TRANSFER';
const changed='验收目录或数据库已变化，已保留现场。';
const sidecars=['-wal','-shm','-journal'];
const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join('-');

function fileId(file,directory=false) {
  const stat=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
  assert.ok(stat && (directory?stat.isDirectory():stat.isFile() && stat.nlink===1n) &&
    !stat.isSymbolicLink() && fs.realpathSync.native(file)===file,changed);
  return identity(stat);
}

function gitInventory(root) {
  const result=[];
  function inspect(folder,depth) {
    assert.ok(depth<=5,changed);
    result.push([folder,fileId(folder,true)]);
    for(const name of fs.readdirSync(folder).sort()) {
      const file=path.join(folder,name),stat=fs.lstatSync(file);
      assert.ok(result.length<150,changed);
      if(stat.isDirectory()) inspect(file,depth+1);
      else {
        const id=fileId(file);
        assert.ok(stat.size<=1024*1024,changed);
        result.push([file,id,hash(fs.readFileSync(file))]);
      }
    }
  }
  inspect(root,0);
  return result;
}

function git(project,args,input) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_ALLOW_PROTOCOL:'',GIT_TERMINAL_PROMPT:'0',GIT_NO_LAZY_FETCH:'1'});
  return execFileSync('git',['--no-optional-locks','-c','core.autocrlf=false','-c','core.hooksPath=/dev/null',
    '-c','core.fsmonitor=false','-C',project,...args],{cwd:__dirname,input,env,encoding:'utf8',windowsHide:true,
    stdio:['pipe','pipe','pipe'],timeout:15000,maxBuffer:65536}).trim();
}

// Only synthetic objects in a fresh detached repository. No user's repository,
// Git identity, commit command, hooks, remotes or push operation are used.
function synthetic(project,source) {
  const version=/^git version ([\d.]*\d)/.exec(git(project,['--version']))?.[1];
  git(project,['init','--quiet','--template=','--object-format=sha1']);
  fs.writeFileSync(path.join(project,'work.txt'),content(0),{flag:'wx'});
  git(project,['add','--','work.txt']);
  const tree=git(project,['write-tree']);
  const who='Relay field <fixture@example.invalid> 1700000000 +0000\n';
  const base=git(project,['hash-object','-w','-t','commit','--stdin'],
    'tree '+tree+'\nauthor '+who+'committer '+who+'\nSynthetic relay baseline\n');
  fs.writeFileSync(path.join(project,'.git','HEAD'),base+'\n');
  if(source) {
    for(const [file,value] of Object.entries(sideFiles)) fs.writeFileSync(path.join(project,file),value,{flag:'wx'});
    git(project,['add','--','staged.txt']);
  }
  return {version,base,index:hash(git(project,['ls-files','--stage']))};
}

async function wait(check,signal,timeout=30000) {
  const deadline=performance.now()+timeout;
  while(performance.now()<deadline) {
    signal.throwIfAborted();
    const result=check();
    if(result) return result;
    await delay(35,null,{signal});
  }
  throw new Error('验收步骤超时。');
}

class Station {
  constructor(side,proof,network,signal) {
    this.source=side==='source';
    this.proof=proof;
    this.network=network;
    this.signal=signal;
    this.calls=this.reopens=this.guards=this.projectOpens=0;
    const parent=fs.realpathSync.native(os.tmpdir());
    assert.ok(process.platform!=='win32' || /^[a-z]:\\/i.test(parent),'验收需要本机临时目录。');
    this.root=fs.mkdtempSync(path.join(parent,'ad-field8-'));
    this.identity=fileId(this.root,true);
    this.project=path.join(this.root,'project');
    this.database=path.join(this.root,'isolated.sqlite');
    this.work=path.join(this.project,'work.txt');
  }
  async start() {
    fs.mkdirSync(this.project);
    this.projectId=fileId(this.project,true);
    this.git=synthetic(this.project,this.source);
    this.inventory=gitInventory(path.join(this.project,'.git'));
    const fd=fs.openSync(this.database,'wx',0o600);
    try {this.databaseId=identity(fs.fstatSync(fd,{bigint:true}));}
    finally {fs.closeSync(fd);}
    this.proof.baseline(this.git.base,this.git.version);
    await this.open();
    this.checkFiles(0);
    this.proof.step('baseline',this);
  }
  verifyProject() {
    assert.equal(path.dirname(this.root),fs.realpathSync.native(os.tmpdir()),changed);
    assert.match(path.basename(this.root),/^ad-field8-[a-z0-9_-]{6}$/i,changed);
    assert.equal(fileId(this.root,true),this.identity,changed);
    assert.equal(fileId(this.project,true),this.projectId,changed);
  }
  verifyDatabase(opening=false) {
    this.verifyProject();
    assert.equal(fileId(this.database),this.databaseId,changed);
    for(const suffix of sidecars) {
      const file=this.database+suffix;
      const present=fs.lstatSync(file,{throwIfNoEntry:false});
      if(opening && suffix!=='-journal' && present) this.sideIds.set(suffix,fileId(file));
      if(this.sideIds?.has(suffix)) assert.equal(fileId(file),this.sideIds.get(suffix),changed);
      else assert.ok(!present,changed);
    }
  }
  async open() {
    assert.ok(!this.store,changed);
    this.sideIds=new Map();
    // The database was exclusively created here. Between clean closes no
    // sidecar should exist. Reject even dangling links before opening SQLite.
    this.verifyDatabase();
    this.store=new Store(this.database);
    this.verifyDatabase(true);
    assert.equal(this.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    this.engine=new Engine(this.store,{
      listModels:async({project,provider})=>{
        assert.ok(!this.source && project===this.project && provider==='codex');
        return {provider,defaultModel:'simulated-local',models:[{id:'simulated-local',access:['read','write']}],workspace:project};
      },
      runStep:call=>this.simulate(call),
    });
    this.engine.tools=[{id:'codex',path:'local-simulation',available:true,access:['read','write']}];
    await this.engine.setProject(this.project);
    this.relay=new TaskRelay(this.engine);
    this.transfer=new RelayTransfer(this.relay,{network:this.network});
    const standard=workbenchFeatures('','',{});
    assert.equal(standard.handoff,false);
    this.activation=standard.projectHandoff?'standard':'fixture-override';
    this.board=new RelayWorkbench(this.relay,this.transfer,{trial:standard.handoff,
      projectMode:standard.projectHandoff || this.activation==='fixture-override'});
    assert.ok(this.board.projectMode && !this.board.enabled);
    this.engine.assertRelayAccess=project=>this.board.assertAccess(project);
    // Each isolated core starts closed, even with persisted ownership.
    // Exercise the same opt-in as the standard window before reconnecting.
    const initial=this.status(),calls=this.calls;
    assert.equal(this.board.allowed(this.project),false);
    assert.equal(initial.link,undefined);
    assert.equal(initial.code,undefined);
    if(this.relay.live(this.project)) assert.equal(initial.recoveryOnly,true);
    else assert.deepEqual(initial,{disabled:true});
    assert.throws(()=>this.do('listen',{peerId:'not-selected'}),/开启原项目交接/);
    const {code,link}=await this.do('openProject',{confirmed:true});
    assert.equal(this.calls,calls);
    assert.equal(this.board.allowed(this.project),true);
    this.projectOpens++;
    if(this.code) assert.equal(code,this.code);
    this.code=code;
    assert.equal(link.session,null);
  }
  async close() {
    this.gate?.release.resolve();
    await this.board?.close();
    if(!this.store) return;
    try {
      this.verifyDatabase();
      await this.engine?.stop();
      this.verifyDatabase();
      this.store.close();
    } finally {
      if(this.store.db.isOpen) this.store.db.close();
      this.store=this.engine=this.board=null;
      this.sideIds.clear();
    }
    this.verifyDatabase();
  }
  async restart() {
    await this.close();
    await this.open();
    this.reopens++;
  }
  async clean() {
    await this.close();
    this.verifyProject();
    if(!this.databaseId) {
      // A missing Git executable may have left an empty directory. Never
      // guess which objects belong to a partially initialised repository.
      fs.rmdirSync(this.project);
      fs.rmdirSync(this.root);
      return;
    }
    this.verifyDatabase();
    assert.deepEqual(fs.readdirSync(this.root).sort(),['isolated.sqlite','project'],changed);
    assert.deepEqual(gitInventory(path.join(this.project,'.git')),this.inventory,changed);
    const planned=[];
    for(const name of fs.readdirSync(this.project)) {
      if(name==='.git') continue;
      assert.ok(name==='work.txt' || Object.hasOwn(sideFiles,name),changed);
      const file=path.join(this.project,name),id=fileId(file);
      assert.ok(fs.statSync(file).size<1024,changed);
      const data=fs.readFileSync(file,'utf8');
      assert.ok(name==='work.txt'?[0,1,2,3,4].some(i=>data===content(i)):data===sideFiles[name],changed);
      planned.push([file,id,hash(data)]);
    }
    // Delete only inventoried files. A late arrival is never collected by a
    // recursive remove. Non-empty folders will stay on disk for inspection.
    for(const [file,id,sum] of [...planned,...this.inventory.toReversed()]) {
      this.verifyProject();
      assert.equal(fileId(file,!sum),id,changed);
      if(sum) {
        assert.equal(hash(fs.readFileSync(file)),sum,changed);
        fs.rmSync(file,{force:true});
      } else fs.rmdirSync(file);
    }
    this.verifyDatabase();
    fs.unlinkSync(this.database);
    fs.rmdirSync(this.project);
    fs.rmdirSync(this.root);
  }
  status() {return this.board.status({project:this.project});}
  link() {return this.board.status({project:this.project,linkOnly:true}).link;}
  do(operation,fields={},packet) {
    this.signal.throwIfAborted();
    this.verifyDatabase();
    return this.board.control({operation,project:this.project,...fields},packet);
  }
  checkFiles(version) {
    this.verifyDatabase();
    fileId(this.work);
    assert.equal(fs.readFileSync(this.work,'utf8'),content(version));
    for(const [name,expected] of Object.entries(sideFiles)) {
      const file=path.join(this.project,name);
      if(this.source || version>0) {
        fileId(file);
        assert.equal(fs.readFileSync(file,'utf8'),expected);
      }
      else assert.equal(fs.existsSync(file),false);
    }
  }
  checkGit() {
    assert.equal(git(this.project,['rev-parse','HEAD']),this.git.base);
    assert.equal(hash(git(this.project,['ls-files','--stage'])),this.git.index);
  }
  async frozen(stage,phase,version) {
    const before=this.calls;
    assert.equal(this.status().transfer?.phase,phase);
    assert.throws(()=>this.store.assertProjectAvailable(this.project),/只读/);
    await assert.rejects(this.engine.send({text:prompt}),/只读/);
    await assert.rejects(this.store.relayLock.output(this.work,()=>assert.fail('冻结期间不应发布文件')),/只读/);
    this.checkFiles(version);
    assert.equal(this.calls,before);
    this.guards++;
    this.proof.step(stage,this,true);
  }
  async simulate(call) {
    this.signal.throwIfAborted();
    const version=this.expected;
    assert.ok(this.source?[1,3,4].includes(version):version===2);
    this.expected=null;
    assert.equal(call.project,this.project);
    assert.equal(call.role.id,'developer');
    assert.equal(call.role.access,'write');
    assert.equal(call.sessionId,undefined);
    call.beforePrompt(call.role);
    if(!this.source) {
      assert.equal(call.role.model,'simulated-local');
      assert.equal(this.link().session,null);
      assert.ok(call.prompt.includes(instruction) && call.prompt.includes('接管后核对已暂存文件'));
      assert.ok(!call.prompt.includes(onlyHere));
    }
    this.store.assertProjectAvailable(this.project);
    this.checkFiles(version-1);
    const stat=fs.lstatSync(this.work);
    assert.ok(stat.isFile() && stat.nlink===1);
    this.calls++;
    fs.writeFileSync(this.work,content(version));
    if(version===1) {
      call.onUpdate({text:'已保存第一阶段的进度\npassword='+onlyHere+'\n'+this.project,files:['work.txt']});
      const gate=this.gate;
      call.signal.addEventListener('abort',()=>gate.aborted.resolve(),{once:true});
      gate.started=true;
      await gate.release.promise;
      call.onUpdate({text:'LATE_REPLY_MUST_NOT_BE_SAVED'});
      return {text:'LATE_REPLY_MUST_NOT_BE_SAVED'};
    }
    return {text:this.source?'模拟写入已完成':this.proof.marker};
  }
  async settle(ids) {
    const {run}=this.engine.resolve(ids);
    return wait(()=>!this.engine.active.has(run.id) && !['queued','running'].includes(run.state) && run,this.signal);
  }
  async pause() {
    const gate=this.gate={started:false,aborted:Promise.withResolvers(),release:Promise.withResolvers()};
    this.expected=1;
    const ids=await this.engine.send({text:prompt,acceptance});
    const {run}=this.engine.resolve(ids);
    await wait(()=>gate.started || run.state==='failed',this.signal);
    assert.equal(gate.started,true);
    assert.equal(run.state,'running');
    this.engine.addRunSupplement({...ids,text:'接管后核对已暂存文件'});
    this.engine.addRunSupplement({...ids,text:'下一轮另行处理',mode:'next'});
    const result=await this.do('pause',ids);
    assert.equal(result.tasks[0].pause,'stopping');
    let stopped=false;
    gate.aborted.promise.then(()=>{stopped=true;});
    await wait(()=>stopped,this.signal);
    await this.frozen('pausing',undefined,1);
    await assert.rejects(this.do('prepare',{...ids,code:this.link().session.code}),/结束/);
    assert.equal(this.link().outbox.length,0);
    gate.release.resolve();
    const paused=await this.settle(ids);
    assert.equal(paused.state,'interrupted');
    assert.equal(paused.relayPause.state,'paused');
    assert.equal(this.engine.pending.length,0);
    this.checkGit();
    this.proof.step('paused',this);
    return ids;
  }
  async write(version) {
    assert.ok(this.source && (version===3 || version===4));
    this.expected=version;
    const ids=await this.engine.send({text:prompt});
    const run=await this.settle(ids);
    assert.equal(run.state,'completed');
    this.checkFiles(version);
    this.checkGit();
    return ids;
  }
  async resume(id) {
    const {transfer}=this.status();
    assert.equal(transfer.phase,'active');
    assert.equal(transfer.id,id);
    assert.equal(transfer.role.access,'write');
    const input={id,version:transfer.role.version,text:instruction};
    this.expected=2;
    const start=await this.do('continue',input);
    const run=await this.settle(start.transfer.continuation);
    assert.equal(run.state,'completed');
    assert.equal(run.source.kind,'relay');
    assert.equal(run.source.transferId,id);
    assert.equal(run.noDelegation,true);
    assert.equal(run.steps.length,1);
    await assert.rejects(this.do('continue',input),/交接状态已变化/);
    this.checkFiles(2);
    this.checkGit();
    this.proof.step('continued',this);
  }
}

function verifyFiles(preview,base) {
  assert.equal(preview.base,base);
  assert.deepEqual(preview.files.map(item=>[item.path,item.action]),
    [['extra.txt','add'],['staged.txt','add'],['work.txt','modify']]);
}

function verifyPause(preview) {
  const {task}=preview;
  assert.equal(task.state,'interrupted');
  assert.equal(task.access,'write');
  assert.equal(task.progress.paused,true);
  assert.equal(task.progress.noteCount,2);
  assert.deepEqual(task.progress.notes.map(row=>row.queued),[false,true]);
  assert.equal(task.checks[0].state,'unverified');
  assert.equal(task.checks[0].text,acceptance.items[0].text);
  assert.ok(task.reply.includes('已保存第一阶段的进度'));
  assert.ok(!JSON.stringify(task).includes(onlyHere));
  assert.doesNotMatch(JSON.stringify(task),/ad-field8-|LATE_REPLY_MUST_NOT_BE_SAVED/);
}

module.exports={Station,wait,verifyFiles,verifyPause};
