'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {execFile}=require('node:child_process');
const {createHash}=require('node:crypto');
const {directory,within}=require('./workspace.cjs');
const {developmentWorkspace:W}=require('./proposal-workspace.cjs');
const {printable}=require('./rpc.cjs');
const {normalizeCheck,failedLogExcerpt}=require('./github-checks.cjs');

const sha=value=>createHash('sha256').update(value).digest('hex');
const oid=value=>typeof value==='string' && /^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(value);
const bytesHash=value=>value===null || typeof value==='string' && /^[a-f\d]{64}$/.test(value);
const branchPattern=/^agentdeck\/[a-f\d]{24}$/;
const clean=value=>value.toString('utf8').trimEnd();
const nullSeparated=value=>value.toString('utf8').split('\0').filter(Boolean);
const relative=value=>value.split(path.sep).join('/');
const limitFiles=160;
const gitEnvironmentKeys=new Set(['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_OBJECT_DIRECTORY','GIT_ALTERNATE_OBJECT_DIRECTORIES','GIT_NAMESPACE','GIT_PREFIX','GIT_CEILING_DIRECTORIES','GIT_CONFIG_COUNT','GIT_CONFIG_PARAMETERS','GIT_LITERAL_PATHSPECS','GIT_GLOB_PATHSPECS','GIT_NOGLOB_PATHSPECS','GIT_ICASE_PATHSPECS']);

function runProcess(binary,args,{cwd,extra={},input,allow=[0],limit=2*1024*1024,timeout=30000,signal}={}) {
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!gitEnvironmentKeys.has(key.toUpperCase())));
  Object.assign(env,{LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1',GH_PROMPT_DISABLED:'1',...extra});
  return new Promise((resolve,reject)=>{
    const child=execFile(binary,args,{cwd,env,windowsHide:true,encoding:'buffer',maxBuffer:limit,timeout,signal},(error,stdout,stderr)=>{
      if (!error || allow.includes(error.code)) return resolve({stdout,code:error?.code || 0});
      const detail=printable(String(stderr || '').replace(/(https?:\/\/)[^\s/@]+@/gi,'$1[已隐藏]@')) || (error.code==='ENOENT'?'本机找不到 '+path.basename(binary):'命令退出或超时。');
      reject(new Error(detail));
    });
    child.stdin?.on('error',()=>{});
    child.stdin?.end(input);
  });
}

function projectFile(value) {
  const file=W.safeRelative(value);
  if (file.split('/').some(part=>/^\.git(?::|$)|^git~[1-9]$/i.test(part))) throw new Error('Git 交付只能选择项目文件。');
  return file;
}

function taskChanges(value) {
  if (!Array.isArray(value) || value.length>limitFiles) throw new Error('Git 交付需要本轮可核对的文件变更，最多 160 个路径。');
  const known=new Set();
  return value.map(item=>{
    const file=projectFile(item?.file),fold=file.normalize('NFC').toLowerCase();
    if (known.has(fold) || !bytesHash(item.before) || !bytesHash(item.after) || item.before===item.after) throw new Error('本轮文件的变更证据无效。');
    known.add(fold);
    return {file,before:item.before,after:item.after,status:'available',kind:item.before===null?'add':item.after===null?'delete':'change'};
  });
}

function refFor(taskId) {
  if(typeof taskId!=='string' || !taskId.trim() || taskId.length>256) throw new Error('Git 交付缺少任务标识。');
  return 'agentdeck/'+sha(taskId).slice(0,24);
}

function parseEntries(raw,head) {
  const result=new Map();
  for(const item of nullSeparated(raw)) {
    const tab=item.indexOf('\t'),file=item.slice(tab+1);
    const match=(head?/^(\d+) \w+ ([a-f\d]+)$/:/^(\d+) ([a-f\d]+) ([0-3])$/).exec(item.slice(0,tab));
    if (tab<0 || !match || !oid(match[2])) throw new Error('Git 返回了无效的文件版本。');
    const record={mode:match[1],hash:match[2],stage:head?0:Number(match[3])};
    const versions=result.get(file) || [];
    versions.push(record);result.set(file,versions);
  }
  return result;
}

function relationCollisions(paths,selected) {
  const caseAliases=process.platform==='win32';
  const normalized=value=>caseAliases?value.toLowerCase():value;
  const target=normalized(selected);
  return paths.some(file=>file!==selected && (normalized(file)===target || normalized(file).startsWith(target+'/') || target.startsWith(normalized(file)+'/')));
}

function validateSelection(value,candidates) {
  if (value===undefined) return null;
  if (!Array.isArray(value) || value.length>limitFiles) throw new Error('请选择要交付的任务文件。');
  const names=new Set(candidates.map(item=>item.file));
  for(const file of value) if (!names.has(file)) throw new Error('提交列表包含当前任务之外的文件。');
  return new Set(value);
}

function block(file,reason) {return {...file,status:'blocked',reason};}

async function scratch(action) {
  const temp=await fs.realpath(os.tmpdir()),folder=await fs.mkdtemp(path.join(temp,'agentdeck-git-'));
  try { return await action(folder); }
  finally {
    const owned=await fs.realpath(folder);
    if (owned!==folder || path.dirname(owned)!==temp || !path.basename(owned).startsWith('agentdeck-git-')) throw new Error('Git 临时目录路径已变化。');
    await fs.rm(owned,{recursive:true,force:true,maxRetries:4,retryDelay:65});
  }
}

function ghCoordinates(value) {
  const match=/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+)\/?$/i.exec(value);
  if (!match) return '';
  return 'github.com/'+match[1]+'/'+match[2].replace(/\.git$/i,'');
}

