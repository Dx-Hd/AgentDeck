'use strict';

const {developmentWorkspace:workspace}=require('./proposal-workspace.cjs');
const {maxFile,maxFiles,maxTotal,sha,oidPattern,entry,checkNames,scan,checkIgnored,originals,blobHash}=require('./relay-files-git.cjs');
const {apply}=require('./relay-files-transaction.cjs');

const active=new Set();
const metadata=({path,action,size,sha256})=>({path,action,size,sha256});
const seal=({base,files})=>({base,digest:sha(JSON.stringify({base,files})),files});
const invalid=()=>new Error('交接包格式、文件内容或摘要校验失败。');

function exact(value,keys) {
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
}

function validate(bundle) {
  if(!exact(bundle,['base','digest','files']) || typeof bundle.base!=='string' || !oidPattern.test(bundle.base) ||
      !Array.isArray(bundle.files) || bundle.files.length>maxFiles) throw invalid();
  let total=0,prior='';
  const files=Array.from(bundle.files,item=>{
    if(!exact(item,['path','action','size','sha256','content']) || !['add','modify','delete'].includes(item.action) ||
        typeof item.path!=='string' || item.path<=prior) throw invalid();
    prior=item.path;
    const deleted=item.action==='delete';
    if(!deleted && (typeof item.content!=='string' || item.content.length>4*Math.ceil(maxFile/3))) throw invalid();
    const canonical=entry(item.path,item.action,deleted?null:Buffer.from(item.content,'base64'));
    if(canonical.size!==item.size || canonical.sha256!==item.sha256 || canonical.content!==item.content ||
        (total+=canonical.size)>maxTotal) throw invalid();
    return canonical;
  });
  checkNames(new Set(files.map(item=>item.path)));
  const checked=seal({base:bundle.base,files});
  if(checked.digest!==bundle.digest) throw invalid();
  return checked;
}

async function capture(project) {
  return seal(await scan(project));
}

// Keep the local index out of the portable bundle. Bind its contents to the local authorisation.
async function snapshot(project,{sending=false}={}) {
  const state=await scan(project);
  const visible=new Set(state.files.map(file=>file.path));
  if(sending && [...state.stagedChanges].some(file=>!visible.has(file)))
    throw new Error('存在只在暂存区可见的改动，请先在本机核对。交接不会替换 Git 暂存区。');
  return {bundle:seal(state),identity:state.identity,indexHash:state.indexHash,staged:state.stagedChanges.size,excluded:state.excluded};
}

function matchBase(snapshot,bundle) {
  if(snapshot.base!==bundle.base) throw new Error('双方 Git HEAD 基线不一致。');
  for(const file of bundle.files) {
    const original=snapshot.tracked.get(file.path);
    if((file.action==='add')===Boolean(original) ||
        file.action==='modify' && blobHash(Buffer.from(file.content,'base64'),bundle.base)===original.hash)
      throw new Error('交接文件操作与 Git 基线不一致。');
  }
}

async function prepare(project,bundle,previousBundle,identity) {
  const incoming=validate(bundle),previous=previousBundle==null?null:validate(previousBundle);
  const desired=new Map(incoming.files.map(file=>[file.path,file]));
  const paths=new Set([...desired.keys(),...(previous?.files || []).map(file=>file.path)]);
  const snapshot=await scan(project,identity,undefined,paths);
  matchBase(snapshot,incoming);
  if(previous) matchBase(snapshot,previous);
  checkNames(new Set([...snapshot.names,...paths]));
  await checkIgnored(project,[...paths]);
  const current=seal(snapshot);
  const identical=current.digest===incoming.digest;
  const result={base:incoming.base,digest:incoming.digest,identical,files:[]};
  const visible=new Set(current.files.map(file=>file.path));
  if([...snapshot.stagedChanges].some(file=>!visible.has(file) && !(identical && previous && paths.has(file))))
    throw new Error('目标包含工作区快照以外的暂存改动，无法排除冲突。');
  if(identical) return {result,snapshot,operations:[]};
  if(previous ? current.digest!==previous.digest : current.files.length)
    throw new Error('目标有未提交或未跟踪的改动，工作区与冻结基线冲突。');
  const restore=[...paths].filter(file=>!desired.has(file) && snapshot.tracked.has(file));
  const baseline=await originals(project,snapshot,restore);
  const operations=[];
  for(const file of [...paths].sort()) {
    const before=snapshot.versions.get(file) || null;
    const actual=await workspace.readRegular(project,file);
    if(actual?.hash!==before?.hash || actual?.identity!==before?.identity || actual && actual.links!==1n)
      throw new Error('交接路径存在冲突或已被替换。');
    const next=desired.get(file) || baseline.get(file) || entry(file,'delete',null);
    if((before?.hash ?? null)===next.sha256) continue;
    if(before) entry(file,'modify',before.bytes);
    const action=next.content===null?'delete':before?'modify':'add';
    result.files.push({...metadata(next),action});
    operations.push({file,before,next,mode:before?.mode ?? (snapshot.tracked.get(file)?.mode==='100755'?0o755:0o644)});
  }
  return {result,snapshot,operations};
}

async function preview(project,bundle,previousBundle) {
  return (await prepare(project,bundle,previousBundle)).result;
}

async function install(project,bundle,previousBundle,options={}) {
  const {result,snapshot,operations}=await prepare(project,bundle,previousBundle,options.identity);
  options.assertActive?.();
  if(options.indexHash && snapshot.indexHash!==options.indexHash) throw new Error('Git 暂存区已变化，请重新核对。');
  if(active.has(snapshot.identity)) throw new Error('该项目正在安装另一份交接包。');
  if(result.identical) return result;
  active.add(snapshot.identity);
  try {
    await apply(project,snapshot,operations,async stage=>{
      const installed=await scan(project,snapshot.identity,stage);
      if(installed.indexHash!==snapshot.indexHash || seal(installed).digest!==result.digest)
        throw new Error('写入后 Git 基线、索引或文件摘要不一致。');
    },options.journal,options.assertActive);
    return result;
  } finally {
    active.delete(snapshot.identity);
  }
}

module.exports={capture,snapshot,preview,install,validate};
