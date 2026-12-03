'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {ParallelWorkspaces}=require('../core/parallel-workspaces.cjs');

async function fixture(t) {
  const temp=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(temp,'agentdeck-undo-'));
  t.after(async()=>{
    const real=await fs.realpath(root);
    assert.equal(path.dirname(real),temp);
    assert.match(path.basename(real),/^agentdeck-undo-[\w-]+$/);
    await fs.rm(real,{recursive:true,force:true});
  });
  const project=path.join(root,'project'),data=path.join(root,'data');
  await Promise.all([fs.mkdir(project),fs.mkdir(data)]);
  await put(project,'index.html','<main>示例</main>');
  return {project,data};
}

async function put(root,file,body) {
  const target=path.join(root,file);
  await fs.mkdir(path.dirname(target),{recursive:true});
  await fs.writeFile(target,body);
}

const read=(root,file)=>fs.readFile(path.join(root,file),'utf8');
const sha=value=>createHash('sha256').update(value).digest('hex');

test('undo uses the actual project version before adoption and preserves edits before and after a merge',async t=>{
  const {project,data}=await fixture(t);
  const ws=new ProposalWorkspaces(data),id='test-collaboration';
  const image=Buffer.from([0,255,7,19]);
  await put(project,'search.js','const first = 0;\nconst count = 0;\nconst other = 0;\n');
  await put(project,'legacy.png',image);
  const draft=await ws.create(id,project,'index.html');
  await put(draft,'search.js','const first = 0;\nconst count = 3;\nconst other = 0;\n');
  await put(draft,'nested/new.png',Buffer.from([0,254]));
  await fs.unlink(path.join(draft,'legacy.png'));
  await put(project,'search.js','const first = 2;\nconst count = 0;\nconst other = 0;\n');
  const {reviewKey}=await ws.diff(id,project);
  await ws.accept(id,project,reviewKey);
  assert.equal(await read(project,'search.js'),'const first = 2;\nconst count = 3;\nconst other = 0;\n');
  await put(project,'search.js','const first = 2;\nconst count = 3;\nconst other = 5;\n');

  const restarted=new ProposalWorkspaces(data);
  const scope=await restarted.adoptionChanges(id,project);
  assert.deepEqual(scope.find(entry=>entry.file==='search.js'),{file:'search.js',
    before:sha('const first = 2;\nconst count = 0;\nconst other = 0;\n'),
    after:sha('const first = 2;\nconst count = 3;\nconst other = 0;\n')});
  const preview=await restarted.undoPreview(id,project);
  assert.equal(preview.state,'available');
  assert.deepEqual(preview.files,['legacy.png','nested/new.png','search.js']);
  assert.deepEqual(preview.conflicts,[]);
  assert.match(preview.diff,/-const count = 3;\n\+const count = 0;/);
  assert.doesNotMatch(preview.diff,/const other|const first/);
  assert.equal(await read(project,'search.js'),'const first = 2;\nconst count = 3;\nconst other = 5;\n');
  const first=await restarted.undoApply(id,project,preview.reviewKey);
  const again=await new ProposalWorkspaces(data).undoApply(id,project,preview.reviewKey);
  assert.equal(first.state,'undone');
  assert.deepEqual(first.receipt,again.receipt);
  assert.deepEqual(first.receipt.files,preview.files);
  assert.equal(await restarted.adoptionChanges(id,project),null);
  assert.equal(await read(project,'search.js'),'const first = 2;\nconst count = 0;\nconst other = 5;\n');
  assert.deepEqual(await fs.readFile(path.join(project,'legacy.png')),image);
  await assert.rejects(fs.stat(path.join(project,'nested/new.png')),{code:'ENOENT'});
});

