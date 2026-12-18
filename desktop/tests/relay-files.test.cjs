'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {deflateSync}=require('node:zlib');
const {execFileSync}=require('node:child_process');
const {capture,preview,install,validate}=require('../core/relay-files.cjs');
const {sensitiveValue}=require('../core/relay-files-git.cjs');

const hash=value=>createHash('sha256').update(value).digest('hex');
const read=(root,file)=>fs.readFile(path.join(root,file),'utf8');
const write=(root,file,value)=>fs.writeFile(path.join(root,file),value);
const remove=(root,file)=>fs.unlink(path.join(root,file));
const missing=(root,file)=>assert.rejects(fs.lstat(path.join(root,file)),{code:'ENOENT'});
const transfer=value=>JSON.parse(JSON.stringify(value));
const reseal=({base,files})=>({base,files,digest:hash(JSON.stringify({base,files}))});

function git(folder,...args) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''});
  return execFileSync('git',['-C',folder,...args],{env,windowsHide:true,encoding:'utf8'}).trim();
}

async function object(folder,type,content) {
  const data=Buffer.concat([Buffer.from(type+' '+content.length+'\0'),content]);
  const digest=createHash('sha1').update(data).digest('hex');
  const directory=path.join(folder,'.git','objects',digest.slice(0,2));
  await fs.mkdir(directory,{recursive:true});
  await write(directory,digest.slice(2),deflateSync(data));
  return digest;
}

async function fixture(context) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-relay-'));
  context.after(()=>fs.rm(root,{recursive:true,force:true,maxRetries:3}));
  const source=path.join(root,'原端'),target=path.join(root,'接收端');
  await fs.mkdir(source);
  git(source,'init','--quiet','--template=','--object-format=sha1');
  await fs.appendFile(path.join(source,'.git','config'),'\n[core]\n\tautocrlf = false\n');
  const tree=[];
  for(const [file,text] of Object.entries({'.gitignore':'ignored/\n*.tmp\n','first.txt':'one\n','second.txt':'two\n'})) {
    await write(source,file,text);
    const blob=await object(source,'blob',Buffer.from(text));
    tree.push(Buffer.from('100644 '+file+'\0'),Buffer.from(blob,'hex'));
  }
  const treeId=await object(source,'tree',Buffer.concat(tree));
  const author='Relay <fixture@invalid> 1700000000 +0000\n';
  const payload='tree '+treeId+'\nauthor '+author+'committer '+author+'\n';
  const base=await object(source,'commit',Buffer.from(payload+'fixture\n'));
  const drift=await object(source,'commit',Buffer.from(payload+'drift\n'));
  await write(source,'.git/HEAD',base+'\n');
  git(source,'read-tree',base);
  await fs.cp(source,target,{recursive:true});
  return {root,source,target,base,drift};
}

test('relay captures raw working bytes, staged edits, binary additions and deletions, then installs once',async context=>{
  const {source,target,base}=await fixture(context);
  const clean=await capture(target);
  assert.deepEqual(clean,{base,digest:hash(JSON.stringify({base,files:[]})),files:[]});
  await write(source,'first.txt','staged');
  git(source,'add','first.txt');
  await write(source,'first.txt','工作区\r\n');
  await remove(source,'second.txt');
  await fs.mkdir(path.join(source,'docs'));
  const bytes=Buffer.from([0,1,2,255]);
  await write(source,'docs/图 1.bin',bytes);
  await write(source,'empty.txt','');
  await fs.mkdir(path.join(source,'ignored'));
  for(const file of ['ignored/note.txt','cache.tmp','.env.local','key.pem','.npmrc','credentials.json','id_rsa'])
    await write(source,file,'NEVER_SEND');
  const bundle=transfer(await capture(source));
  assert.deepEqual(validate(bundle),bundle);
  assert.deepEqual(bundle.files.map(item=>[item.path,item.action]),[
    ['docs/图 1.bin','add'],['empty.txt','add'],['first.txt','modify'],['second.txt','delete'],
  ]);
  assert.equal(JSON.stringify(bundle).includes(Buffer.from('NEVER_SEND').toString('base64')),false);
  assert.deepEqual(bundle.files.at(-1),{path:'second.txt',action:'delete',size:0,sha256:null,content:null});
  const index=await fs.readFile(path.join(target,'.git/index'));
  const plan=await preview(target,bundle);
  assert.equal(plan.identical,false);
  assert.ok(plan.files.every(file=>!Object.hasOwn(file,'content')));
  assert.deepEqual(await capture(target),clean);
  assert.deepEqual(await install(target,bundle),plan);
  assert.deepEqual(await fs.readFile(path.join(target,'docs/图 1.bin')),bytes);
  assert.equal(await read(target,'empty.txt'),'');
  assert.equal(await read(target,'first.txt'),'工作区\r\n');
  await missing(target,'second.txt');
  assert.deepEqual(await capture(target),bundle);
  assert.deepEqual(await install(target,bundle),{base,digest:bundle.digest,identical:true,files:[]});
  assert.deepEqual(await fs.readFile(path.join(target,'.git/index')),index);
  assert.equal(await read(source,'first.txt'),'工作区\r\n');
});

