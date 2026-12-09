'use strict';
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const {createHash}=require('node:crypto');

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

// Capture only eligible project text files, independently of CLI reports.
const skipDirs = new Set(['node_modules','build','dist','target','vendor','coverage','out','bin','obj','__pycache__','venv']);
const textExtension = /\.(?:[cm]?[jt]sx?|json|css|scss|html?|md|txt|py|go|rs|tsx|java|c|cc|cpp|h|hpp|cs|toml|ya?ml|xml|sql|vue|svelte|sh|kt|dart|rb|php|swift)$/i;
async function capture(root) {
  const files = new Map();
  const hashes=new Map();
  const omitted=new Set();
  let bytes = 0, count = 0, complete = true;
  async function walk(dir) {
    let entries;
    try { entries=await fsp.readdir(dir,{withFileTypes:true}); } catch { complete=false; return; }
    for (const entry of entries) {
      if (++count>2600 || bytes>7*1024*1024) {complete=false;return;}
      if (entry.name.startsWith('.') || entry.isSymbolicLink() || /(?:credentials?|secrets?|tokens?|private[-_]?key)(?:[._-]|$)/i.test(entry.name)) continue;
      const absolute=path.join(dir,entry.name);
      if (entry.isDirectory()) { if (!skipDirs.has(entry.name)) await walk(absolute); continue; }
      if (!entry.isFile() || !textExtension.test(entry.name)) continue;
      const file=path.relative(root,absolute).split(path.sep).join('/');
      try {
        const stat = await fsp.stat(absolute);
        if (stat.size>150*1024) {omitted.add(file);continue;}
        const data = await fsp.readFile(absolute);
        if (data.length>150*1024 || data.includes(0)) {omitted.add(file);continue;}
        bytes+=data.length;
        files.set(file,data.toString('utf8'));
        hashes.set(file,createHash('sha256').update(data).digest('hex'));
      } catch { complete=false; }
    }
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
    const prev=a.files.get(name), next=b.files.get(name);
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

module.exports={directory, ensureSample, within, capture, differences,trackChanges};

