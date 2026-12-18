'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {within}=require('./workspace.cjs');
const textLimit=4*1024*1024;

function normalizeAcceptance(value) {
  if(value==null) return null;
  if(typeof value!=='object' || Array.isArray(value)) throw new Error('交付验收条件格式无效。');
  if(Object.hasOwn(value,'items') || Object.hasOwn(value,'version')) throw new Error('逐项验收清单只能用于普通对话，不能转为单一条件。');
  const file=value.path ?? '';
  if(typeof file!=='string' || file.length>512) throw new Error('请填写项目内的相对文件路径。');
  const target=file.trim().replaceAll('\\','/');
  const parts=target.split('/');
  if(target && parts.some(p=>!p || p==='.' || p==='..' || /[<>:"|?*\x00-\x1f]|[. ]$/.test(p) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p))) {
    throw new Error('验收文件必须位于当前项目内，请使用相对路径。');
  }
  const contains=value.contains ?? '';
  if(typeof contains!=='string' || contains.length>2000) throw new Error('验收文字最多 2000 字。');
  const replyContains=value.replyContains ?? '';
  if(typeof replyContains!=='string' || replyContains.length>2000) throw new Error('答复的验收文字最多 2000 字。');
  if(contains && !target) throw new Error('要核对文件内容，请先填写文件路径。');
  if(!target && !replyContains.trim()) throw new Error('请指定验收文件，或填写最终答复必须包含的文字。');
  const freshness=value.freshness===undefined?'any':value.freshness;
  if(!['any','changed'].includes(freshness)) throw new Error('文件变化条件无效。');
  if(freshness==='changed' && !target) throw new Error('要求本轮新建或改动时，请填写验收文件路径。');
  return {path:target,contains,...(replyContains?{replyContains}:{}),...(freshness==='changed'?{freshness}:{})};
}

const missing=error=>error?.code==='ENOENT';

async function absentInside(root,file) {
  let current=file;
  while(current!==root) {
    let stat;
    try {
      stat=await fs.lstat(current);
    } catch(error) {
      if(!missing(error)) return false;
      current=path.dirname(current);continue;
    }
    // A dangling link or non-directory ancestor cannot establish a missing in-project file.
    const real=await fs.realpath(current);
    return current!==file && (stat.isDirectory() || stat.isSymbolicLink()) && within(root,real) && (await fs.stat(real)).isDirectory();
  }
  return (await fs.stat(root)).isDirectory();
}

async function observeFile(project,file,contains='',fullDigest=false) {
  const result={path:file,state:'unreadable',checkedAt:Date.now(),bytes:null,sha256:'',detail:''};
  let handle;
  try {
    const root=await fs.realpath(project);
    const target=path.join(root,file);
    let resolved;
    try {resolved=await fs.realpath(target);}
    catch(error) {
      if(missing(error) && await absentInside(root,target)) {result.state='missing';result.detail='找不到指定文件。';return result;}
      throw error;
    }
    if(!within(root,resolved)) throw new Error('文件链接指向了项目之外。');
    if(!(await fs.stat(resolved)).isFile()) throw new Error('该路径不是普通文件。');
    handle=await fs.open(resolved,'r');
    const before=await handle.stat({bigint:true});
    if(!before.isFile()) throw new Error('该路径不是普通文件。');
    if(before.size>BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('该文件过大，无法核验。');
    result.bytes=Number(before.size);
    if(result.bytes>textLimit && !fullDigest) {
      result.state='present';result.detail=contains?'文字验收支持 4 MiB 以内的 UTF-8 文件。':'已找到指定文件。';
      if(contains) result.textMatched=false;
      return result;
    }
    const text=contains && result.bytes<=textLimit ? Buffer.alloc(result.bytes) : null;
    const buffer=Buffer.allocUnsafe(Math.min(128*1024,result.bytes));
    const digest=createHash('sha256');
    for(let offset=0;offset<result.bytes;) {
      const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,result.bytes-offset),offset);
      if(!bytesRead) throw new Error('读取时文件发生变化，请稍后重新核验。');
      const part=buffer.subarray(0,bytesRead);
      digest.update(part);if(text) part.copy(text,offset);
      offset+=bytesRead;
    }
    const current=await fs.realpath(target);
    const after=await fs.stat(current,{bigint:true});
    if(current!==resolved || after.dev!==before.dev || after.ino!==before.ino || after.size!==before.size ||
        after.mtimeNs!==before.mtimeNs || after.ctimeNs!==before.ctimeNs) throw new Error('读取时文件发生变化，请稍后重新核验。');
    result.sha256=digest.digest('hex');result.state='present';result.detail='已找到指定文件。';
    if(contains) {
      result.textMatched=false;
      if(!text) result.detail='文字验收支持 4 MiB 以内的 UTF-8 文件。';
      else {
        try {
          result.textMatched=new TextDecoder('utf-8',{fatal:true}).decode(text).includes(contains);
          result.textReadable=true;
          result.detail=result.textMatched?'已读到要求的原文。':'文件中没有找到要求的原文。';
        } catch {result.detail='文件不是有效的 UTF-8 文本。';}
      }
    }
  } catch(error) {
    result.detail=error.code==='EACCES' || error.code==='EPERM'?'没有读取该文件的权限。':
      missing(error)?'无法确认项目或文件链接的位置。':String(error.message || error).slice(0,500);
  } finally {await handle?.close();}
  return result;
}

async function captureDeliveryBaseline(project,input) {
  const spec=normalizeAcceptance(input);
  if(spec?.freshness!=='changed') return null;
  return observeFile(project,spec.path,'',true);
}

function fileChange(current,baseline) {
  if(current.state==='missing') return 'missing';
  if(current.state!=='present' || !baseline || baseline.path!==current.path) return 'unknown';
  if(baseline.state==='missing') return 'created';
  if(baseline.state!=='present' || !baseline.sha256) return 'unknown';
  return baseline.sha256===current.sha256?'unchanged':'changed';
}

async function verifyDelivery(project,input,finalReply='',baseline=null,{fullDigest=false,distinguishMissingProof=false}={}) {
  const spec=normalizeAcceptance(input);
  if(!spec) throw new Error('请先设置交付验收条件。');
  const evidence={path:spec.path,state:'passed',checkedAt:Date.now(),bytes:null,sha256:'',detail:'',failureKinds:[]};
  if(spec.path) {
    const file=await observeFile(project,spec.path,spec.contains,fullDigest || spec.freshness==='changed');
    Object.assign(evidence,{bytes:file.bytes,sha256:file.sha256,detail:file.detail});
    let pass=file.state==='present' && file.textMatched!==false;
    if(spec.freshness==='changed') {
      evidence.freshness=fileChange(file,baseline);
      const notes={created:'本轮新建了该文件。',changed:'文件内容与运行前不同。',unchanged:'文件内容与运行前相同。',unknown:'无法根据运行前基线确认内容变化。'};
      evidence.detail+=notes[evidence.freshness] || '';
      pass=pass && ['changed','created'].includes(evidence.freshness);
    }
    evidence.fileState=pass?'passed':'failed';
    if(distinguishMissingProof && (file.state==='unreadable' || evidence.freshness==='unknown' ||
        (spec.contains && file.state==='present' && file.textMatched===false && !file.textReadable))) evidence.fileState='unverified';
    if(!pass) evidence.failureKinds.push('file');
  }
  if(spec.replyContains) {
    const matched=typeof finalReply==='string' && finalReply.includes(spec.replyContains);
    evidence.replyMatched=matched;
    evidence.replySHA256=createHash('sha256').update(typeof finalReply==='string'?finalReply:'').digest('hex');
    evidence.detail+=matched?'最终答复包含要求的原文。':'最终答复缺少要求的原文。';
    if(!matched) evidence.failureKinds.push('reply');
  }
  if(evidence.failureKinds.length) evidence.state='failed';
  if(evidence.fileState==='unverified') evidence.state='unverified';
  return evidence;
}

module.exports={normalizeAcceptance,captureDeliveryBaseline,verifyDelivery};