class GitDelivery {
  constructor({git='git',gh='gh'}={}) {this.git=git;this.gh=gh;}

  async command(root,args,options={}) {
    return runProcess(this.git,['--no-optional-locks','-c','core.quotepath=false','-C',root,...args],options);
  }

  async text(root,args,options) {return clean((await this.command(root,args,options)).stdout);}

  ghCommand(root,args,options={}) {return runProcess(this.gh,args,{cwd:root,...options});}

  async repo(project) {
    const selected=await directory(project),root=await directory(await this.text(selected,['rev-parse','--show-toplevel']));
    if (!within(root,selected)) throw new Error('当前项目不在 Git 工作目录中。');
    return {root,selected,prefix:relative(path.relative(root,selected))};
  }

  async base(root) {
    const [ref,head,format]=await Promise.all([
      this.text(root,['symbolic-ref','--quiet','HEAD'],{allow:[0,1]}),
      this.text(root,['rev-parse','--verify','--quiet','HEAD^{commit}'],{allow:[0,1]}),
      this.text(root,['rev-parse','--show-object-format']),
    ]);
    if (!ref.startsWith('refs/heads/') || (head && !oid(head)) || !['sha1','sha256'].includes(format)) throw new Error('请选择本机 Git 分支后再交付。');
    return {ref,branch:ref.slice('refs/heads/'.length),head,zero:'0'.repeat(format==='sha1'?40:64)};
  }

  async remotes(root) {
    const names=(await this.text(root,['remote'])).split(/\r?\n/).filter(name=>/^[\p{L}\p{N}_][\p{L}\p{N}_.\/-]{0,127}$/u.test(name));
    return Promise.all(names.map(async name=>{
      const addresses=(await this.text(root,['remote','get-url','--push','--all',name],{allow:[0,2,128]})).split(/\r?\n/).filter(Boolean);
      const repository=addresses.length===1?ghCoordinates(addresses[0]):'';
      return {name,github:Boolean(repository),single:addresses.length===1,repository};
    }));
  }

