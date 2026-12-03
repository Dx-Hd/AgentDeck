'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { ProposalWorkspaces } = require('../core/proposal-workspace.cjs');
const exec = promisify(execFile);

async function put(root,name,content) {
  const file=path.join(root,name); await fs.mkdir(path.dirname(file),{recursive:true}); await fs.writeFile(file,content);
}

async function renameFixtureDirectory(before,after) {
  for(let attempt=0;;attempt++) {
    try {
      await fs.rename(before,after);
      return;
    } catch(error) {
      // The Windows runner can briefly hold a fixture directory after file I/O.
      if(process.platform!=='win32' || !['EBUSY','EPERM'].includes(error.code) || attempt===5)throw error;
      await delay(100);
    }
  }
}
const read=(root,name)=>fs.readFile(path.join(root,name),'utf8');
async function exists(root,name) { try {await fs.lstat(path.join(root,name));return true;} catch(e) {if(e.code==='ENOENT')return false;throw e;} }

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-proposal-test-'));
  const project=path.join(root,'site'), data=path.join(root,'data'), pro=new ProposalWorkspaces(data);
  await put(project,'index.html','<h1>Original</h1>\n');
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  return {root,project,data,pro};
}

test('nested source, tests and images are isolated; dependencies, secrets and junctions stay outside the CLI cwd',async t=>{
  const {root,project,pro}=await fixture(t);
  for(const [file,bytes] of [['pages/home.htm','<main>Home</main>'],['src/auth.js','export default 1'],['styles/tokens.css','--x: 1'],['src/tests/site.test.cjs','test'],['media/a.png',Buffer.from([0,4,8,255])],['.env.local','private'],['credentials.json','private'],['serviceAccountKey.json','private'],['node_modules/pkg/index.js','dependency'],['.git/config','git']]) await put(project,file,bytes);
  const outside=path.join(root,'external');await put(outside,'more.js','private');await fs.symlink(outside,path.join(project,'foreign'),'junction');
  await fs.link(path.join(outside,'more.js'),path.join(project,'linked.js'));await put(project,'config.json','{"client_secret":"fixture-placeholder"}');
  const draft=await pro.create('nested',project,'pages/home.htm');
  assert.equal(await pro.create('nested',project,'pages/home.htm'),draft);
  for(const file of ['pages/home.htm','src/auth.js','styles/tokens.css','src/tests/site.test.cjs','media/a.png']) assert.deepEqual(await fs.readFile(path.join(draft,file)),await fs.readFile(path.join(project,file)));
  for(const file of ['.env.local','credentials.json','serviceAccountKey.json','config.json','node_modules','.git','foreign','linked.js']) assert.equal(await exists(draft,file),false);
  await put(draft,'pages/home.htm','<main>仅试改</main>');await put(draft,'media/a.png',Buffer.from([2,6,7]));
  assert.equal(await read(project,'pages/home.htm'),'<main>Home</main>');
  assert.deepEqual(await pro.changes('nested',project),['media/a.png','pages/home.htm']);
  const diff=await pro.diff('nested',project);assert.deepEqual(diff.files,['media/a.png','pages/home.htm']);assert.match(diff.diff,/<main>仅试改<\/main>/);assert.doesNotMatch(diff.diff,/a\.png/);
  await assert.rejects(pro.create('nested',project,'index.html'),/另一个网页/);
  await assert.rejects(pro.working('nested',outside),/不匹配/);
});

test('changes can add directories and files, remove tracked files, and preserve independently edited or untracked project files',async t=>{
  const {project,data,pro}=await fixture(t);
  await put(project,'old.js','old');await put(project,'other.css','original');
  const draft=await pro.create('copy',project,'index.html');await put(draft,'new/components/card.js','card');await fs.unlink(path.join(draft,'old.js'));
  await put(draft,'index.html','<h1>New</h1>\n');await put(project,'other.css','手工修改');await put(project,'handmade.txt','外部增加');
  const paths=['index.html','new/components/card.js','old.js'];assert.deepEqual(await pro.accept('copy',project),paths);
  assert.equal(await read(project,'new/components/card.js'),'card');assert.equal(await exists(project,'old.js'),false);
  assert.equal(await read(project,'other.css'),'手工修改');assert.equal(await read(project,'handmade.txt'),'外部增加');
  const restarted=new ProposalWorkspaces(data);assert.equal(await restarted.working('copy',project),draft);assert.deepEqual(await restarted.changes('copy',project),[]);
  await put(project,'index.html','later manual edit');assert.deepEqual(await restarted.accept('copy',project),paths);assert.equal(await read(project,'index.html'),'later manual edit');
});

