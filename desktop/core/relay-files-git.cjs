'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {execFile}=require('node:child_process');
const {developmentWorkspace:workspace}=require('./proposal-workspace.cjs');

const maxFile=1024*1024,maxTotal=4*maxFile,maxFiles=160;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const oidPattern=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const confidential=/(?:^|[._-])(?:env|credentials?|secrets?|passw(?:or)?ds?|tokens?|auth|oauth2?|keys?|private[-_]?keys?|api[-_]?keys?|service[-_]?accounts?|kubeconfig|keystore|keyrings?|id_(?:rsa|dsa|ecdsa|ed25519))([._-]|$)|\.(?:pem|pfx|p12|jks|kdbx?|crt|cer|der|sqlite3?|db|gpg|pgp)$|firebase[-_]?adminsdk|serviceaccountkey/i;
const localOnly=/^(?:\.ssh|\.aws|\.gnupg|\.kube|\.docker|\.npmrc|\.yarnrc.*|\.pypirc|\.netrc|_netrc|\.gitconfig|\.git-credentials|\.config|\.agentdeck.*|node_modules|\.venv|__pycache__)$/i;
const sensitiveValue=/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:^|[^\w-])(?:(?:[\w-]{1,64}[_-])?(?:cookie|set-cookie|api[-_]?key|private[-_]?key|secret(?:[-_]?access[-_]?key)?|client[-_]?secret|(?:access[-_]?|refresh[-_]?|id[-_]?)?token|passw(?:or)?d|authorization)|密码|密钥)(?:\\?["'])?\s*[:=：]\s*(?:\\?["'])?[^\s"'$]{4,}|\b(?:bearer\s+|sk-|gh[pousr]_|github_pat_|xox[baprs]-)[a-z0-9_.-]{12,}|AKIA[A-Z0-9]{16}|:\/\/[^/\s:@]+:[^/\s@]+@/i;
const blocked=file=>file.split('/').some(part=>confidential.test(part) || localOnly.test(part));
const fold=name=>name.normalize('NFC').toUpperCase();

function safePath(file) {
  if(typeof file!=='string' || file.length>512 || !file.isWellFormed() ||
      workspace.safeRelative(file).split('/').some(part=>part!==part.trim() || part.length>255 ||
        /^\.git$|~\d|[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]|^(?:con|prn|aux|nul|conin\$|conout\$|com[¹²³0-9]|lpt[¹²³0-9]) *(?:\.|$)/iu.test(part)))
    throw new Error('交接包包含不安全的路径。');
  return file;
}

function checkNames(names) {
  const seen=new Map();
  for(const file of names) {
    let current='';
    for(const part of safePath(file).split('/')) {
      current=current?current+'/'+part:part;
      const key=fold(current),prior=seen.get(key);
      if(prior && (prior!==current || current===file || names.has(current)))
        throw new Error('交接路径存在大小写、文件或目录冲突。');
      seen.set(key,current);
    }
  }
}

function entry(file,action,bytes) {
  if(blocked(safePath(file))) throw new Error('不能交接敏感文件或本机配置。');
  if(!bytes) return {path:file,action,size:0,sha256:null,content:null};
  if(bytes.length>maxFile) throw new Error('交接文件超过 1 MiB 限制。');
  if(workspace.containsCredentials(file,bytes,true) || sensitiveValue.test(bytes.toString('utf8')) ||
      bytes.includes(0) && sensitiveValue.test(bytes.toString('utf16le')))
    throw new Error('交接内容可能含有密钥或凭据，已停止。');
  return {path:file,action,size:bytes.length,sha256:sha(bytes),content:bytes.toString('base64')};
}

function git(root,args,input,allowMissing=false,limit=8*maxFile) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',GIT_NO_LAZY_FETCH:'1'});
  const options=['--no-optional-locks','--no-replace-objects','-c','core.fsmonitor=false','-c','core.untrackedCache=false',
    '-c','core.hooksPath=/dev/null','-C',root];
  return new Promise((resolve,reject)=>{
    const child=execFile('git',[...options,...args],{cwd:__dirname,env,encoding:'buffer',timeout:15000,
      maxBuffer:limit,windowsHide:true},(error,stdout)=>{
      if(error && !(allowMissing && error.code===1)) reject(new Error('无法只读核对 Git 工作区或基线。'));
      else resolve(stdout);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(input);
  });
}

function records(bytes) {
  const value=bytes.toString('utf8');
  if(!Buffer.from(value).equals(bytes)) throw new Error('Git 路径必须使用 UTF-8。');
  return value.split('\0').filter(Boolean);
}

async function rootIdentity(root,expected) {
  if(typeof root!=='string' || !path.isAbsolute(root) || process.platform==='win32' && !/^[a-z]:[\\/]/i.test(root))
    throw new Error('交接需要本机 Git 项目绝对路径。');
  const stat=await workspace.statAt(root);
  if(!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(root,await fs.realpath(root)) ||
      expected && workspace.identity(stat)!==expected) throw new Error('项目目录包含链接或已被替换。');
  const marker=await workspace.statAt(path.join(root,'.git'));
  if(!marker || marker.isSymbolicLink()) throw new Error('请选择 Git 工作区根目录，不能使用链接。');
  return workspace.identity(stat);
}

async function head(root) {
  const [folder,base]=(await git(root,['rev-parse','--show-toplevel','--verify','HEAD^{commit}'])).toString().trimEnd().split(/\r?\n/);
  if(!oidPattern.test(base) || path.relative(root,folder)) throw new Error('Git 工作区根目录或 HEAD 基线无效。');
  return base;
}

function parseInventory(tree,index,stage) {
  const tracked=new Map(),staged=new Map(),names=new Set();
  for(const line of records(tree)) {
    const match=/^(100644|100755) blob ([a-f0-9]+)\t(.+)$/u.exec(line);
    if(!match) throw new Error('不支持链接、子模块或异常 Git 路径。');
    const [,mode,hash,file]=match;
    tracked.set(file,{mode,hash});
    names.add(file);
  }
  for(const line of records(index)) {
    if(line.startsWith('? ')) {
      const file=line.slice(2);
      if(!stage || !file.startsWith(stage+'/')) names.add(file);
      continue;
    }
    const match=/^H (100644|100755) ([a-f0-9]+) 0\t(.+)$/u.exec(line);
    if(!match) throw new Error('Git 索引存在合并冲突、链接或稀疏路径。');
    const [,mode,hash,file]=match;
    names.add(file);
    staged.set(file,{mode,hash});
  }
  if(names.size>8000) throw new Error('交接工作区超过 8000 个文件。');
  checkNames(names);
  return {tracked,staged,names};
}

async function checkIgnored(root,paths) {
  if(!paths.length) return;
  const ignored=await git(root,['check-ignore','--no-index','--stdin','-z'],paths.join('\0')+'\0',true);
  if(ignored.length) throw new Error('交接路径包含 Git 忽略文件。');
}

function blobHash(bytes,base) {
  return createHash(base.length===40?'sha1':'sha256').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
}

async function checkoutCrlf(root,paths) {
  const result=new Set();
  if(!paths.length) return result;
  const [settings,attrs]=await Promise.all([
    git(root,['config','--get','--default','false','core.autocrlf']),
    git(root,['check-attr','-z','--stdin','text','eol'],paths.join('\0')+'\0'),
  ]);
  const automatic=/^(true|yes|on|1)$/i.test(settings.toString().trim());
  const parts=records(attrs);
  for(let offset=0;offset<parts.length;offset+=6) {
    const [file,,text,,eol]=parts.slice(offset,offset+6);
    if(text!=='unset' && (eol==='crlf' || eol!=='lf' && automatic)) result.add(file);
  }
  return result;
}

async function inventory(root,expected,stage) {
  const identity=await rootIdentity(root,expected);
  if((await fs.readdir(root)).some(name=>name!==stage && /^\.agentdeck-(?:relay|apply)-/i.test(name)))
    throw new Error('项目有尚未完成或待恢复的文件交接，请先核对临时目录。');
  const base=await head(root);
  const [tree,index]=await Promise.all([
    git(root,['ls-tree','-rz',base]),
    git(root,['ls-files','-t','--stage','--others','--exclude-standard','-z']),
  ]);
  const {tracked,staged,names}=parseInventory(tree,index,stage);
  return {identity,base,tracked,staged,names,indexHash:sha(JSON.stringify([...staged]))};
}

async function scan(root,expected,stage,watch=new Set()) {
  const {identity,base,tracked,staged,names,indexHash}=await inventory(root,expected,stage);
  const files=[],versions=new Map(),normalized=new Map();
  const stagedChanges=new Set();
  let total=0,scanned=0,excluded=0;
  function changed(file,data) {
    files.push(entry(file,!data?'delete':tracked.has(file)?'modify':'add',data?.bytes));
    if(files.length>maxFiles || (total+=data?.bytes.length || 0)>maxTotal)
      throw new Error('交接改动超过 160 个文件或 4 MiB。');
  }
  for(const file of [...names].sort()) {
    if(blocked(file)) {excluded++;continue;}
    const original=tracked.get(file),cached=staged.get(file);
    if(original?.hash!==cached?.hash || original?.mode!==cached?.mode) stagedChanges.add(file);
    const data=await workspace.readRegular(root,file);
    if(data && data.links!==1n) throw new Error('交接文件存在硬链接。');
    if(watch.has(file)) versions.set(file,data);
    if((scanned+=data?.bytes.length || 0)>256*maxFile) throw new Error('工作区核对超过 256 MiB 限制。');
    if(!original && !data) continue;
    if(original && data) {
      if(blobHash(data.bytes,base)===original.hash) continue;
      if(data.bytes.includes('\r\n') && !data.bytes.includes(0) &&
          blobHash(Buffer.from(data.bytes.toString('latin1').replaceAll('\r\n','\n'),'latin1'),base)===original.hash) {
        normalized.set(file,data);
        continue;
      }
    }
    changed(file,data);
  }
  const clean=await checkoutCrlf(root,[...normalized.keys()]);
  for(const [file,data] of normalized) if(!clean.has(file)) changed(file,data);
  files.sort((left,right)=>left.path<right.path?-1:1);
  await checkIgnored(root,files.map(item=>item.path));
  if(base!==await head(root)) throw new Error('Git HEAD 基线已变化。');
  await rootIdentity(root,identity);
  return {base,files,tracked,names,stagedChanges,indexHash,identity,versions,excluded};
}

async function originals(root,snapshot,paths) {
  const result=new Map();
  if(!paths.length) return result;
  const hashes=paths.map(file=>snapshot.tracked.get(file).hash);
  const [raw,crlf]=await Promise.all([
    git(root,['cat-file','--batch'],hashes.join('\n')+'\n',false,maxTotal+maxFiles*100),
    checkoutCrlf(root,paths),
  ]);
  let offset=0;
  for(const [index,file] of paths.entries()) {
    const end=raw.indexOf(10,offset);
    const [hash,type,size]=raw.toString('ascii',offset,end).split(' ');
    let bytes=raw.subarray(end+1,end+1+Number(size));
    offset=end+2+bytes.length;
    if(type!=='blob' || hash!==hashes[index] || blobHash(bytes,snapshot.base)!==hash)
      throw new Error('无法核验原始 Git 文件。');
    if(crlf.has(file) && !bytes.includes(0) && !bytes.includes('\r\n'))
      bytes=Buffer.from(bytes.toString('latin1').replaceAll('\n','\r\n'),'latin1');
    result.set(file,entry(file,'modify',bytes));
  }
  return result;
}

module.exports={maxFile,maxTotal,maxFiles,sha,oidPattern,sensitiveValue,entry,checkNames,rootIdentity,inventory,scan,checkIgnored,originals,blobHash};
