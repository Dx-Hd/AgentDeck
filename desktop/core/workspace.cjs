'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const {createHash}=require('node:crypto');
const {execFile, spawn}=require('node:child_process');
const {promisify}=require('node:util');
const {stamp}=require('./file-identity.cjs');
const execFileAsync=promisify(execFile);

async function directory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('请选择本机项目文件夹。');
  const real = await fsp.realpath(value);
  if (!(await fsp.stat(real)).isDirectory()) throw new Error('项目路径不是文件夹。');
  return real;
}

function ensureSample(parent, template) {
  fs.mkdirSync(parent, {recursive:true});
  for (let index = 1; index < 100; index += 1) {
    const dest = path.join(parent, index === 1 ? '示例商城' : '示例商城-'+index);
    const marker = path.join(dest, '.agentdeck-sample');
    if (fs.existsSync(marker)) return fs.realpathSync(dest);
    try { fs.mkdirSync(dest); } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    for (const name of ['index.html', 'search.js', 'search.test.cjs']) fs.copyFileSync(path.join(template,name),path.join(dest,name),fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(marker,'AgentDeck example workspace, version 1\n',{flag:'wx'});
    return fs.realpathSync(dest);
  }
  throw new Error('无法创建试用项目，请选择其他目录。');
}

function within(root, target) {
  const relative = path.relative(root, target);
  return relative !== '..' && !relative.startsWith('..'+path.sep) && !path.isAbsolute(relative);
}

// The picker inserts Markdown references only. Check both the displayed path
// and the resolved target, including junctions under a Windows project.
async function projectFileReferences(root, files) {
  return Promise.all(files.map(async file=>{
    if(!within(root,file) || !within(root,await fsp.realpath(file)) || !(await fsp.stat(file)).isFile())
      throw new Error('请选择当前项目文件夹中的文件。');
    const relative=path.relative(root,file).split(path.sep).join('/');
    if(/[\x60\r\n]/.test(relative)) throw new Error('文件名含反引号或换行，无法插入引用。');
    return relative;
  }));
}

// Both callers set a size budget before opening the file. Only text capture
// keeps the contents. Verification hashes large files in bounded chunks.
async function readVersionedFile(absolute,stat,{contents=false,signal}={}) {
  const expected=stamp(stat);
  const handle=await fsp.open(absolute,'r');
  try {
    const check=async()=>{
      signal?.throwIfAborted();
      if(stamp(await handle.stat({bigint:true}))!==expected) throw new Error('文件在核验期间发生变化。');
    };
    await check();
    const size=Number(stat.size);
    const buffer=Buffer.allocUnsafe(contents?size:Math.min(size,64*1024));
    const hash=createHash('sha256');
    for(let position=0;position<size;) {
      signal?.throwIfAborted();
      const offset=contents?position:0;
      const {bytesRead}=await handle.read(buffer,offset,Math.min(buffer.length,size-position),position);
      if(!bytesRead) throw new Error('无法读取完整的项目文件。');
      hash.update(buffer.subarray(offset,offset+bytesRead));
      position+=bytesRead;
    }
    await check();
    return {hash:hash.digest('hex'),bytes:contents?buffer:undefined};
  } finally {await handle.close();}
}

// Capture only eligible project text files, independently of CLI reports.
const skipDirs = new Set(['node_modules','build','dist','target','vendor','coverage','out','bin','obj','__pycache__','venv']);
const secretName = /(?:credentials?|secrets?|tokens?|private[-_]?key)(?:[._-]|$)/i;
const textExtension = /\.(?:[cm]?[jt]sx?|json|css|scss|html?|md|txt|py|go|rs|tsx|java|c|cc|cpp|h|hpp|cs|toml|ya?ml|xml|sql|vue|svelte|sh|kt|dart|rb|php|swift)$/i;
const textLimit=150*1024, captureLimit=7*1024*1024;
const isEligibleRel=rel=>{
  if(!rel || rel.includes('\0') || rel.includes('\\') || path.isAbsolute(rel)) return false;
  const parts=rel.split('/');
  if(parts.some(p=>!p || p==='.' || p==='..' || p.startsWith('.') || secretName.test(p))) return false;
  if(parts.slice(0,-1).some(p=>skipDirs.has(p))) return false;
  return textExtension.test(parts.at(-1));
};
function parsePorcelainZ(buf) {
  const entries=new Map();
  let pos=0;
  while(pos<buf.length) {
    const end=buf.indexOf(0,pos);
    if(end===-1) break;
    const raw=buf.subarray(pos,end).toString('utf8');
    pos=end+1;
    if(raw.length<4) continue;
    const x=raw[0], y=raw[1], rel=raw.slice(3);
    if(x==='!' && y==='!') continue;
    const tracked=!(x==='?' && y==='?');
    if(isEligibleRel(rel)) entries.set(rel,entries.get(rel) || tracked);
    if(x==='R' || x==='C' || y==='R' || y==='C') {
      const oldEnd=buf.indexOf(0,pos);
      if(oldEnd===-1) break;
      const oldRel=buf.subarray(pos,oldEnd).toString('utf8');
      pos=oldEnd+1;
      if(isEligibleRel(oldRel)) entries.set(oldRel,true);
    }
  }
  return entries;
}
function readGitHeadBatch(root,rels) {
  if(rels.some(rel=>/[\r\n]/.test(rel))) return Promise.resolve(null);
  return new Promise(resolve=>{
    const child=spawn('git',['--no-optional-locks','-C',root,'cat-file','--batch'],{
      windowsHide:true,stdio:['pipe','pipe','ignore'],
    });
    const chunks=[];
    let total=0,settled=false;
    const finish=value=>{if(!settled){settled=true;resolve(value);}};
    const timer=setTimeout(()=>{try{child.kill();}catch{}finish(null);},5000);
    child.stdout.on('data',chunk=>{
      total+=chunk.length;
      if(total>64*1024*1024){try{child.kill();}catch{}finish(null);return;}
      chunks.push(chunk);
    });
    child.once('error',()=>{clearTimeout(timer);finish(null);});
    child.once('close',code=>{
      clearTimeout(timer);
      if(code!==0){finish(null);return;}
      const out=Buffer.concat(chunks);
      const result=new Map();
      let pos=0;
      for(const rel of rels) {
        const nl=out.indexOf(10,pos);
        if(nl===-1){finish(null);return;}
        const header=out.subarray(pos,nl).toString('utf8');
        pos=nl+1;
        if(header.endsWith(' missing')){result.set(rel,null);continue;}
        const parts=header.split(' ');
        const type=parts[1], size=Number(parts[2]);
        if(!Number.isSafeInteger(size) || size<0 || pos+size>out.length){finish(null);return;}
        const body=out.subarray(pos,pos+size);
        pos+=size;
        if(out[pos]===10) pos++;
        if(type!=='blob' || size>textLimit || body.includes(0)) result.set(rel,'omitted');
        else {
          const copy=Buffer.from(body);
          result.set(rel,{bytes:copy,hash:createHash('sha256').update(copy).digest('hex')});
        }
      }
      finish(result);
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(rels.map(rel=>'HEAD:'+rel+'\n').join(''));
  });
}
async function readText(absolute) {
  const stat=await fsp.lstat(absolute,{bigint:true});
  if(!stat.isFile() || path.relative(absolute,await fsp.realpath(absolute))) throw new Error('项目文件位置已变化。');
  if(stat.size>BigInt(textLimit)) return null;
  const result=await readVersionedFile(absolute,stat,{contents:true});
  if(stamp(await fsp.lstat(absolute,{bigint:true}))!==stamp(stat)) throw new Error('项目文件已被替换。');
  return result.bytes.includes(0)?null:result;
}
async function runBounded(items,limit,fn) {
  const out=new Array(items.length);
  let next=0;
  const workers=Array.from({length:Math.min(limit,items.length)},async()=>{
    while(next<items.length) {
      const idx=next++;
      try { out[idx]={status:'fulfilled',value:await fn(items[idx],idx)}; }
      catch(reason) { out[idx]={status:'rejected',reason}; }
    }
  });
  await Promise.all(workers);
  return out;
}
async function captureGit(root,{deferDecode=false,previous}={}) {
  let gitStat;
  try { gitStat=await fsp.lstat(path.join(root,'.git')); } catch { return null; }
  if(!gitStat.isDirectory() || gitStat.isSymbolicLink()) return null;
  let stdout;
  try {
    ({stdout}=await execFileAsync('git',['--no-optional-locks','-C',root,'status','--porcelain=v1','-z','-uall'],{
      windowsHide:true,maxBuffer:16*1024*1024,timeout:5000,encoding:'buffer',
    }));
  } catch { return null; }
  const dirtyMap=parsePorcelainZ(stdout);
  const inspectSet=new Set(dirtyMap.keys());
  if(previous?.gitMode && previous.gitDirty) {
    for(const file of previous.gitDirty) inspectSet.add(file);
  }
  const ordered=[...inspectSet].sort();
  if(previous?.gitMode) {
    const needHead=[];
    for(const [rel,tracked] of dirtyMap) {
      if(tracked && !previous.files.has(rel) && !previous.hashes.has(rel) && !previous.omitted.has(rel)) {
        needHead.push(rel);
      }
    }
    if(needHead.length) {
      const headMap=await readGitHeadBatch(root,needHead);
      if(!headMap) return null;
      for(const [rel,info] of headMap) {
        if(info===null) continue;
        if(info==='omitted') previous.omitted.add(rel);
        else {
          previous.files.set(rel,previous.deferDecode?info.bytes:info.bytes.toString('utf8'));
          previous.hashes.set(rel,info.hash);
        }
      }
    }
  }
  const files=new Map(), hashes=new Map(), omitted=new Set();
  let bytes=0, complete=true;
  if(ordered.length>2600) complete=false;
  const targets=ordered.slice(0,2600);
  const results=await runBounded(targets,16,async file=>{
    const absolute=path.join(root,file);
    let stat;
    try { stat=await fsp.lstat(absolute,{bigint:true}); }
    catch(error) { if(error.code==='ENOENT') return {deleted:true}; throw error; }
    if(stat.isSymbolicLink() || !stat.isFile()) return {deleted:true};
    if(path.relative(absolute,await fsp.realpath(absolute))) throw new Error('项目文件位置已变化。');
    const currentStamp=stamp(stat);
    if(stat.size>BigInt(textLimit)) return {omitted:true};
    const res=await readVersionedFile(absolute,stat,{contents:true});
    if(stamp(await fsp.lstat(absolute,{bigint:true}))!==currentStamp) throw new Error('项目文件已被替换。');
    return res.bytes.includes(0)?{omitted:true}:res;
  });
  for(const [i,row] of results.entries()) {
    const file=targets[i];
    if(row.status==='rejected') { complete=false; continue; }
    const val=row.value;
    if(val.deleted) continue;
    if(val.omitted) { omitted.add(file); continue; }
    const raw=val.bytes;
    if(bytes+raw.length>captureLimit && files.size>0) { complete=false; continue; }
    bytes+=raw.length;
    const prior=previous?.files.get(file);
    const same=deferDecode && Buffer.isBuffer(prior) && prior.equals(raw);
    files.set(file,deferDecode?(same?prior:raw):raw.toString('utf8'));
    hashes.set(file,val.hash);
  }
  return {files,hashes,complete,omitted,gitMode:true,gitDirty:new Set(dirtyMap.keys()),deferDecode};
}

// The engine compares two captures within one write attempt. Reuse only bytes
// that have been read and verified again. Ordinary callers still get strings.
async function capture(root,{deferDecode=false,previous}={}) {
  if(!previous || previous.gitMode) {
    const gitResult=await captureGit(root,{deferDecode,previous});
    if(gitResult) return gitResult;
    if(previous?.gitMode) return capture(root,{deferDecode});
  }
  const files = new Map();
  const hashes=new Map();
  const omitted=new Set();
  let bytes = 0, count = 0, complete = true;
  async function walk(dir) {
    let entries;
    try { entries=await fsp.readdir(dir,{withFileTypes:true}); } catch { complete=false; return; }
    const pending=[];
    async function flush() {
      if(!pending.length) return;
      // Consume results in directory order, even when reads finish out of order.
      const results=await Promise.allSettled(pending.map(readText));
      for(const [i,row] of results.entries()) {
        if(row.status==='rejected') {complete=false;continue;}
        const file=path.relative(root,pending[i]).split(path.sep).join('/');
        if(!row.value) {omitted.add(file);continue;}
        bytes+=row.value.bytes.length;
        const prior=previous?.files.get(file);
        const data=row.value.bytes;
        const same=deferDecode && Buffer.isBuffer(prior) && prior.equals(data);
        files.set(file,deferDecode?(same?prior:data):data.toString('utf8'));
        hashes.set(file,row.value.hash);
      }
      pending.length=0;
    }
    for (const entry of entries) {
      if (++count>2600 || bytes>captureLimit) {complete=false;break;}
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || secretName.test(entry.name)) continue;
      const absolute=path.join(dir,entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) {await flush();await walk(absolute);}
        continue;
      }
      if (!entry.isFile() || !textExtension.test(entry.name)) continue;
      pending.push(absolute);
      // One final file may cross the existing cutoff. Never start another
      // read past that point, even if all pending files reach the text limit.
      if(pending.length===8 || bytes+pending.length*textLimit>captureLimit) await flush();
    }
    await flush();
  }
  await walk(root);
  return {files,hashes,complete,omitted};
}

function differences(a,b) {
  const files=[], parts=[];
  let excerpt=false;
  const names = new Set([...a.files.keys(), ...b.files.keys()]);
  for (const name of names) {
    if (a.omitted?.has(name) || b.omitted?.has(name)) continue;
    if ((!a.files.has(name) && !a.complete) || (!b.files.has(name) && !b.complete)) continue;
    const from=a.files.get(name), to=b.files.get(name);
    if(from===to) continue;
    // Distinct malformed UTF-8 sequences may decode to the same text. Keep
    // the display comparison separate from trackChanges' exact byte hashes.
    const prev=from?.toString('utf8'), next=to?.toString('utf8');
    if (prev===next) continue;
    files.push(name);
    if (parts.length>=14) {excerpt=true;continue;}
    const before=prev===undefined?[]:prev.split(/\r?\n/), after=next===undefined?[]:next.split(/\r?\n/);
    let start=0, oldEnd=before.length, end=after.length;
    while(start<oldEnd && start<end && before[start]===after[start]) start++;
    while(oldEnd>start && end>start && before[oldEnd-1]===after[end-1]) {oldEnd--;end--;}
    const removed=before.slice(start,Math.min(oldEnd,start+55));
    const added=after.slice(start,Math.min(end,start+55));
    const clipped=oldEnd-start>55 || end-start>55 || [...removed,...added].some(line=>line.length>650);
    excerpt ||= clipped || (!removed.length && !added.length);
    parts.push(['--- '+(prev===undefined?'/dev/null':'a/'+name),'+++ '+(next===undefined?'/dev/null':'b/'+name),'@@ 原文件第 '+(start+1)+' 行附近 @@',...removed.map(line=>'-'+line.slice(0,650)),...added.map(line=>'+'+line.slice(0,650)),...(clipped?['… 此处仅显示部分差异。']:[])].join('\n'));
  }
  const diff=parts.join('\n\n');
  return {files,diff:diff.slice(0,42000),excerpt:excerpt || diff.length>42000};
}

function trackChanges(previous,before,after) {
  const result=new Map((previous || []).map(entry=>[entry.file,entry]));
  const names=new Set([...before.hashes.keys(),...after.hashes.keys()]);
  for(const file of names) {
    if(before.omitted?.has(file) || after.omitted?.has(file)) continue;
    if(!before.hashes.has(file) && !before.complete || !after.hashes.has(file) && !after.complete) continue;
    const base=before.hashes.get(file) || null, current=after.hashes.get(file) || null;
    if(base===current) continue;
    const prior=result.get(file);
    const original=prior?prior.before:base;
    const conflict=Boolean(prior && (prior.conflict || prior.after!==base));
    if(original===current && !conflict) result.delete(file);
    else result.set(file,{file,before:original,after:current,...(conflict?{conflict}: {})});
  }
  return [...result.values()];
}

module.exports={directory, ensureSample, within, projectFileReferences, capture, differences,trackChanges,readVersionedFile};

