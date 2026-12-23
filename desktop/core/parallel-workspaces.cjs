'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {ProposalWorkspaces,developmentWorkspace:W}=require('./proposal-workspace.cjs');
const {differences}=require('./workspace.cjs');
const {renameWithRetry}=require('./fs-atomic.cjs');

const sha=value=>createHash('sha256').update(value).digest('hex');
const order=list=>[...list].sort();
const stale=()=>W.staleReview('分支内容或冲突选择已变化，请重新预览合并结果。');
const sameEntries=(a,b)=>a.size===b.size && [...a].every(([name,hash])=>b.get(name)===hash);
const keyFormat=value=>typeof value==='string' && /^[a-f\d]{64}$/.test(value);
const limitBytes=256*1024;
const manualChoice=hash=>'manual:'+hash;
const emptyVersion=exists=>({exists,text:'',eol:'lf',bom:false});

function choicesMap(value) {
  if(!value || typeof value!=='object' || Array.isArray(value)) throw new Error('冲突选择无效。');
  return new Map(Object.entries(value));
}

function decodeText(file,bytes) {
  const raw=W.asText(file,bytes,true);
  if(raw===null) return null;
  const bom=raw.startsWith('\uFEFF'),content=bom?raw.slice(1):raw;
  return {exists:true,text:content.replace(/\r\n?/g,'\n'),eol:content.match(/\r\n|\r|\n/)?.[0]==='\r\n'?'crlf':'lf',bom};
}

function encodeText(file,input) {
  if(!input || typeof input.text!=='string' || !['lf','crlf'].includes(input.eol) || typeof input.bom!=='boolean') throw new Error('手工合并内容或换行格式无效。');
  // Reject oversized IPC input before creating more copies. CRLF and a leading
  // BOM are also accepted from a pasted string and are encoded exactly once.
  if(input.text.length>limitBytes*2+1) throw new Error('手工合并内容超过 256 KiB。');
  const text=input.text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');
  if(!text.isWellFormed() || text.includes('\0')) throw new Error('手工合并只支持有效的 UTF-8 文本。');
  const encoded=(input.bom?'\uFEFF':'')+(input.eol==='crlf'?text.replaceAll('\n','\r\n'):text);
  const bytes=Buffer.from(encoded,'utf8');
  if(bytes.length>limitBytes) throw new Error('手工合并内容超过 256 KiB。');
  if(W.containsCredentials(file,bytes,true)) throw new Error('手工合并内容含凭据字段，未保存。');
  return {bytes,hash:sha(bytes),eol:input.eol,bom:input.bom};
}

async function textVersion(root,file,hash) {
  if(hash==null) return {version:emptyVersion(false)};
  const info=await W.statAt(path.join(root,file));
  if(!info?.isFile() || info.isSymbolicLink() || info.nlink!==1n) throw stale();
  if(info.size>BigInt(limitBytes)) return {version:emptyVersion(true),reason:'有文件版本超过 256 KiB，仅可选择整份文件。'};
  const data=await readRevision(root,file,hash),version=decodeText(file,data.bytes);
  if(!version) return {version:emptyVersion(true),reason:'此文件含二进制或非 UTF-8 内容，仅可选择整份文件。'};
  if(W.containsCredentials(file,data.bytes,true)) throw new Error('文件版本含凭据字段，无法打开。');
  return {version,mode:data.mode};
}

async function manualData(group,file,draft) {
  const root=await W.checkedFolder(group.home,'manual'),info=await W.statAt(path.join(root,draft.hash));
  if(!info?.isFile() || info.isSymbolicLink() || info.nlink!==1n || info.size>BigInt(limitBytes)) throw new Error('手工合并稿不可用或已被替换。');
  const data=await W.readRegular(root,draft.hash);
  if(data?.hash!==draft.hash || !decodeText(file,data.bytes) || W.containsCredentials(file,data.bytes,true)) throw new Error('手工合并稿内容校验失败。');
  return {...data,mode:draft.mode};
}

