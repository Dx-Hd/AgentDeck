'use strict';

// node desktop/tests/bench-settings-guard.cjs --pairs 5 <baseline> <candidate>
// Local CPU and allocation cost of SQLite setting comparisons. Every profile
// lives in memory. There are no providers, filesystem projects or task runs.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const sha=data=>createHash('sha256').update(data).digest('hex');
const counts=[2,40,160],iterations=24;
const baseTime=Date.UTC(2026,0,1),period=900000;
const median=xs=>{
  const a=[...xs].sort((a,b)=>a-b),mid=Math.floor(a.length/2);
  return a.length%2?a[mid]:(a[mid]+a[mid-1])/2;
};
const stats=xs=>({median:median(xs),p95:[...xs].sort((a,b)=>a-b)[Math.ceil(xs.length*.95)-1]});

function sample(count) {
  return Array.from({length:count},(_,i)=>{
    const project='D:\\sample\\project-'+i;
    return {id:'r-'+i,name:'只读巡检 '+i,project,roleId:'reviewer',enabled:true,
      text:'只核对写入权限和验证清单。',nextAt:baseTime+period,schedule:{type:'interval',minutes:15},
      history:Array.from({length:40},(_,j)=>({at:baseTime-j*period,project,trigger:'schedule',
        occurrence:'schedule:'+(baseTime-j*period),state:'skipped',runId:'',threadId:'',
        error:'上一轮仍在执行，本次已跳过。'}))};
  });
}

function worker(dir,n) {
  const {Store}=require(path.resolve(dir,'desktop/core/store.cjs'));
  const s=new Store(':memory:'),input=sample(n),key='automations.v1';
  try {
    const setup=performance.now();
    s.set('projectTeamsV1',{});
    s.set('tools',{});
    s.set(key,input);
    const createMs=performance.now()-setup;
    const sql=s.db.prepare('SELECT body FROM settings WHERE key=?');
    const read=()=>s.assertAutomationsCurrent();
    const write=()=>s.set(key,input);
    for(let i=0;i<4;i++) {read();write();}
    const timed=(list,operation)=>{
      for(let i=0;i<iterations;i++) {
        const start=performance.now();
        operation();
        list.push(performance.now()-start);
      }
    };
    const checksMs=[],savesMs=[];
    timed(checksMs,read);
    timed(savesMs,write);
    const memory=process.memoryUsage(),peakKiB=process.resourceUsage().maxRSS;
    const original=JSON.stringify(input);
    assert.equal(sql.get(key).body,original);
    assert.deepEqual(s.settings.get(key),input);
    // A change that preserves the parsed document must still revoke the
    // caller's original write token, including in a multi-key transaction.
    s.db.prepare("UPDATE settings SET body=body||' ' WHERE key=?").run(key);
    assert.throws(()=>s.setMany([['test-only',true],[key,[]]]),{code:'STALE_AUTOMATIONS'});
    assert.equal(sql.get(key).body,original+' ');
    assert.equal(sql.get('test-only'),undefined);
    assert.equal(s.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    return {n,bytes:Buffer.byteLength(original),body:sha(original),createMs,checksMs,savesMs,memory,peakKiB};
  } finally {s.close();}
}

function fingerprint(root) {
  const dir=path.join(root,'desktop/core');
  const files=fs.readdirSync(dir).filter(file=>file.endsWith('.cjs')).sort();
  return {core:sha(JSON.stringify(files.map(name=>[name,sha(fs.readFileSync(path.join(dir,name)))]))),
    store:sha(fs.readFileSync(path.join(dir,'store.cjs')))};
}
function bench(a,b,pairs) {
  assert.ok(Number.isInteger(pairs) && pairs>=2 && pairs<=15);
  const dirs=[a,b].map(dir=>fs.realpathSync.native(dir));
  const builds=dirs.map((dir,i)=>({label:i?'candidate':'baseline',version:fingerprint(dir),cases:{}}));
  for(const n of counts) {
    const expected=sha(JSON.stringify(sample(n)));
    for(const build of builds) build.cases[n]={raw:[]};
    for(let pair=0;pair<pairs;pair++) for(const i of pair%2?[1,0]:[0,1]) {
      const result=spawnSync(process.execPath,[__filename,'--worker',dirs[i],String(n)],{windowsHide:true,encoding:'utf8',timeout:30000});
      assert.equal(result.status,0,result.stderr||result.error?.message);
      const row=JSON.parse(result.stdout);
      assert.equal(row.n,n);
      assert.equal(row.body,expected);
      assert.equal(row.checksMs.length,iterations);
      assert.equal(row.savesMs.length,iterations);
      builds[i].cases[n].raw.push(row);
    }
    for(const build of builds) {
      const c=build.cases[n];
      c.bytes=c.raw[0].bytes;
      c.stats=Object.fromEntries(['checksMs','savesMs','createMs','peakKiB'].map(key=>
        [key,stats(c.raw.map(row=>Array.isArray(row[key])?median(row[key]):row[key]))]));
    }
  }
  for(const [i,dir] of dirs.entries()) assert.deepEqual(fingerprint(dir),builds[i].version);
  return {kind:'SQLite memory settings only',platform:os.platform(),release:os.release(),cpu:os.cpus()[0]?.model,
    node:process.version,sqlite:process.versions.sqlite,at:new Date().toISOString(),pairs,iterations,
    runner:sha(fs.readFileSync(__filename)),builds};
}
if(require.main===module) {
  const [mode,a,b,c,...rest]=process.argv.slice(2);
  if(mode==='--worker' && b && !c && counts.includes(Number(b))) console.log(JSON.stringify(worker(a,Number(b))));
  else if(mode==='--pairs' && c && !rest.length) console.log(JSON.stringify(bench(b,c,Number(a)),null,2));
  else throw new Error('node desktop/tests/bench-settings-guard.cjs --pairs 5 <baseline> <candidate>');
}
