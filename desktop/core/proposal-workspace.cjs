'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const { within, differences } = require('./workspace.cjs');

const ignoreDirs = new Set(['node_modules','bower_components','vendor','coverage','venv','__pycache__','target','obj','tokens','keyring','keyrings','keystore']);
const sourceTypes = /\.(?:html?|css|s[ac]ss|less|styl|[cm]?[jt]sx?|vue|svelte|astro|json5?|webmanifest|wasm|mdx?|txt|csv|xml|ya?ml|toml|svg|png|jpe?g|gif|webp|avif|ico|bmp|tiff?|woff2?|[ot]tf|eot|mp[34]|webm|og[vga]|m4a|wav|vtt)$/i;
const developmentText=/\.(?:pyi?|pyx|pxd|go|rs|rb|php|java|kt|kts|scala|cs|fs|fsx|c|cc|cpp|cxx|h|hpp|swift|dart|sql|sh|bash|zsh|ps1|psm1|cmd|bat|lua|r|exs?|erl|hrl|zig|clj[cs]?|proto|graphql|gql|prisma|tf|gradle|sln|csproj|fsproj|props|targets|properties|ini|cfg|conf|cmake|mod|sum|lock|gemspec)$/i;
const developmentNames=/^(?:Dockerfile(?:\.[\w.-]+)?|Makefile|CMakeLists\.txt|go\.work(?:\.sum)?|Pipfile|Gemfile|Rakefile|Procfile|Jenkinsfile|LICENSE(?:\.[\w.-]+)?|README|\.editorconfig|\.gitignore|\.gitattributes|\.dockerignore|\.npmignore|\.prettierignore|\.prettierrc(?:\.(?:json|ya?ml|c?js))?|\.eslintrc(?:\.(?:json|ya?ml|c?js))?|\.babelrc(?:\.(?:json|c?js))?|\.nvmrc|\.python-version|\.golangci\.ya?ml)$/i;
const buildDirs=new Set(['dist','build','out','.next','.nuxt','.venv','.pytest_cache','.ruff_cache','.mypy_cache','.gradle','packages-cache','site-packages','dist-packages']);
const confidential = /(?:^|[._-])(?:credentials?|secrets?|passw(?:or)?ds?|private[-_]?keys?|api[-_]?keys?|service[-_]?accounts?|kubeconfig)(?:[._-]|$)|serviceaccountkey|firebase[-_]?adminsdk|^id_(?:rsa|ecdsa|ed25519)(?:\.|$)/i;
const authData = /(?:^|[._-])(?:auth(?:entication)?|oauth2?|tokens?|keys?)(?:[._-]|$)/i;
const maxFile = 64 * 1024 * 1024, maxTotal = 256 * 1024 * 1024, maxEntries = 30000, maxFiles = 8000;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const samePath = (a,b) => path.relative(a,b) === '';
const identity = stat => `${stat.dev}/${stat.ino}`;
const missing = error => error?.code === 'ENOENT';
const ignored = name => name.startsWith('.') || confidential.test(name) || (authData.test(name) && /\.(?:json5?|ya?ml|txt|xml|toml|csv)$/i.test(name));
const excluded=(name,development)=>development && name.startsWith('.') && (developmentNames.test(name) || name==='.github')?false:ignored(name);
const excludedDir=(name,development)=>ignoreDirs.has(name.toLowerCase()) || (development && buildDirs.has(name.toLowerCase()));
const compiledOutput=(file,development)=>development && /(?:^|\/)bin\/(?:debug|release)(?:\/|$)/i.test(file);
const allowedFile=(name,development)=>sourceTypes.test(name) || (development && (developmentText.test(name) || developmentNames.test(name)));
const sorted = values => [...values].sort();
const busy = error => /busy|locked/i.test(error?.message || '');

function validPart(name) {
  return typeof name === 'string' && Boolean(name) && name !== '.' && name !== '..'
    && !/[\\/:<>"|?*\x00-\x1f\x7f]/.test(name) && !/[. ]$/.test(name)
    && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.length > 6000 || !value.split('/').every(validPart)) throw new Error('草稿中出现不安全的相对路径。');
  return value;
}

function assertTracked(value,development=false) {
  const names = safeRelative(value).split('/');
  if (!allowedFile(names.at(-1),development) || names.some(name=>excluded(name,development)) || names.slice(0,-1).some(n=>excludedDir(n,development)) || compiledOutput(value,development)) {
    throw new Error(`文件不属于本次静态项目范围：${value}`);
  }
  return value;
}

async function statAt(file) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (error) { if (missing(error)) return null; throw error; }
}

async function realDirectory(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('请选择绝对路径的本机项目目录。');
  const real = await fs.realpath(value);
  const info = await statAt(real);
  if (!info?.isDirectory()) throw new Error('项目目录不可用。');
  return { root: real, identity: identity(info) };
}

async function prospectiveDirectory(value) {
  let current=value;
  const suffix=[];
  while (!(await statAt(current))) {
    const parent=path.dirname(current);
    if (parent===current) throw new Error('草稿数据目录的上级路径不可用。');
    suffix.unshift(path.basename(current));current=parent;
  }
  return path.join(await fs.realpath(current),...suffix);
}

// Verify each component before accessing it. A missing suffix may be created
// later; a junction or dangling symlink must never masquerade as a missing path.
async function inspect(root, rel) {
  const parts = safeRelative(rel).split('/');
  let current = root;
  for (const [i, part] of parts.entries()) {
    current = path.join(current, part);
    const stat = await statAt(current);
    if (!stat) return null;
    if (stat.isSymbolicLink() || !samePath(current, await fs.realpath(current))) throw new Error(`路径包含链接或目录重定向：${rel}`);
    if (i === parts.length - 1) return stat;
    if (!stat.isDirectory()) throw new Error(`父路径已变成文件：${rel}`);
  }
}

async function readRegular(root, rel) {
  const stat = await inspect(root, rel);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error(`不是可采纳的普通文件：${rel}`);
  if (stat.size > BigInt(maxFile)) throw new Error(`文件超过草稿的单文件 64 MiB 限制：${rel}`);
  const handle = await fs.open(path.join(root, rel), 'r');
  try {
    const first = await handle.stat({ bigint:true });
    if (!first.isFile() || identity(first) !== identity(stat) || first.size !== stat.size) throw new Error(`文件在读取时已变化：${rel}`);
    const bytes = Buffer.alloc(Number(first.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length-offset, offset);
      if (!bytesRead) throw new Error(`文件在读取时已变化：${rel}`);
      offset += bytesRead;
    }
    const last = await handle.stat({ bigint:true }), named = await inspect(root, rel);
    if (!named || identity(named) !== identity(first) || first.size !== last.size || first.mtimeNs !== last.mtimeNs || first.ctimeNs !== last.ctimeNs) throw new Error(`文件在读取时已变化：${rel}`);
    return { hash:sha(bytes), bytes, mode:Number(first.mode & 0o777n), identity:identity(first) };
  } finally { await handle.close(); }
}

