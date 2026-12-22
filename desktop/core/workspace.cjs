'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const {createHash}=require('node:crypto');
const {stamp}=require('./file-identity.cjs');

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
const textExtension = /\.(?:[cm]?[jt]sx?|json|css|scss|html?|md|txt|py|go|rs|tsx|java|c|cc|cpp|h|hpp|cs|toml|ya?ml|xml|sql|vue|svelte|sh|kt|dart|rb|php|swift)$/i;
const textLimit=150*1024, captureLimit=7*1024*1024;
async function readText(absolute) {
  const stat=await fsp.lstat(absolute,{bigint:true});
  if(!stat.isFile() || path.relative(absolute,await fsp.realpath(absolute))) throw new Error('项目文件位置已变化。');
  if(stat.size>BigInt(textLimit)) return null;
  const result=await readVersionedFile(absolute,stat,{contents:true});
  if(stamp(await fsp.lstat(absolute,{bigint:true}))!==stamp(stat)) throw new Error('项目文件已被替换。');
  return result.bytes.includes(0)?null:result;
}

// The engine compares two captures within one write attempt. Reuse only bytes
// that have been read and verified again. Ordinary callers still get strings.
async function capture(root,{deferDecode=false,previous}={}) {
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
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || /(?:credentials?|secrets?|tokens?|private[-_]?key)(?:[._-]|$)/i.test(entry.name)) continue;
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

