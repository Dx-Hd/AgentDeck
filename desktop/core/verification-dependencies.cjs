'use strict';

const fs=require('node:fs/promises');
const {constants}=require('node:fs');
const path=require('node:path');
const {within}=require('./workspace.cjs');

async function installedRoots(destination) {
  const folders=[''],roots=['node_modules'];
  for(let index=0;index<folders.length;index++) {
    const folder=folders[index];
    const entries=await fs.readdir(path.join(destination,folder),{withFileTypes:true});
    if(folder && entries.some(entry=>entry.isFile() && entry.name==='package.json')) roots.push(path.join(folder,'node_modules'));
    for(const entry of entries) if(entry.isDirectory() && entry.name!=='node_modules') folders.push(path.join(folder,entry.name));
  }
  return roots;
}

async function copyInstalledDependencies(project,destination,signal) {
  const [original,scratch]=await Promise.all([fs.realpath(project),fs.realpath(destination)]);
  if(within(original,scratch) || within(scratch,original)) throw new Error('项目与验证副本目录必须独立。');
  const result={files:0,links:0};
  const directories=[],links=[];
  for(const rel of await installedRoots(scratch)) {
    signal?.throwIfAborted();
    let info;
    try {info=await fs.lstat(path.join(original,rel));}
    catch(error) {if(error.code==='ENOENT') continue;throw error;}
    if(info.isSymbolicLink()) links.push(rel);
    else if(info.isDirectory()) directories.push(rel);
    else throw new Error('依赖目录类型无效：'+rel);
  }
  const copyFile=async rel=>{
    signal?.throwIfAborted();
    const source=path.join(original,rel);
    if(path.relative(source,await fs.realpath(source))) throw new Error('复制期间依赖文件的位置发生变化：'+rel);
    await fs.copyFile(source,path.join(scratch,rel),constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    result.files++;
  };
  for(let index=0;index<directories.length;index++) {
    signal?.throwIfAborted();
    const rel=directories[index],source=path.join(original,rel);
    if(path.relative(source,await fs.realpath(source))) throw new Error('复制期间依赖目录的位置发生变化：'+rel);
    await fs.mkdir(path.join(scratch,rel));
    const entries=await fs.readdir(source,{withFileTypes:true}),files=[];
    for(const entry of entries) {
      const child=path.join(rel,entry.name);
      if(entry.isSymbolicLink()) links.push(child);
      else if(entry.isDirectory()) directories.push(child);
      else if(entry.isFile()) files.push(child);
      else throw new Error('项目依赖中含有无法独立复制的条目：'+child);
    }
    for(let start=0;start<files.length;start+=24) {
      const batch=await Promise.allSettled(files.slice(start,start+24).map(copyFile));
      const failed=batch.find(item=>item.status==='rejected');
      if(failed) throw failed.reason;
    }
  }
  for(const rel of links) {
    signal?.throwIfAborted();
    const source=await fs.realpath(path.join(original,rel));
    if(!within(original,source) || source===original) throw new Error('依赖链接指向项目外，无法在独立副本中运行：'+rel);
    const target=path.join(scratch,path.relative(original,source)),link=path.join(scratch,rel);
    let targetInfo;
    try {targetInfo=await fs.stat(target);}
    catch(error) {if(error.code==='ENOENT') throw new Error('依赖链接的目标不在验证副本中：'+rel);throw error;}
    const dir=targetInfo.isDirectory(),windows=process.platform==='win32';
    try {await fs.symlink(windows && dir?target:path.relative(path.dirname(link),target),link,dir?(windows?'junction':'dir'):'file');}
    catch(error) {
      if(!windows || dir || !['EPERM','EACCES'].includes(error.code)) throw error;
      await fs.copyFile(target,link,constants.COPYFILE_EXCL);
    }
    result.links++;
  }
  return result;
}

module.exports={copyInstalledDependencies};
