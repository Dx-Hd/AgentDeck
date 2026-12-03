'use strict';

// node desktop/tests/bench-history.cjs --app "<release>/resources/app" [--output "<result>.json"]
// Each release reads the same v1 SQLite rows. Neither the desktop app nor a CLI is started.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto'),{spawnSync}=require('node:child_process');
const {performance}=require('node:perf_hooks');

const threadCount=500,processCount=5,iterations=10;
const seedTime=Date.UTC(2026,10,1,9,0,0),fixtureId='agentdeck-chat-history-v1';
const topics=['搜索无结果','表单校验','文件列表分页','筛选项保存','热键冲突','历史任务恢复','界面主题','交付回执'];
const projects=['search-console','catalog-app','review-desk','handoff-client','project-notes','workspace-ui'];
const roles=[
  {id:'developer',name:'开发工程师',provider:'codex',model:'',effort:'',access:'write',enabled:true,prompt:'修改项目中的文件，运行测试并报告结果。'},
  {id:'reviewer',name:'审查员',provider:'antigravity',model:'',effort:'',access:'read',enabled:true,prompt:'只读核对本轮改动和验证记录。'}
];
const markers={title:'HIST-TITLE-A17',prompt:'HIST-PROMPT-B29',output:'HIST-OUTPUT-C43',diff:'HIST-DIFF-D61'};
const kib=1024;
const hash=value=>createHash('sha256').update(value).digest('hex');