  async snapshots({root,selected,prefix},head,changes,checkoutHead=head) {
    const gitFiles=changes.map(({file})=>prefix?prefix+'/'+file:file);
    const [tree,index,ignored,checkout]=await Promise.all([
      head?this.command(root,['ls-tree','-rz','--full-tree',head],{limit:32*1024*1024}):null,
      this.command(root,['ls-files','--stage','-z'],{limit:32*1024*1024}),
      this.command(root,['check-ignore','--no-index','-z','--stdin'],{input:gitFiles.join('\0')+'\0',allow:[0,1]}),
      checkoutHead && checkoutHead!==head?this.command(root,['ls-tree','-rz','--full-tree',checkoutHead],{limit:32*1024*1024}):null,
    ]);
    const baseline=parseEntries(tree?.stdout || Buffer.alloc(0),true),staged=parseEntries(index.stdout,false);
    const checkoutTree=checkout?parseEntries(checkout.stdout,true):baseline;
    const existing=[...new Set([...baseline.keys(),...staged.keys()])],ignoredFiles=new Set(nullSeparated(ignored.stdout));
    const result=[];
    for(const [i,change] of changes.entries()) {
      const {file,before,after}=change,gitFile=gitFiles[i],entry={...change,gitFile};
      const old=baseline.get(gitFile)?.[0],pending=staged.get(gitFile) || [];
      if (relationCollisions(existing,gitFile) || old && !['100644','100755'].includes(old.mode)) {
        result.push(block(entry,'此路径与 Git 中的目录、链接或同名文件冲突。'));continue;
      }
      const indexed=checkoutTree.get(gitFile)?.[0];
      if (indexed ? pending.length!==1 || pending[0].stage!==0 || pending[0].mode!==indexed.mode || pending[0].hash!==indexed.hash : pending.length>0) {
        result.push(block(entry,'此文件在暂存区另有改动。'));continue;
      }
      if (!old && ignoredFiles.has(gitFile)) {
        result.push(block(entry,'该新文件命中项目的 Git 忽略规则。'));continue;
      }
      try {
        if (!old && before!==null || old && !before) {result.push(block(entry,'此文件在任务开始时已与 Git 基线不同。'));continue;}
        if (old) {
          const raw=(await this.command(root,['cat-file','blob',old.hash],{limit:W.maxFileBytes})).stdout;
          if (sha(raw)!==before) {
            const filtered=(await this.command(root,['cat-file','--filters','--path='+gitFile,old.hash],{limit:W.maxFileBytes})).stdout;
            if (sha(filtered)!==before) {result.push(block(entry,'此文件在任务开始时已有其它未提交改动。'));continue;}
          }
        }
        const current=await W.readRegular(selected,file);
        if ((current?.hash??null)!==after) {result.push(block(entry,'工作区文件已变化，请重新核对后再交付。'));continue;}
        if (current && W.containsCredentials(file,current.bytes,true)) {result.push(block(entry,'文件内容含待核对的凭据字段。'));continue;}
        result.push({...entry,old:old?.hash || null,mode:old?.mode || '100644'});
      } catch(error) {result.push(block(entry,printable(error.message) || '无法核对该文件的内容。'));}
    }
    return result;
  }

  async objectFor(repo,item,extra) {
    if(item.after===null) return null;
    const current=await W.readRegular(repo.selected,item.file);
    if(current?.hash!==item.after) throw W.staleReview('文件在准备提交期间变化，请重新查看 Git 预览：'+item.file);
    const hash=await this.text(repo.root,['hash-object','-w','--stdin','--path='+item.gitFile],{input:current.bytes,extra});
    if(!oid(hash)) throw new Error('Git 未返回有效的文件对象。');
    return hash;
  }