const textLimit = 1024*1024;
const textType = /\.(?:html?|css|s[ac]ss|less|styl|[cm]?[jt]sx?|vue|svelte|astro|json5?|webmanifest|mdx?|txt|csv|xml|ya?ml|toml|svg|vtt)$/i;

function asText(file, bytes,development=false) {
  if ((!textType.test(file) && !(development && (developmentText.test(file) || developmentNames.test(path.basename(file))))) || bytes.length>textLimit || bytes.includes(0)) return null;
  const value=bytes.toString('utf8');
  return Buffer.from(value,'utf8').equals(bytes) ? value : null;
}

async function putBlob(dir,data) {
  const blob=path.join(dir,data.hash);
  if (await statAt(blob)) return;
  const temp=path.join(dir,'blob-'+randomUUID()+'.tmp');
  const h=await fs.open(temp,'wx',0o600);
  try {
    try { await h.writeFile(data.bytes); await h.sync(); } finally { await h.close(); }
    await fs.rename(temp,blob);
  } finally { await fs.rm(temp,{force:true}); }
}

async function putText(dir,file,data,development=false) {
  if (data && asText(file,data.bytes,development)!==null) await putBlob(dir,data);
}

async function blobAt(loc,hash) {
  if (!hash) return null;
  if (!/^[a-f\d]{64}$/.test(hash)) throw new Error('草稿的文本基线标识无效。');
  const dir=await checkedFolder(loc.folder,'base-text');
  const data=await readRegular(dir,hash);
  if (data && data.hash!==hash) throw new Error('草稿的文本基线已损坏。');
  return data?.bytes ?? null;
}

const lines = value => value.match(/[^\n]*\n|[^\n]+$/g) || [];

// A hunk uses indexes in the common ancestor. An exact per-line comparison
// keeps edits to adjacent lines independent (including their original EOLs).
function lineChanges(base,variant) {
  let a=0,b=base.length,c=variant.length;
  while (a<b && a<c && base[a]===variant[a]) a++;
  while (b>a && c>a && base[b-1]===variant[c-1]) {b--;c--;}
  if (a===b && a===c) return [];
  const edits=[];
  const n=b-a,m=c-a;
  if (b===c && n*m>2_000_000) {
    if (b-a>100000) return [{start:a,end:b,add:variant.slice(a,c)}];
    for (let i=a;i<b;i++) if (base[i]!==variant[i]) edits.push({start:i,end:i+1,add:[variant[i]]});
    return edits;
  }
  if (!n || !m || n*m>2_000_000) return [{start:a,end:b,add:variant.slice(a,c)}];
  // A bounded longest-common-subsequence search handles insertions/deletions.
  // Huge rewrites become one conservative span, never a guessed alignment.
  const stride=m+1, lcs=new Uint32Array((n+1)*stride);
  for (let i=n-1;i>=0;i--) for (let j=m-1;j>=0;j--) {
    const k=i*stride+j;
    lcs[k]=base[a+i]===variant[a+j] ? 1+lcs[k+stride+1] : Math.max(lcs[k+stride],lcs[k+1]);
  }
  let i=0,j=0,chunk;
  while (i<n || j<m) {
    if (i<n && j<m && base[a+i]===variant[a+j]) {chunk=null;i++;j++;continue;}
    if (!chunk) {chunk={start:a+i,end:a+i,add:[]};edits.push(chunk);}
    if (j<m && (i===n || lcs[i*stride+j+1]>lcs[(i+1)*stride+j])) chunk.add.push(variant[a+j++]);
    else {i++;chunk.end++;}
  }
  return edits.flatMap(edit=>{
    // Adjacent replacements are separable. Another author may have made one
    // identical edit inside an otherwise different group of replacements.
    if(edit.end-edit.start!==edit.add.length || edit.add.length<2) return [edit];
    return edit.add.map((line,i)=>({start:edit.start+i,end:edit.start+i+1,add:[line]}));
  });
}

function mergeVariants(file,base,variants,development=false) {
  const texts=[base,...variants].map(bytes=>bytes && asText(file,bytes,development));
  if (texts.some(value=>value===null || value===undefined)) throw conflict(file);
  const original=lines(texts[0]);
  const hunks=texts.slice(1).flatMap(text=>lineChanges(original,lines(text)))
    .sort((left,right)=>left.start-right.start || left.end-right.end);
  const out=[];let cursor=0,last;
  for (const hunk of hunks) {
    if (last && hunk.start===last.start && hunk.end===last.end) {
      if (hunk.add.length===last.add.length && hunk.add.every((line,i)=>line===last.add[i])) continue;
      throw conflict(file);
    }
    if (hunk.start<cursor) throw conflict(file);
    for (let i=cursor;i<hunk.start;i++) out.push(original[i]);
    for (const line of hunk.add) out.push(line);
    cursor=hunk.end;last=hunk;
  }
  for (let i=cursor;i<original.length;i++) out.push(original[i]);
  return Buffer.from(out.join(''),'utf8');
}