test('return to the frozen source restores HEAD, removes abandoned additions and rejects independent edits',async context=>{
  const {source,target}=await fixture(context);
  await write(source,'first.txt','起点');
  await remove(source,'second.txt');
  await write(source,'draft.txt','草稿');
  const frozen=await capture(source);
  await install(target,frozen);
  await write(target,'first.txt','one\n');
  await write(target,'second.txt','two\n');
  await remove(target,'draft.txt');
  await write(target,'result.txt','交回');
  const returned=await capture(target);
  await assert.rejects(preview(source,returned),/冲突/);
  const plan=await preview(source,returned,frozen);
  assert.deepEqual(plan.files.map(item=>[item.path,item.action]),[
    ['draft.txt','delete'],['first.txt','modify'],['result.txt','add'],['second.txt','add'],
  ]);
  await write(source,'local.txt','未跟踪');
  await assert.rejects(install(source,returned,frozen),/冲突/);
  await remove(source,'local.txt');
  await write(source,'draft.txt','另一版本');
  await assert.rejects(install(source,returned,frozen),/冲突/);
  await write(source,'draft.txt','草稿');
  await assert.rejects(install(source,returned,{...frozen,files:[]}),/摘要/);
  assert.deepEqual(await install(source,returned,transfer(frozen)),plan);
  assert.deepEqual(await capture(source),returned);
  assert.equal(await read(source,'second.txt'),'two\n');
  await missing(source,'draft.txt');
});

test('a successful preview grants no authority over later target edits, staged changes or HEAD drift',async context=>{
  const {source,target,base,drift}=await fixture(context);
  await write(source,'first.txt','incoming');
  const bundle=await capture(source);
  await preview(target,bundle);
  await write(target,'unknown.txt','independent');
  await assert.rejects(install(target,bundle),/冲突/);
  await remove(target,'unknown.txt');
  await write(target,'first.txt','local');
  await assert.rejects(install(target,bundle),/冲突/);
  assert.equal(await read(target,'first.txt'),'local');
  git(target,'add','first.txt');
  await write(target,'first.txt','one\n');
  await assert.rejects(install(target,bundle),/冲突/);
  await assert.rejects(preview(target,bundle,reseal({base,files:[]})),/暂存/);
  git(target,'read-tree',base);
  await write(target,'.git/HEAD',drift+'\n');
  await assert.rejects(install(target,bundle),/HEAD/);
  assert.equal(await read(target,'first.txt'),'one\n');
  await assert.rejects(capture(path.join(target,'.git')),/根目录/);
});

