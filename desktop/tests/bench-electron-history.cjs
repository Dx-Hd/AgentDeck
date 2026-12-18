'use strict';

// node desktop/tests/bench-electron-history.cjs [--prepare] [--legacy] <base> <candidate> <secondary-display-id>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {DatabaseSync}=require('node:sqlite');
const {fixtureThread,threadCount,writeFixture}=require('./bench-history.cjs');

const repo=path.resolve(__dirname,'../..');
const fixtures=['windows-ui-display.cjs','bench-electron-window.cjs','bench-electron-renderer.cjs'];
const runtime=['package.json',...['preload.cjs','core','extensions','sample','cli-examples','CLI-ADAPTERS.md','scripts/agentdeck.ico'].map(f=>'desktop/'+f)];
const inputs=[...runtime,'package-lock.json','desktop/ui','desktop/main.cts',
  ...['main','ui','device-network'].map(name=>'desktop/scripts/build-'+name+'.mjs')];
const dependencies=['esbuild','@esbuild/'+process.platform+'-'+process.arch,'react','react-dom','scheduler','@noble/curves','@noble/hashes','uqr'];
const sha=data=>createHash('sha256').update(data).digest('hex');
const digest=value=>sha(JSON.stringify(value));
const hashFile=file=>sha(fs.readFileSync(file));
const pairCount=5;

function inspect(root,entries,copy) {
  const files=[];
  function visit(name) {
    const file=path.join(root,name),info=fs.lstatSync(file);
    assert.ok(!info.isSymbolicLink(),'受测文件树不能包含链接。');
    if(info.isDirectory()) {
      for(const part of fs.readdirSync(file).sort()) visit(name+'/'+part);
    } else {
      assert.ok(info.isFile());
      const content=fs.readFileSync(file);
      files.push([name,sha(content)]);
      if(copy) {
        const target=path.join(copy,name);
        fs.mkdirSync(path.dirname(target),{recursive:true});
        fs.writeFileSync(target,content,{flag:'wx'});
      }
    }
  }
  for(const name of [...entries].sort()) visit(name);
  return {files:files.length,sha256:digest(files)};
}

function isolatedEnv(home) {
  const env={};
  for(const key of ['SystemRoot','WINDIR','SystemDrive','ComSpec','PATHEXT','OS','NUMBER_OF_PROCESSORS','PROCESSOR_ARCHITECTURE'])
    if(process.env[key]) env[key]=process.env[key];
  return {...env,PATH:path.join(process.env.SystemRoot,'System32'),USERPROFILE:home,HOME:home,TEMP:home,TMP:home,
    APPDATA:home,LOCALAPPDATA:home,AGENTDECK_DATA_DIR:path.join(home,'profile'),AGENTDECK_SAMPLE_ROOT:path.join(home,'sample')};
}

function run(exe,args,cwd) {
  const env=isolatedEnv(cwd);
  const start=process.hrtime.bigint();
  env.AD_HISTORY_STARTED=String(start);
  const child=spawnSync(exe,args,{cwd,env,encoding:'utf8',timeout:65000,windowsHide:true});
  if(child.error) throw child.error;
  assert.equal(child.status,0,[child.signal,child.stderr,child.stdout].filter(Boolean).join('\n').slice(-4000) || '窗口或构建进程没有正常退出。');
  return Number(process.hrtime.bigint()-start)/1e6;
}