function containsCredentials(file,bytes,development=false) {
  const structured=/\.(?:json5?|ya?ml|toml)$/i.test(file);
  const source=development && bytes.length<=textLimit && !bytes.includes(0)?bytes.toString('utf8'):'';
  return bytes.includes('-----BEGIN PRIVATE KEY-----') ||
    (structured && /["'](?:private_key|refresh_token|client_secret|access_token|api_key)["']\s*:\s*["'][^"'\s]{8,}/i.test(bytes.toString('utf8'))) ||
    Boolean(source && (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(source) || /(?:^|\n)\s*(?:export\s+)?(?:api_key|private_key|refresh_token|client_secret|access_token)\s*[:=]\s*["'][^$"'\s]{8,}/i.test(source)));
}

async function inventory(root, copyTo, blobs,development=false,protectedFiles) {
  const entries = new Map(), folded = new Set();
  let count = 0, size = 0;
  async function walk(relative, depth) {
    if (depth > 40) throw new Error('项目目录超过 40 层，请选择较小的静态网页项目。');
    const directory = path.join(root, relative);
    if (relative && !(await inspect(root, relative))?.isDirectory()) throw new Error(`目录发生变化：${relative}`);
    for await (const item of await fs.opendir(directory)) {
      const name = item.name;
      if (++count > maxEntries) throw new Error('项目超过 30000 个目录项，请选择更具体的网页项目。');
      if (excluded(name,development) || !validPart(name) || excludedDir(name,development)) continue;
      const rel = relative ? relative+'/'+name : name;
      if(compiledOutput(rel,development)) continue;
      if (item.isSymbolicLink() || (!item.isDirectory() && !item.isFile())) {
        if (!copyTo && (!protectedFiles || protectedFiles.has(rel))) throw new Error(`草稿含链接或特殊文件，请将其移出草稿后再试：${rel}`);
        continue;
      }
      if (!item.isDirectory() && !allowedFile(name,development)) continue;
      const key = rel.normalize('NFC').toLowerCase();
      if (folded.has(key)) throw new Error(`项目文件名存在大小写或 Unicode 冲突：${rel}`);
      folded.add(key);
      if (item.isDirectory()) { await walk(rel,depth+1); continue; }
      const linkInfo=await inspect(root,rel);
      if (linkInfo?.nlink>1n) {
        if (!copyTo && (!protectedFiles || protectedFiles.has(rel))) throw new Error(`草稿包含硬链接，请换成独立文件：${rel}`);
        continue;
      }
      const data = await readRegular(root,rel);
      if (!data) throw new Error(`文件在复制时已变化：${rel}`);
      if (containsCredentials(rel,data.bytes,development)) {
        if (!copyTo && (!protectedFiles || protectedFiles.has(rel))) throw new Error(`草稿文件含有凭据字段，已停止采纳：${rel}`);
        continue;
      }
      size += data.bytes.length;
      if (entries.size >= maxFiles || size > maxTotal) throw new Error('静态项目超过 8000 个受管文件或 256 MiB，请选择较小的网页项目。');
      entries.set(rel,data.hash);
      if (blobs) await putText(blobs,rel,data,development);
      if (copyTo) {
        const target = path.join(copyTo,rel);
        await fs.mkdir(path.dirname(target),{recursive:true});
        await fs.writeFile(target,data.bytes,{flag:'wx',mode:data.mode | 0o600});
      }
    }
  }
  await walk('',0);
  return entries;
}

function delta(base, draft) {
  const paths = sorted(new Set([...base.keys(),...draft.keys()]));
  const spelling = new Map();
  const changed = [];
  for (const rel of paths) {
    const key = rel.normalize('NFC').toLowerCase(), previous = spelling.get(key);
    if (previous && previous !== rel) throw new Error(`暂不支持仅更改大小写或等价字符：${previous}、${rel}`);
    spelling.set(key,rel);
    if (base.get(rel) !== draft.get(rel)) changed.push(rel);
  }
  return changed;
}

function reviewKey(m,base,draft,files) {
  return sha(JSON.stringify([m.id,m.identity,m.last?.uuid || '',files.map(file=>[file,base.get(file) ?? null,draft.get(file) ?? null])]));
}

async function writeJSON(file, value) {
  const temp = file+'.'+randomUUID()+'.tmp';
  const handle = await fs.open(temp,'wx',0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temp,file);
  } finally { await fs.rm(temp,{force:true}); }
}

async function jsonAt(file) {
  try {
    const stat=await statAt(file);
    if (!stat) return null;
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('草稿元数据类型无效。');
    return JSON.parse(await fs.readFile(file,'utf8'));
  } catch (error) { if (missing(error)) return null; throw error; }
}

function keyFor(id) {
  if (typeof id !== 'string' || !id.trim() || id.length > 256) throw new Error('草稿编号无效。');
  return sha(id);
}

function projectKey(root) { return sha(process.platform==='win32' ? root.toLowerCase() : root); }

// SQLite releases its lock if the host exits. Do not infer ownership from PID
// files or remove a possibly live process's lock after a timeout.
async function locked(lockDir, name, action) {
  const file=path.join(lockDir,name+'.sqlite'), prior=await statAt(file);
  if (prior && (!prior.isFile() || prior.isSymbolicLink() || !samePath(file,await fs.realpath(file)))) throw new Error('草稿锁文件已被替换。');
  const db = new DatabaseSync(file);
  const end = Date.now()+30000;
  try {
    db.exec('PRAGMA busy_timeout=0');
    for (;;) {
      try { db.exec('BEGIN IMMEDIATE'); break; } catch (error) {
        if (!busy(error)) throw error;
        if (Date.now()>=end) throw new Error('另一个草稿操作正在处理这个项目，请稍后重试。');
        await delay(35);
      }
    }
    return await action();
  } finally { db.close(); }
}

async function checkedFolder(parent, name, create=false) {
  const file=path.join(parent,name);
  if (create) { try { await fs.mkdir(file,{mode:0o700}); } catch (e) { if(e.code!=='EEXIST') throw e; } }
  const info=await statAt(file);
  if (!info?.isDirectory() || info.isSymbolicLink() || !samePath(file,await fs.realpath(file))) throw new Error(`草稿目录不可用或已被替换：${name}`);
  return file;
}

function conflict(rel) { return new Error(`采纳冲突：${rel} 已被其他修改占用，未覆盖现有内容。`); }
const staleReview = message => Object.assign(new Error(message),{code:'STALE_REVIEW'});
const digest = data => data?.hash ?? null;
const journalFor = loc => path.join(loc.projects,projectKey(loc.root)+'.json');
const stageFor = (loc,tx) => path.join(loc.root,'.agentdeck-apply-'+tx.uuid);

async function checkRoot(loc) {
  const info=await statAt(loc.root);
  if (!info?.isDirectory() || identity(info)!==loc.identity || !samePath(loc.root,await fs.realpath(loc.root))) throw new Error('原项目目录已被替换，已停止采纳。');
}

async function verifyStage(loc,tx) {
  await checkRoot(loc);
  const stage=stageFor(loc,tx), stat=await statAt(stage);
  if (!stat) return null;
  if (!stat.isDirectory() || stat.isSymbolicLink() || !samePath(stage,await fs.realpath(stage)) || (tx.stageIdentity && tx.stageIdentity!==identity(stat))) throw new Error('项目中的采纳临时目录已被替换。');
  if (['preparing','rolledBack'].includes(tx.phase)) {
    // A process can die before or during creation of its ownership marker.
    // In that phase only the recorded directory inode, or its still-empty
    // reserved UUID path, may be cleaned.
    if (tx.stageIdentity===identity(stat) || (!tx.stageIdentity && !(await fs.readdir(stage)).length)) return stage;
  }
  const marker=await jsonAt(path.join(stage,'owner.json'));
  if (marker?.uuid!==tx.uuid || marker.project!==loc.identity) {
    const cleaning=['committed','rolledBack'].includes(tx.phase) && tx.stageIdentity===identity(stat);
    if (cleaning && !(await fs.readdir(stage)).length) return stage;
    throw new Error(`采纳临时目录缺少归属标记，已保留：${stage}`);
  }
  return stage;
}

async function cleanupStage(loc,tx) {
  const stage=await verifyStage(loc,tx);
  if (!stage) return;
  const slots=new Set(['owner.json','link-probe']);
  for (let i=0;i<tx.ops.length;i++) for (const suffix of ['new','old','undo']) slots.add(i+'.'+suffix);
  const entries=await fs.readdir(stage,{withFileTypes:true});
  const dirSlot=entry=>/^dir-\d+$/.test(entry.name) && entry.isDirectory() && !entry.isSymbolicLink();
  if (entries.some(entry=>!dirSlot(entry) && (!slots.has(entry.name) || !entry.isFile() || entry.isSymbolicLink()))) throw new Error(`采纳临时目录出现额外文件，已保留：${stage}`);
  if (tx.phase==='committed') for (const [i,op] of tx.ops.entries()) {
    const old=await readRegular(stage,i+'.old');
    if (old && old.hash!==op.before) throw new Error(`采纳后原文件另有并发修改，已保留备份 ${path.join(stage,i+'.old')}（${op.file}）。`);
  }
  for (const entry of entries) {
    if (dirSlot(entry)) await fs.rmdir(path.join(stage,entry.name));
    else if (entry.name!=='owner.json') await fs.unlink(path.join(stage,entry.name));
  }
  await fs.rm(path.join(stage,'owner.json'),{force:true});
  await fs.rmdir(stage);
}

async function ensureParents(loc,tx,rel) {
  let parent='';
  for (const part of rel.split('/').slice(0,-1)) {
    parent=parent?parent+'/'+part:part;
    const prior=await inspect(loc.root,parent);
    if (prior?.isDirectory()) continue;
    if (prior) throw conflict(parent);
    const absolute=path.join(loc.root,parent);
    if (process.platform==='win32') {
      // Windows won't rename a directory onto an existing directory. Persist
      // the source inode first, so a crash immediately after mkdir/rename can
      // still remove precisely our empty directory without touching a replacement.
      const slot=path.join(await verifyStage(loc,tx),'dir-'+tx.dirs.length);
      await fs.mkdir(slot);
      tx.dirs.push({path:parent,identity:identity(await statAt(slot))});
      await writeJSON(journalFor(loc),tx);
      try { await fs.rename(slot,absolute); }
      catch (error) { if (!(await inspect(loc.root,parent))?.isDirectory()) throw error; }
      continue;
    }
    try { await fs.mkdir(absolute); }
    catch (e) { if(e.code==='EEXIST' && (await inspect(loc.root,parent))?.isDirectory()) continue; throw e; }
    const made=await inspect(loc.root,parent);
    if (!made?.isDirectory()) throw conflict(parent);
    tx.dirs.push({path:parent,identity:identity(made)});
    await writeJSON(journalFor(loc),tx);
  }
}

async function preflight(loc,base,draft,paths,development=false) {
  const ops=[];
  const blobs=await checkedFolder(loc.folder,'base-text',true);
  let archive;
  for (const file of paths) {
    const ancestor=base.get(file) ?? null, input=draft.get(file) ?? null;
    let current, incoming;
    try { [current,incoming]=await Promise.all([readRegular(loc.root,file),readRegular(loc.cwd,file)]); }
    catch (error) { throw new Error(`采纳冲突：${file}。${error.message}`); }
    if (digest(incoming)!==input) throw staleReview(`草稿仍在变化，请重新查看差异：${file}`);
    await putText(blobs,file,incoming,development);
    const before=digest(current);
    let target=incoming;
    if (before!==input && before!==ancestor) {
      if (!ancestor || !current || !incoming) throw conflict(file);
      const merged=mergeVariants(file,await blobAt(loc,ancestor),[current.bytes,incoming.bytes],development);
      if (merged.length>textLimit) throw conflict(file);
      target={hash:sha(merged),bytes:merged,mode:current.mode};
      await putText(blobs,file,target,development);
    }
    const after=digest(target),skip=before===after;
    const versions=[current,target].filter(Boolean);
    const archived=!skip && versions.every(version=>!containsCredentials(file,version.bytes,development));
    if (archived) {
      archive ||= await checkedFolder(loc.folder,'adoption-bytes',true);
      for (const version of versions) await putBlob(archive,version);
    }
    ops.push({file,ancestor,input,before,after,skip,mode:current?.mode,archived});
  }
  return ops;
}

async function draftPayload(loc,op) {
  const incoming=await readRegular(loc.cwd,op.file);
  if (digest(incoming)!==op.input) throw staleReview(`草稿仍在变化，请等试改结束后再采纳：${op.file}`);
  const bytes=op.input===op.after ? incoming.bytes : await blobAt(loc,op.after);
  if (!bytes) throw new Error(`缺少已合并的文件内容：${op.file}`);
  return {bytes,mode:op.mode ?? incoming.mode};
}

async function stagePayloads(loc,tx,load=op=>draftPayload(loc,op)) {
  const stage=stageFor(loc,tx);
  await checkRoot(loc);
  await fs.mkdir(stage,{mode:0o700});
  tx.stageIdentity=identity(await statAt(stage));
  await writeJSON(journalFor(loc),tx);
  const owner=await fs.open(path.join(stage,'owner.json'),'wx',0o600);
  try {await owner.writeFile(JSON.stringify({uuid:tx.uuid,project:loc.identity}));await owner.sync();} finally {await owner.close();}
  for (const [i,op] of tx.ops.entries()) {
    if (op.after===null || op.skip) continue;
    const {bytes,mode}=await load(op);
    if (sha(bytes)!==op.after) throw staleReview(`待写入的内容已有变化：${op.file}`);
    const handle=await fs.open(path.join(stage,i+'.new'),'wx',mode);
    try { await handle.writeFile(bytes);await handle.sync(); } finally {await handle.close();}
  }
  // Probe exclusive installation on the actual target volume before moving any
  // project file. On FAT or restricted network shares we fail without writing.
  const probe=path.join(stage,'link-probe');
  try { await fs.link(path.join(stage,'owner.json'),probe); }
  catch { throw new Error('此项目卷不支持安全的无覆盖文件安装，请使用本机支持硬链接的文件系统。'); }
  await fs.unlink(probe);
  tx.phase='applying';
  await writeJSON(journalFor(loc),tx);
}

async function install(loc,tx) {
  const stage=await verifyStage(loc,tx),written=[];
  for (const [i,op] of tx.ops.entries()) {
    await checkRoot(loc);
    const dest=path.join(loc.root,op.file), current=await readRegular(loc.root,op.file);
    if (tx.kind==='undo' && (digest(current)!==op.before || (current?.identity ?? null)!==op.beforeIdentity || current?.mode!==op.beforeMode)) {
      throw staleReview(`原项目已发生变化，请重新查看撤销预览：${op.file}`);
    }
    if (digest(current)===op.after) continue;
    if (op.skip || digest(current)!==op.before) throw conflict(op.file);
    if (op.after!==null) await ensureParents(loc,tx,op.file);
    if (op.before!==null) {
      const moved=i+'.old';
      await fs.rename(dest,path.join(stage,moved));
      const backup=await readRegular(stage,moved);
      if (digest(backup)!==op.before || (tx.kind==='undo' && backup?.identity!==op.beforeIdentity)) throw conflict(op.file);
    }
    if (op.after!==null) {
      // link() fails if a third-party editor recreated the destination after
      // we moved the old version. rename(new, dest) would silently overwrite it.
      await inspect(loc.root,op.file);
      try { await fs.link(path.join(stage,i+'.new'),dest); }
      catch (error) { if(error.code==='EEXIST') throw conflict(op.file); throw error; }
    }
    written.push(op);
  }
  for (const [i,op] of tx.ops.entries()) {
    if (digest(await readRegular(loc.root,op.file))!==op.after) throw conflict(op.file);
    const backup=await readRegular(stage,i+'.old');
    if (backup && digest(backup)!==op.before) throw conflict(op.file);
  }
  return written;
}

async function rollback(loc,tx) {
  const stage=await verifyStage(loc,tx);
  if (!stage && tx.phase==='applying') throw new Error('采纳备份目录缺失，无法自动恢复。');
  if (stage && tx.phase==='applying') {
    const problems=[];
    for (let i=tx.ops.length-1;i>=0;i--) {
      const op=tx.ops[i];
      if (op.skip) continue;
      try {
        const moved=i+'.old', installed=i+'.new', undo=i+'.undo', dest=path.join(loc.root,op.file);
        const backup=await readRegular(stage,moved), desired=await readRegular(stage,installed);
        let actual=await readRegular(loc.root,op.file);
        // Only withdraw the exact inode installed by this transaction and only
        // while its bytes are still ours. Keep independent edits or replacements.
        if (actual && desired && actual.identity===desired.identity) {
          if (actual.hash!==op.after) throw conflict(op.file);
          await fs.rename(dest,path.join(stage,undo));
          const withdrawn=await readRegular(stage,undo);
          if (withdrawn.identity!==desired.identity || withdrawn.hash!==op.after) {
            await fs.link(path.join(stage,undo),dest);
            throw conflict(op.file);
          }
          actual=null;
        }
        if (backup) {
          if (!actual) { await inspect(loc.root,op.file); await fs.link(path.join(stage,moved),dest); }
          else if (actual.identity!==backup.identity && actual.hash!==backup.hash) throw conflict(op.file);
        }
      } catch (error) { problems.push(`${op.file}（${error.message}）`); }
    }
    for (const dir of [...tx.dirs].reverse()) {
      try {
        const stat=await inspect(loc.root,dir.path);
        if (stat?.isDirectory() && identity(stat)===dir.identity) await fs.rmdir(path.join(loc.root,dir.path));
      } catch (error) { if (!['ENOTEMPTY','EEXIST','ENOENT'].includes(error.code)) problems.push(dir.path); }
    }
    if (problems.length) throw new Error(`检测到同时发生的外部改动，备份保留在 ${stage}。涉及 ${problems.join('、')}`);
  }
  tx.phase='rolledBack';
  await writeJSON(journalFor(loc),tx);
  if (stage) await cleanupStage(loc,tx);
  await fs.rm(journalFor(loc),{force:true});
}

function validTransaction(loc,tx,development=false) {
  if (tx.version!==1 || tx.id!==loc.id || tx.project!==loc.identity || !/^[0-9a-f-]{36}$/.test(tx.uuid) || !['preparing','applying','committed','rolledBack'].includes(tx.phase) || !Array.isArray(tx.ops) || !Array.isArray(tx.dirs)) throw new Error('原项目的采纳恢复记录无效，未执行写入。');
  if (tx.kind!==undefined && (tx.kind!=='undo' || !/^[0-9a-f-]{36}$/.test(tx.adoptionId || '') || !Array.isArray(tx.preservedFiles) || !Number.isFinite(tx.at))) throw new Error('原项目的撤销恢复记录无效。');
  for (const op of tx.ops) {
    assertTracked(op.file,development);
    if (![op.before,op.after,op.ancestor,op.input].every(h=>h===null || /^[a-f\d]{64}$/.test(h))) throw new Error('采纳记录内的文件校验值无效。');
  }
  for (const dir of tx.dirs) safeRelative(dir.path);
}

const maxUndoText=256*1024;
const unavailableUndo=reason=>({state:'unavailable',reason,files:[],diff:'',conflicts:[]});
const completedUndo=receipt=>({state:'undone',adoptionId:receipt.adoptionId,receipt,files:receipt.files,diff:'',conflicts:[]});

function adoptionReceipt(tx,written) {
  const changes=written.map(({file,before,after,mode})=>({file,before,after,beforeMode:mode}));
  return {id:tx.uuid,at:Date.now(),changes,archived:written.length>0 && written.every(op=>op.archived)};
}

function adoptionRecord(m,development) {
  if (!m.adoptions) return null;
  if (!Array.isArray(m.adoptions)) throw new Error('采纳撤销记录无效。');
  const record=m.adoptions.find(item=>item?.id===m.last?.uuid);
  if (!record) return null;
  if (!/^[0-9a-f-]{36}$/.test(record.id) || !Array.isArray(record.changes) || record.changes.length>maxFiles) throw new Error('采纳撤销记录无效。');
  const seen=new Set();
  for (const {file,before,after,beforeMode} of record.changes) {
    const name=assertTracked(file,development).normalize('NFC').toLowerCase();
    if (seen.has(name) || before===after || ![before,after].every(hash=>hash===null || /^[a-f\d]{64}$/.test(hash))) throw new Error('采纳记录内的文件版本无效。');
    if (before!==null && (!Number.isInteger(beforeMode) || beforeMode<0 || beforeMode>0o777)) throw new Error('采纳记录内的文件属性无效。');
    seen.add(name);
  }
  return record;
}

async function adoptionBytes(folder,hash) {
  if (hash===null) return null;
  const data=await readRegular(folder,hash);
  if (data?.hash!==hash) throw new Error('已采纳的归档文件缺失或校验失败。');
  return data;
}

function undoChoices(input) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw new Error('撤销选择无效。');
  const choices=new Map(Object.entries(input));
  if (choices.size>maxFiles) throw new Error('撤销选择数量超过限制。');
  return choices;
}

function undoVersion(file,version,development) {
  if (!version) return null;
  if (version.bytes.length>maxUndoText || containsCredentials(file,version.bytes,development)) return undefined;
  return asText(file,version.bytes,development) ?? undefined;
}

function undoTarget(file,current,original,adopted,development) {
  if (digest(current)===digest(adopted)) return original;
  if (digest(current)===digest(original)) return current;
  if (current && original && adopted) {
    try {
      const bytes=mergeVariants(file,adopted.bytes,[current.bytes,original.bytes],development);
      if (bytes.length<=textLimit) return {bytes,hash:sha(bytes)};
    } catch { /* An overlapping or non-text edit needs a choice. */ }
  }
  return undefined;
}

function editedUndo(file,choice,editable,development) {
  if (!editable || !choice || typeof choice.text!=='string' || Object.keys(choice).length!==1 || choice.text.length>maxUndoText || !choice.text.isWellFormed() || choice.text.includes('\0')) throw new Error(`撤销的文本选择无效：${file}`);
  const bytes=Buffer.from(choice.text,'utf8');
  if (bytes.length>maxUndoText || containsCredentials(file,bytes,development)) throw new Error(`撤销文本超过 256 KiB 或含凭据字段：${file}`);
  return {bytes,hash:sha(bytes)};
}

async function planUndo(loc,m,input) {
  const development=m.scope==='development',record=adoptionRecord(m,development);
  if (!record) return {view:unavailableUndo('这次采纳没有保留可核对的写入前版本。')};
  if (record.undo) return {view:completedUndo(record.undo)};
  if (!record.archived) return {view:unavailableUndo(record.changes.length?'这次采纳有无法取回的文件版本。':'这次采纳没有写回通知中的文件。')};
  const archive=await checkedFolder(loc.folder,'adoption-bytes'),choices=undoChoices(input);
  const ops=[],payloads=new Map(),files=[],preservedFiles=[],conflicts=[],originalFiles=new Map(),resultFiles=new Map();
  const previewInputs=[];
  let conflictTextCount=0;
  for (const {file,before,after,beforeMode} of record.changes) {
    const [current,original,adopted]=await Promise.all([readRegular(loc.root,file),adoptionBytes(archive,before),adoptionBytes(archive,after)]);
    let next=undoTarget(file,current,original,adopted,development);
    if (next===undefined) {
      const nowText=undoVersion(file,current,development),adoptedText=undoVersion(file,adopted,development),originalText=undoVersion(file,original,development);
      const editable=nowText!==undefined && adoptedText!==undefined && originalText!==undefined;
      const choice=choices.get(file);
      if (choices.delete(file)) {
        if (choice==='current') {next=current;preservedFiles.push(file);}
        else if (choice==='original') next=original;
        else next=editedUndo(file,choice,editable,development);
      } else {
        const entry={file,reason:'当前文件与采纳时的内容有重叠或类型变化。'};
        if (editable && conflictTextCount++<12) entry.versions={current:nowText,adopted:adoptedText,original:originalText};
        conflicts.push(entry);
      }
    }
    const currentHash=digest(current),nextHash=next===undefined?undefined:digest(next);
    previewInputs.push([file,currentHash,current?.identity,current?.mode,next===undefined?'conflict':nextHash]);
    if (next===undefined) continue;
    const op={file,before:currentHash,after:nextHash,ancestor:after,input:before,skip:currentHash===nextHash,
      beforeIdentity:current?.identity ?? null,beforeMode:current?.mode,mode:current?.mode ?? beforeMode ?? 0o600};
    ops.push(op);
    if (op.skip) continue;
    files.push(file);
    if (next && next!==original) payloads.set(file,next.bytes);
    if (resultFiles.size>=14 || originalFiles.size>=14) continue;
    const oldText=undoVersion(file,current,development),newText=undoVersion(file,next,development);
    if (oldText===undefined || newText===undefined) continue;
    if (oldText!==null) originalFiles.set(file,oldText);
    if (newText!==null) resultFiles.set(file,newText);
  }
  if (choices.size) throw staleReview('原项目已发生变化，请重新查看仍需选择的撤销冲突。');
  const reviewKey=sha(JSON.stringify([record.id,loc.identity,previewInputs,preservedFiles]));
  const diff=differences({files:originalFiles,complete:true},{files:resultFiles,complete:true}).diff;
  return {view:{state:'available',adoptionId:record.id,reviewKey,files,diff,conflicts},ops,preservedFiles,
    payload:async op=>({bytes:payloads.get(op.file) ?? (await adoptionBytes(archive,op.after)).bytes,mode:op.mode})};
}

class ProposalWorkspaces {
  constructor(dataDir) {
    if (typeof dataDir!=='string' || !path.isAbsolute(dataDir)) throw new Error('草稿数据目录需要绝对路径。');
    this.dataDir=path.resolve(dataDir);
  }

  async locate(id, project, create=true) {
    const digest=keyFor(id), selected=await realDirectory(project);
    // Check overlap before creating a single directory inside the selected project.
    if (within(selected.root,await prospectiveDirectory(this.dataDir))) throw new Error('所选项目包含工作台数据目录，请选择更具体的静态网页目录。');
    if (create) await fs.mkdir(this.dataDir,{recursive:true});
    const data=await fs.realpath(this.dataDir), proposed=path.join(data,'proposal-workspaces');
    if (within(selected.root,proposed) || within(proposed,selected.root)) throw new Error('项目与工作台草稿目录重叠，请选择其他项目。');
    const home=await checkedFolder(data,'proposal-workspaces',create);
    const locks=await checkedFolder(home,'locks',create), projects=await checkedFolder(home,'transactions',create);
    // Job working directories are nested below here. Keep the Windows CLI
    // cwd short while retaining the full group identifier in the manifest.
    const key=/^parallel-integration:[0-9a-f]{64}$/.test(id)?'p-'+digest.slice(0,24):digest;
    const folder=path.join(home,key), cwd=path.join(folder,'project');
    return {...selected,id,key,home,locks,projects,folder,cwd,manifest:path.join(folder,'manifest.json')};
  }

  async metadata(loc) {
    await checkedFolder(loc.home,loc.key);
    await checkedFolder(loc.folder,'project');
    const m=await jsonAt(loc.manifest);
    if (!m || m.version!==1 || m.id!==loc.id || typeof m.root!=='string' || !samePath(m.root,loc.root) || m.identity!==loc.identity || !Array.isArray(m.baseline)) throw new Error('草稿与所选项目不匹配，或原项目已被替换。');
    for (const [rel,hash] of m.baseline) {
      assertTracked(rel,m.scope==='development');
      if (!/^[a-f\d]{64}$/.test(hash)) throw new Error('草稿基线无效。');
    }
    const actual=await statAt(loc.cwd);
    if (m.draftIdentity!==identity(actual)) throw new Error('草稿工作目录已被替换。');
    return m;
  }

  create(id,project,file) {return this.createWorkspace(id,project,file,false);}
  createDevelopment(id,project) {return this.createWorkspace(id,project,'',true);}

  async createWorkspace(id, project, file,development) {
    const loc=await this.locate(id,project);
    let rel='';
    if(!development) {
      if (typeof file!=='string' || !file) throw new Error('先选择要试改的 HTML 文件。');
      rel=assertTracked(path.isAbsolute(file) ? path.relative(loc.root,file).split(path.sep).join('/') : file.replaceAll('\\','/'));
      if (!/\.html?$/i.test(rel)) throw new Error('请选择 HTML 网页试改。');
    }
    await this.recoverIfPending(loc);
    return locked(loc.locks,'draft-'+loc.key, async()=>{
      if (await statAt(loc.folder)) {
        const m=await this.metadata(loc);
        if (m.file!==rel || (m.scope==='development')!==development) throw new Error('该草稿已经属于另一个网页或项目用途。');
        return loc.cwd;
      }
      if(rel && !(await inspect(loc.root,rel))?.isFile()) throw new Error(`所选网页不可用：${rel}`);
      const tmp=await fs.mkdtemp(path.join(loc.home,'building-'));
      try {
        const draft=await checkedFolder(tmp,'project',true);
        const blobs=await checkedFolder(tmp,'base-text',true);
        const baseline=await inventory(loc.root,draft,blobs,development);
        if (rel && !baseline.has(rel)) throw new Error(`所选网页不在草稿范围内：${rel}`);
        await writeJSON(path.join(tmp,'manifest.json'),{version:1,id,root:loc.root,identity:loc.identity,file:rel,...(development?{scope:'development'}:{}),draftIdentity:identity(await statAt(draft)),baseline:[...baseline],last:null});
        await fs.rename(tmp,loc.folder);
      } finally { await fs.rm(tmp,{recursive:true,force:true}); }
      return loc.cwd;
    });
  }

  async working(id,project) {
    const loc=await this.locate(id,project); await this.recoverIfPending(loc);await this.metadata(loc);return loc.cwd;
  }
  async inspectDirectory(id,project) {
    const loc=await this.locate(id,project,false);
    await this.metadata(loc);
    return loc.cwd;
  }

  async changes(id,project) {
    const loc=await this.locate(id,project);
    await this.recoverIfPending(loc);
    return locked(loc.locks,'draft-'+loc.key, async()=>{
      const m=await this.metadata(loc);return delta(new Map(m.baseline),await inventory(loc.cwd,null,null,m.scope==='development'));
    });
  }

  async diff(id,project) {
    const loc=await this.locate(id,project);
    await this.recoverIfPending(loc);
    return locked(loc.locks,'draft-'+loc.key,async()=>{
      const m=await this.metadata(loc), base=new Map(m.baseline), draft=await inventory(loc.cwd,null,null,m.scope==='development');
      const files=delta(base,draft), before=new Map(), after=new Map();
      let count=0;
      for (const file of files) {
        if (count>=14 || (!textType.test(file) && m.scope!=='development')) continue;
        const old=base.has(file)?await blobAt(loc,base.get(file)):null;
        if (base.has(file) && !old) continue;
        const next=draft.has(file)?await readRegular(loc.cwd,file):null;
        const text=next?asText(file,next.bytes,m.scope==='development'):null;
        if (digest(next)!==(draft.get(file) ?? null)) throw new Error('草稿仍在变化，请重新查看差异。');
        if (next && text===null) continue;
        if (old) before.set(file,old.toString('utf8'));
        if (next) after.set(file,text);
        count++;
      }
      return {files,diff:differences({files:before,complete:true},{files:after,complete:true}).diff,reviewKey:reviewKey(m,base,draft,files)};
    });
  }

  async finish(loc,m,tx) {
    const result=tx.kind==='undo'?await this.finishUndo(loc,m,tx):await this.finishAdoption(loc,m,tx);
    await cleanupStage(loc,tx);
    await fs.rm(journalFor(loc),{force:true});
    return result;
  }

  async finishAdoption(loc,m,tx) {
    if (m.last?.uuid!==tx.uuid) {
      const base=new Map(m.baseline);
      for (const op of tx.ops) {
        if ((base.get(op.file) ?? null)!==op.ancestor) throw new Error('草稿基线与待恢复的采纳记录不一致。');
        // The accepted project has both branches. Keep the draft-side baseline
        // at the acknowledged input, so a later draft edit merges against the
        // actual project without reintroducing an earlier version of its lines.
        if (op.input===null) base.delete(op.file); else base.set(op.file,op.input);
      }
      m.baseline=[...base];
      m.last={uuid:tx.uuid,reviewKey:tx.reviewKey,paths:tx.ops.map(op=>op.file),effective:tx.ops.map(op=>[op.file,op.after])};
      if (tx.adoption) (m.adoptions??=[]).push(tx.adoption);
      if (tx.reviewKey) (m.acceptedReviews??=[]).push([tx.reviewKey,m.last.paths]);
      await writeJSON(loc.manifest,m);
    }
    return m.last.paths;
  }

  async finishUndo(loc,m,tx) {
    const record=adoptionRecord(m,m.scope==='development');
    if (!record || record.id!==tx.adoptionId || !record.archived) throw new Error('找不到对应的采纳撤销记录。');
    if (!record.undo) {
      record.undo={id:tx.uuid,adoptionId:record.id,at:tx.at,files:tx.ops.filter(op=>!op.skip).map(op=>op.file),preservedFiles:tx.preservedFiles};
      await writeJSON(loc.manifest,m);
    }
    return completedUndo(record.undo);
  }

  async reconcile(loc) {
    const journal=await jsonAt(journalFor(loc));
    if (!journal) return;
    const owner=loc.id===journal.id ? loc : await this.locate(journal.id,loc.root);
    await locked(owner.locks,'draft-'+owner.key,async()=>{
      const m=await this.metadata(owner);
      validTransaction(owner,journal,m.scope==='development');
      if (journal.phase==='committed') await this.finish(owner,m,journal);
      else await rollback(owner,journal);
    });
  }

  async recoverIfPending(loc) {
    if (await statAt(journalFor(loc))) await locked(loc.locks,'project-'+projectKey(loc.root),()=>this.reconcile(loc));
  }

  async transact(loc,m,tx,{payload,verify}={}) {
    await writeJSON(journalFor(loc),tx);
    try {
      let written=[];
      if (tx.ops.some(op=>!op.skip)) {
        await stagePayloads(loc,tx,payload);
        written=await install(loc,tx);
      }
      if (tx.kind==='undo') tx.at=Date.now();
      else tx.adoption=adoptionReceipt(tx,written);
      if (verify) await verify();
      tx.phase='committed';
      await writeJSON(journalFor(loc),tx);
    } catch (error) {
      const saved=await jsonAt(journalFor(loc));
      if (saved?.phase==='committed') return this.finish(loc,m,saved);
      // Use the durable phase and any directory identities created before the last write.
      tx.phase=saved?.phase || 'preparing';
      try { await rollback(loc,tx); }
      catch (restore) { throw new Error(`上次项目写入仍需恢复：${restore.message}。原始原因：${error.message}`); }
      throw error;
    }
    return this.finish(loc,m,tx);
  }

  async accept(id,project,expectedReviewKey,verifyInputs) {
    const loc=await this.locate(id,project);
    return locked(loc.locks,'project-'+projectKey(loc.root),async()=>{
      await this.reconcile(loc);
      return locked(loc.locks,'draft-'+loc.key,async()=>{
        const m=await this.metadata(loc);
        if (expectedReviewKey && expectedReviewKey===m.last?.reviewKey) return m.last.paths;
        const previous=expectedReviewKey && m.acceptedReviews?.find(([key])=>key===expectedReviewKey);
        if (previous) return previous[1];
        const development=m.scope==='development';
        const base=new Map(m.baseline), draft=await inventory(loc.cwd,null,null,development);
        const paths=delta(base,draft);
        const reviewed=reviewKey(m,base,draft,paths);
        if (expectedReviewKey!==undefined && expectedReviewKey!==reviewed) throw staleReview('草稿内容已在预览后变化，请重新试用并查看最新差异后再采纳。');
        if (!paths.length) return m.last?.paths || [];
        await checkRoot(loc);
        const ops=await preflight(loc,base,draft,paths,development);
        if(verifyInputs) await verifyInputs();
        const tx={version:1,uuid:randomUUID(),id,project:loc.identity,reviewKey:reviewed,phase:'preparing',ops,dirs:[]};
        return this.transact(loc,m,tx,{verify:async()=>{
          const latest=await inventory(loc.cwd,null,null,development);
          if (delta(draft,latest).length) throw staleReview('草稿在采纳期间发生变化，请检查后重新采纳。');
          if(verifyInputs) await verifyInputs();
        }});
      });
    });
  }

  async undoPreview(id,project,choices={}) {
    const loc=await this.locate(id,project,false);
    if (!(await statAt(loc.folder))) return unavailableUndo('找不到这次采纳的工作区记录。');
    return locked(loc.locks,'project-'+projectKey(loc.root),async()=>{
      await this.reconcile(loc);
      return locked(loc.locks,'draft-'+loc.key,async()=>{
        await checkRoot(loc);
        return (await planUndo(loc,await this.metadata(loc),choices)).view;
      });
    });
  }

  async adoptionChanges(id,project) {
    const loc=await this.locate(id,project,false);
    if (!(await statAt(loc.folder))) return null;
    await this.recoverIfPending(loc);
    return locked(loc.locks,'draft-'+loc.key,async()=>{
      const m=await this.metadata(loc),record=adoptionRecord(m,m.scope==='development');
      return record?.archived && !record.undo?record.changes.map(({file,before,after})=>({file,before,after})):null;
    });
  }

  async undoApply(id,project,expectedReviewKey,choices={}) {
    const loc=await this.locate(id,project,false);
    return locked(loc.locks,'project-'+projectKey(loc.root),async()=>{
      await this.reconcile(loc);
      return locked(loc.locks,'draft-'+loc.key,async()=>{
        await checkRoot(loc);
        const m=await this.metadata(loc);
        const {view,ops,preservedFiles,payload}=await planUndo(loc,m,choices);
        if (view.state==='undone') return view;
        if (view.state==='unavailable') throw new Error(view.reason);
        if (expectedReviewKey!==view.reviewKey) throw staleReview('原项目或撤销选择已变化，请重新查看撤销预览。');
        if (view.conflicts.length) throw new Error('请先处理撤销预览里的全部文件冲突。');
        const tx={version:1,kind:'undo',uuid:randomUUID(),id,project:loc.identity,adoptionId:view.adoptionId,
          at:Date.now(),phase:'preparing',ops,preservedFiles,dirs:[]};
        return this.transact(loc,m,tx,{payload});
      });
    });
  }
}

module.exports={ProposalWorkspaces,developmentWorkspace:{inventory,readRegular,mergeVariants,asText,delta,keyFor,locked,checkedFolder,statAt,identity,writeJSON,jsonAt,safeRelative,assertTracked,staleReview,containsCredentials,maxFileBytes:maxFile}};
