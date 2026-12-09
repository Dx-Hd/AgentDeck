'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {diffPatchKey,diffRows,stepChanges,linesInRange,validReviewPatch}=require('../core/diff-lines.cjs');
const {resolveDiffReview}=require('../core/diff-review.cjs');

const hash=patch=>createHash('sha256').update(patch).digest('hex');
const project='C:/项目/商城';
const sample={files:['src/search.js','notes.md'],diff:[
  'diff --git a/src/search.js b/src/search.js',
  '--- a/src/search.js','+++ b/src/search.js','@@ -3,3 +3,4 @@',
  ' const query = read();','--- text that resembles a file header','+++ another source line  ','+return filtered;',
  ' done();','@@ -20 +21 @@', '-old','+new',
  '--- a/notes.md','+++ b/notes.md','@@ 原文件第 2 行附近 @@','-旧说明','+新说明  ',
].join('\r\n')};

function selection(step,file,block,side,startLine,endLine,options={}) {
  const patch=stepChanges(step,project).get(file)[block];
  const rows=diffRows(patch);
  const hunk=options.hunk ?? rows.find(row=>row[side]===startLine)?.hunk;
  const range={hunk,side,startLine,endLine};
  return {file,block,...range,lines:linesInRange(rows,range),note:'核对并修正此处。',patchKey:hash(patch),...options};
}

test('unified patches preserve source header-like lines, exact spaces, both versions and separate files',()=>{
  const changes=stepChanges(sample,project);
  assert.deepEqual([...changes.keys()],['src/search.js','notes.md']);
  assert.equal(changes.get('src/search.js').length,1);
  const after=selection(sample,'src/search.js',0,'after',4,5);
  const before=selection(sample,'src/search.js',0,'before',4,4);
  const result=resolveDiffReview({step:sample,project,selection:after});
  assert.deepEqual(result.lines,['++ another source line  ','return filtered;']);
  assert.match(result.instruction,/修改后/);
  assert.match(result.instruction,/核对并修正此处。/);
  assert.deepEqual(resolveDiffReview({step:sample,project,selection:before}).lines,['-- text that resembles a file header']);
  const near=selection(sample,'notes.md',0,'after',2,2);
  assert.deepEqual(resolveDiffReview({step:sample,project,selection:near}).lines,['新说明  ']);
});

test('rejects stale diff blocks, other files, tampered text and ranges crossing hunk boundaries',()=>{
  const reference=selection(sample,'src/search.js',0,'after',4,5);
  const run=patch=>resolveDiffReview({step:sample,project,selection:{...reference,...patch}});
  assert.throws(()=>run({file:'../outside.js'}),/项目文件/);
  assert.throws(()=>run({file:'notes.md'}),/差异已变化/);
  assert.throws(()=>run({block:1}),/差异已变化/);
  assert.throws(()=>run({endLine:21}),/选区/);
  assert.throws(()=>run({side:'before'}),/选区/);
  assert.throws(()=>run({lines:['replacement','return filtered;']}),/选区/);
  assert.throws(()=>resolveDiffReview({step:{...sample,diff:sample.diff.replace('+new','+other')},project,selection:reference}),/差异已变化/);
});

test('browser fingerprint and stored range identify the selected block and hunk after the fold',async()=>{
  const file='src/search.js';
  const block=label=>['--- a/'+file,'+++ b/'+file,'@@ -1,250 +1,250 @@',
    ...Array.from({length:250},(_,i)=>' context '+i),'@@ -260,2 +260,2 @@','-'+label,'+replacement',' shared context'].join('\n');
  const step={files:[file],diff:block('first block')+'\n'+block('second block')};
  const reference=selection(step,file,1,'before',260,261);
  const {note,lines,instruction,...saved}=resolveDiffReview({step,project,selection:reference});
  const [first,second]=stepChanges(step,project).get(file);
  assert.ok(validReviewPatch(saved));
  assert.equal(saved.patchKey,await diffPatchKey(second));
  assert.notEqual(saved.patchKey,await diffPatchKey(first));
  assert.equal(saved.block,1);
  assert.ok(saved.hunk>240);
  assert.deepEqual(linesInRange(diffRows(second),saved),['second block','shared context']);
  assert.equal(linesInRange(diffRows(second),{...saved,hunk:2}),null);
  assert.ok(!validReviewPatch({...saved,patchKey:undefined}));
});

test('references for added and deleted files use only the existing side and keep dispatch instructions bounded',()=>{
  const code='z'.repeat(6000);
  const patch={files:['new.txt','old.txt'],diff:[
    '--- /dev/null','+++ b/new.txt','@@ -0,0 +1 @@','+'+code,
    '--- a/old.txt','+++ /dev/null','@@ -1 +0,0 @@','-原文',
  ].join('\n')};
  const old=selection(patch,'old.txt',0,'before',1,1);
  assert.deepEqual(resolveDiffReview({step:patch,project,selection:old}).lines,['原文']);
  const note='改'.repeat(3000);
  const added=selection(patch,'new.txt',0,'after',1,1,{note});
  const reviewed=resolveDiffReview({step:patch,project,selection:added});
  assert.equal(reviewed.lines[0],code);
  assert.equal(reviewed.note,note);
  assert.ok(reviewed.instruction.length<=6000);
  assert.ok(reviewed.instruction.endsWith(note));
});
