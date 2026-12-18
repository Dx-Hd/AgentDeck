'use strict';

// node desktop/tests/bench-verification-scan.cjs [--self-test] <baseline> <candidate> > scans.json
// Time the full Engine verification path, including the real node --test child.
// Compare the *same* physical workspace, including file identities and mtimes.
const assert=require('node:assert/strict');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {spawnSync}=require('node:child_process');
const {verify}=require('./fixtures/project-verification-scan.cjs');
const hash=value=>createHash('sha256').update(value).digest('hex');
const sha=file=>hash(fs.readFileSync(file));
const temporary=osPath=>path.dirname(osPath)===fs.realpathSync.native(os.tmpdir()) &&
  /^ad-scan-pair-[\w-]{6}$/.test(path.basename(osPath));
const identity=dir=>{
  const stat=fs.lstatSync(dir,{bigint:true});
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink() && fs.realpathSync.native(dir)===dir);
  return [stat.dev,stat.ino,stat.birthtimeNs].join('/');
};

function fingerprint(app) {
  assert.equal(JSON.parse(fs.readFileSync(path.join(app,'package.json'),'utf8')).name,'agentdeck');
  const core=path.join(app,'desktop','core');
  const files=fs.readdirSync(core).sort().filter(name=>name.endsWith('.cjs')).map(name=>[name,sha(path.join(core,name))]);
  return {core:hash(JSON.stringify(files)),verification:sha(path.join(core,'project-verification.cjs'))};
}

function seed(project,files) {
  const records=[];
  const write=(name,bytes)=>{
    fs.writeFileSync(path.join(project,name),bytes,{flag:'wx'});
    records.push([name,Buffer.byteLength(bytes),hash(bytes)]);
  };
  for(let n=0;n<files;n++) {
    const dir='src-'+Math.floor(n/64);
    if(n%64===0) fs.mkdirSync(path.join(project,dir));
    write(dir+'/view-'+n+'.js',('export const item='+n+';\n').padEnd(2048,' '));
  }
  write('delivery.txt','done');
  write('proof.test.cjs',"require('node:test')('delivery',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('delivery.txt','utf8'),'done'));");
  return {files:records.length,bytes:records.reduce((sum,entry)=>sum+entry[1],0),sha256:hash(JSON.stringify(records))};
}

async function measure(app,root,mode,stamp) {
  const project=path.join(root,'project');
  assert.ok(temporary(root) && hash(identity(root)+':'+identity(project))===stamp);
  assert.ok(['saved','preReview'].includes(mode));
  const fsp=fs.promises,open=fsp.opendir;
  let enumerations=0;
  fsp.opendir=(dir,...args)=>{
    if(dir===project) enumerations++;
    return open(dir,...args);
  };
  try {
    const {record,elapsed,valid,workspace}=await verify(root,project,
      name=>require(path.join(app,'desktop/core',name+'.cjs')),{saved:mode==='saved'});
    assert.ok(valid && record.criteriaBinding && elapsed>0);
    assert.match(workspace,/^[a-f0-9]{64}$/);
    assert.ok(enumerations>=4 && enumerations%2===0);
    const {scriptId,state,exitCode,workbenchTest}=record;
    assert.equal(scriptId,'node:test');
    return {elapsed,enumerations,proof:{valid,scriptId,state,exitCode,workbenchTest,workspace},peakKiB:process.resourceUsage().maxRSS};
  } finally {fsp.opendir=open;}
}

function run(dirs,check) {
  assert.ok(dirs.length===2 && !dirs.some(value=>value.startsWith('--')),
    '用法 node desktop/tests/bench-verification-scan.cjs [--self-test] <基线源码> <候选源码>');
  const builds=dirs.map((dir,i)=>{
    const app=fs.realpathSync.native(dir);
    return {app,label:i?'B':'A',...fingerprint(app),cases:{preReview:[],saved:[]}};
  });
  if(!check) assert.notEqual(builds[0].verification,builds[1].verification);
  const root=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-scan-pair-')),rootId=identity(root);
  const project=path.join(root,'project'),order=[],pairs=check?1:5;
  const modes=['preReview','saved'];
  let projectId,proof;
  try {
    fs.mkdirSync(project);projectId=identity(project);
    const fixture=seed(project,check?8:1024);
    for(let i=0;i<pairs;i++) for(const mode of i%2?[...modes].reverse():modes) {
      for(const target of i%2?[...builds].reverse():builds) {
        const child=spawnSync(process.execPath,[__filename,'--worker',target.app,root,mode,hash(rootId+':'+projectId)],
          {cwd:project,windowsHide:true,timeout:90000,encoding:'utf8',env:{...process.env,HOME:root,USERPROFILE:root,
            APPDATA:root,LOCALAPPDATA:root,NODE_OPTIONS:'',NODE_COMPILE_CACHE:'',NODE_DISABLE_COMPILE_CACHE:'1'}});
        if(child.error) throw child.error;
        assert.equal(child.status,0,child.stderr);
        const row=JSON.parse(child.stdout);
        proof??=row.proof;
        assert.deepEqual(row.proof,proof,'重复测量时工作区或证明结论变化。');
        const previous=target.cases[mode][0];
        if(previous) assert.equal(row.enumerations,previous.enumerations);
        target.cases[mode].push(row);
        order.push([i+1,mode,target.label]);
      }
    }
    for(const build of builds) {
      assert.equal(fingerprint(build.app).core,build.core,'测量期间源码已变更。');
      build.stats=Object.fromEntries(modes.map(name=>[name,Object.fromEntries(['elapsed','peakKiB','enumerations'].map(key=>{
        const sorted=build.cases[name].map(row=>row[key]).sort((a,b)=>a-b);
        assert.ok(sorted.length===pairs && sorted.every(n=>Number.isFinite(n) && n>0));
        return [key,{median:sorted[Math.floor(pairs/2)],p95:sorted[Math.ceil(pairs*.95)-1]}];
      }))]));
    }
    return {status:check?'self-test-only':'measured',pairs,fixture,order,builds,measuredAt:new Date().toISOString(),
      host:{node:process.version,sqlite:process.versions.sqlite,os:os.platform(),release:os.release(),cpu:os.cpus()[0]?.model},
      scripts:{benchmark:sha(__filename),fixture:sha(require.resolve('./fixtures/project-verification-scan.cjs'))}};
  } finally {
    assert.ok(temporary(root) && identity(root)===rootId && (!projectId || identity(project)===projectId));
    fs.rmSync(root,{recursive:true,maxRetries:4,retryDelay:100});
  }
}

if(require.main===module) {
  const args=process.argv.slice(2);
  const check=args[0]==='--self-test';
  if(check) args.shift();
  Promise.resolve(args[0]==='--worker'?measure(...args.slice(1)):run(args,check))
    .then(value=>process.stdout.write(JSON.stringify(value,null,2)+'\n'))
    .catch(error=>{console.error(error);process.exitCode=1;});
}