test('two proposals merge adjacent, nonoverlapping HTML lines and subsequent revisions keep earlier accepted edits',async t=>{
  const {project,pro,data}=await fixture(t);
  const s=(a,b,c)=>'\ufeff<!doctype html>\r\n'+a+'\r\n'+b+'\r\n'+c+'\r\n';
  await put(project,'index.html',s('甲','乙','丙'));
  const a=await pro.create('a',project,'index.html'), b=await pro.create('b',project,'index.html');
  await put(a,'index.html',s('甲一','乙','丙'));await put(b,'index.html',s('甲','乙二','丙'));
  const restarted=new ProposalWorkspaces(data);
  await Promise.all([pro.accept('a',project),restarted.accept('b',project)]);
  assert.equal(await read(project,'index.html'),s('甲一','乙二','丙'));
  assert.deepEqual(await pro.accept('b',project),['index.html']);assert.deepEqual(await pro.changes('b',project),[]);
  await put(b,'index.html',s('甲','乙二','丙三'));
  await pro.accept('b',project);assert.equal(await read(project,'index.html'),s('甲一','乙二','丙三'));
});

test('different inserts and deletions merge while conflicting inserts, same-line edits, or binary replacements reject before any destination changes',async t=>{
  const {project,pro}=await fixture(t);
  await put(project,'index.html','a\nb\nc\nd\n');await put(project,'a.css','first');await put(project,'z.png',Buffer.from([0,11]));
  const d=await pro.create('edits',project,'index.html');await put(d,'index.html','a\nx\nb\nc\nd\n');await put(project,'index.html','a\nb\nd\n');
  await pro.accept('edits',project);assert.equal(await read(project,'index.html'),'a\nx\nb\nd\n');
  const e=await pro.create('clash',project,'index.html');await put(e,'a.css','ours');await put(e,'index.html','a\nx\nours\nd\n');await put(project,'index.html','a\nx\ntheirs\nd\n');
  await assert.rejects(pro.accept('clash',project),/冲突.*index.html/);assert.equal(await read(project,'a.css'),'first');assert.equal(await read(project,'index.html'),'a\nx\ntheirs\nd\n');
  await put(e,'index.html','a\nx\ntheirs\nd\n');await put(e,'z.png',Buffer.from([0,12]));await put(project,'z.png',Buffer.from([0,13]));
  await assert.rejects(pro.accept('clash',project),/冲突.*z.png/);assert.equal(await read(project,'a.css'),'first');assert.deepEqual(await fs.readFile(path.join(project,'z.png')),Buffer.from([0,13]));
  const f=await pro.create('insert',project,'index.html');await put(f,'index.html','ours\na\nx\ntheirs\nd\n');await put(project,'index.html','theirs\na\nx\ntheirs\nd\n');await assert.rejects(pro.accept('insert',project),/冲突.*index.html/);
});

test('a project junction substituted after creation and a draft link cannot cause an outside write or a mistaken deletion',async t=>{
  const {root,project,pro}=await fixture(t),outside=path.join(root,'outside');
  await put(project,'assets/theme.css','inside');await put(project,'a.css','unchanged');await put(outside,'theme.css','outside');
  const d=await pro.create('links',project,'index.html');await put(d,'a.css','changed');await put(d,'assets/theme.css','proposal');
  await renameFixtureDirectory(path.join(project,'assets'),path.join(project,'original-assets'));await fs.symlink(outside,path.join(project,'assets'),'junction');
  await assert.rejects(pro.accept('links',project),/冲突.*assets\/theme.css/);assert.equal(await read(outside,'theme.css'),'outside');assert.equal(await read(project,'a.css'),'unchanged');
  await renameFixtureDirectory(path.join(d,'assets'),path.join(d,'moved'));await fs.symlink(outside,path.join(d,'assets'),'junction');await assert.rejects(pro.changes('links',project),/链接/);
});

test('path traversal, nested data directories and oversized assets are rejected before exposing a partial draft',async t=>{
  const {root,project,data,pro}=await fixture(t);
  await assert.rejects(pro.create('bad',project,'../outside.html'),/路径/);
  const inside=path.join(project,'new-data');await assert.rejects(new ProposalWorkspaces(inside).create('bad',project,'index.html'),/包含/);assert.equal(await exists(project,'new-data'),false);
  await put(project,'video.mp4','');await fs.truncate(path.join(project,'video.mp4'),64*1024*1024+1);await assert.rejects(pro.create('big',project,'index.html'),/64 MiB/);
  assert.equal((await fs.readdir(path.join(data,'proposal-workspaces'))).some(n=>n.startsWith('building-')),false);
  const sample=path.join(root,'data','sample');await put(sample,'index.htm','ok');assert.ok(await pro.create('inside-sample',sample,'index.htm'));
});