async function putManual(group,file,draft,bytes) {
  const root=await W.checkedFolder(group.home,'manual',true),target=path.join(root,draft.hash);
  if(await W.statAt(target)) {await manualData(group,file,draft);return;}
  const tmp=path.join(root,'building-'+randomUUID());
  const handle=await fs.open(tmp,'wx',0o600);
  try {
    try {await handle.writeFile(bytes);await handle.sync();} finally {await handle.close();}
    await renameWithRetry(tmp,target);
  } finally {await fs.rm(tmp,{force:true});}
}

function branchSpecs(branches,trial=false) {
  if(trial && (!Array.isArray(branches) || branches.length!==1)) throw new Error('方案试改只能有一个独立步骤。');
  if(!trial && (!Array.isArray(branches) || branches.length<2 || branches.length>4)) throw new Error('并行开发需要 2 至 4 个独立步骤。');
  const ids=new Set();
  return branches.map(branch=>{
    if(!branch || typeof branch.id!=='string' || !branch.id.trim() || branch.id.length>256 || branch.id==='base' || ids.has(branch.id) ||
      typeof branch.roleName!=='string' || !branch.roleName.trim() || branch.roleName.length>120 ||
      typeof branch.goal!=='string' || !branch.goal.trim() || branch.goal.length>24000) throw new Error('并行步骤的编号、职位或任务无效。');
    ids.add(branch.id);return {id:branch.id,roleName:branch.roleName,goal:branch.goal};
  });
}

function protectedPaths(base) {
  const paths=new Set();
  for(const file of base.keys()) {
    let current='';
    for(const part of file.split('/')) {current=current?current+'/'+part:part;paths.add(current);}
  }
  return paths;
}

function compatibleTree(files) {
  const nodes=new Map();
  for(const file of files.keys()) {
    let current='';
    for(const part of file.split('/')) {
      current=current?current+'/'+part:part;
      const key=current.normalize('NFC').toLowerCase(),isFile=current===file,old=nodes.get(key);
      if(old && (old.name!==current || old.isFile!==isFile)) throw new Error('分支间存在文件与目录、大小写或等价字符冲突，请先调整名称：'+current);
      nodes.set(key,{name:current,isFile});
    }
  }
}

async function readRevision(root,file,hash) {
  if(hash==null) return null;
  const actual=await W.readRegular(root,file);
  if(actual?.hash!==hash) throw stale();
  return actual;
}

async function parentDirectory(root,file) {
  let parent=root;
  for(const segment of file.split('/').slice(0,-1)) parent=await W.checkedFolder(parent,segment,true);
  return parent;
}

async function installPrivate(root,file,data,replace=false) {
  const parent=await parentDirectory(root,file),dest=path.join(root,file);
  if(!replace) {await fs.writeFile(dest,data.bytes,{flag:'wx',mode:data.mode | 0o600});return;}
  const tmp=path.join(parent,'.parallel-write-'+randomUUID());
  try {await fs.writeFile(tmp,data.bytes,{flag:'wx',mode:data.mode | 0o600});await renameWithRetry(tmp,dest);}
  finally {await fs.rm(tmp,{force:true});}
}

async function runBounded(items,limit,fn) {
  let next=0;
  const workers=Array.from({length:Math.min(limit,items.length)},async()=>{
    while(next<items.length) {
      const idx=next++;
      await fn(items[idx],idx);
    }
  });
  await Promise.all(workers);
}