function build(source,root,label) {
  const here=path.join(root,label),copy=path.join(here,'source'),bundle=path.join(here,'bundle');
  const sourceId=inspect(source,inputs,copy);
  assert.deepEqual(inspect(source,inputs),sourceId,'复制时源码已变化。请重新冻结。');
  assert.deepEqual(inspect(copy,inputs),sourceId);
  const meta=JSON.parse(fs.readFileSync(path.join(copy,'package.json'),'utf8'));
  assert.equal(meta.name,'agentdeck');
  const optional=meta.devDependencies.uqr?['uqr']:[];
  const deps=inspect(repo,dependencies.map(name=>'node_modules/'+name),copy);
  for(const name of ['electron','react','react-dom','esbuild','@noble/curves','@noble/hashes',...optional]) {
    const version=JSON.parse(fs.readFileSync(path.join(repo,'node_modules',name,'package.json'),'utf8')).version;
    assert.equal(version,meta.devDependencies[name],'当前依赖不符合冻结源码的版本。');
  }
  inspect(copy,runtime,bundle);
  // Exactly the same builders and output layout as test-windows-ui.mjs.
  run(process.execPath,['--input-type=module','--eval',[
    "import path from 'node:path';",
    "import {buildMain} from './desktop/scripts/build-main.mjs';",
    "import {buildUI} from './desktop/scripts/build-ui.mjs';",
    "await buildMain(path.resolve('../bundle/desktop/main.cjs'));",
    // esbuild uses the UI source directory as absWorkingDir, whereas
    // buildUI copies the document shell relative to the process cwd.
    "await buildUI(path.resolve('../bundle/desktop/compiled'));",
  ].join('\n')],copy);
  for(const file of ['index.html','ui.js','ui.css','style.css','theme.css','glass.css'])
    assert.ok(fs.statSync(path.join(bundle,'desktop/compiled',file)).size>0,'页面文件未进入受测目录。');
  const built=inspect(bundle,['package.json','desktop']);
  const hashes=Object.fromEntries(['package-lock.json','desktop/main.cts','desktop/core/store.cjs','desktop/core/engine.cjs',
    'desktop/core/workspace-feed.cjs','desktop/ui/src.jsx'].map(name=>[name,hashFile(path.join(copy,name))]));
  const core=path.join(bundle,'desktop/core');
  const coreSha256=digest(fs.readdirSync(core).sort().filter(name=>name.endsWith('.cjs')).map(name=>[name,hashFile(path.join(core,name))]));
  return {here,bundle,copy,build:{label,version:meta.version,sourceId,built,deps,hashes,coreSha256}};
}

function readCorpus(file,fixture) {
  const info=fs.lstatSync(file);
  assert.ok(info.isFile() && info.nlink===1);
  // A read-only OS handle can leave fresh empty -wal/-shm files on Windows.
  // Query-only SQL with a normal close also tests clean WAL shutdown.
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA query_only=ON');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const hash=createHash('sha256');
    let count=0;
    for(const row of db.prepare('SELECT body FROM threads ORDER BY rowid').iterate()) {
      count++;hash.update(row.body).update('\n');
    }
    assert.equal(count,500);
    assert.equal(hash.digest('hex'),fixture.sha256);
    const summaries=db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='thread_heads_v1'").get();
    return summaries?db.prepare('SELECT COUNT(*) AS c FROM thread_heads_v1').get().c:0;
  } finally {db.close();}
}

function expected() {
  const groups=new Map();
  const views=[],reports=[];
  for(let n=threadCount-1;n>=0;n--) {
    const thread=fixtureThread(n);
    if(!groups.has(thread.project)) groups.set(thread.project,[]);
    groups.get(thread.project).push(['thread-'+thread.id,thread.title]);
  }
  const sidebar=[...groups].map(([project,threads])=>({project,more:threads.length-40,threads:threads.slice(0,40)}));
  assert.equal(sidebar.length,6);
  for(const n of [499,493,487,481,475,469]) {
    const {id,title,project,runs}=fixtureThread(n),last=runs.at(-1),writer=last.steps[0];
    views.push({id,title,last:last.id,writer:writer.id,prefix:writer.output.split('\n')[0],tail:writer.output.trimEnd().split('\n').at(-1)});
    for(const expanded of n===499?[false]:[false,true]) {
      const screen={id,title,project,runs:runs.map(run=>{
        const [author,review]=run.steps;
        assert.ok(author.output.length>2200);
        const text=expanded && run===last?author.output.trimEnd():author.output.slice(0,1900)+'…';
        return {id:run.id,prompt:run.prompt,writer:author.id,text,review:review.output};
      })};
      if(n===499) screen.sidebar=sidebar;
      reports.push(digest(screen));
    }
  }
  return {views,reports};
}