test('an interrupted multi-file install rolls back acknowledged writes before retrying against current contents',async t=>{
  const {project,data,pro}=await fixture(t);
  await put(project,'a.css','before A');await put(project,'b.css','before B');
  const d=await pro.create('crash',project,'index.html');await put(d,'a.css','draft A');await put(d,'b.css','draft B');
  const child=`const fs=require('node:fs/promises'), path=require('node:path');const native=fs.link;fs.link=async function(source,target){await native(source,target);if(source.endsWith('.new')&&path.basename(target)==='a.css')process.exit(79)};const {ProposalWorkspaces}=require(process.argv[1]);new ProposalWorkspaces(process.argv[2]).accept('crash',process.argv[3]).catch(e=>{console.error(e.message);process.exitCode=1});`;
  await assert.rejects(exec(process.execPath,['-e',child,require.resolve('../core/proposal-workspace.cjs'),data,project],{windowsHide:true,timeout:12000}),e=>e.code===79);
  assert.equal(await read(project,'a.css'),'draft A');assert.equal(await read(project,'b.css'),'before B');
  await put(project,'b.css','concurrent outside edit');
  const restarted=new ProposalWorkspaces(data);await restarted.working('crash',project);assert.equal(await read(project,'a.css'),'before A');await assert.rejects(restarted.accept('crash',project),/冲突.*b.css/);
  assert.equal(await read(project,'a.css'),'before A');assert.equal(await read(project,'b.css'),'concurrent outside edit');
  await put(d,'b.css','concurrent outside edit');assert.deepEqual(await restarted.accept('crash',project),['a.css','b.css']);
  assert.equal(await read(project,'a.css'),'draft A');assert.equal((await fs.readdir(project)).some(n=>n.startsWith('.agentdeck-apply-')),false);
});

test('an approval key binds binary content and deletions; replaying any completed approval preserves later edits',async t=>{
  const {project,pro}=await fixture(t);
  await put(project,'icon.png',Buffer.from([0,1]));await put(project,'remove.css','old');
  const d=await pro.create('reviewed',project,'index.html');await put(d,'icon.png',Buffer.from([0,2]));
  const first=await pro.diff('reviewed',project);assert.match(first.reviewKey,/^[a-f\d]{64}$/);assert.equal(first.diff,'');
  await put(d,'icon.png',Buffer.from([0,3]));const second=await pro.diff('reviewed',project);assert.notEqual(second.reviewKey,first.reviewKey);
  await assert.rejects(pro.accept('reviewed',project,first.reviewKey),e=>e.code==='STALE_REVIEW' && /重新试用/.test(e.message));assert.deepEqual(await fs.readFile(path.join(project,'icon.png')),Buffer.from([0,1]));
  await fs.unlink(path.join(d,'remove.css'));const third=await pro.diff('reviewed',project);assert.notEqual(third.reviewKey,second.reviewKey);
  assert.deepEqual(await pro.accept('reviewed',project,third.reviewKey),['icon.png','remove.css']);
  await put(d,'index.html','second revision');const fourth=await pro.diff('reviewed',project);await pro.accept('reviewed',project,fourth.reviewKey);
  await put(project,'index.html','manual afterwards');await put(d,'icon.png',Buffer.from([0,4]));
  assert.deepEqual(await pro.accept('reviewed',project,third.reviewKey),['icon.png','remove.css']);
  assert.equal(await read(project,'index.html'),'manual afterwards');assert.deepEqual(await fs.readFile(path.join(project,'icon.png')),Buffer.from([0,3]));
});

test('a durable commit interrupted before writing its receipt recovers without replaying writes over subsequent edits',async t=>{
  const {project,data,pro}=await fixture(t);
  const d=await pro.create('commit',project,'index.html');await put(d,'index.html','installed');const approved=await pro.diff('commit',project);
  const child=`const fs=require('node:fs/promises'),path=require('node:path');const native=fs.rename;fs.rename=async function(source,target){await native(source,target);if(path.basename(path.dirname(target))==='transactions'&&JSON.parse(await fs.readFile(target,'utf8')).phase==='committed') process.exit(80)};const {ProposalWorkspaces}=require(process.argv[1]);new ProposalWorkspaces(process.argv[2]).accept('commit',process.argv[3],process.argv[4]).catch(e=>{console.error(e.message);process.exitCode=1});`;
  await assert.rejects(exec(process.execPath,['-e',child,require.resolve('../core/proposal-workspace.cjs'),data,project,approved.reviewKey],{windowsHide:true,timeout:12000}),e=>e.code===80);
  assert.equal(await read(project,'index.html'),'installed');await put(project,'index.html','independent new save');
  const restored=new ProposalWorkspaces(data);assert.deepEqual(await restored.accept('commit',project,approved.reviewKey),['index.html']);
  assert.equal(await read(project,'index.html'),'independent new save');assert.deepEqual(await restored.changes('commit',project),[]);
});

test('Windows recovers a newly installed empty directory even when the process exits before its first file write',{skip:process.platform!=='win32'},async t=>{
  const {project,data,pro}=await fixture(t), d=await pro.create('mkdir',project,'index.html');await put(d,'nested/a.js','hello');
  const child=`const fs=require('node:fs/promises'),path=require('node:path');const native=fs.rename;fs.rename=async function(source,target){await native(source,target);if(path.basename(source).startsWith('dir-')&&path.basename(target)==='nested') process.exit(81)};const {ProposalWorkspaces}=require(process.argv[1]);new ProposalWorkspaces(process.argv[2]).accept('mkdir',process.argv[3]).catch(e=>{console.error(e.message);process.exitCode=1});`;
  await assert.rejects(exec(process.execPath,['-e',child,require.resolve('../core/proposal-workspace.cjs'),data,project],{windowsHide:true,timeout:12000}),e=>e.code===81);
  assert.equal(await exists(project,'nested'),true);await new ProposalWorkspaces(data).working('mkdir',project);assert.equal(await exists(project,'nested'),false);
});