async function copyTree(to,files,get) {
  const entries=[...files.entries()];
  const dirCache=new Map([['',to]]);
  const dirs=new Set();
  for(const [file] of entries) {
    W.assertTracked(file,true);
    const parts=file.split('/').slice(0,-1);
    let cur='';
    for(const part of parts) {cur=cur?cur+'/'+part:part;dirs.add(cur);}
  }
  for(const dir of [...dirs].sort((a,b)=>a.split('/').length-b.split('/').length || (a<b?-1:1))) {
    const slash=dir.lastIndexOf('/');
    const parent=slash===-1?'':dir.slice(0,slash);
    const name=slash===-1?dir:dir.slice(slash+1);
    dirCache.set(dir,await W.checkedFolder(dirCache.get(parent),name,true));
  }
  await runBounded(entries,16,async([file,hash])=>{
    const data=await get(file,hash);
    if(data?.hash!==hash) throw stale();
    await fs.writeFile(path.join(to,file),data.bytes,{flag:'wx',mode:data.mode | 0o600});
  });
}

// A reviewed directory is a cache. It must match the approved file list
// exactly, even if another process put an ordinarily ignored file in it.
async function viewMatches(root,files) {
  const expected=protectedPaths(files);
  let count=0;
  async function visit(parent,relative) {
    for await(const entry of await fs.opendir(parent)) {
      const name=relative?relative+'/'+entry.name:entry.name;
      if(!expected.has(name) || entry.isSymbolicLink()) return false;
      if(files.has(name)) {
        if(!entry.isFile() || (await W.statAt(path.join(parent,entry.name)))?.nlink!==1n) return false;
        if((await W.readRegular(root,name))?.hash!==files.get(name)) return false;
        count++;
      } else if(!entry.isDirectory() || !await visit(await W.checkedFolder(parent,entry.name),name)) return false;
    }
    return true;
  }
  return await visit(root,'') && count===files.size;
}

async function fileDiff(paths,from,to,base,after) {
  const beforeText=new Map(),afterText=new Map();let count=0;
  for(const file of paths) {
    if(count>=14) break;
    if(W.asText(file,Buffer.alloc(0),true)===null) continue;
    const before=base.has(file)?await from(file,base.get(file)):null;
    const next=after.has(file)?await to(file,after.get(file)):null;
    const oldText=before?W.asText(file,before.bytes,true):null,newText=next?W.asText(file,next.bytes,true):null;
    if((before && oldText===null) || (next && newText===null)) continue;
    if(before) beforeText.set(file,oldText);
    if(next) afterText.set(file,newText);
    count++;
  }
  return differences({files:beforeText,complete:true},{files:afterText,complete:true}).diff;
}

async function checkedIdentity(parent,name,wanted) {
  const dir=await W.checkedFolder(parent,name);
  if(W.identity(await W.statAt(dir))!==wanted) throw new Error('并行副本目录已被替换，已停止操作。');
  return dir;
}

