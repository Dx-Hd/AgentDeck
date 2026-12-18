'use strict';

// node desktop/tests/bench-electron-conversation.cjs [--prepare|--quick-only] <base> <candidate> <secondary-display-id>
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {build,inspect,inputs,hashFile,digest,statistics,run}=require('./bench-electron-history.cjs');
const {corpus,project,draft,chunks,plan,verifyDatabase}=require('./fixtures/bench-conversation-data.cjs');

const fixtures=['bench-history.cjs','fixtures/windows-ui-display.cjs',
  ...['data','probe','renderer','window'].map(name=>'fixtures/bench-conversation-'+name+'.cjs')];
const sources=['bench-electron-conversation.cjs','bench-electron-history.cjs',...fixtures];
const hash=value=>typeof value==='string' && /^[a-f0-9]{64}$/.test(value);
const positive=value=>Number.isFinite(value) && value>0;

function parse(args) {
  const flag=args[0]?.startsWith('--')?args[0]:'';
  const [base,current,display,...rest]=args.slice(flag?1:0);
  assert.ok(['','--prepare','--quick-only'].includes(flag) && base && current && !rest.length &&
    !base.startsWith('--') && !current.startsWith('--') && /^-?\d+$/.test(display) && Number.isSafeInteger(Number(display)),
    '用法 node desktop/tests/bench-electron-conversation.cjs [--prepare|--quick-only] <基线源码> <候选源码> <副屏 ID>');
  return {base:fs.realpathSync.native(base),current:fs.realpathSync.native(current),display:Number(display),
    prepare:flag==='--prepare',quick:flag==='--quick-only'};
}

function expectedReports(p,reopen) {
  return reopen?{reopened:p.reopened,reopenedExpanded:p.reopenedExpanded}:
    {first:p.first,short:p.short,returned:p.first,typed:p.typed,stream:p.folded,finished:p.folded,expanded:p.expanded};
}

function verifyActions(actions,packets,reopen) {
  const expected=reopen?['first','expand']:['first','switch','switch',...Array.from(draft,()=> 'input'),
    ...chunks.map(()=> 'stream'),'finish','expand'];
  assert.deepEqual(actions.map(row=>row.action),expected,'交互次数或顺序不符');
  for(const row of actions) {
    assert.ok(positive(row.elapsedMs) && positive(row.maxGapMs) && row.maxGapMs<=row.elapsedMs);
    assert.ok(Number.isSafeInteger(row.frames) && row.frames>=2);
  }
  assert.equal(packets.length,reopen?0:chunks.length);
  for(const [index,row] of packets.entries()) {
    assert.equal(row.index,index);
    assert.equal(row.mode,index===4?'replace':'append');
    assert.ok(Number.isSafeInteger(row.bytes) && row.bytes>0 && positive(row.queueAndSaveMs) &&
      positive(row.broadcastToVisibleMs) && positive(row.totalMs));
    assert.ok(Math.abs(row.queueAndSaveMs+row.broadcastToVisibleMs-row.totalMs)<0.001);
  }
}

function verifySample(sample,p,display,wall,reopen) {
  assert.equal(sample.phase,reopen?'reopened':'live');
  assert.equal(sample.display,display);
  const {times,full,workingSets,raster}=sample;
  assert.ok(Object.values(times).every(positive) && times.createdMs>=times.processToEntryMs &&
    times.firstVisibleMs>=Math.max(times.shownMs,times.loadedMs) && wall>=times.firstVisibleMs);
  assert.ok(positive(sample.scale) && positive(sample.bounds.width) && positive(sample.bounds.height));
  assert.ok(positive(raster.width) && positive(raster.height) && raster.colors>=32 && hash(raster.sha256));
  assert.ok(sample.gitProbes>0);
  assert.deepEqual(sample.reports,expectedReports(p,reopen),'选中项、草稿、正文、审查或展开内容不符');
  verifyActions(sample.actions,sample.packets,reopen);
  assert.equal(full[0],p.views.long.id);
  assert.equal(full.at(-1),p.views.long.id);
  assert.equal(full.includes(p.views.short.id),!reopen);
  assert.ok(full.every(id=>id===p.views.long.id || id===p.views.short.id));
  assert.deepEqual(Object.keys(workingSets),reopen?['initial']:['initial','completed']);
  for(const rows of Object.values(workingSets)) {
    assert.equal(rows.length,5);
    assert.ok(rows.at(-1).offsetMs>=2900);
    for(const [index,row] of rows.entries()) {
      assert.ok(positive(row.offsetMs) && (!index || row.offsetMs>rows[index-1].offsetMs));
      assert.ok(positive(row.mainKiB) && positive(row.rendererKiB) && row.totalKiB>=row.mainKiB+row.rendererKiB);
    }
  }
}

