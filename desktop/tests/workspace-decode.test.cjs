'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {capture,differences,trackChanges}=require('../core/workspace.cjs');

test('write snapshots detect same-size edits and keep the existing text and byte semantics',async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-decode-')));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const file=name=>path.join(root,name+'.js');
  const write=(name,data)=>fs.writeFile(file(name),data);
  await write('same','甲\r\n乙');
  await write('edit','甲');
  await write('gone','value');
  await write('broken',Buffer.from([255]));
  await write('huge',Buffer.alloc(150*1024+1,65));
  await write('binary',Buffer.from([1,0]));
  const old=await capture(root),before=await capture(root,{deferDecode:true});
  const mtime=(await fs.stat(file('edit'))).mtime;
  await write('edit','乙');
  await fs.utimes(file('edit'),mtime,mtime);
  await write('broken',Buffer.from([254]));
  await fs.unlink(file('gone'));
  await write('added','new');
  const current=await capture(root),after=await capture(root,{deferDecode:true,previous:before});
  assert.equal(after.files.get('same.js'),before.files.get('same.js'));
  assert.deepEqual(after.hashes,current.hashes);
  assert.deepEqual(after.omitted,new Set(['binary.js','huge.js']));
  assert.deepEqual(differences(before,after),differences(old,current));
  assert.deepEqual(trackChanges([],before,after),trackChanges([],old,current));
  assert.deepEqual(new Set(differences(before,after).files),new Set(['edit.js','gone.js','added.js']));
  assert.ok(trackChanges([],before,after).some(item=>item.file==='broken.js'));
  const open=fs.open;
  t.mock.method(fs,'open',async(name,...args)=>{
    if(name===file('same')) throw new Error('access denied');
    return open(name,...args);
  });
  const denied=await capture(root,{deferDecode:true,previous:before});
  assert.equal(denied.complete,false);
  assert.equal(denied.files.has('same.js'),false);
  assert.ok(!differences(before,denied).files.includes('same.js'));
  assert.ok(!trackChanges([],before,denied).some(item=>item.file==='same.js'));
});