  async plan(input,folder) {
    const branch=refFor(input.taskId),changes=taskChanges(input.changes ?? []),selection=validateSelection(input.files,changes);
    let repo,base;
    try {repo=await this.repo(input.project);base=await this.base(repo.root);}
    catch(error) {return {view:{state:'blocked',reason:error.message,files:[],selectedFiles:[],diff:'',remotes:[]}};}
    const remoteEntries=await this.remotes(repo.root);
    const previous=input.previous;
    const parent=previous?.commit || base.head;
    const display={baseBranch:base.branch,baseCommit:previous?.baseCommit || base.head,branch,files:[],selectedFiles:[],diff:'',remotes:remoteEntries.map(({name,github,single})=>({name,github,single}))};
    if(previous && (!oid(previous.commit) || previous.branch!==branch || base.branch!==previous.baseBranch || !previous.pr?.number)) {
      throw new Error('请回到原任务的基准分支，核对要更新的 PR。');
    }
    if (!changes.length) return {view:{...display,state:'blocked',reason:'这轮没有可核对的任务文件变更。'}};
    const candidates=await this.snapshots(repo,parent,changes,base.head);
    const objects=path.join(folder,'objects'),index=path.join(folder,'index');
    const originalObjects=await this.text(repo.root,['rev-parse','--path-format=absolute','--git-path','objects']);
    await fs.mkdir(path.join(objects,'info'),{recursive:true});
    await fs.writeFile(path.join(objects,'info','alternates'),relative(originalObjects)+'\n',{flag:'wx'});
    const env={GIT_INDEX_FILE:index,GIT_OBJECT_DIRECTORY:objects};
    for (const [i,item] of candidates.entries()) {
      if (item.status!=='available' || selection && !selection.has(item.file)) continue;
      const hash=await this.objectFor(repo,item,env);
      candidates[i]=hash===item.old?block(item,'Git 转换后的内容与基线相同。'):{...item,object:hash};
    }
    const selected=candidates.filter(item=>selection?selection.has(item.file):item.status==='available');
    display.files=candidates.map(({file,kind,status,reason})=>({file,kind,status,...(reason?{reason}:{})}));
    display.selectedFiles=selected.map(item=>item.file);
    if (!selected.length || selected.some(item=>item.status!=='available')) return {view:{...display,state:'blocked',reason:selected.length?'请取消选择无法核对的文件。':'请选择至少一个已核对的改动文件。'}};
    await this.command(repo.root,['read-tree',parent || '--empty'],{extra:env});
    const entries=selected.map(item=>`${item.object?item.mode:'0'} ${item.object || base.zero}\t${item.gitFile}\0`).join('');
    await this.command(repo.root,['update-index','-z','--index-info'],{extra:env,input:entries});
    const diff=(await this.command(repo.root,['diff','--cached','--no-color','--no-ext-diff','--no-textconv','--no-renames','--full-index',...(parent?[parent]:[])],{extra:env})).stdout.toString('utf8');
    const reviewKey=sha(JSON.stringify([repo.root,base.ref,base.head,parent,branch,selected.map(item=>[item.file,item.before,item.after,item.mode,item.object])]));
    return {view:{...display,state:'ready',diff,reviewKey},repo,base,parent,index,selected};
  }

  preview(input) {return scratch(async folder=>(await this.plan(input,folder)).view);}

