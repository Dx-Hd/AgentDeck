'use strict';

// Only the child test process exits. Do not use the user's profile or interrupt the OS.
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const assert=require('node:assert/strict');
const {Store}=require('../../core/store.cjs');
const {TaskRelay}=require('../../core/task-relay.cjs');
const {Engine}=require('../../core/engine.cjs');

async function interrupt() {
  const root=await fs.realpath(process.argv[2]);
  const moment=process.argv[3];
  const host=process.argv[4];
  assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
  assert.match(path.basename(root),/^ad-handoff-[\w-]{6}$/);
  assert.ok(['source','target'].includes(host));
  assert.ok(['moved','linked','committed'].includes(moment));
  const project=path.join(root,host);
  assert.equal(await fs.realpath(project),project);
  const db=path.join(root,host+'.sqlite');
  assert.ok((await fs.lstat(db)).isFile());
  const store=new Store(db);
  const engine=new Engine(store,{runStep:async()=>assert.fail('no provider expected')});
  assert.equal(engine.project,project);
  const relay=new TaskRelay(engine);
  const packet=await fs.readFile(path.join(root,'test.adrelay'),'utf8');
  const {preview}=await relay.control({project,operation:'inspect'},packet);
  assert.equal(preview.problem || '','');
  const original={rename:fs.rename,link:fs.link,rmdir:fs.rmdir};
  const stage=file=>path.dirname(file)===project && /^\.agentdeck-relay-[\w-]{6}$/.test(path.basename(file));
  fs.rename=async(from,to)=>{
    await original.rename(from,to);
    if(moment==='moved' && stage(path.dirname(to)) && to.endsWith('.old')) process.exit(73);
  };
  fs.link=async(from,to)=>{
    await original.link(from,to);
    if(moment==='linked' && stage(path.dirname(from)) && from.endsWith('.new')) process.exit(73);
  };
  fs.rmdir=async folder=>{
    if(moment==='committed' && stage(folder)) process.exit(73);
    await original.rmdir(folder);
  };
  await relay.control({project,operation:'confirm',token:preview.token,proof:preview.fingerprint});
  assert.fail('未到达目标文件操作');
}

interrupt().catch(error=>{console.error(error);process.exitCode=1;});