function statistics(values) {
  assert.ok(values.length && values.every(value=>Number.isFinite(value) && value>0));
  const sorted=[...values].sort((a,b)=>a-b),n=sorted.length;
  return {count:n,median:(sorted[Math.floor(n/2)]+sorted[Math.floor((n-1)/2)])/2,p95:sorted[Math.ceil(.95*n)-1]};
}

function measure(root,build,pair,display,exe,fixture,expect) {
  const home=path.join(root,'pair-'+pair+'-'+build.build.label);
  const profile=path.join(home,'profile'),database=path.join(profile,'workspace.sqlite');
  fs.mkdirSync(profile,{recursive:true});
  fs.copyFileSync(build.database,database,fs.constants.COPYFILE_EXCL);
  assert.equal(hashFile(database),build.build.seedSha256);
  const args=[path.join(root,'bench-electron-window.cjs'),'--user-data-dir='+profile,
    '--disable-background-networking','--disable-component-update','--no-first-run'];
  const setup={bundle:build.bundle,display,views:expect.views};
  fs.writeFileSync(path.join(home,'setup.json'),JSON.stringify(setup),{flag:'wx'});
  const wall=run(exe,args,home);
  const sample=JSON.parse(fs.readFileSync(path.join(home,'sample.json'),'utf8'));
  assert.equal(sample.display,display);
  assert.ok(sample.times.firstHistoryMs>=Math.max(sample.times.shownMs,sample.times.loadedMs) && sample.times.firstHistoryMs<wall);
  assert.deepEqual(sample.reports,expect.reports,'历史页与合成库的标题、项目、正文、审查、轮次或分页不一致。');
  assert.deepEqual(sample.actions.map(row=>row.action),['first',...Array.from({length:5},()=>['switch','expand']).flat()]);
  assert.equal(sample.workingSets.length,5);
  assert.ok(sample.workingSets.at(-1).offsetMs>=2900);
  assert.equal(readCorpus(database,fixture),build.expectedHeads);
  return {pair,...sample};
}

function summarize(rows) {
  assert.equal(rows.length,pairCount);
  return Object.fromEntries([
    ...Object.keys(rows[0].times).map(key=>[key,statistics(rows.map(item=>item.times[key]))]),
    ...['mainKiB','rendererKiB','totalKiB'].map(key=>[key,statistics(rows.map(item=>statistics(item.workingSets.map(set=>set[key])).median))]),
    ...['switch','expand'].map(action=>[action+'Ms',statistics(rows.flatMap(item=>item.actions.filter(sample=>sample.action===action).map(sample=>sample.elapsed)))]),
  ]);
}

