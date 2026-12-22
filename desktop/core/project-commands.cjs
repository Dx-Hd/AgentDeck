'use strict';

const fs=require('node:fs');
const path=require('node:path');
const net=require('node:net');
const {spawn,execFile}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
const os=require('node:os');
const {stripVTControlCharacters}=require('node:util');
const {directory,within}=require('./workspace.cjs');
const {testName,isProjectTestScriptId,isLocalProjectTestId}=require('./project-test-script.cjs');
const {localTests,runLocal,sameList}=require('./project-test-local.cjs');
const {maxLog,maxStderrLog,stderrHeadLimit,collectTestLog}=require('./project-test-log.cjs');
const {reviewStageTokenEnv,observeReviewStages}=require('./review-stage-progress.cjs');
const {terminateProcessTree}=require('./process-tree.cjs');
const {selfDevelopmentTest}=require('./self-development.cjs');
const {verifyEntry,recommendTests,isPlaywrightTest}=require('./test-discovery.cjs');

const windows=process.platform==='win32';
const testLogInterval=500;
const serverName=/^(?:dev|start|preview|serve)(?::[\p{L}\p{N}_][\p{L}\p{N}_.-]*)*$/u;
const nodeTest=/\.test\.(?:cjs|mjs|js)$/i;
const keyOf=value=>windows?value.toLowerCase():value;
const view=({id,label,command})=>({id,label,command});
// Only results returned by the project process can certify a saved test receipt.
const testProcessResults=new WeakSet();
const isTestProcessResult=result=>testProcessResults.has(result);
const testMeasurements=new WeakMap();
const measuredTest=result=>testMeasurements.get(result);

// Compare like-for-like test processes, without persisting local environment
// variables, temporary directory names or interpreter arguments.
function runtimeKey(binary,entry) {
  try {
    const stat=fs.statSync(binary,{bigint:true});
    return createHash('sha256').update(JSON.stringify([process.platform,process.arch,os.release(),os.hostname(),
      os.cpus()[0]?.model,os.availableParallelism(),binary,[stat.dev,stat.ino,stat.size,stat.mtimeNs].map(String),
      entry.id,entry.command,process.versions.node,process.versions.electron])).digest('hex');
  } catch {return null;}
}