function stableId(key) {
  const hex=hash(fixtureId+'|'+key);
  return [hex.slice(0,8),hex.slice(8,12),'4'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-');
}

function sizedText(bytes,prefix,lineAt) {
  const parts=[prefix];let used=Buffer.byteLength(prefix);
  for(let line=0;;line++){
    const row=lineAt(line),size=Buffer.byteLength(row);
    if(used+size>bytes) break;
    used+=size;parts.push(row);
  }
  return parts.join('')+' '.repeat(bytes-used);
}

function fixtureThread(index) {
  const topic=topics[index%topics.length],project='C:\\AgentDeckHistoryFixture\\'+projects[index%projects.length];
  const clock=seedTime+index*600_000,rounds=2+index%2;
  const runs=[];
  for(let round=0;round<rounds;round++) {
    const key=index+'-'+round,authorId=stableId(key+'-author'),reviewerId=stableId(key+'-reviewer');
    const file='src/features/'+projects[(index+round)%projects.length]+'/view-'+String(index%31).padStart(2,'0')+'.js';
    const target=seedTime+index*600_000+round*60_000;
    const tag=name=>index===threadCount-1 && round===rounds-1?' '+markers[name]:'';
    const outputSize=(8+2*((index+round)%5))*kib,diffSize=(8+2*((3*index+round+1)%5))*kib;
    const output=sizedText(outputSize,'已完成「'+topic+'」的本轮修改。'+tag('output')+'\n',line=>
      '检查 '+(line+1)+'：已核对 '+file+' 的第 '+(4*line+1)+' 行，项目 '+projects[index%projects.length]+' 的「'+topic+'」场景通过本地用例 '+key+'-'+line+'。\n');
    const diff=sizedText(diffSize,'diff --git a/'+file+' b/'+file+'\n--- a/'+file+'\n+++ b/'+file+'\n',line=>
      '@@ -'+(4*line+1)+',1 +'+(4*line+1)+',1 @@\n-const view'+line+' = "pending-'+key+'";\n+const view'+line+' = "ready-'+key+(line===0?tag('diff'):'')+'";\n');
    const baseStep=(id,role,extra)=>({id,roleId:role.id,roleName:role.name,provider:role.provider,model:'',effort:'',role,
      access:role.access,state:'completed',detail:'已完成',error:'',sessionId:stableId(id+'-session'),attempt:1,...extra});
    runs.push({id:stableId(key+'-run'),prompt:'请处理「'+topic+'」的第 '+(round+1)+' 轮，并检查变更结果。'+tag('prompt'),roles,mentions:['developer','reviewer'],
      reviewOnly:false,noDelegation:false,handoffVersion:1,createdAt:target,finishedAt:target+52_000,state:'completed',error:'',
      steps:[baseStep(authorId,roles[0],{kind:'work',goal:'修改'+topic,dependsOn:[],output,diff,files:[file],startedAt:target+900,finishedAt:target+41_000}),
        baseStep(reviewerId,roles[1],{kind:'review',goal:'核对交付结果',dependsOn:[authorId],output:'已只读核对 '+file+'，测试结果与本轮要求一致。',diff:'',files:[],startedAt:target+42_000,finishedAt:target+52_000})]});
  }
  return {id:stableId('thread-'+index),title:topic+' · '+String(index+1).padStart(3,'0')+(index===threadCount-1?' '+markers.title:''),
    project,createdAt:clock,updatedAt:runs.at(-1).finishedAt,runs};
}

function writeFixture(database) {
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(database),digest=createHash('sha256');
  let runs=0,steps=0,sourceBytes=0,outputBytes=0,diffBytes=0;
  try {
    db.exec('CREATE TABLE threads (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE TABLE settings (key TEXT PRIMARY KEY, body TEXT NOT NULL); BEGIN');
    const insert=db.prepare('INSERT INTO threads (id,body) VALUES (?,?)');
    db.prepare('INSERT INTO settings (key,body) VALUES (?,?)').run('project',JSON.stringify('C:\\AgentDeckHistoryFixture\\'+projects[0]));
    for(let i=0;i<threadCount;i++) {
      const thread=fixtureThread(i),json=JSON.stringify(thread);
      insert.run(thread.id,json);digest.update(json).update('\n');sourceBytes+=Buffer.byteLength(json);
      runs+=thread.runs.length;
      for(const run of thread.runs) {
        steps+=run.steps.length;outputBytes+=Buffer.byteLength(run.steps[0].output);diffBytes+=Buffer.byteLength(run.steps[0].diff);
      }
    }
    db.exec('COMMIT');
  } finally {db.close();}
  return {id:fixtureId,sha256:digest.digest('hex'),threads:threadCount,runs,steps,projects:projects.length,runsPerThread:[2,3],
    writerOutputBytesRange:[8*kib,16*kib],writerDiffBytesRange:[8*kib,16*kib],writerOutputBytesTotal:outputBytes,writerDiffBytesTotal:diffBytes,
    sqliteBytes:fs.statSync(database).size,threadJsonUtf8Bytes:sourceBytes,
    searchExamples:{markers,threadId:stableId('thread-'+(threadCount-1)),expectedHitThreadsPerMarker:1}};
}

function sample(engine) {
  const start=performance.now(),value=engine.snapshot(true),built=performance.now();
  const json=JSON.stringify(value),serialized=performance.now();
  if(!json || value.version==null) throw new Error('Engine returned an invalid snapshot.');
  return {snapshotMs:built-start,serializeMs:serialized-built,totalMs:serialized-start,bytes:Buffer.byteLength(json),
    returnedThreads:Array.isArray(value.threads)?value.threads.length:null};
}

function frames(readers) {
  let snapshotMs=0,serializeMs=0,bytes=0,returnedThreads=0;
  for(const read of readers) {
    const start=performance.now(),value=read(),built=performance.now();
    const json=JSON.stringify(value),serialized=performance.now();
    snapshotMs+=built-start;serializeMs+=serialized-built;bytes+=Buffer.byteLength(json);
    returnedThreads+=value.threads?.length || (value.thread?1:0);
  }
  return {snapshotMs,serializeMs,totalMs:snapshotMs+serializeMs,bytes,returnedThreads};
}

function worker(appDir,database) {
  const folder=fs.realpathSync(path.dirname(database));
  if(path.dirname(folder)!==fs.realpathSync(os.tmpdir()) || !/^agentdeck-histbench-[A-Za-z0-9]{6}$/.test(path.basename(folder)) ||
      path.basename(database)!=='workspace.sqlite' || fs.lstatSync(database).isSymbolicLink()) throw new Error('Expected the generated benchmark database in its own temp directory.');
  const requireStart=performance.now();
  const {Store}=require(path.join(appDir,'desktop/core/store.cjs'));
  const {Engine}=require(path.join(appDir,'desktop/core/engine.cjs'));
  const feedPath=path.join(appDir,'desktop/core/workspace-feed.cjs');
  const Feed=fs.existsSync(feedPath)?require(feedPath).WorkspaceFeed:null;
  const loaded=performance.now(),store=new Store(database),opened=performance.now();
  try {
    const engine=new Engine(store,{}),feed=Feed && new Feed({engine,globals:()=>engine.globals(),automations:()=>({rules:[]})});
    const selected=stableId('thread-'+(threadCount-1)),other=stableId('thread-12'),created=performance.now();
    const first=feed?frames([()=>feed.state(),()=>feed.detail({threadId:selected})]):sample(engine),end=created+first.totalMs;
    const startup={moduleLoadMs:loaded-requireStart,storeOpenMs:opened-loaded,engineInitMs:created-opened,firstSnapshotMs:first.snapshotMs,
      firstSerializationMs:first.serializeMs,storeToFirstJsonMs:end-loaded,processToFirstJsonMs:end,bytes:first.bytes};
    if(feed) {
      const selectedRefresh=()=>frames([()=>feed.change(selected),()=>feed.detail({threadId:selected})]);
      const background=()=>frames([()=>feed.change(other)]);
      selectedRefresh();background();
      const runtime=Array.from({length:iterations},selectedRefresh);
      const backgroundUpdates=Array.from({length:iterations},background);
      return {startup,runtime,backgroundUpdates,legacyBytes:sample(engine).bytes};
    }
    sample(engine);
    const runtime=Array.from({length:iterations},()=>sample(engine));
    return {startup,runtime};
  } finally {store.close();}
}

function rounded(number) {return Math.round(number*1000)/1000;}
function stats(values) {
  const sorted=[...values].sort((a,b)=>a-b),length=sorted.length;
  const midpoint=(sorted[Math.floor((length-1)/2)]+sorted[Math.floor(length/2)])/2;
  return {median:rounded(midpoint),p95:rounded(sorted[Math.ceil(length*.95)-1]),min:rounded(sorted[0]),max:rounded(sorted.at(-1))};
}
function metrics(rows,keys) {return Object.fromEntries(keys.map(key=>[key,stats(rows.map(row=>row[key]))]));}

function benchmark(appDir) {
  const meta=JSON.parse(fs.readFileSync(path.join(appDir,'package.json'),'utf8'));
  if(meta.name!=='agentdeck') throw new Error('The --app path must be an AgentDeck resources/app directory.');
  const temp=fs.realpathSync(os.tmpdir()),folder=fs.mkdtempSync(path.join(temp,'agentdeck-histbench-')),database=path.join(folder,'workspace.sqlite');
  try {
    const corpus=writeFixture(database),runs=[];
    for(let i=0;i<processCount;i++) {
      const result=spawnSync(process.execPath,[__filename,'--worker',appDir,database],{encoding:'utf8',windowsHide:true,timeout:120000});
      if(result.error) throw result.error;
      if(result.status!==0) throw new Error(result.stderr || 'Benchmark worker failed.');
      runs.push(JSON.parse(result.stdout));
    }
    const starts=runs.map(row=>row.startup),samples=runs.flatMap(row=>row.runtime);
    const bytes=[...new Set(samples.map(sample=>sample.bytes))],returnedThreads=[...new Set(samples.map(sample=>sample.returnedThreads))];
    const compact=Boolean(runs[0].backgroundUpdates);
    return {benchmark:compact?'AgentDeck chat history / workspaceState and selected detail':'AgentDeck chat history / snapshot(true)',measuredAt:new Date().toISOString(),
      app:{version:meta.version,path:appDir,engineSha256:hash(fs.readFileSync(path.join(appDir,'desktop/core/engine.cjs'))),
        storeSha256:hash(fs.readFileSync(path.join(appDir,'desktop/core/store.cjs')))},
      environment:{node:process.version,sqlite:process.versions.sqlite,platform:process.platform,osRelease:os.release(),arch:process.arch,cpu:os.cpus()[0]?.model,logicalCPUs:os.cpus().length},
      corpus,method:{freshNodeProcesses:processCount,warmupSnapshotPairsAfterFirst:1,measuredPairsPerProcess:iterations,
        percentiles:'Median is the midpoint; P95 is nearest-rank. Times are milliseconds. Snapshot and JSON serialization are timed separately.',
        startup:'Fresh Node process. Existing synthetic SQLite and warmed OS file cache. No Electron window, model lookup, or CLI request.',
        runtime:compact?'Selected thread update plus its full detail. Background thread update separately. Same fixed database as the previous version. Each message is JSON-serialized separately. SQLite writes, UTF-8 size calculation, IPC transfer and rendering are outside the timed interval.':'engine.snapshot(true) then JSON.stringify. UTF-8 size calculation, IPC transfer and rendering are outside the timed interval.'},
      startup:{samples:starts.length,...metrics(starts,['moduleLoadMs','storeOpenMs','engineInitMs','firstSnapshotMs','firstSerializationMs','storeToFirstJsonMs','processToFirstJsonMs','bytes'])},
      ...(compact?{legacyFullSnapshotBytes:runs[0].legacyBytes,backgroundUpdates:{samples:runs.reduce((n,one)=>n+one.backgroundUpdates.length,0),
        ...metrics(runs.flatMap(one=>one.backgroundUpdates),['snapshotMs','serializeMs','totalMs','bytes'])}}:{}),
      runtime:{samples:samples.length,...metrics(samples,['snapshotMs','serializeMs','totalMs']),jsonUtf8Bytes:bytes.length===1?bytes[0]:stats(samples.map(s=>s.bytes)),
        returnedThreads:returnedThreads.length===1?returnedThreads[0]:returnedThreads}};
  } finally {
    if(path.dirname(fs.realpathSync(folder))!==temp || !/^agentdeck-histbench-[A-Za-z0-9]{6}$/.test(path.basename(folder))) throw new Error('Unexpected temporary directory.');
    for(const suffix of ['','-shm','-wal','-journal']) {
      const file=database+suffix;
      if(fs.existsSync(file)) fs.unlinkSync(file);
    }
    fs.rmdirSync(folder);
  }
}

module.exports={fixtureThread,writeFixture,markers,threadCount};

if(require.main===module && process.argv[2]==='--worker') {
  process.stdout.write(JSON.stringify(worker(path.resolve(process.argv[3]),path.resolve(process.argv[4]))));
} else if(require.main===module) {
  const args=process.argv.slice(2);
  if(args.length%2 || args.some((v,i)=>i%2===0 && !['--app','--output'].includes(v)) || !args.includes('--app')) {
    console.error('Usage: node bench-history.cjs --app <resources/app> [--output <result.json>]');process.exitCode=2;
  } else {
    const options=new Map();for(let i=0;i<args.length;i+=2)options.set(args[i],args[i+1]);
    const result=benchmark(path.resolve(options.get('--app'))),json=JSON.stringify(result,null,2)+'\n';
    if(options.has('--output')) {
      const output=path.resolve(options.get('--output'));fs.mkdirSync(path.dirname(output),{recursive:true});fs.writeFileSync(output,json);
    }
    process.stdout.write(json);
  }
}