  async commit(input) {
    const message=typeof input.message==='string'?input.message.trim():'';
    if(!message || message.length>4000 || message.includes('\0')) throw new Error('请填写提交说明。');
    return scratch(async folder=>{
      const {view,repo,base,parent,index,selected}=await this.plan(input,folder);
      if (view.state!=='ready') throw new Error(view.reason);
      if (view.reviewKey!==input.reviewKey) throw W.staleReview('工作区或基准分支已变化，请重新预览提交。');
      for (const item of selected) {
        if (item.after===null) {
          if (await W.readRegular(repo.selected,item.file)) throw W.staleReview('项目文件已经恢复，请重新预览提交：'+item.file);
        } else if (await this.objectFor(repo,item)!==item.object) throw W.staleReview('Git 文件内容已变化，请重新预览提交：'+item.file);
      }
      const tree=await this.text(repo.root,['write-tree'],{extra:{GIT_INDEX_FILE:index}});
      const ref='refs/heads/'+view.branch;
      let commit=await this.text(repo.root,['rev-parse','--verify','--quiet',ref+'^{commit}'],{allow:[0,1]});
      const previous=input.previous;
      if(previous) {
        const worktrees=await this.command(repo.root,['worktree','list','--porcelain','-z']);
        if(nullSeparated(worktrees.stdout).includes('branch '+ref)) throw new Error('交付分支正在另一个工作目录中检出，请先切回其他分支。');
        if(!commit) throw new Error('原交付分支已移除，请核对当前 PR。');
      }
      if (commit && commit!==previous?.commit) {
        const existing=await this.text(repo.root,['show','-s','--format=%T%n%P%n%B',commit]);
        const [oldTree,oldParent,...body]=existing.split('\n');
        if (oldTree!==tree || oldParent!==parent || body.join('\n').trim()!==message) throw new Error('这轮交付分支已包含一条不同的提交。');
      } else {
        const signing=await this.text(repo.root,['config','--bool','--get','commit.gpgsign'],{allow:[0,1]});
        const args=['commit-tree',tree,...(parent?['-p',parent]:[]),...(signing==='true'?['-S']:[]),'-F','-'];
        commit=await this.text(repo.root,args,{input:message+'\n'});
        if (!oid(commit)) throw new Error('Git 未返回有效的提交编号。');
        const update=previous?`update ${ref} ${commit} ${parent}`:`create ${ref} ${commit}`;
        const command=`start\nverify ${base.ref} ${base.head || base.zero}\n${update}\ncommit\n`;
        await this.command(repo.root,['update-ref','-m','AgentDeck task delivery','--stdin'],{input:command});
      }
      const at=Number(await this.text(repo.root,['show','-s','--format=%ct',commit]))*1000;
      const receipt={branch:view.branch,baseBranch:base.branch,baseCommit:view.baseCommit,commit,files:view.selectedFiles,reviewKey:view.reviewKey,at,message,remotes:view.remotes};
      if(previous) {
        receipt.remote=previous.remote;
        const {commit,pr,failure,at,message,files}=previous;
        receipt.history=[...(previous.history || []),{commit,pr,failure,at,message,files}];
      }
      return receipt;
    });
  }

  async remoteFor(project,receipt,remote) {
    if (!branchPattern.test(receipt?.branch || '') || !oid(receipt?.commit)) throw new Error('请先生成本轮 Git 提交。');
    const {root}=await this.repo(project);
    const actual=await this.text(root,['rev-parse','--verify','--quiet','refs/heads/'+receipt.branch+'^{commit}'],{allow:[0,1]});
    if (actual!==receipt.commit) throw new Error('交付分支已与任务保存的提交有差异。');
    const config=(await this.remotes(root)).find(item=>item.name===remote && item.single);
    if (!config) throw new Error('请选择配置了单一推送目标的远程仓库。');
    return {root,config};
  }

  async push({project,receipt,remote}) {
    const {root,config}=await this.remoteFor(project,receipt,remote);
    const prior=receipt.history?.at(-1);
    if(prior) {
      if(remote!==receipt.remote || prior.pr?.url?.toLowerCase()!==('https://'+config.repository+'/pull/'+prior.pr?.number).toLowerCase()) throw new Error('修复提交只能推送到原 PR 的仓库。');
      const remoteHead=(await this.text(root,['ls-remote','--refs',remote,'refs/heads/'+receipt.branch],{timeout:60000})).split('\t')[0];
      if(remoteHead!==prior.commit && remoteHead!==receipt.commit) throw new Error('远端 PR 分支已经变化，请先核对其他人的提交。');
      const pr=await this.findPR({root,repository:config.repository},{...receipt,commit:remoteHead});
      if(pr?.state!=='OPEN') throw new Error('原 PR 已关闭或发生变化，请核对后再推送。');
    }
    await this.command(root,['push','--porcelain','--no-follow-tags','--recurse-submodules=no','--',remote,`${receipt.commit}:refs/heads/${receipt.branch}`],{timeout:60000});
    // Remember the sanitized destination at push time, even before a PR exists.
    // A later change to the remote URL must never redirect an existing receipt.
    const {repository:previous,...priorReceipt}=receipt;
    const repository=config.github?config.repository:'';
    return {...priorReceipt,remote,pushedAt:Date.now(),...(repository?{repository}:{}),
      ...(receipt.remote===remote && (!previous || previous.toLowerCase()===repository.toLowerCase())?{}:{pr:null,prCheckedAt:null})};
  }