test('validator rejects tampered bytes, path aliases, forged operations and ignored writes before touching disk',async context=>{
  const {source,target,root}=await fixture(context);
  await write(source,'new.txt','payload');
  const bundle=await capture(source),original=bundle.files[0];
  for(const patch of [{size:0},{sha256:hash('x')},{content:'dGVzdA=='},{content:original.content+'\n'},{extra:true}])
    assert.throws(()=>validate(reseal({...bundle,files:[{...original,...patch}]})));
  for(const file of ['../escape','C:/x','/abs','a\\b','file:ads','git~1/config','.GiT/config','a/../b','aux.txt',
    'a/.env','config.pem','a/.ssh/config','NUL','dir./x','a//b','danger\u202etxt']) {
    assert.throws(()=>validate(reseal({...bundle,files:[{...original,path:file}]})));
  }
  for(const paths of [['A/x','a/y'],['file','file/child'],['name','name']])
    assert.throws(()=>validate(reseal({...bundle,files:paths.map(file=>({...original,path:file}))})));
  await assert.rejects(preview(target,{...bundle,digest:hash('tamper')}),/摘要/);
  await assert.rejects(install(target,reseal({...bundle,files:[{...original,path:'first.txt'}]})),/基线/);
  await fs.mkdir(path.join(target,'.git/info'),{recursive:true});
  await write(target,'.git/info/exclude','new.txt\n');
  await assert.rejects(install(target,bundle),/忽略/);
  await missing(root,'escape');
  await missing(target,'new.txt');
});

test('links cannot redirect incoming writes or export another file',async context=>{
  const {source,target,root}=await fixture(context);
  const outside=path.join(root,'external');
  await fs.mkdir(outside);
  await fs.mkdir(path.join(source,'docs'));
  await write(source,'docs/note.txt','incoming');
  const bundle=await capture(source);
  await fs.symlink(outside,path.join(target,'docs'),'junction');
  await assert.rejects(preview(target,bundle));
  await assert.rejects(install(target,bundle));
  await missing(outside,'note.txt');
  await fs.link(path.join(source,'first.txt'),path.join(outside,'copy'));
  await assert.rejects(capture(source),/硬链接/);
});

test('size and credential checks reject unsafe captures and forged payloads',async context=>{
  const {source}=await fixture(context);
  const token='API_KEY=local-test-value';
  assert.equal(sensitiveValue.test(token),true);
  assert.equal(sensitiveValue.test('OPENAI_API_KEY=local-test-value'),true);
  assert.equal(sensitiveValue.test('task-board-summary.txt'),false);
  await write(source,'notes.txt',token);
  await assert.rejects(capture(source),/密钥/);
  await write(source,'notes.txt',Buffer.alloc(1024*1024+1));
  await assert.rejects(capture(source),/1 MiB/);
  await remove(source,'notes.txt');
  const large=Buffer.alloc(1024*1024);
  for(let index=0;index<5;index++) await write(source,'part'+index+'.bin',large);
  await assert.rejects(capture(source),/4 MiB/);
  await remove(source,'part4.bin');
  const full=await capture(source);
  assert.throws(()=>validate(reseal({...full,files:[...full.files,{...full.files[0],path:'part5.bin'}]})));
  const secret={path:'notes.txt',action:'add',size:token.length,sha256:hash(token),content:Buffer.from(token).toString('base64')};
  assert.throws(()=>validate(reseal({...full,files:[secret]})),/密钥/);
});

test('no project filter, diff driver or fsmonitor runs during capture, preview or install',async context=>{
  const {source,target}=await fixture(context);
  for(const folder of [source,target]) {
    await fs.mkdir(path.join(folder,'.git/info'),{recursive:true});
    await write(folder,'.git/info/attributes','*.txt filter=probe diff=probe\n');
    const command='echo executed > fired.tmp';
    for(const key of ['filter.probe.clean','filter.probe.smudge','diff.probe.command','core.fsmonitor'])
      git(folder,'config','--local',key,command);
  }
  await write(source,'first.txt','filtered');
  const bundle=await capture(source);
  await preview(target,bundle);
  await install(target,bundle);
  await missing(source,'fired.tmp');
  await missing(target,'fired.tmp');
  assert.equal(await read(target,'first.txt'),'filtered');
});