function execute({base,current,display,prepare,legacy}) {
  assert.equal(process.platform,'win32');
  const exe=fs.realpathSync.native(require('electron'));
  assert.equal(path.dirname(exe),path.join(repo,'node_modules/electron/dist'));
  const temp=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'ad-e-history-'));
  const identity=fs.statSync(root,{bigint:true});
  try {
    const harness=inspect(__dirname,['bench-history.cjs','bench-electron-history.cjs',...fixtures.map(name=>'fixtures/'+name)]);
    inspect(path.join(__dirname,'fixtures'),fixtures,root);
    const seed=path.join(root,'legacy.sqlite');
    const fixture=writeFixture(seed),expect=expected();
    assert.equal(readCorpus(seed,fixture),0);
    const tools={codex:path.join(root,'absent-codex.exe'),antigravity:path.join(root,'absent-agy.exe')};
    const db=new DatabaseSync(seed);
    try {db.prepare('INSERT INTO settings VALUES(?,?)').run('tools',JSON.stringify(tools));} finally {db.close();}
    const builds=[build(base,root,'A'),build(current,root,'B')];
    assert.notEqual(builds[0].build.sourceId.sha256,builds[1].build.sourceId.sha256,'需要两份不同的源码。');
    assert.deepEqual(builds[0].build.deps,builds[1].build.deps);
    for(const app of builds) {
      app.database=path.join(app.here,'seed.sqlite');
      fs.copyFileSync(seed,app.database,fs.constants.COPYFILE_EXCL);
      const {Store}=require(path.join(app.bundle,'desktop/core/store.cjs'));
      const capable=fs.existsSync(path.join(app.bundle,'desktop/core/thread-storage.cjs'));
      app.expectedHeads=capable?500:0;
      if(!legacy) {
        const store=new Store(app.database);
        try {assert.equal(store.threads.size,500);} finally {store.close();}
      }
      const heads=readCorpus(app.database,fixture);
      assert.equal(heads,legacy?0:app.expectedHeads);
      assert.ok(!['-wal','-shm','-journal'].some(suffix=>fs.existsSync(app.database+suffix)));
      Object.assign(app.build,{seedSha256:hashFile(app.database),cachedHeaders:heads,rows:[]});
    }
    const order=[];
    let environment;
    if(!prepare) for(let pair=1;pair<=pairCount;pair++) {
      for(const app of pair%2?builds:[...builds].reverse()) {
        const sample=measure(root,app,pair,display,exe,fixture,expect);
        const {electron,node,sqlite,scale,bounds}=sample;
        environment??={electron,node,sqlite,scale,bounds};
        assert.deepEqual({electron,node,sqlite,scale,bounds},environment);
        app.build.rows.push(sample);
        order.push([pair,app.build.label]);
        console.error('pair',pair,app.build.label,Math.round(sample.times.firstHistoryMs)+' ms');
      }
    }
    for(const app of builds) {
      assert.deepEqual(inspect(app.copy,inputs),app.build.sourceId,'冻结源码在测量过程中变更。');
      assert.deepEqual(inspect(app.bundle,['desktop','package.json']),app.build.built,'受测生成文件在运行过程中变更。');
      if(!prepare) app.build.summary=summarize(app.build.rows);
    }
    return {status:prepare?'prepared-only':'measured',method:legacy?'first-migration':'reopen',
      measuredAt:new Date().toISOString(),fixture,harness,projectedSha256:digest(expect.reports),
      host:{node:process.version,sqlite:process.versions.sqlite,os:process.platform,release:os.release(),arch:process.arch,
        cpu:os.cpus()[0]?.model,electronSha256:hashFile(exe)},display,environment,order,builds:builds.map(app=>app.build)};
  } finally {
    const actual=fs.lstatSync(root,{bigint:true});
    assert.ok(actual.isDirectory() && path.dirname(root)===temp && /^ad-e-history-[\w-]{6}$/.test(path.basename(root)) &&
      fs.realpathSync.native(root)===root && identity.dev===actual.dev && identity.ino===actual.ino && identity.birthtimeNs===actual.birthtimeNs,
      '临时目录身份已变化，保留现场。');
    fs.rmSync(root,{recursive:true,maxRetries:10,retryDelay:125});
  }
}

if(require.main===module) {
  const flags=new Set(process.argv.slice(2).filter(arg=>arg.startsWith('--')));
  const [base,current,display,...extra]=process.argv.slice(2).filter(arg=>!arg.startsWith('--'));
  assert.ok(base && current && !extra.length && /^-?\d+$/.test(display) && Number.isSafeInteger(Number(display)) &&
    [...flags].every(flag=>['--prepare','--legacy'].includes(flag)),
    '用法 node desktop/tests/bench-electron-history.cjs [--prepare] [--legacy] <基线源码> <候选源码> <副屏 ID>');
  const report=execute({base:fs.realpathSync.native(base),current:fs.realpathSync.native(current),display:Number(display),
    prepare:flags.has('--prepare'),legacy:flags.has('--legacy')});
  process.stdout.write(JSON.stringify(report,null,2)+'\n');
}

module.exports={expected,statistics,summarize,build,inspect,hashFile,digest,inputs,run};
