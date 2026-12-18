'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {developmentWorkspace:workspace}=require('./proposal-workspace.cjs');
const {rootIdentity}=require('./relay-files-git.cjs');

const conflict=()=>new Error('交接期间文件或目录被替换，已停止写入。');

async function directory(folder,expected) {
  const stat=await workspace.statAt(folder);
  if(!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(folder,await fs.realpath(folder)) ||
      expected && workspace.identity(stat)!==expected) throw conflict();
  return workspace.identity(stat);
}

async function parents(root,file,created,assertActive) {
  let folder=root;
  for(const part of file.split('/').slice(0,-1)) {
    folder=path.join(folder,part);
    if(!await workspace.statAt(folder)) {
      assertActive?.();
      await fs.mkdir(folder);
      created.push({folder,identity:await directory(folder)});
    }
    await directory(folder);
    if(await workspace.statAt(path.join(folder,'.git'))) throw conflict();
  }
}

async function verify(root,file,expected) {
  const data=await workspace.readRegular(root,file);
  if(data?.identity!==expected?.identity || data?.hash!==expected?.hash ||
      data && (data.links!==1n || data.mode!==expected.mode)) throw conflict();
}

async function checkLinks(stage) {
  const probe=path.join(stage,'probe'),copy=path.join(stage,'probe-link');
  await fs.writeFile(probe,'',{flag:'wx'});
  try {
    await fs.link(probe,copy);
    await fs.unlink(copy);
  } catch {
    throw new Error('目标工作区无法建立安全回退所需的硬链接。');
  } finally {await fs.unlink(probe);}
}

async function write(root,stage,operation,created,assertActive) {
  const {file,before,next,backup,pending}=operation;
  const destination=path.join(root,file);
  await parents(root,file,created,assertActive);
  await verify(root,file,before);
  if(before) {
    assertActive?.();
    await fs.rename(destination,path.join(stage,backup));
    operation.moved=true;
    await verify(stage,backup,before);
  }
  if(next.content!==null) {
    await verify(stage,pending,operation.prepared);
    await verify(root,file,null);
    assertActive?.();
    await fs.link(path.join(stage,pending),destination);
    operation.installed=true;
    await fs.unlink(path.join(stage,pending));
    operation.staged=false;
  }
  await verify(root,file,operation.prepared);
}

async function undo(root,stage,operation) {
  const {file,before,backup,pending}=operation;
  const destination=path.join(root,file);
  if(operation.installed) {
    if(operation.staged) {
      await fs.unlink(path.join(stage,pending));
      operation.staged=false;
    }
    await verify(root,file,operation.prepared);
    await fs.rename(destination,path.join(stage,pending));
    operation.staged=true;
    await verify(stage,pending,operation.prepared);
  }
  if(operation.moved) {
    await verify(stage,backup,before);
    await verify(root,file,null);
    await fs.link(path.join(stage,backup),destination);
    await fs.unlink(path.join(stage,backup));
    operation.moved=false;
    await verify(root,file,before);
  }
}

async function apply(root,snapshot,operations,verifyResult,journal,assertActive) {
  await rootIdentity(root,snapshot.identity);
  assertActive?.();
  const stage=await fs.mkdtemp(path.join(root,'.agentdeck-relay-'));
  const stageId=await directory(stage),created=[];
  const guard=async()=>{
    await rootIdentity(root,snapshot.identity);
    await directory(stage,stageId);
  };
  let committed=false,needsRecovery=false;
  try {
    assertActive?.();
    journal?.checkpoint('preparing',stage,stageId,snapshot,operations);
    await checkLinks(stage);
    for(const [index,operation] of operations.entries()) {
      operation.backup=index+'.old';
      operation.pending=index+'.new';
      if(operation.next.content===null) continue;
      await guard();
      assertActive?.();
      const handle=await fs.open(path.join(stage,operation.pending),'wx',operation.mode);
      operation.staged=true;
      try {
        await handle.writeFile(Buffer.from(operation.next.content,'base64'));
        await handle.sync();
      } finally {await handle.close();}
      operation.prepared=await workspace.readRegular(stage,operation.pending);
      if(operation.prepared?.hash!==operation.next.sha256 || operation.prepared.links!==1n) throw conflict();
    }
    assertActive?.();
    journal?.checkpoint('applying',stage,stageId,snapshot,operations);
    for(const operation of operations) {
      await guard();
      await write(root,stage,operation,created,assertActive);
      assertActive?.();
    }
    await verifyResult(path.basename(stage));
    for(const operation of operations) {
      await verify(root,operation.file,operation.prepared);
      if(operation.moved) await verify(stage,operation.backup,operation.before);
    }
    assertActive?.();
    journal?.checkpoint('committed',stage,stageId,snapshot,operations);
    committed=true;
  } catch(error) {
    // Losing authorization stops forward work. The original directory and
    // file checks still apply during rollback, which must be allowed to finish.
    const failures=[];
    for(const operation of operations.slice().reverse()) {
      if(!operation.moved && !operation.installed) continue;
      try {
        await guard();
        await undo(root,stage,operation);
      } catch(failure) {failures.push(failure);}
    }
    for(const item of created.reverse()) {
      try {
        await guard();
        await directory(item.folder,item.identity);
        await fs.rmdir(item.folder);
      } catch(failure) {failures.push(failure);}
    }
    if(failures.length) {
      needsRecovery=true;
      throw new AggregateError([error,...failures],'交接回退遇到并发改动，请保留并核对 '+path.basename(stage));
    }
    throw error;
  } finally {
    if(!needsRecovery) {
      await guard();
      for(const operation of operations) {
        if(operation.staged) await fs.unlink(path.join(stage,operation.pending));
        if(committed && operation.moved) await fs.unlink(path.join(stage,operation.backup));
      }
      await fs.rmdir(stage);
      journal?.clear();
    }
  }
}

module.exports={apply};