async function scriptList(root) {
  const manifest=path.join(root,'package.json');
  let stat;
  try {stat=await fs.promises.lstat(manifest);} catch(error) {if(error.code!=='ENOENT') throw error;}
  if(stat) {
    if(!within(root,await fs.promises.realpath(manifest))) throw new Error('项目的 package.json 指向文件夹外部。');
    const actual=await fs.promises.stat(manifest);
    if(!actual.isFile() || actual.size>2*1024*1024) throw new Error('项目的 package.json 无法读取或超过 2 MiB。');
    let body;
    try {body=JSON.parse((await fs.promises.readFile(manifest,'utf8')).replace(/^\uFEFF/,''));}
    catch {throw new Error('项目的 package.json 不是有效 JSON。');}
    const items=Object.entries(body?.scripts ?? {}).filter(([name,cmd])=>name.length<=120 && typeof cmd==='string' && cmd.trim());
    const group=pattern=>items.filter(([name])=>pattern.test(name)).map(([name,cmd])=>({
      id:'npm:'+name,label:name,command:['test','start'].includes(name)?'npm '+name:'npm run '+name,
      kind:'npm',args:['run',name],...(isPlaywrightTest(cmd)?{playwright:true}:{}),
    }));
    return {tests:group(testName),servers:group(serverName),manifest:body};
  }
  const files=[];
  for(const prefix of ['','test','tests']) {
    const folder=path.join(root,prefix);
    if(prefix) {
      try {if(!(await fs.promises.lstat(folder)).isDirectory()) continue;}
      catch(error) {if(error.code==='ENOENT') continue;throw error;}
    }
    for(const entry of await fs.promises.readdir(folder,{withFileTypes:true})) {
      if(entry.isFile() && nodeTest.test(entry.name)) files.push(prefix?prefix+'/'+entry.name:entry.name);
    }
  }
  if(!files.length) return {tests:[],servers:[]};
  files.sort();
  if(files.length>250 || files.join(' ').length>16000) throw new Error('自动发现的测试文件过多，请在项目 package.json 声明测试脚本。');
  const command='node --test '+files.map(name=>/[\s"']/u.test(name)?JSON.stringify(name):name).join(' ');
  return {tests:[{id:'node:test',label:'Node 测试',command,kind:'node',args:['--test','--',...files.map(name=>'./'+name)]}],servers:[]};
}

function file(value) {
  if(!value || !path.isAbsolute(value)) return null;
  try {const real=fs.realpathSync(value);return fs.statSync(real).isFile()?real:null;} catch {return null;}
}

function findRuntime(candidates,root,match=()=>true) {
  for(const candidate of candidates) {
    const real=file(candidate);
    if(real && match(real) && !within(root,real)) return real;
  }
  return null;
}

function runtime(root,entry) {
  const dirs=[...new Set((process.env.PATH || '').split(path.delimiter).map(item=>item.trim().replace(/^"|"$/g,'')).filter(value=>path.isAbsolute(value)))];
  if(isLocalProjectTestId(entry.id) || entry.kind==='python') {
    const python=entry.kind==='python';
    const names=python?(windows?['python.exe','python3.exe']:['python3','python']):[windows?'go.exe':'go'];
    const binary=findRuntime(names.flatMap(name=>dirs.map(dir=>path.join(dir,name))),root,
      real=>!windows || !/[\\/]WindowsApps[\\/]/i.test(real));
    if(!binary) throw new Error('未找到本机已安装的 '+(python?'Python 3':'Go')+' 运行环境。');
    if(entry.server) {
      const env={...process.env,PYTHONUNBUFFERED:'1',PYTHONUTF8:'1',FLASK_DEBUG:'0',BROWSER:'none'};
      delete env.PYTHONPATH;
      delete env.PYTHONHOME;
      return {binary,args:entry.args,env};
    }
    if(entry.id==='python:verify') {
      // An explicitly selected standalone script, never counted as isolated unittest evidence.
      const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>
        /^(?:SYSTEMROOT|SYSTEMDRIVE|WINDIR|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i.test(name)));
      env.PATH=path.dirname(binary)+path.delimiter+(windows?path.join(process.env.SystemRoot || 'C:\\Windows','System32'):'/usr/bin:/bin');
      return {binary,args:entry.args,env};
    }
    return {binary};
  }
  const name=windows?'node.exe':'node';
  const native=findRuntime([!process.versions.electron && process.execPath,process.env.npm_node_execpath,...dirs.map(dir=>path.join(dir,name))],root);
  const binary=native || process.execPath;
  const env={...process.env};
  delete env.NODE_TEST_CONTEXT;
  if(!native && process.versions.electron) env.ELECTRON_RUN_AS_NODE='1';
  if(entry.kind==='node') return {binary,args:entry.args,env};
  const search=[path.dirname(binary),...dirs];
  const installs=[process.env.npm_execpath,...search.flatMap(dir=>[path.join(dir,'node_modules','npm','bin','npm-cli.js'),
    path.resolve(dir,'../lib/node_modules/npm/bin/npm-cli.js'),...(!windows?[path.join(dir,'npm')]:[])])];
  const npm=findRuntime(installs,root,value=>path.basename(value).toLowerCase()==='npm-cli.js');
  if(!npm) throw new Error('未找到本机 npm，请安装含 npm 的 Node.js 后重新运行。');
  env.npm_config_update_notifier='false';
  if(entry.server) Object.assign(env,{BROWSER:'none',HOST:'127.0.0.1'});
  if(entry.playwright) {
    for(const key of Object.keys(env)) if(/^(PWDEBUG|PLAYWRIGHT_HTML_OPEN)$/i.test(key)) delete env[key];
    env.PLAYWRIGHT_HTML_OPEN='never';
  }
  return {binary,args:[npm,...entry.args],env};
}

function loopbackURLs(log) {
  const urls=new Set();
  for(const match of log.matchAll(/https?:\/\/[^\s<>"'`]+/gi)) {
    try {
      const url=new URL(match[0].replace(/[),;，。；）]+$/u,''));
      if(url.username || url.password || !['http:','https:'].includes(url.protocol)) continue;
      if(url.hostname==='0.0.0.0') url.hostname='127.0.0.1';
      if(url.hostname==='[::]') url.hostname='[::1]';
      if(url.hostname!=='localhost' && url.hostname!=='[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(url.hostname)) continue;
      urls.add(url.href);
    } catch { /* Partial URL or unrelated terminal output. */ }
  }
  return [...urls].slice(-8);
}

function listening(value) {
  const url=new URL(value);
  return new Promise(resolve=>{
    const socket=net.createConnection({host:url.hostname.replace(/^\[|\]$/g,''),port:Number(url.port || (url.protocol==='https:'?443:80))});
    const finish=ok=>{socket.destroy();resolve(ok);};
    socket.setTimeout(500);socket.once('connect',()=>finish(true));socket.once('timeout',()=>finish(false));socket.once('error',()=>finish(false));
  });
}

function terminate(child) {
  return terminateProcessTree(child,{detached:true});
}

function commandProcess(binary,args,root,env) {
  if(!windows) return spawn(binary,args,{cwd:root,env,shell:false,detached:true,stdio:['ignore','pipe','pipe']});
  // main.cjs is bundled in desktop/; direct core imports use desktop/core/.
  const name='AgentDeck.ProjectJob.exe';
  const guard=file(path.join(__dirname,'windows-job',name)) || file(path.join(__dirname,'core','windows-job',name));
  if(!guard) throw new Error('安装包中缺少 Windows 项目进程管理组件。');
  const child=spawn(guard,[String(process.pid),binary,...args],{cwd:root,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
  child.stdin.on('error',()=>{}); // The guard may have already completed when shutdown closes the pipe.
  return child;
}

class ProjectCommands {
  constructor({onChange=()=>{},testTimeoutMs=5*60*1000,screen}={}) {
    this.onChange=onChange;this.testTimeoutMs=testTimeoutMs;this.screen=screen;
    this.servers=new Map();this.active=new Set();this.aliases=new Map();this.closed=false;
  }
  async root(project) {
    const root=await directory(project);
    this.aliases.set(keyOf(path.resolve(project)),keyOf(root));
    return root;
  }
  async catalog(project) {
    const root=await this.root(project);
    const [items,local,verify]=await Promise.all([scriptList(root),localTests(root),verifyEntry(root)]);
    const tests=[...items.tests,...local,...(verify?[verify]:[])];
    const recommendation=await recommendTests(root,items.manifest,tests);
    return {tests:tests.map(view),servers:items.servers.map(view),recommendation};
  }
  async webScripts(root) {
    const {servers,manifest}=await scriptList(root);
    return servers.filter(entry=>!/(?:^|[\s\\/])electron(?:\.exe)?(?:\s|$)|(?:^|\s)--open\b/i.test(manifest.scripts[entry.label])).map(view);
  }
  async entry(root,id,group) {
    if(typeof id!=='string' || id.length>256) throw new Error('请选择本项目声明的命令。');
    if(group==='tests' && id==='python:verify') {
      const verify=await verifyEntry(root);
      if(!verify) throw new Error('verify.py 不在当前项目的测试清单中。');
      return verify;
    }
    const entries=group==='tests' && isLocalProjectTestId(id)?await localTests(root):(await scriptList(root))[group];
    const entry=entries.find(item=>item.id===id);
    if(!entry) throw new Error(group==='tests'?'所选测试不在当前项目的测试清单中。':'所选服务不在当前项目的服务清单中。');
    return entry;
  }
  serverState(project) {
    if(typeof project!=='string' || !path.isAbsolute(project)) return {state:'stopped'};
    const key=keyOf(path.resolve(project)),job=this.servers.get(this.aliases.get(key) || key);
    return job?{...job.state}:{project,state:'stopped'};
  }
  publish(job) {
    clearTimeout(job.notification);job.notification=null;
    if(job.server && this.servers.get(keyOf(job.root))===job) this.onChange(job.root,{...job.state});
  }
  scheduleURL(job) {
    if(job.probeTimer || job.probing || job.state.url || job.ending || job.done || this.closed) return;
    job.probeTimer=setTimeout(async()=>{
      job.probeTimer=null;job.probing=true;
      const candidates=loopbackURLs(job.state.log);
      try {
        for(const value of candidates) {
          if(await listening(value) && !job.ending && !job.done && !this.closed) {job.state.url=value;this.publish(job);break;}
        }
      } finally {job.probing=false;}
      if(candidates.length && !job.state.url && ++job.probes<25) this.scheduleURL(job);
    },job.probes?400:100);
    job.probeTimer.unref?.();
  }
  launch(root,entry,server,signal,onLog,execution,onReviewStage) {
    if(this.closed) throw new Error('验证服务正在关闭。');
    const {binary,args,env}=execution || runtime(root,entry);
    const policy=!server && !execution ? selfDevelopmentTest(root,entry.id,this.screen) : null;
    if(policy) Object.assign(env,policy.env);
    // Match events from this invocation directly on stdout, before log truncation.
    const stageToken=onReviewStage && randomUUID();
    const runtimeId=!server && execution && runtimeKey(binary,entry);
    const start=performance.now();
    const child=commandProcess(binary,args,execution?.cwd || root,stageToken?{...env,[reviewStageTokenEnv]:stageToken}:env);
    const testLog=server?null:collectTestLog();
    const stderrLog=server?null:collectTestLog({maxLength:maxStderrLog,headLength:stderrHeadLimit});
    const state={project:root,scriptId:entry.id,command:entry.command,state:'running',log:'',startedAt:Date.now(),pid:child.pid};
    const job={root,child,state,server,done:false,ending:'',probes:0};
    this.active.add(job);
    let started,ended,spawnError;
    let logPosition=0;
    job.started=new Promise(resolve=>{started=resolve;});
    job.finished=new Promise(resolve=>{ended=resolve;});
    const append=value=>{
      if(testLog && job.done) return;
      const chunk=stripVTControlCharacters(value).replace(/\r\n/g,'\n').replace(/\r/g,'\n');
      if(testLog) {
        testLog.append(chunk);
        logPosition+=chunk.length;
        if(chunk && onLog && !job.notification && !job.ending && !this.closed && !signal?.aborted) {
          job.notification=setTimeout(()=>{
            job.notification=null;
            if(job.done || job.ending || this.closed || signal?.aborted) return;
            const log=testLog.read();
            if(log===state.log) return;
            state.log=log;
            onLog(log,logPosition);
          },testLogInterval);
        }
        return;
      }
      const log=state.log+chunk;
      const prefix='… 已截去较早的输出 …\n';
      state.log=log.length>maxLog?prefix+log.slice(-(maxLog-prefix.length)):log;
      if(!job.notification) job.notification=setTimeout(()=>this.publish(job),100);
      if(!state.url) this.scheduleURL(job);
    };
    const stages=stageToken && observeReviewStages(stageToken,onReviewStage);
    child.stdout.setEncoding('utf8').on('data',value=>{
      execution?.onStdout?.(value);
      if(stages && !job.done && !job.ending && !this.closed && !signal?.aborted) stages.push(value);
      append(value);
    });
    child.stderr.setEncoding('utf8').on('data',value=>{
      execution?.onStderr?.(value);
      stderrLog?.append(value);
      append(value);
    });
    child.once('spawn',()=>{started();if(server)this.publish(job);});
    child.once('error',error=>{spawnError=error;started();});
    const abort=()=>{void this.stop(job,'cancel');};
    if(!server) {
      job.timer=setTimeout(()=>{void this.stop(job,'timeout');},policy?.timeoutMs ?? this.testTimeoutMs);
      signal?.addEventListener('abort',abort,{once:true});
    }
    child.once('close',(code,exitSignal)=>{
      const elapsedMs=performance.now()-start;
      job.done=true;this.active.delete(job);
      clearTimeout(job.timer);clearTimeout(job.probeTimer);clearTimeout(job.notification);clearTimeout(job.stopTimer);
      signal?.removeEventListener('abort',abort);
      state.exitCode=Number.isInteger(code)?code:null;state.finishedAt=Date.now();
      if(job.ending==='timeout') {state.state='failed';state.error='测试已超时并停止。';state.timedOut=true;}
      else if(job.ending) {state.state=server?'stopped':'interrupted';if(!server) state.error='测试已停止。';}
      else if(spawnError || code!==0) {
        state.state='failed';state.error=spawnError?.message || (exitSignal?'进程被信号 '+exitSignal+' 终止。':'进程退出码为 '+code+'。');
      } else state.state=server?'stopped':'passed';
      delete state.pid;
      if(server) {delete state.url;this.publish(job);}
      else {
        state.log=testLog.read();
        if(!job.ending && !spawnError && !exitSignal && Number.isInteger(code) && code!==0 && testLog.truncated()) {
          const stderrExcerpt=stderrLog.read();
          if(stderrExcerpt) state.stderrExcerpt=stderrExcerpt;
        }
      }
      const result={...state};
      if(!server && !spawnError && Number.isInteger(code)) {
        testProcessResults.add(result);
        if(runtimeId && !job.ending && !exitSignal && runtimeKey(binary,entry)===runtimeId)
          testMeasurements.set(result,Object.freeze({elapsedMs,runtimeId}));
      }
      started();ended(result);
    });
    if(signal?.aborted) abort();
    return job;
  }
  stop(job,reason) {
    if(job.closeStatic) return job.closeStatic();
    if(!job.done && !job.ending) {
      job.ending=reason;
      clearTimeout(job.probeTimer);
      if(!job.server) clearTimeout(job.notification);
      if(job.server) delete job.state.url;
      if(windows) {
        // Keep the guard alive until it has assigned the suspended program and retired the entire job.
        job.child.stdin.end();
        job.stopTimer=setTimeout(()=>{if(!job.done) void terminate(job.child);},3500);
        job.stopTimer.unref?.();
      } else void terminate(job.child);
    }
    return job.finished;
  }
  async runTest(project,scriptId,{signal,onLog,onReviewStage,assertProject}={}) {
    const root=await this.root(project);
    assertProject?.();
    const entry=await this.entry(root,scriptId,'tests');
    if(signal?.aborted) {
      const stamp=Date.now();
      return {state:'interrupted',command:entry.command,log:'',exitCode:null,startedAt:stamp,finishedAt:stamp,error:'测试已停止。'};
    }
    assertProject?.();
    if(isLocalProjectTestId(scriptId)) return this.runLocalTest(root,scriptId,entry.files,{signal,onLog,assertProject});
    return this.launch(root,entry,false,signal,onLog,undefined,scriptId==='npm:test:review'?onReviewStage:undefined).finished;
  }
  async runLocalTest(project,scriptId,files,{signal,onLog,assertProject}={}) {
    if(this.closed || !isLocalProjectTestId(scriptId)) throw new Error('本机项目测试不可用。');
    const root=await this.root(project);
    assertProject?.();
    const entry=await this.entry(root,scriptId,'tests');
    assertProject?.();
    if(!sameList(files,entry.files)) throw new Error('本机测试清单已变化。');
    const {binary}=runtime(root,entry);
    return runLocal({root,entry,binary,signal,execute:(execution,effective)=>{
      assertProject?.();
      return this.launch(root,entry,false,effective,onLog,execution).finished;
    }});
  }
  async runNamedTest(project,scriptId,tests,{signal,onLog,assertProject}={}) {
    if(isLocalProjectTestId(scriptId) || scriptId==='python:verify') throw new Error('具名草稿仅支持已核对的 Node 测试。');
    const root=await this.root(project);
    assertProject?.();
    const entry=await this.entry(root,scriptId,'tests');
    signal?.throwIfAborted();
    const {binary,env:inherited}=runtime(root,{kind:'node'});
    // Use the exact Node test list from the trusted npm script. Bypass npm
    // lifecycle scripts and deny ordinary filesystem writes by the test process.
    const env=Object.fromEntries(Object.entries(inherited)
      .filter(([name])=>/^(?:SYSTEMROOT|SYSTEMDRIVE|WINDIR|ELECTRON_RUN_AS_NODE)$/i.test(name)));
    const args=['--permission','--allow-fs-read='+root,'--test','--test-isolation=none','--',...tests.map(file=>'./'+file)];
    const observer=require('./goal-node-tests.cjs').nodeTestObserver();
    const observed=[...args.slice(0,4),...observer.flags,...args.slice(4)];
    assertProject?.();
    const result=await this.launch(root,{...entry,command:'node '+args.map(arg=>/\s/u.test(arg)?'"'+arg+'"':arg).join(' ')},
      false,signal,onLog,{binary,args:observed,env,onStderr:observer.push}).finished;
    return observer.finish(result);
  }
  async startServer(project,scriptId) {
    const root=await this.root(project),entry=await this.entry(root,scriptId,'servers');
    return this.startManaged(root,entry);
  }
  async startManaged(root,entry,staticFactory) {
    const key=keyOf(root);
    if(this.closed) throw new Error('验证服务正在关闭。');
    const prior=this.servers.get(key);
    if(prior && !prior.done) {
      if(prior.state.scriptId!==entry.id || prior.ending) throw new Error('本项目已有服务，请先停止后再启动其他服务。');
      await prior.started;return {...prior.state};
    }
    const job=staticFactory?staticFactory():this.launch(root,{...entry,server:true},true);
    if(staticFactory) this.active.add(job);
    this.servers.set(key,job);
    await job.started;return {...job.state};
  }
  async stopServer(project) {
    if(typeof project!=='string' || !path.isAbsolute(project)) return {state:'stopped'};
    const key=keyOf(path.resolve(project)),job=this.servers.get(this.aliases.get(key) || key);
    return job?this.stop(job,'user'):this.serverState(project);
  }
  async close() {
    this.closed=true;
    await Promise.allSettled([...this.active].map(job=>this.stop(job,'close')));
  }
}

module.exports={ProjectCommands,isProjectTestScriptId,isTestProcessResult,measuredTest};
