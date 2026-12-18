'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {within,readVersionedFile}=require('./workspace.cjs');

const git=promisify(execFile);
const cacheDirectories=new Set(['.git','node_modules','node-compile-cache']);
const maxEntries=6000,maxBytes=128n*1024n*1024n;
const batchSize=8;

async function reviewFiles(root,signal) {
  const metadata=await fs.lstat(path.join(root,'.git')).catch(error=>{
    if(error.code==='ENOENT') return null;
    throw error;
  });
  if(metadata) {
    if(metadata.isSymbolicLink()) throw new Error('Git 元数据路径不确定。');
    const env={...process.env,GIT_TERMINAL_PROMPT:'0'};
    for(const name of ['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_CEILING_DIRECTORIES']) delete env[name];
    const {stdout}=await git('git',['--no-optional-locks','-C',root,'ls-files','-z','--cached','--others','--exclude-standard','--deduplicate'],
      {env,windowsHide:true,signal,timeout:5000,maxBuffer:2*1024*1024});
    return stdout.split('\0').filter(name=>name && !name.split('/').some(part=>cacheDirectories.has(part.toLowerCase())));
  }
  const files=[];
  let count=0;
  async function walk(directory) {
    for await(const item of await fs.opendir(directory)) {
      signal?.throwIfAborted();
      if(++count>maxEntries) throw new Error('项目目录项超过校验上限。');
      const absolute=path.join(directory,item.name);
      if(item.isDirectory() && cacheDirectories.has(item.name.toLowerCase())) continue;
      if(item.isDirectory()) await walk(absolute);
      else files.push(path.relative(root,absolute).split(path.sep).join('/'));
    }
  }
  await walk(root);
  return files;
}

function fileVersion(stat) {
  return [stat.dev,stat.ino,stat.mode,stat.size,stat.mtimeNs,stat.ctimeNs].join('/');
}

async function savedReviewWorkspaceKey(root,signal) {
  try {
    signal?.throwIfAborted();
    if(path.relative(root,await fs.realpath(root))) return null;
    const files=(await reviewFiles(root,signal)).sort();
    if(files.length>maxEntries) return null;
    const digest=createHash('sha256'),checked=[];
    let remaining=maxBytes;
    async function inspect(file) {
      signal?.throwIfAborted();
      const absolute=path.resolve(root,file);
      if(!within(root,absolute) || file.endsWith('/') || path.relative(absolute,await fs.realpath(absolute))) return null;
      const stat=await fs.lstat(absolute,{bigint:true});
      if(!stat.isFile() || stat.size>remaining) return null;
      remaining-=stat.size;
      const {hash}=await readVersionedFile(absolute,stat,{signal});
      return {absolute,file,version:fileVersion(stat),hash};
    }
    for(let start=0;start<files.length;start+=batchSize) {
      // Drain every open handle before returning an error or cancellation.
      // Hash in the original sorted order to keep saved receipts compatible.
      const batch=await Promise.allSettled(files.slice(start,start+batchSize).map(inspect));
      for(const result of batch) {
        if(result.status==='rejected' || !result.value) return null;
        const {absolute,file,version,hash}=result.value;
        digest.update(JSON.stringify([file,version,hash]));
        checked.push([absolute,version]);
      }
    }
    if(JSON.stringify((await reviewFiles(root,signal)).sort())!==JSON.stringify(files)) return null;
    for(let start=0;start<checked.length;start+=batchSize) {
      signal?.throwIfAborted();
      const batch=await Promise.allSettled(checked.slice(start,start+batchSize).map(async ([absolute,version])=>
        fileVersion(await fs.lstat(absolute,{bigint:true}))===version));
      if(batch.some(result=>result.status==='rejected' || !result.value)) return null;
    }
    signal?.throwIfAborted();
    return digest.digest('hex');
  } catch {return null;}
}

module.exports={savedReviewWorkspaceKey};