function summarize(rows) {
  const report={};
  for(const phase of ['live','reopened']) {
    const group=rows.map(row=>row[phase]);
    const results=report[phase]={firstVisibleMs:statistics(group.map(row=>row.times.firstVisibleMs))};
    for(const key of Object.keys(group[0].workingSets)) {
      results[key]=Object.fromEntries(['mainKiB','rendererKiB','totalKiB'].map(name=>[name,
        statistics(group.map(row=>statistics(row.workingSets[key].map(sample=>sample[name])).median))]));
    }
    const actions=group.flatMap(row=>row.actions);
    for(const action of new Set(actions.map(row=>row.action))) {
      const selected=actions.filter(row=>row.action===action);
      results[action]=Object.fromEntries(['elapsedMs','frames','maxGapMs'].map(key=>[key,statistics(selected.map(row=>row[key]))]));
    }
  }
  const packets=rows.flatMap(row=>row.live.packets);
  report.stream=Object.fromEntries(['queueAndSaveMs','broadcastToVisibleMs','totalMs','bytes'].map(key=>[key,
    statistics(packets.map(item=>item[key]))]));
  return report;
}

function prepareSeed(app,root) {
  app.database=path.join(app.here,'seed.sqlite');
  const {Store}=require(path.join(app.bundle,'desktop/core/store.cjs'));
  const store=new Store(app.database);
  try {
    const {long,short}=corpus();
    store.set('project',project);
    store.set('tools',{codex:path.join(root,'absent-codex.exe'),antigravity:path.join(root,'absent-agy.exe')});
    store.save(short);store.save(long);
  } finally {store.close();}
  assert.ok(!['-shm','-wal','-journal'].some(suffix=>fs.existsSync(app.database+suffix)));
  Object.assign(app.build,{seedSha256:hashFile(app.database),seed:verifyDatabase(app.database,false),rows:[]});
}

function measure(root,app,pair,display,exe,p) {
  const home=path.join(root,'pair-'+pair+'-'+app.build.label);
  const profile=path.join(home,'profile'),database=path.join(profile,'workspace.sqlite');
  fs.mkdirSync(profile,{recursive:true});
  fs.copyFileSync(app.database,database,fs.constants.COPYFILE_EXCL);
  assert.equal(hashFile(database),app.build.seedSha256);
  fs.writeFileSync(path.join(home,'setup.json'),JSON.stringify({bundle:app.bundle,display,views:p.views,sequence:p.sequence}),{flag:'wx'});
  const sample={pair};
  for(const phase of ['live','reopened']) {
    const reopen=phase==='reopened';
    const args=[path.join(root,'fixtures/bench-conversation-window.cjs'),'--user-data-dir='+profile,
      '--disable-background-networking','--disable-component-update','--no-first-run',...(reopen?['--conversation-reopen']:[])];
    const wall=run(exe,args,home);
    const result=JSON.parse(fs.readFileSync(path.join(home,phase+'.json'),'utf8'));
    verifySample(result,p,display,wall,reopen);
    sample[phase]=result;
    const databaseReport=verifyDatabase(database,true);
    if(reopen) assert.deepEqual(databaseReport,sample.database,'重开后已提交正文发生变化');
    else sample.database=databaseReport;
  }
  return sample;
}

