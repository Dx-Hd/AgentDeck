'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {createHash}=require('node:crypto');
const {ParallelWorkspaces}=require('../core/parallel-workspaces.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const exec=promisify(execFile);
const specs=[
  {id:'a',roleName:'前端',goal:'更新界面'},
  {id:'b',roleName:'后端',goal:'更新服务'},
  {id:'c',roleName:'测试',goal:'完善回归'},
  {id:'d',roleName:'文档',goal:'填写示例'}
];
const moduleFile=require.resolve('../core/parallel-workspaces.cjs');
const read=(root,file)=>fs.readFile(path.join(root,file),'utf8');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
async function put(root,file,bytes) {
  const target=path.join(root,file);
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.writeFile(target,bytes);
}
async function exists(root,file) {
  try {await fs.lstat(path.join(root,file));return true;}
  catch(error) {if(error.code==='ENOENT') return false;throw error;}
}
async function fixture(t,contents={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-parallel-test-'));
  const realRoot=await fs.realpath(root),project=path.join(realRoot,'project'),data=path.join(realRoot,'data');
  t.after(()=>fs.rm(realRoot,{recursive:true,force:true,maxRetries:3,retryDelay:60}));
  await fs.mkdir(project);
  for(const [file,bytes] of Object.entries(contents)) await put(project,file,bytes);
  const groups=new ParallelWorkspaces(data);
  return {root:realRoot,project,data,groups};
}

test('four real, independently writable working copies share the uncommitted source snapshot and exclude secrets, links and dependencies',async t=>{
  const included={
    'pkg/ui.tsx':'uncommitted', 'test/client.test.cjs':'test source', 'server/api.py':'# local',
    'mod.go':'package main', 'go.mod':'module sample','Cargo.toml':'[package]', 'Cargo.lock':'version = 3',
    'src/lib.rs':'pub fn f() {}', 'src/bin/sample.rs':'fn main() {}', 'settings.ini':'[test]', 'Makefile':'all:', 'Dockerfile':'FROM scratch',
    '.github/workflows/check.yml':'name: check', '.editorconfig':'root = true','fixture.json':'{"fixture":true}',
    'index.html':'<p>example</p>', 'assets/icon.png':Buffer.from([0,4,255])
  };
  const omitted={
    'node_modules/x/index.js':'dependency', '.git/config':'git metadata', 'target/old.rs':'build',
    '.env.local':'private', 'credentials.json':'private', '.npmrc':'private', 'private.ini':'api_key="not-a-real-test-key"',
    'keys.json':'private','Dockerfile.secrets':'private','bin/Debug/runtime.json':'compiled'
  };
  const {root,project,data,groups}=await fixture(t,{...included,...omitted});
  const outside=path.join(root,'outside');await put(outside,'independent.py','private');
  await fs.symlink(outside,path.join(project,'foreign'),'junction');
  await fs.link(path.join(outside,'independent.py'),path.join(project,'linked.py'));
  const [first,second]=await Promise.all([groups.prepare('snap',project,specs),new ParallelWorkspaces(data).prepare('snap',project,specs)]);
  assert.deepEqual(first,second);
  assert.equal(new Set(Object.values(first.directories)).size,4);
  for(const directory of Object.values(first.directories)) {
    assert.ok(directory.startsWith(data+path.sep));
    for(const file of Object.keys(included)) assert.deepEqual(await fs.readFile(path.join(directory,file)),await fs.readFile(path.join(project,file)),file);
    for(const file of [...Object.keys(omitted),'foreign','linked.py']) assert.equal(await exists(directory,file),false,file);
  }
  await put(first.directories.a,'pkg/ui.tsx','one role');await put(project,'server/api.py','manual after snapshot');
  assert.equal(await read(first.directories.b,'pkg/ui.tsx'),'uncommitted');assert.equal(await read(project,'pkg/ui.tsx'),'uncommitted');
  assert.equal(await read(first.directories.d,'server/api.py'),'# local');
  assert.equal(await new ParallelWorkspaces(data).branchDirectory('snap',project,'c'),first.directories.c);
  await assert.rejects(groups.prepare('snap',project,specs.slice(0,2)),/绑定/);
  await assert.rejects(groups.prepare('few',project,specs.slice(0,1)),/2 至 4/);
  await assert.rejects(groups.branchDirectory('snap',project,'missing'),/不属于/);
  assert.equal(await exists(await new ProposalWorkspaces(data).create('visual',project,'index.html'),'server/api.py'),false);
});

test('three disjoint edits to one Python file merge alongside code, images and deletion; verification writes and later project edits stay separate',async t=>{
  const source=(a,b,c,d)=>'\ufeff# draft\r\n'+[a,b,c,d].join('\r\n')+'\r\n';
  const {project,data,groups}=await fixture(t,{'app.py':source('a','b','c','d'),'old.rs':'delete','main.go':'keep','logo.png':Buffer.from([0,1])});
  const {directories:d}=await groups.prepare('merge',project,specs.slice(0,3));
  await put(d.a,'app.py',source('A','b','c','d'));await put(d.b,'app.py',source('a','B','c','d'));await put(d.c,'app.py',source('a','b','C','d'));
  await put(d.a,'ui/new.ts','export default 1');await put(d.b,'logo.png',Buffer.from([0,2]));await fs.unlink(path.join(d.c,'old.rs'));
  const expected=['app.py','logo.png','old.rs','ui/new.ts'];
  const p=await groups.preview('merge',project);assert.deepEqual(p.conflicts,[]);assert.deepEqual(p.files,expected);
  assert.deepEqual(p.branches.map(b=>b.files),[['app.py','ui/new.ts'],['app.py','logo.png'],['app.py','old.rs']]);assert.match(p.diff,/app\.py/);
  assert.equal((await new ParallelWorkspaces(data).preview('merge',project)).reviewKey,p.reviewKey);
  const view=await groups.reviewedDirectory('merge',project,p.reviewKey);assert.equal(await read(view,'app.py'),source('A','B','C','d'));
  const testCopy=await groups.testCopy('merge',project,p.reviewKey);
  assert.notEqual(testCopy.directory,view);await put(testCopy.directory,'app.py','verification wrote here');await put(testCopy.directory,'generated.rs','cache');
  await testCopy.dispose();await testCopy.dispose();assert.equal(await exists(testCopy.directory,'.'),false);
  assert.equal(await read(view,'app.py'),source('A','B','C','d'));assert.equal(await exists(view,'generated.rs'),false);
  assert.equal(await read(project,'app.py'),source('a','b','c','d'));assert.equal(await exists(project,'ui/new.ts'),false);
  await put(project,'main.go','manual outside touched files');await put(project,'app.py',source('a','b','c','D'));
  assert.deepEqual(await Promise.all([groups.accept('merge',project,p.reviewKey),new ParallelWorkspaces(data).accept('merge',project,p.reviewKey)]),[expected,expected]);
  assert.equal(await read(project,'app.py'),source('A','B','C','D'));assert.equal(await read(project,'main.go'),'manual outside touched files');
  assert.equal(await exists(project,'old.rs'),false);assert.deepEqual(await fs.readFile(path.join(project,'logo.png')),Buffer.from([0,2]));
  await put(project,'app.py','new manual save');assert.deepEqual(await new ParallelWorkspaces(data).accept('merge',project,p.reviewKey),expected);
  assert.equal(await read(project,'app.py'),'new manual save');
});

test('conflicts require whole-file decisions, including retained baseline and deleted files; choices and new edits invalidate prior review keys',async t=>{
  const {project,groups}=await fixture(t,{'service.go':'one\ntwo\n','pic.png':Buffer.from([1]),'retired.rs':'old'});
  const {directories:d}=await groups.prepare('conflict',project,specs.slice(0,3));
  await put(d.a,'service.go','one\nA\n');await put(d.b,'service.go','one\nB\n');await put(d.c,'service.go','one\nB\n');
  await put(d.a,'pic.png',Buffer.from([2]));await put(d.b,'pic.png',Buffer.from([3]));
  await fs.unlink(path.join(d.a,'retired.rs'));await put(d.b,'retired.rs','rewrite');
  await put(d.a,'new.py','first');await put(d.b,'new.py','second');
  const open=await groups.preview('conflict',project);
  assert.deepEqual(open.conflicts,[
    {file:'new.py',branches:['a','b']},{file:'pic.png',branches:['a','b']},{file:'retired.rs',branches:['a','b']},{file:'service.go',branches:['a','b','c']}
  ]);
  for(const action of ['accept','testCopy','reviewedDirectory']) await assert.rejects(groups[action]('conflict',project,open.reviewKey),/仍有文件冲突/);
  const choices={'service.go':'a','new.py':'b','pic.png':'base','retired.rs':'a'};
  const p=await groups.preview('conflict',project,choices);
  assert.equal(p.allConflicts.length,4);assert.deepEqual(p.conflicts,[]);assert.deepEqual(p.files,['new.py','retired.rs','service.go']);
  assert.deepEqual(Object.fromEntries(p.allConflicts.map(c=>[c.file,c.choice])),choices);
  assert.equal((await groups.preview('conflict',project,Object.fromEntries(Object.entries(choices).reverse()))).reviewKey,p.reviewKey);
  await assert.rejects(groups.preview('conflict',project,{...choices,'pic.png':'c'}),/参与职位/);
  await assert.rejects(groups.preview('conflict',project,{...choices,'unrelated.js':'b'}),/不属于/);
  const updated=await groups.preview('conflict',project,{...choices,'service.go':'b'});assert.notEqual(updated.reviewKey,p.reviewKey);
  await assert.rejects(groups.accept('conflict',project,p.reviewKey),{code:'STALE_REVIEW'});
  const checked=await groups.reviewedDirectory('conflict',project,updated.reviewKey);
  assert.equal(await read(checked,'service.go'),'one\nB\n');assert.equal(await read(checked,'new.py'),'second');assert.equal(await exists(checked,'retired.rs'),false);
  assert.deepEqual(await fs.readFile(path.join(checked,'pic.png')),Buffer.from([1]));assert.equal(await read(project,'service.go'),'one\ntwo\n');
  await put(d.c,'extra.go','added after review');await assert.rejects(groups.testCopy('conflict',project,updated.reviewKey),{code:'STALE_REVIEW'});
  await assert.rejects(groups.accept('conflict',project,updated.reviewKey),{code:'STALE_REVIEW'});
  const final=await groups.preview('conflict',project,choices);assert.deepEqual(await groups.accept('conflict',project,final.reviewKey),['extra.go','new.py','retired.rs','service.go']);
  assert.equal(await read(project,'service.go'),'one\nA\n');assert.equal(await exists(project,'retired.rs'),false);
});

test('same-location external changes prevent the entire install; changes to an input during install roll back earlier files',async t=>{
  const {project,groups}=await fixture(t,{'a.py':'before A','b.go':'before B'});
  const {directories:d}=await groups.prepare('race',project,specs.slice(0,2));
  await put(d.a,'a.py','from A');await put(d.b,'b.go','from B');
  const p=await groups.preview('race',project);
  await put(project,'b.go','external B');
  await assert.rejects(groups.accept('race',project,p.reviewKey),/冲突.*b.go/);
  assert.equal(await read(project,'a.py'),'before A');assert.equal(await read(project,'b.go'),'external B');
  await put(project,'b.go','before B');
  const realLink=fs.link;let changed=false;
  const intercept=t.mock.method(fs,'link',async (from,to)=>{
    await realLink(from,to);
    if(!changed && from.endsWith('.new') && to===path.join(project,'a.py')) {
      changed=true;await put(d.a,'a.py','revised in flight');
    }
  });
  await assert.rejects(groups.accept('race',project,p.reviewKey),{code:'STALE_REVIEW'});
  assert.equal(changed,true);intercept.mock.restore();
  assert.equal(await read(project,'a.py'),'before A');assert.equal(await read(project,'b.go'),'before B');
  const revised=await groups.preview('race',project);assert.notEqual(revised.reviewKey,p.reviewKey);
  assert.deepEqual(await groups.accept('race',project,revised.reviewKey),['a.py','b.go']);
  assert.equal(await read(project,'a.py'),'revised in flight');
});

test('a committed install interrupted before the group receipt recovers after an independent save',async t=>{
  const {project,data,groups}=await fixture(t,{'service.go':'baseline'});
  const {directories:d}=await groups.prepare('restart',project,specs.slice(0,2));
  await put(d.a,'service.go','new service');await put(d.b,'extra.rs','added');
  const p=await groups.preview('restart',project);
  const child=`
    const fs=require('node:fs/promises'),path=require('node:path'),rename=fs.rename;
    fs.rename=async function(from,to) {
      await rename(from,to);
      if(path.basename(path.dirname(to))==='transactions' && JSON.parse(await fs.readFile(to,'utf8')).phase==='committed') process.exit(80);
    };
    const {ParallelWorkspaces}=require(process.argv[1]);
    new ParallelWorkspaces(process.argv[2]).accept('restart',process.argv[3],process.argv[4]).catch(e=>{console.error(e);process.exitCode=1;});
  `;
  await assert.rejects(exec(process.execPath,['-e',child,moduleFile,data,project,p.reviewKey],{windowsHide:true,timeout:12000}),e=>e.code===80);
  assert.equal(await read(project,'service.go'),'new service');await put(project,'service.go','manual after commit');
  assert.deepEqual(await new ParallelWorkspaces(data).accept('restart',project,p.reviewKey),['extra.rs','service.go']);
  assert.equal(await read(project,'service.go'),'manual after commit');assert.equal(await read(project,'extra.rs'),'added');
});

test('a realistic long Windows profile launches an actual CLI from each private working directory',async t=>{
  const {root,project}=await fixture(t,{'fixture.json':'{"id":"private-working-directory"}'});
  const data=path.join(root,'agentdeck-par-15-'+'a'.repeat(32),'profile'),groups=new ParallelWorkspaces(data);
  const {directories}=await groups.prepare('real-cli',project,specs.slice(0,2)),p=await groups.preview('real-cli',project);
  const merged=await groups.reviewedDirectory('real-cli',project,p.reviewKey),probe=await groups.testCopy('real-cli',project,p.reviewKey);
  for(const cwd of [...Object.values(directories),merged,probe.directory]) {
    const {stdout}=await exec(process.execPath,['-e',"console.log(JSON.stringify([process.cwd(),require('./fixture.json').id]))"],{cwd,windowsHide:true,timeout:8000});
    assert.deepEqual(JSON.parse(stdout),[cwd,'private-working-directory']);
  }
  await probe.dispose();
});

test('review caches can be rebuilt without losing outside edits or publishing cache files; links added in branch work are ignored and replacement links are refused',async t=>{
  const {root,project,groups}=await fixture(t,{'tracked.py':'baseline','check.go':'base'});
  const {directories:d}=await groups.prepare('integrity',project,specs.slice(0,2));
  await put(d.a,'tracked.py','author');const outside=path.join(root,'outside');await put(outside,'note.py','outside');
  await fs.symlink(outside,path.join(d.a,'linked-dir'),'junction');
  await fs.link(path.join(outside,'note.py'),path.join(d.b,'linked.py'));
  const p=await groups.preview('integrity',project);assert.deepEqual(p.files,['tracked.py']);
  const view=await groups.reviewedDirectory('integrity',project,p.reviewKey);await put(view,'.cache/secret.ini','local debug evidence');
  assert.equal(await groups.reviewedDirectory('integrity',project,p.reviewKey),view);
  assert.equal(await exists(view,'.cache/secret.ini'),false);
  const recovered=(await fs.readdir(path.dirname(view))).find(name=>name.startsWith('edited-'));
  assert.equal(await read(path.join(path.dirname(view),recovered),'.cache/secret.ini'),'local debug evidence');
  await fs.unlink(path.join(d.b,'check.go'));await fs.link(path.join(outside,'note.py'),path.join(d.b,'check.go'));
  await assert.rejects(groups.preview('integrity',project),/硬链接/);
  assert.equal(await read(project,'tracked.py'),'baseline');assert.equal(await read(project,'check.go'),'base');assert.equal(await read(outside,'note.py'),'outside');
});

test('a shifting edit and a disjoint replacement merge; obsolete file decisions clear when authors converge',async t=>{
  const {project,groups}=await fixture(t,{'shift.go':'a\nb\nc\nd\ne\n','choice.py':'base'});
  const {directories:d}=await groups.prepare('alignment',project,specs.slice(0,3));
  await put(d.a,'shift.go','b\nc\nd\nx\ne\n');await put(d.b,'shift.go','a\nb\nC\nd\ne\n');
  for(const [role,value] of [['a','first'],['b','second'],['c','third']]) await put(d[role],'choice.py',value);
  const old=await groups.preview('alignment',project,{'choice.py':'a'});assert.deepEqual(old.conflicts,[]);
  await put(d.a,'choice.py','base');
  await assert.rejects(groups.accept('alignment',project,old.reviewKey),{code:'STALE_REVIEW'});
  const reopened=await groups.preview('alignment',project,old.choices);
  assert.deepEqual(reopened.conflicts,[{file:'choice.py',branches:['b','c']}]);assert.deepEqual(reopened.choices,{});
  const kept=await groups.preview('alignment',project,{'choice.py':'b'});
  await put(d.c,'choice.py','second');
  const resolved=await groups.preview('alignment',project,kept.choices);assert.deepEqual(resolved.choices,{});assert.deepEqual(resolved.conflicts,[]);
  const view=await groups.reviewedDirectory('alignment',project,resolved.reviewKey);
  assert.equal(await read(view,'shift.go'),'b\nC\nd\nx\ne\n');assert.equal(await read(view,'choice.py'),'second');
  assert.deepEqual(await groups.accept('alignment',project,resolved.reviewKey),['choice.py','shift.go']);
});

test('a custom CRLF/BOM solution keeps its real bytes, survives unselect/reselect and restart, and only apply touches the project',async t=>{
  const original='\uFEFF基线\r\n第二行\r\n',left='\uFEFF左侧\r\n第二行\r\n',right='右侧\n第二行\n';
  const {project,data,groups}=await fixture(t,{'代码.py':original,'另一个.go':'base'});
  const {directories:d}=await groups.prepare('editor',project,specs.slice(0,2));
  await put(d.a,'代码.py',left);await put(d.b,'代码.py',right);await put(d.a,'另一个.go','A');await put(d.b,'另一个.go','B');
  const open=await groups.preview('editor',project),file='代码.py';
  const input=await groups.conflictText('editor',project,open.reviewKey,file);
  assert.equal(input.file,file);assert.equal(input.editable,true);assert.equal(input.limitBytes,262144);
  assert.deepEqual(input.base,{exists:true,text:'基线\n第二行\n',eol:'crlf',bom:true});
  assert.deepEqual(input.variants.map(v=>[v.id,v.roleName,v.text,v.eol,v.bom]),[['a','前端','左侧\n第二行\n','crlf',true],['b','后端','右侧\n第二行\n','lf',false]]);
  const text='独有的手工合并内容\n第二行\n',bytes=Buffer.from('\uFEFF'+text.replaceAll('\n','\r\n')),choice='manual:'+digest(bytes);
  const saved=await groups.saveConflictText('editor',project,open.reviewKey,file,{text,eol:'crlf',bom:true},{'另一个.go':'b'},'edit-1');
  assert.deepEqual(saved.conflicts,[]);assert.notEqual(saved.reviewKey,open.reviewKey);assert.match(saved.diff,/独有的手工合并内容/);
  assert.deepEqual(saved.choices,{[file]:choice,'另一个.go':'b'});assert.equal(saved.allConflicts.find(f=>f.file===file).manualChoice,choice);
  assert.equal(await read(project,file),original);assert.equal(await read(d.a,file),left);assert.equal(await read(d.b,file),right);
  const home=path.dirname(path.dirname(d.a)),metadata=await read(home,'group.json');
  assert.ok(!metadata.includes('独有的手工合并内容'));assert.deepEqual(await fs.readFile(path.join(home,'manual',digest(bytes))),bytes);
  const restored=new ParallelWorkspaces(data),baseView=await restored.preview('editor',project,{[file]:'base','另一个.go':'b'});
  assert.equal(baseView.allConflicts.find(c=>c.file===file).manualChoice,choice);
  assert.deepEqual((await restored.conflictText('editor',project,baseView.reviewKey,file)).manual,{choice,text,eol:'crlf',bom:true});
  await assert.rejects(restored.accept('editor',project,saved.reviewKey),{code:'STALE_REVIEW'});
  const chosen=await restored.preview('editor',project,saved.choices);assert.equal(chosen.reviewKey,saved.reviewKey);
  const copy=await restored.testCopy('editor',project,chosen.reviewKey);assert.deepEqual(await fs.readFile(path.join(copy.directory,file)),bytes);
  await put(copy.directory,file,'test cache');await copy.dispose();assert.equal(await read(project,file),original);
  assert.deepEqual(await restored.accept('editor',project,chosen.reviewKey),[file,'另一个.go'].sort());
  assert.deepEqual(await fs.readFile(path.join(project,file)),bytes);assert.equal(await read(project,'另一个.go'),'B');
  await put(project,file,'之后的人工编辑');assert.deepEqual(await restored.accept('editor',project,chosen.reviewKey),[file,'另一个.go'].sort());
  assert.equal(await read(project,file),'之后的人工编辑');
});

test('a change in another file keeps a matching hand edit; different authors or bytes on that file invalidate both the choice and old editor',async t=>{
  const {project,data,groups}=await fixture(t,{'output.go':'base'});
  const {directories:d}=await groups.prepare('per-file',project,specs.slice(0,3));
  await put(d.a,'output.go','A');await put(d.b,'output.go','B');
  const open=await groups.preview('per-file',project),file='output.go',payload={text:'manual',eol:'lf',bom:false};
  const saved=await groups.saveConflictText('per-file',project,open.reviewKey,file,payload);
  const originalChoice=saved.choices[file];await put(d.c,'other.py','unrelated file');
  await assert.rejects(groups.saveConflictText('per-file',project,saved.reviewKey,file,payload),{code:'STALE_REVIEW'});
  const updated=await groups.preview('per-file',project,saved.choices);
  assert.notEqual(updated.reviewKey,saved.reviewKey);assert.equal(updated.choices[file],originalChoice);
  assert.deepEqual((await groups.conflictText('per-file',project,updated.reviewKey,file)).manual,{choice:originalChoice,...payload});
  await put(d.c,file,'new participant');
  await assert.rejects(groups.conflictText('per-file',project,updated.reviewKey,file),{code:'STALE_REVIEW'});
  await assert.rejects(groups.accept('per-file',project,updated.reviewKey),{code:'STALE_REVIEW'});
  const expired=await groups.preview('per-file',project,updated.choices);
  assert.deepEqual(expired.choices,{});assert.deepEqual(expired.conflicts,[{file,branches:['a','b','c']}]);
  assert.equal((await new ParallelWorkspaces(data).conflictText('per-file',project,expired.reviewKey,file)).manual,undefined);
  await assert.rejects(groups.preview('per-file',project,{[file]:originalChoice}),/参与职位/);
  assert.equal(await read(project,file),'base');assert.equal(await exists(project,'other.py'),false);
});

test('invalid UTF-8, binary and oversized sources retain whole-file choices; a deleted or previously absent source can become a real zero-byte file',async t=>{
  const big='x'.repeat(262145);
  const {project,groups}=await fixture(t,{'icon.png':Buffer.from([1,2]),'bad.py':'base','large.txt':big,'delete.rs':'baseline'});
  const {directories:d}=await groups.prepare('limits',project,specs.slice(0,2));
  await put(d.a,'icon.png',Buffer.from([3]));await put(d.b,'icon.png',Buffer.from([4]));
  await put(d.a,'bad.py',Buffer.from([0xff,0xfe]));await put(d.b,'bad.py','UTF-8');
  await put(d.a,'large.txt',big+'A');await put(d.b,'large.txt',big+'B');
  await fs.unlink(path.join(d.a,'delete.rs'));await put(d.b,'delete.rs','rewritten');
  await put(d.a,'new.md','brand A');await put(d.b,'new.md','brand B');
  const open=await groups.preview('limits',project),empty={text:'',eol:'crlf',bom:false};
  for(const name of ['icon.png','bad.py','large.txt']) {
    const info=await groups.conflictText('limits',project,open.reviewKey,name);
    assert.equal(info.editable,false);assert.ok(info.reason);assert.equal(info.base.text,'');assert.ok(info.variants.every(v=>v.text===''));
    await assert.rejects(groups.saveConflictText('limits',project,open.reviewKey,name,empty),/仅可选择整份文件/);
  }
  const gone=await groups.conflictText('limits',project,open.reviewKey,'delete.rs');
  assert.deepEqual(gone.variants[0],{id:'a',roleName:'前端',exists:false,text:'',eol:'lf',bom:false});
  const fresh=await groups.conflictText('limits',project,open.reviewKey,'new.md');
  assert.deepEqual(fresh.base,{exists:false,text:'',eol:'lf',bom:false});
  for(const input of [
    {text:'a'.repeat(262144),eol:'lf',bom:true},{text:'\n'.repeat(131073),eol:'crlf',bom:false},
    {text:'invalid\uD800',eol:'lf',bom:false},{text:'bad\0text',eol:'lf',bom:false},
    {text:'x',eol:'other',bom:false},{text:'x',eol:'lf',bom:'yes'},
    {text:'-----BEGIN PRIVATE KEY-----',eol:'lf',bom:false}]) {
    await assert.rejects(groups.saveConflictText('limits',project,open.reviewKey,'new.md',input),/手工合并/);
  }
  await assert.rejects(groups.conflictText('limits',project,open.reviewKey,'../x.txt'),/路径/);
  const choices={'bad.py':'b','large.txt':'a','icon.png':'b','delete.rs':'base'};
  const merged=await groups.saveConflictText('limits',project,open.reviewKey,'new.md',empty,choices);
  assert.deepEqual(merged.conflicts,[]);assert.equal(merged.choices['new.md'],'manual:'+digest(''));
  assert.deepEqual((await groups.conflictText('limits',project,merged.reviewKey,'new.md')).manual,{choice:merged.choices['new.md'],...empty});
  const dir=await groups.reviewedDirectory('limits',project,merged.reviewKey);
  assert.equal((await fs.stat(path.join(dir,'new.md'))).size,0);assert.equal(await read(dir,'large.txt'),big+'A');
  assert.deepEqual(await fs.readFile(path.join(dir,'icon.png')),Buffer.from([4]));assert.equal(await read(dir,'bad.py'),'UTF-8');
  assert.equal(await exists(project,'new.md'),false);
});

test('a disk-committed editor save interrupted before the caller receives it recovers only the matching operation and latest version',async t=>{
  const {project,data,groups}=await fixture(t,{'file.ts':'base'});
  const {directories:d}=await groups.prepare('recover-editor',project,specs.slice(0,2));
  await put(d.a,'file.ts','A');await put(d.b,'file.ts','B');
  const p=await groups.preview('recover-editor',project),file='file.ts';
  const child=`
    const fs=require('node:fs/promises'),path=require('node:path'),rename=fs.rename;
    fs.rename=async(from,to)=>{
      await rename(from,to);
      if(path.basename(to)==='group.json' && JSON.parse(await fs.readFile(to,'utf8')).lastManual?.operationId==='op-1') process.exit(79);
    };
    const {ParallelWorkspaces}=require(process.argv[1]);
    new ParallelWorkspaces(process.argv[2]).saveConflictText('recover-editor',process.argv[3],process.argv[4],'file.ts',
      {text:'from interrupted writer',eol:'lf',bom:false},undefined,'op-1').catch(e=>{console.error(e);process.exitCode=1;});
  `;
  await assert.rejects(exec(process.execPath,['-e',child,moduleFile,data,project,p.reviewKey],{windowsHide:true,timeout:8000}),e=>e.code===79);
  const restored=new ParallelWorkspaces(data);
  assert.equal(await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'other'),null);
  assert.equal(await restored.recoverConflictText('recover-editor',project,p.reviewKey,file),null);
  const recovered=await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'op-1');
  assert.equal(recovered.choices[file],'manual:'+digest('from interrupted writer'));
  assert.equal(await read(project,file),'base');assert.equal(await read(d.a,file),'A');assert.equal(await read(d.b,file),'B');
  const back=await restored.preview('recover-editor',project,{});assert.equal(back.reviewKey,p.reviewKey);
  assert.equal(await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'op-1'),null);
  const second=await restored.saveConflictText('recover-editor',project,p.reviewKey,file,{text:'second writer',eol:'lf',bom:false},undefined,'op-2');
  assert.notEqual(second.reviewKey,recovered.reviewKey);
  assert.equal(await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'op-1'),null);
  await put(d.b,file,'B has changed since commit');
  const expired=await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'op-2');
  assert.deepEqual(expired.choices,{});assert.deepEqual(expired.conflicts,[{file,branches:['a','b']}]);
  assert.equal(await restored.recoverConflictText('recover-editor',project,p.reviewKey,file,'op-2'),null);
  await assert.rejects(restored.accept('recover-editor',project,second.reviewKey),{code:'STALE_REVIEW'});
});