class ParallelWorkspaces {
  constructor(dataDir,relayLock) {this.proposals=new ProposalWorkspaces(dataDir,relayLock);}
  reference(id) {return 'parallel-integration:'+W.keyFor(id);}
  async prepare(id,project,branches,{trial=false}={}) {
    const defs=branchSpecs(branches,trial),reference=this.reference(id);
    await this.proposals.createDevelopment(reference,project);
    const loc=await this.proposals.locate(reference,project);
    return W.locked(loc.locks,'parallel-'+loc.key,async()=>{
      const m=await this.proposals.metadata(loc),home=path.join(loc.folder,'parallel');
      if(!await W.statAt(home)) {
        const tmp=await fs.mkdtemp(path.join(loc.folder,'parallel-building-'));
        try {
          const base=new Map(m.baseline),seed=await W.checkedFolder(tmp,'base',true);
          // loc.cwd was captured once by createDevelopment; subsequent copies never reread the original project.
          await copyTree(seed,base,(file,hash)=>readRevision(loc.cwd,file,hash));
          const parents=await W.checkedFolder(tmp,'branches',true);
          const identities={};
          await Promise.all(defs.map(async(def,index)=>{
            const dir=await W.checkedFolder(parents,'w'+(index+1),true);
            await copyTree(dir,base,(file,hash)=>readRevision(seed,file,hash));
            identities[W.keyFor(def.id)]=W.identity(await W.statAt(dir));
          }));
          await W.checkedFolder(tmp,'views',true);await W.checkedFolder(tmp,'tests',true);
          await W.writeJSON(path.join(tmp,'group.json'),{version:1,id,project:loc.identity,branches:defs,identities,baseIdentity:W.identity(await W.statAt(seed)),...(trial?{trial:true}:{}),
            baseline:[...base],baseDigest:sha(JSON.stringify(order(base.keys()).map(name=>[name,base.get(name)])))});
          await renameWithRetry(tmp,home);
        } finally {await fs.rm(tmp,{recursive:true,force:true});}
      }
      const group=await this.group(loc,id);
      if(JSON.stringify(group.state.branches)!==JSON.stringify(defs)) throw new Error('这一组已经绑定了不同的职位或任务。');
      return {directories:Object.fromEntries(group.dirs),...(trial?{baseDigest:group.state.baseDigest}:{})};
    });
  }
  async group(loc,id,stepId) {
    const home=await W.checkedFolder(loc.folder,'parallel'),metadata=path.join(home,'group.json');
    const state=await W.jsonAt(metadata);
    if(!state || state.version!==1 || state.id!==id || state.project!==loc.identity || !Array.isArray(state.baseline)) throw new Error('并行副本与原项目不匹配。');
    branchSpecs(state.branches,state.trial===true);
    const base=new Map(state.baseline);
    for(const [file,hash] of base) {W.assertTracked(file,true);if(!keyFormat(hash)) throw new Error('并行基线无效。');}
    if(sha(JSON.stringify(order(base.keys()).map(name=>[name,base.get(name)])))!==state.baseDigest) throw new Error('并行基线的清单已变化。');
    const seed=await checkedIdentity(home,'base',state.baseIdentity),parent=await W.checkedFolder(home,'branches'),dirs=new Map();
    for(const [index,branch] of state.branches.entries()) {
      if(stepId!==undefined && stepId!==branch.id) continue;
      dirs.set(branch.id,await checkedIdentity(parent,'w'+(index+1),state.identities[W.keyFor(branch.id)]));
    }
    const manuals=new Map(state.manualDrafts || []);
    for(const [file,draft] of manuals) {
      W.assertTracked(file,true);
      if(!draft || !keyFormat(draft.hash) || !keyFormat(draft.input) || !['lf','crlf'].includes(draft.eol) || typeof draft.bom!=='boolean' ||
        !Number.isInteger(draft.mode) || draft.mode<0 || draft.mode>0o777) throw new Error('手工合并稿记录无效。');
    }
    return {loc,home,metadata,state,base,seed,dirs,manuals,protected:protectedPaths(base)};
  }
  async withGroup(id,project,action,recoverProject=true,stepId) {
    const loc=await this.proposals.locate(this.reference(id),project,false);
    return W.locked(loc.locks,'parallel-'+loc.key,async()=>{
      if(recoverProject) await this.proposals.recoverIfPending(loc);
      const proposal=await this.proposals.metadata(loc),group=await this.group(loc,id,stepId);
      if(proposal.scope!=='development') throw new Error('并行工作区的项目类型无效。');
      if(group.state.pending) {
        if(!recoverProject) throw new Error('此组采纳正在恢复，暂时无法编辑冲突。');
        const prior=proposal.acceptedReviews?.find(([key])=>key===group.state.pending.proposalKey);
        if(prior) group.state.accepted={key:group.state.pending.key,files:prior[1]};
        delete group.state.pending;await W.writeJSON(group.metadata,group.state);
      }
      return action(group);
    });
  }
  branchDirectory(id,project,stepId,{targetOnly=false}={}) {
    return this.withGroup(id,project,group=>{
      if(!group.dirs.has(stepId)) throw new Error('这个职位不属于当前并行工作组。');
      return group.dirs.get(stepId);
    },true,targetOnly?stepId:undefined);
  }
  continuationDirectory(id,project,stepId,expectedIdentity,verifyFiles=false) {
    return this.withGroup(id,project,async group=>{
      const cwd=group.dirs.get(stepId);
      if(!cwd || group.state.accepted) throw new Error('该职位副本不存在或已采纳。');
      const info=await W.statAt(cwd);
      if(!info?.isDirectory() || info.isSymbolicLink() ||
          W.identity(info)!==group.state.identities[W.keyFor(stepId)]) throw new Error('职位副本目录已被替换。');
      const identity=W.identity(info)+'/'+info.birthtimeNs;
      if(expectedIdentity!==undefined && identity!==expectedIdentity) throw new Error('已预留的职位副本目录已被替换。');
      if(verifyFiles) {
        // Links, including untracked files and ignored directories, could
        // route a write in this copy to another workspace.
        let count=0;
        const pending=[cwd];
        while(pending.length) {
          const parent=pending.pop();
          for await(const entry of await fs.opendir(parent)) {
            if(++count>30000) throw new Error('职位副本目录项过多，无法确认隔离。');
            const filename=path.join(parent,entry.name),stat=await W.statAt(filename);
            if(stat?.isDirectory() && !stat.isSymbolicLink()) pending.push(await W.checkedFolder(parent,entry.name));
            else if(!stat?.isFile() || stat.isSymbolicLink() || stat.nlink!==1n) throw new Error('职位副本包含链接或特殊文件，无法确认隔离。');
          }
        }
        const current=await W.statAt(cwd);
        if(!current?.isDirectory() || current.isSymbolicLink() ||
            W.identity(current)+'/'+current.birthtimeNs!==identity) throw new Error('职位副本在核对期间已被替换。');
      }
      return {cwd,identity};
    },false,stepId);
  }
  async revisions(group) {
    const branches=[];
    for(const def of group.state.branches) {
      const root=group.dirs.get(def.id),entries=await W.inventory(root,null,null,true,group.protected);
      const files=W.delta(group.base,entries);
      branches.push({...def,root,entries,files});
    }
    const signature=sha(JSON.stringify([group.state.id,group.loc.identity,group.state.baseDigest,
      branches.map(b=>[b.id,b.files.map(file=>[file,b.entries.get(file) ?? null])])]));
    return {branches,signature};
  }
  async plan(group,choices,includeDiff) {
    const selection=choicesMap(choices);
    const {branches,signature}=await this.revisions(group);
    const changed=order(new Set(branches.flatMap(b=>b.files))),base=group.base;
    const merged=new Map(base),sources=new Map(),inputs=new Map(),conflicts=[],allConflicts=[];
    const getBase=(file,hash)=>readRevision(group.seed,file,hash);
    for(const file of changed) {
      const previous=base.get(file),authors=branches.filter(b=>b.entries.get(file)!==previous);
      const variants=new Map(authors.map(branch=>[branch.entries.get(file) ?? null,branch]));
      let next;
      if(variants.size===1) {
        const [hash,branch]=[...variants][0];next={hash,root:branch.root};
      } else if(previous && !variants.has(null) && W.asText(file,Buffer.alloc(0),true)!==null) {
        const original=await getBase(file,previous),bytes=[];
        for(const [hash,branch] of variants) bytes.push((await readRevision(branch.root,file,hash)).bytes);
        try {
          const content=W.mergeVariants(file,original.bytes,bytes,true);
          const hash=sha(content);next={hash,data:{hash,bytes:content,mode:original.mode}};
        } catch(error) {if(!/采纳冲突/.test(error.message)) throw error;}
      }
      if(!next) {
        const input=sha(JSON.stringify([file,previous ?? null,authors.map(branch=>[branch.id,branch.entries.get(file) ?? null])]));
        const saved=group.manuals.get(file),manual=saved?.input===input?saved:null;
        inputs.set(file,{input,authors,manual});
        const conflict={file,branches:authors.map(b=>b.id)},choice=selection.get(file);
        if(manual) conflict.manualChoice=manualChoice(manual.hash);
        if(selection.has(file)) {
          if(choice==='base') next={hash:previous ?? null,root:group.seed};
          else if(manual && choice===conflict.manualChoice) next={hash:manual.hash,data:await manualData(group,file,manual)};
          else {
            const branch=authors.find(b=>b.id===choice);
            if(branch) next={hash:branch.entries.get(file) ?? null,root:branch.root};
            else if(group.state.latest?.choices?.[file]===choice || (saved && !manual && choice===manualChoice(saved.hash))) selection.delete(file);
            else throw new Error('冲突选择不是这个文件的参与职位：'+file);
          }
          if(next) conflict.choice=choice;
        }
        if(!next) conflicts.push(conflict);
        allConflicts.push(conflict);
      }
      if(next && next.hash!==previous) {
        if(next.hash===null) merged.delete(file);else merged.set(file,next.hash);
        sources.set(file,next);
      }
    }
    for(const file of selection.keys()) {
      if(allConflicts.some(c=>c.file===file)) continue;
      if(Object.hasOwn(group.state.latest?.choices || {},file)) selection.delete(file);
      else throw new Error('选择不属于当前需要处理的冲突：'+file);
    }
    compatibleTree(merged);
    const selected=Object.fromEntries(order(selection.keys()).map(file=>[file,selection.get(file)]));
    const reviewKey=sha(JSON.stringify([signature,Object.entries(selected)]));
    const files=order(new Set([...W.delta(base,merged),...conflicts.map(c=>c.file)]));
    const read=(file,hash)=>{
      const source=sources.get(file);
      return source?.data || readRevision(source?.root || group.seed,file,hash);
    };
    const summaries=[];
    for(const branch of branches) {
      const {id,roleName,goal,files}=branch;
      const diff=includeDiff?await fileDiff(files,getBase,(file,hash)=>readRevision(branch.root,file,hash),base,branch.entries):'';
      summaries.push({id,roleName,goal,files,diff});
    }
    const result={reviewKey,files,diff:includeDiff?await fileDiff(W.delta(base,merged),getBase,read,base,merged):'',
      conflicts,allConflicts,choices:selected,branches:summaries};
    return {signature,merged,read,inputs,result};
  }
  async publish(group,plan,extra={}) {
    const latest={key:plan.result.reviewKey,choices:plan.result.choices};
    if(group.state.accepted && group.state.accepted.key!==latest.key) throw new Error('本并行组已经采纳，请新建一组修改。');
    const records=[...group.manuals].filter(([file,draft])=>plan.inputs.get(file)?.input===draft.input);
    const next={...group.state,latest,...extra};
    if(next.lastManual && latest.key!==next.lastManual.to) delete next.lastManual;
    if(records.length) next.manualDrafts=records;else delete next.manualDrafts;
    if(JSON.stringify(group.state.latest)!==JSON.stringify(latest) || JSON.stringify(group.state.manualDrafts || [])!==JSON.stringify(records) || Object.keys(extra).length) {
      await W.writeJSON(group.metadata,next);
    }
    return plan.result;
  }
  preview(id,project,choices={}) {
    return this.withGroup(id,project,async group=>{
      const plan=await this.plan(group,choices,true);
      return this.publish(group,plan);
    });
  }
  async currentPlan(group,key) {
    if(!keyFormat(key) || group.state.latest?.key!==key) throw stale();
    const plan=await this.plan(group,group.state.latest.choices,false);
    if(plan.result.reviewKey!==key) throw stale();
    return plan;
  }
  async textInputs(group,plan,file) {
    W.assertTracked(file,true);
    const conflict=plan.inputs.get(file);
    if(!conflict) throw new Error('这个路径不是当前预览中的文件冲突。');
    const original=await textVersion(group.seed,file,group.base.get(file)),variants=[];
    let reason=original.reason,mode=original.mode;
    for(const branch of conflict.authors) {
      const item=await textVersion(branch.root,file,branch.entries.get(file));
      variants.push({id:branch.id,roleName:branch.roleName,...item.version});
      reason ||= item.reason;mode ??= item.mode;
    }
    const result={file,reviewKey:plan.result.reviewKey,editable:!reason,base:original.version,variants,limitBytes};
    if(reason) {
      result.reason=reason;result.base.text='';
      for(const variant of variants) variant.text='';
    } else if(conflict.manual) {
      const draft=conflict.manual,data=await manualData(group,file,draft);
      result.manual={choice:manualChoice(draft.hash),text:decodeText(file,data.bytes).text,eol:draft.eol,bom:draft.bom};
    }
    return {result,input:conflict.input,mode:mode ?? 0o644};
  }
  conflictText(id,project,key,file) {
    return this.withGroup(id,project,async group=>{
      const plan=await this.currentPlan(group,key),{result}=await this.textInputs(group,plan,file);
      await this.verify(group,plan);
      return result;
    },false);
  }
  saveConflictText(id,project,key,file,input,pendingChoices,operationId) {
    return this.withGroup(id,project,async group=>{
      if(group.state.accepted) throw new Error('这组改动已采纳，无法更换手工合并稿。');
      if(operationId!==undefined && (typeof operationId!=='string' || !operationId.trim() || operationId.length>128 || /[\x00-\x1f]/.test(operationId))) throw new Error('手工合并的保存编号无效。');
      const prior=await this.currentPlan(group,key);
      const original=await this.textInputs(group,prior,file);
      if(!original.result.editable) throw new Error(original.result.reason);
      const candidate=encodeText(file,input);
      const draft={input:original.input,hash:candidate.hash,eol:candidate.eol,bom:candidate.bom,mode:original.mode};
      const choices=choicesMap(pendingChoices===undefined?group.state.latest.choices:pendingChoices);
      choices.set(file,manualChoice(candidate.hash));
      await putManual(group,file,draft,candidate.bytes);
      group.manuals.set(file,draft);
      const plan=await this.plan(group,Object.fromEntries(choices),true);
      if(plan.signature!==prior.signature || plan.inputs.get(file)?.input!==original.input || plan.result.choices[file]!==manualChoice(candidate.hash)) throw stale();
      await this.verify(group,plan);
      const from=key,to=plan.result.reviewKey;
      const receipt={from,to,file,...(operationId===undefined?{}:{operationId})};
      const result=await this.publish(group,plan,{lastManual:receipt});
      try {
        // Branch writers do not hold the group lock. Reject an edit that races
        // even the final metadata commit, and retain the former user choices.
        await manualData(group,file,draft);await this.verify(group,plan);
      } catch(error) {await W.writeJSON(group.metadata,group.state);throw error;}
      return result;
    },false);
  }
  recoverConflictText(id,project,from,file,operationId) {
    return this.withGroup(id,project,async group=>{
      const {lastManual,latest}=group.state;
      if(!lastManual || lastManual.from!==from || lastManual.file!==file || lastManual.operationId!==operationId || latest?.key!==lastManual.to) return null;
      const current=await this.plan(group,latest.choices,true);
      await this.verify(group,current);
      return this.publish(group,current);
    },false);
  }
  async reviewed(group,key) {
    const plan=await this.currentPlan(group,key);
    if(plan.result.conflicts.length) throw new Error('仍有文件冲突，请为每个文件选择职位版本、保留基线，或编辑文本合并结果。');
    return plan;
  }
  async verify(group,plan) {
    if((await this.revisions(group)).signature!==plan.signature) throw stale();
  }
  async buildView(group,key,plan) {
    const views=await W.checkedFolder(group.home,'views'),directory=path.join(views,key);
    let modified=false;
    if(await W.statAt(directory)) {
      await W.checkedFolder(views,key);
      if(await viewMatches(directory,plan.merged)) return directory;
      modified=true;
    }
    const tmp=await fs.mkdtemp(path.join(views,'building-'));
    try {
      await copyTree(tmp,plan.merged,plan.read);
      if(modified) await renameWithRetry(directory,path.join(views,'edited-'+randomUUID()));
      await renameWithRetry(tmp,directory);
    } finally {await fs.rm(tmp,{recursive:true,force:true});}
    return directory;
  }
  reviewedDirectory(id,project,key) {
    return this.withGroup(id,project,async group=>{
      const plan=await this.reviewed(group,key),directory=await this.buildView(group,key,plan);
      await this.verify(group,plan);
      return directory;
    });
  }
  testCopy(id,project,key) {
    return this.withGroup(id,project,async group=>{
      const plan=await this.reviewed(group,key),tests=await W.checkedFolder(group.home,'tests');
      const testRoot=W.identity(await W.statAt(tests)),directory=await fs.mkdtemp(path.join(tests,'verification-')),original=W.identity(await W.statAt(directory));
      let disposed=false;
      const dispose=async()=>{
        if(disposed) return;
        await checkedIdentity(group.home,'tests',testRoot);
        const info=await W.statAt(directory);
        if(info) {
          if(!info.isDirectory() || info.isSymbolicLink() || W.identity(info)!==original || path.relative(tests,directory).includes(path.sep)) throw new Error('测试副本已被替换。');
          await fs.rm(directory,{recursive:true,force:true,maxRetries:3,retryDelay:60});
        }
        disposed=true;
      };
      try {await copyTree(directory,plan.merged,plan.read);await this.verify(group,plan);} catch(error) {await dispose();throw error;}
      return {directory,dispose};
    });
  }