test('mid-install failure restores prior bytes, removed files and newly created directories',async context=>{
  const {source,target}=await fixture(context);
  await remove(source,'first.txt');
  await write(source,'second.txt','new');
  await fs.mkdir(path.join(source,'third'));
  await write(source,'third/new.txt','stop here');
  const bundle=await capture(source);
  const link=fs.link;
  context.mock.method(fs,'link',async (from,to)=>{
    if(to===path.join(target,'third/new.txt')) throw new Error('injected failure');
    return link(from,to);
  });
  await assert.rejects(install(target,bundle),/injected failure/);
  assert.equal(await read(target,'first.txt'),'one\n');
  assert.equal(await read(target,'second.txt'),'two\n');
  await missing(target,'third');
  assert.deepEqual((await fs.readdir(target)).filter(name=>name.startsWith('.agentdeck-')),[]);
});

test('filesystems without hard links refuse before moving any local file',async context=>{
  const {source,target}=await fixture(context);
  await remove(source,'first.txt');
  const bundle=await capture(source);
  const rename=context.mock.method(fs,'rename');
  context.mock.method(fs,'link',async ()=>{throw new Error('unsupported');});
  await assert.rejects(install(target,bundle),/硬链接/);
  assert.equal(rename.mock.callCount(),0);
  assert.equal(await read(target,'first.txt'),'one\n');
  assert.deepEqual((await fs.readdir(target)).filter(name=>name.startsWith('.agentdeck-')),[]);
});

test('post-write HEAD drift rolls back installed files without touching the new HEAD',async context=>{
  const {source,target,drift}=await fixture(context);
  await write(source,'first.txt','changed');
  const bundle=await capture(source);
  const link=fs.link;
  context.mock.method(fs,'link',async (from,to)=>{
    await link(from,to);
    if(from.endsWith('.new')) await write(target,'.git/HEAD',drift+'\n');
  });
  await assert.rejects(install(target,bundle),/基线/);
  assert.equal(await read(target,'first.txt'),'one\n');
  assert.equal(await read(target,'.git/HEAD'),drift+'\n');
});

test('CRLF checkout remains clean and return restores locally staged working bytes without changing the index',async context=>{
  const {source,target}=await fixture(context);
  git(source,'config','--local','core.autocrlf','true');
  await write(source,'first.txt','one\r\n');
  const clean=await capture(target);
  assert.deepEqual(await capture(source),clean);
  await write(source,'first.txt','changed\r\n');
  git(source,'add','first.txt');
  const index=await fs.readFile(path.join(source,'.git/index'));
  const frozen=await capture(source);
  await install(target,frozen);
  assert.equal(await read(target,'first.txt'),'changed\r\n');
  await write(target,'first.txt','one\n');
  const incoming=await capture(target);
  assert.deepEqual(incoming,clean);
  await install(source,incoming,frozen);
  assert.equal(await read(source,'first.txt'),'one\r\n');
  assert.deepEqual(await fs.readFile(path.join(source,'.git/index')),index);
  assert.equal((await install(source,incoming,frozen)).identical,true);
});

test('an independent writer during rollback keeps its edits and the original is retained for recovery',async context=>{
  const {source,target}=await fixture(context);
  await write(source,'first.txt','incoming');
  await write(source,'second.txt','also incoming');
  const bundle=await capture(source);
  const link=fs.link;
  context.mock.method(fs,'link',async (from,to)=>{
    if(to===path.join(target,'second.txt') && from.endsWith('.new')) {
      await write(target,'first.txt','concurrent');
      throw new Error('interrupted');
    }
    return link(from,to);
  });
  await assert.rejects(install(target,bundle),/回退遇到并发改动/);
  assert.equal(await read(target,'first.txt'),'concurrent');
  assert.equal(await read(target,'second.txt'),'two\n');
  const backups=(await fs.readdir(target)).filter(name=>name.startsWith('.agentdeck-relay-'));
  assert.equal(backups.length,1);
  assert.equal(await read(path.join(target,backups[0]),'0.old'),'one\n');
  await assert.rejects(capture(target),/待恢复/);
});