test('two editors cannot both commit against one key and a branch change during metadata installation invalidates the whole save',async t=>{
  const {project,data,groups}=await fixture(t,{'config.json':'{"version":"base"}'});
  const {directories:d}=await groups.prepare('edit-race',project,specs.slice(0,2));
  const file='config.json';await put(d.a,file,'{"version":"A"}');await put(d.b,file,'{"version":"B"}');
  const p=await groups.preview('edit-race',project);
  await assert.rejects(groups.saveConflictText('edit-race',project,p.reviewKey,file,{text:'{"client_secret":"fixture-placeholder"}',eol:'lf',bom:false}),/凭据/);
  const realRename=fs.rename;
  const intercept=t.mock.method(fs,'rename',async(from,to)=>{
    await realRename(from,to);
    if(path.basename(to)==='group.json' && JSON.parse(await fs.readFile(to,'utf8')).lastManual?.operationId==='race-version') await put(d.a,file,'{"version":"changed"}');
  });
  await assert.rejects(groups.saveConflictText('edit-race',project,p.reviewKey,file,{text:'new',eol:'lf',bom:false},undefined,'race-version'),{code:'STALE_REVIEW'});
  intercept.mock.restore();
  assert.equal(await groups.recoverConflictText('edit-race',project,p.reviewKey,file,'race-version'),null);
  assert.equal(await read(project,file),'{"version":"base"}');assert.equal(await read(d.b,file),'{"version":"B"}');
  const next=await groups.preview('edit-race',project);
  const both=await Promise.allSettled(['one','two'].map(text=>new ParallelWorkspaces(data).saveConflictText('edit-race',project,next.reviewKey,file,{text,eol:'lf',bom:false})));
  const success=both.filter(x=>x.status==='fulfilled'),fail=both.filter(x=>x.status==='rejected');
  assert.equal(success.length,1);assert.equal(fail.length,1);assert.equal(fail[0].reason.code,'STALE_REVIEW');
  const saved=success[0].value,hash=saved.choices[file].slice('manual:'.length),home=path.dirname(path.dirname(d.a));
  const blob=path.join(home,'manual',hash),external=path.join(data,'untouched-file');
  await fs.writeFile(external,await fs.readFile(blob));await fs.unlink(blob);await fs.link(external,blob);
  await assert.rejects(groups.accept('edit-race',project,saved.reviewKey),/已被替换/);
  assert.equal(await read(project,file),'{"version":"base"}');assert.equal(digest(await fs.readFile(external)),hash);
});