function execute({base,current,display,quick,prepare}) {
  assert.equal(process.platform,'win32');
  assert.ok(!fs.existsSync(project),'合成项目路径必须为空');
  const exe=fs.realpathSync.native(require('electron'));
  assert.equal(path.dirname(exe),path.resolve(__dirname,'../../node_modules/electron/dist'));
  const temp=fs.realpathSync.native(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'ad-e-conversation-'));
  const identity=fs.lstatSync(root,{bigint:true});
  try {
    const harness=inspect(__dirname,sources);
    inspect(__dirname,fixtures,root);
    const p=plan(),order=[];
    const apps=[build(base,root,'A'),build(current,root,'B')];
    const [a,b]=apps.map(item=>item.build);
    assert.notEqual(a.sourceId.sha256,b.sourceId.sha256,'需要两份不同的源码');
    assert.deepEqual(a.deps,b.deps);
    for(const app of apps) prepareSeed(app,root);
    assert.deepEqual(a.seed,b.seed,'两端存量数据不一致');
    const pairs=prepare?0:quick?1:5;
    let environment,stored;
    for(let pair=1;pair<=pairs;pair++) for(const app of pair%2?apps:[...apps].reverse()) {
      const sample=measure(root,app,pair,display,exe,p);
      for(const {electron,node,sqlite,scale,bounds} of [sample.live,sample.reopened]) {
        environment??={electron,node,sqlite,scale,bounds};
        assert.deepEqual({electron,node,sqlite,scale,bounds},environment);
      }
      stored??=sample.database.sha256;
      assert.equal(sample.database.sha256,stored);
      app.build.rows.push(sample);
      order.push([pair,app.build.label]);
      console.error('pair',pair,app.build.label,'live + reopen checked');
    }
    assert.deepEqual(inspect(__dirname,sources),harness,'测量脚本已变化');
    for(const [i,app] of apps.entries()) {
      assert.deepEqual(inspect(i?current:base,inputs),app.build.sourceId,'原始受测源码已变化');
      assert.deepEqual(inspect(app.copy,inputs),app.build.sourceId);
      assert.deepEqual(inspect(app.bundle,['desktop','package.json']),app.build.built);
      assert.equal(app.build.rows.length,pairs);
      if(pairs) app.build.summary=summarize(app.build.rows);
    }
    return {status:prepare?'prepared-only':quick?'quick-only':'measured',method:'synthetic-engine-stream-v1',
      measuredAt:new Date().toISOString(),host:{node:process.version,sqlite:process.versions.sqlite,os:os.release(),
        arch:process.arch,cpu:os.cpus()[0]?.model,electronSha256:hashFile(exe)},display,environment,order,harness,
      inputs:{archivedRounds:95,totalRounds:96,typedCharacters:Array.from(draft).length,updates:chunks.length,
        liveExpected:digest(expectedReports(p,false)),reopenExpected:digest(expectedReports(p,true))},
      builds:apps.map(app=>app.build)};
  } finally {
    const actual=fs.lstatSync(root,{bigint:true});
    assert.ok(actual.isDirectory() && path.dirname(root)===temp && /^ad-e-conversation-[\w-]{6}$/.test(path.basename(root)) &&
      fs.realpathSync.native(root)===root && identity.dev===actual.dev && identity.ino===actual.ino && identity.birthtimeNs===actual.birthtimeNs,
      '临时目录身份变化，停止清理');
    fs.rmSync(root,{recursive:true,maxRetries:10,retryDelay:125});
  }
}

if(require.main===module) process.stdout.write(JSON.stringify(execute(parse(process.argv.slice(2))),null,2)+'\n');

module.exports={parse,verifyActions,expectedReports,verifySample};