  async ghContext({project,receipt,remote}) {
    const {root,config}=await this.remoteFor(project,receipt,remote);
    if (!config.github || receipt.remote!==remote || !receipt.pushedAt || !oid(receipt.baseCommit) ||
        receipt.repository && receipt.repository.toLowerCase()!==config.repository.toLowerCase())
      throw new Error('请先将这轮提交推送到可识别的 GitHub 仓库并核对推送目标。');
    return {root,repository:config.repository};
  }

  async findPR({root,repository},receipt,{eventNumber,signal}={}) {
    const fields='number,url,state,isDraft,headRefOid,headRefName,baseRefName,statusCheckRollup';
    if(Number.isSafeInteger(eventNumber) && eventNumber>0) {
      // A missing item in "pr list" may be outside its first page. Resolve the
      // exact PR before treating an old check or comment as superseded.
      const {stdout}=await this.ghCommand(root,['pr','view',String(eventNumber),'--repo',repository,'--json',fields],
        {signal,timeout:15000,limit:1024*1024,extra:{GH_HOST:'github.com'}});
      const row=JSON.parse(clean(stdout));
      if(row?.number!==eventNumber || row.url?.toLowerCase()!=='https://'+repository.toLowerCase()+'/pull/'+eventNumber ||
          !['OPEN','CLOSED','MERGED'].includes(row.state) || !oid(row.headRefOid) ||
          typeof row.headRefName!=='string' || typeof row.baseRefName!=='string') throw new Error('无法核对原 PR。');
      const list=row.statusCheckRollup;
      return {url:row.url,number:row.number,state:row.state,headRefOid:row.headRefOid,headRefName:row.headRefName,
        baseRefName:row.baseRefName,checkedAt:Date.now(),checksComplete:Array.isArray(list) && list.length<100 && list.every(Boolean),
        checks:Array.isArray(list)?list.filter(Boolean).map(item=>normalizeCheck(item,repository)):[]};
    }
    const {stdout}=await this.ghCommand(root,['pr','list','--repo',repository,'--state','all','--head',receipt.branch,'--base',receipt.baseBranch,'--json',fields]);
    const rows=JSON.parse(clean(stdout));
    const expected=receipt.history?.at(-1)?.pr?.number || receipt.pr?.number;
    const row=rows.find(item=>item.headRefOid===receipt.commit && item.headRefName===receipt.branch && item.baseRefName===receipt.baseBranch && (!expected || item.number===expected));
    if (!row || !Number.isSafeInteger(row.number) || typeof row.url!=='string' || row.url.toLowerCase()!==('https://'+repository+'/pull/'+row.number).toLowerCase()) return null;
    return {url:row.url,number:row.number,state:row.state,isDraft:Boolean(row.isDraft),checkedAt:Date.now(),checks:(row.statusCheckRollup || []).filter(Boolean).map(item=>normalizeCheck(item,repository)).filter(Boolean)};
  }

  async failureDetails(input) {
    const context=await this.ghContext(input),pr=await this.findPR(context,input.receipt);
    const check=pr?.checks.find(item=>item.jobId===input.jobId && ['FAILURE','TIMED_OUT','ACTION_REQUIRED'].includes(item.state));
    if(pr?.state!=='OPEN' || input.commit!==input.receipt.commit || !check) throw new Error('这项失败检查已变化，请刷新当前 PR。');
    const {stdout}=await this.ghCommand(context.root,['run','view','--repo',context.repository,'--job',check.jobId,'--log-failed'],{timeout:90000,limit:16*1024*1024});
    const excerpt=failedLogExcerpt(clean(stdout));
    if(!excerpt) throw new Error('GitHub 尚未提供失败日志，请稍后重试。');
    return {...input.receipt,pr,prCheckedAt:pr.checkedAt,failure:{commit:input.commit,...check,excerpt}};
  }