test('undo rejects overlap without an explicit choice and rejects an out-of-date selection',async t=>{
  const {project,data}=await fixture(t);
  const ws=new ProposalWorkspaces(data),id='test-overlap';
  await put(project,'a.js','const value = 0;\r\n');
  await put(project,'b.js','const value = 0;\r\n');
  const draft=await ws.create(id,project,'index.html');
  await put(draft,'a.js','const value = 1;\r\n');
  await put(draft,'b.js','const value = 1;\r\n');
  await ws.accept(id,project,(await ws.diff(id,project)).reviewKey);
  await put(project,'a.js','const value = 2;\r\n');
  await put(project,'b.js','const value = 2;\r\n');
  const conflict=await ws.undoPreview(id,project);
  assert.deepEqual(conflict.conflicts.map(item=>item.file),['a.js','b.js']);
  assert.deepEqual(conflict.conflicts[0].versions,{current:'const value = 2;\r\n',adopted:'const value = 1;\r\n',original:'const value = 0;\r\n'});
  await assert.rejects(ws.undoApply(id,project,conflict.reviewKey),/冲突/);
  const choices={'a.js':{text:'const value = 0; // retains new annotation\r\n'},'b.js':'current'};
  const preview=await ws.undoPreview(id,project,choices);
  assert.deepEqual(preview.files,['a.js']);
  assert.deepEqual(preview.conflicts,[]);
  await put(project,'b.js','const value = 3;\r\n');
  await assert.rejects(ws.undoApply(id,project,preview.reviewKey,choices),{code:'STALE_REVIEW'});
  assert.equal(await read(project,'a.js'),'const value = 2;\r\n');
  const fresh=await ws.undoPreview(id,project,choices);
  const {receipt}=await ws.undoApply(id,project,fresh.reviewKey,choices);
  assert.deepEqual(receipt.preservedFiles,['b.js']);
  assert.equal(await read(project,'a.js'),choices['a.js'].text);
  assert.equal(await read(project,'b.js'),'const value = 3;\r\n');
});

test('older records with only post-adoption hashes remain intact',async t=>{
  const {project,data}=await fixture(t),ws=new ProposalWorkspaces(data),id='legacy';
  const draft=await ws.create(id,project,'index.html');
  await put(draft,'index.html','<main>已采纳</main>');
  await ws.accept(id,project,(await ws.diff(id,project)).reviewKey);
  const loc=await ws.locate(id,project),manifest=await ws.metadata(loc);
  delete manifest.adoptions;
  await fs.writeFile(loc.manifest,JSON.stringify(manifest));
  const preview=await ws.undoPreview(id,project);
  assert.equal(preview.state,'unavailable');
  await assert.rejects(ws.undoApply(id,project,'previous'),/没有保留/);
  assert.equal(await read(project,'index.html'),'<main>已采纳</main>');
});

test('parallel undo uses the same journal and recovers an interrupted receipt without rewriting the project again',async t=>{
  const {project,data}=await fixture(t);
  await put(project,'check.py','answer = 0\n');
  await put(project,'other.go','package sample\n');
  const parallel=new ParallelWorkspaces(data),id='parallel-undo';
  const {directories}=await parallel.prepare(id,project,[{id:'p',roleName:'开发',goal:'调整 Python'},{id:'g',roleName:'测试',goal:'调整 Go'}]);
  await put(directories.p,'check.py','answer = 1\n');
  await put(directories.g,'other.go','package sample\nvar ready = true\n');
  await parallel.accept(id,project,(await parallel.preview(id,project,{})).reviewKey);
  const preview=await parallel.undoPreview(id,project);
  const originalFinish=parallel.proposals.finish.bind(parallel.proposals);
  parallel.proposals.finish=(loc,m,tx)=>{
    if(tx.kind==='undo') throw new Error('test interruption while saving receipt');
    return originalFinish(loc,m,tx);
  };
  await assert.rejects(parallel.undoApply(id,project,preview.reviewKey),/interruption while saving receipt/);
  assert.equal(await read(project,'check.py'),'answer = 0\n');
  await put(project,'check.py','answer = 6\n');

  const reopened=new ParallelWorkspaces(data);
  const recovered=await reopened.undoPreview(id,project);
  assert.equal(recovered.state,'undone');
  assert.deepEqual(recovered.receipt.files,['check.py','other.go']);
  assert.deepEqual(await reopened.undoApply(id,project,preview.reviewKey),recovered);
  assert.equal(await read(project,'check.py'),'answer = 6\n');
});