  undoPreview(id,project,choices) {
    return this.withGroup(id,project,group=>{
      if(!group.state.accepted) throw new Error('只有已采纳的并行改动可以撤销。');
      return this.proposals.undoPreview(group.loc.id,group.loc.root,choices);
    });
  }

  adoptionChanges(id,project) {
    return this.withGroup(id,project,group=>group.state.accepted?this.proposals.adoptionChanges(group.loc.id,group.loc.root):null);
  }

  undoApply(id,project,expectedReviewKey,choices) {
    return this.withGroup(id,project,group=>{
      if(!group.state.accepted) throw new Error('只有已采纳的并行改动可以撤销。');
      return this.proposals.undoApply(group.loc.id,group.loc.root,expectedReviewKey,choices);
    });
  }

  accept(id,project,key,trialDigest) {
    return this.withGroup(id,project,async group=>{
      const {state,loc}=group;
      if(state.trial===true?trialDigest!==state.baseDigest:trialDigest!==undefined) throw W.staleReview('方案试改基线与保存的记录不匹配。');
      if(state.accepted) {
        if(state.accepted.key===key) return [...state.accepted.files];
        throw stale();
      }
      const plan=await this.reviewed(group,key);
      const verify=()=>this.verify(group,plan);
      const current=await W.inventory(loc.cwd,null,null,true),changes=W.delta(current,plan.merged);
      for(const file of changes) if(!plan.merged.has(file)) await fs.unlink(path.join(loc.cwd,file));
      for(const file of changes) {
        if(!plan.merged.has(file)) continue;
        await installPrivate(loc.cwd,file,await plan.read(file,plan.merged.get(file)),current.has(file));
      }
      const prepared=await W.inventory(loc.cwd,null,null,true);
      if(!sameEntries(prepared,plan.merged)) throw stale();
      const native=await this.proposals.diff(loc.id,loc.root);
      await verify();
      if(!native.files.length) {
        state.accepted={key,files:[]};await W.writeJSON(group.metadata,state);return [];
      }
      state.pending={key,proposalKey:native.reviewKey};await W.writeJSON(group.metadata,state);
      const files=await this.proposals.accept(loc.id,loc.root,native.reviewKey,verify,state.trial===true?group.base:undefined);
      state.accepted={key,files};delete state.pending;await W.writeJSON(group.metadata,state);
      return [...files];
    });
  }
}

module.exports={ParallelWorkspaces};