  async pullRequestStatus(input) {
    const context=await this.ghContext(input),pr=await this.findPR(context,input.receipt);
    const runsPath=`repos/${context.repository.slice('github.com/'.length)}/actions/runs`;
    const candidates=[],runs=new Set(pr?.checks.filter(c=>c.state==='SUCCESS' && c.runId).map(c=>c.runId));
    let artifactError='';
    for(const id of [...runs].slice(0,12)) {
      try {
        const {stdout}=await this.ghCommand(context.root,['api',`${runsPath}/${id}/artifacts?per_page=100`]);
        for(const item of JSON.parse(clean(stdout)).artifacts || []) {
          if(item.expired || !Number.isSafeInteger(item.id) || item.workflow_run?.head_sha && item.workflow_run.head_sha!==input.receipt.commit) continue;
          const name=String(item.name);
          const artifact={id:String(item.id),name:name.slice(0,160),url:`https://${context.repository}/actions/runs/${id}/artifacts/${item.id}`};
          candidates.push({runId:id,name,artifact});
        }
      } catch {artifactError='暂时无法读取部分构建产物，可刷新重试。';}
    }
    const duplicateRuns=new Set([...Map.groupBy(candidates,item=>item.name).values()]
      .filter(group=>group.length>1)
      .flatMap(group=>group.map(item=>item.runId)));
    const events=new Map(await Promise.all([...duplicateRuns].map(async id=>{
      try {
        const {stdout}=await this.ghCommand(context.root,['api',`${runsPath}/${id}`]);
        const run=JSON.parse(clean(stdout));
        return [id,run?.head_sha===input.receipt.commit?run.event:null];
      } catch {
        artifactError ||= '暂时无法确认部分构建产物的来源，可刷新重试。';
        return [id,null];
      }
    })));
    const pullRequestNames=new Set(candidates.filter(item=>events.get(item.runId)==='pull_request').map(item=>item.name));
    const artifacts=candidates
      .filter(item=>events.get(item.runId)!=='push' || !pullRequestNames.has(item.name))
      .map(item=>item.artifact);
    const failure=pr?.state==='OPEN' && pr.checks.some(c=>c.jobId===input.receipt.failure?.jobId && ['FAILURE','TIMED_OUT','ACTION_REQUIRED'].includes(c.state))?input.receipt.failure:null;
    return {...input.receipt,pr,prCheckedAt:Date.now(),failure,artifacts,artifactError};
  }

  async pullRequest(input) {
    const {receipt,title}=input,context=await this.ghContext(input);
    const existing=await this.findPR(context,receipt);
    if(existing) return {...receipt,pr:existing,prCheckedAt:existing.checkedAt};
    if(receipt.history?.length) throw new Error('请刷新已有 PR，核对最新修复提交。');
    const remoteHead=await this.text(context.root,['ls-remote','--refs',input.remote,'refs/heads/'+receipt.branch],{timeout:60000});
    if(remoteHead.split('\t')[0]!==receipt.commit) throw new Error('远程交付分支已经变化，请核对推送结果。');
    const heading=typeof title==='string'?title.trim():'';
    if(!heading || heading.length>200 || /[\0\r\n]/.test(heading)) throw new Error('请填写一行草稿 PR 标题。');
    const body=`来自 AgentDeck 的任务交付。\n\n提交 \`${receipt.commit}\`\n\n${receipt.files.map(file=>'- '+file).join('\n')}\n`;
    const {stdout}=await this.ghCommand(context.root,['pr','create','--repo',context.repository,'--head',receipt.branch,'--base',receipt.baseBranch,'--draft','--title',heading,'--body-file','-'],{input:body,timeout:60000});
    const pr=await this.findPR(context,receipt);
    const url=clean(stdout);
    if(!pr && !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url)) throw new Error('GitHub 未返回可核对的草稿 PR。');
    const checkedAt=pr?.checkedAt || Date.now();
    return {...receipt,pr:pr || {url,state:'OPEN',isDraft:true,checkedAt,checks:[]},prCheckedAt:checkedAt};
  }
}

module.exports={GitDelivery,ghCoordinates};
