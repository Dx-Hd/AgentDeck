'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {ProposalWorkspaces,developmentWorkspace:workspace}=require('./proposal-workspace.cjs');
const {isProjectTestScriptId,isTestProcessResult}=require('./project-commands.cjs');
const {isLocalProjectTestId,completeCases}=require('./project-test-script.cjs');
const {pythonFile,goFile,sameList}=require('./project-test-local.cjs');
const {holdNamedFiles}=require('./named-file-guard.cjs');

const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const folded=value=>value.normalize('NFC').toLowerCase();
const order=entries=>[...entries].sort(([left],[right])=>left<right?-1:left>right?1:0);
const blockedPart=/(?:^|[._-])(?:tests?|specs?|fixtures?|snapshots?|testdata|__mocks__|e2e|acceptance|scripts?|hooks?|(?:pre|post)(?:install|test|publish)|credentials?|secrets?|tokens?|keys?|auth|oauth|passwords?|private[-_]?key|api[-_]?key|certs?|env)(?:[._-]|$)/i;
const blockedName=/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|pnpm-(?:lock|workspace)\.ya?ml|yarn\.lock|deno\.jsonc?|bun\.lock|tsconfig(?:\..+)?\.json|jsconfig\.json|go\.(?:mod|sum|work)|cargo\.(?:toml|lock)|pyproject\.toml|requirements(?:[.-].+)?\.txt|composer\.json|Dockerfile(?:\..*)?|Makefile|CMakeLists\.txt|Procfile|Jenkinsfile|Pipfile|Gemfile|Rakefile|.+\.config\.[^.]+)$/i;
const blockedType=/\.(?:sh|bash|zsh|ps1|psm1|cmd|bat|lock|gradle|gemspec|cmake|csproj|fsproj|props|targets|kts|fsx)$/i;
const localConfig=/^(?:setup\.(?:py|cfg)|(?:pytest|tox)\.ini|(?:conftest|noxfile|sitecustomize|usercustomize|__main__|manage)\.py|go\.work\.sum|.*\.mod|.*\.sum)$/i;

function writablePath(value) {
  if(typeof value!=='string' || value.length>512 || !value.isWellFormed()) throw new Error('请填写项目内的相对文件路径。');
  const file=workspace.assertTracked(value.replaceAll('\\','/'),true);
  const parts=file.split('/');
  if(parts.some(part=>part!==part.trim() || part.startsWith('.') || blockedPart.test(part) ||
      /[\[\]{}\u202a-\u202e\u2066-\u2069]|~\d|^(?:bin|conin\$|conout\$|com[¹²³]|lpt[¹²³])(?:\.|$)/iu.test(part)) ||
      blockedName.test(parts.at(-1)) || blockedType.test(file) || localConfig.test(parts.at(-1)) ||
      pythonFile(parts.at(-1)) || goFile(parts.at(-1)) || workspace.asText(file,Buffer.alloc(0),true)===null)
    throw new Error('目标只允许修改明确的文本文件，不能修改脚本、测试、依赖配置或敏感路径：'+file);
  return file;
}

function normalizePaths(inputArray) {
  if(!Array.isArray(inputArray)) throw new Error('请列出目标可改的相对文件路径。');
  const paths=Array.from(inputArray,writablePath);
  const names=new Map();
  for(const file of paths) {
    let current='';
    for(const part of file.split('/')) {
      current=current?current+'/'+part:part;
      const key=folded(current),previous=names.get(key);
      if(previous && (previous.name!==current || previous.file || current===file))
        throw new Error('目标文件路径重复或存在大小写、文件与目录冲突：'+file);
      names.set(key,{name:current,file:current===file});
    }
  }
  return paths;
}

function checkText(file,bytes) {
  if(workspace.asText(file,bytes,true)===null) throw new Error('目标文件必须是 1 MiB 以内的 UTF-8 纯文本：'+file);
  if(workspace.containsCredentials(file,bytes,true)) throw new Error('目标文件含有凭据，不能写入：'+file);
}

function nodeInputs(command) {
  if(typeof command!=='string' || !/^node[ \t]+--test(?:[ \t]+(?:\.\/)?[\p{L}\p{N}_.-]+(?:\/[\p{L}\p{N}_.-]+)*\.[cm]?js)+[ \t]*$/u.test(command))
    return null;
  return command.trim().split(/[ \t]+/).slice(2).map(file=>workspace.safeRelative(file.replace(/^\.\//u,'')));
}

async function packageScripts(directory,hashes) {
  if(!hashes.has('package.json')) return null;
  const data=await workspace.readRegular(directory,'package.json');
  if(data?.hash!==hashes.get('package.json') || data.links!==1n) throw new Error('项目测试清单已变化。');
  checkText('package.json',data.bytes);
  const manifest=JSON.parse(data.bytes.toString('utf8').replace(/^\uFEFF/u,''));
  return manifest?.scripts || {};
}

async function checkDirectory(directory,expected) {
  if(typeof directory!=='string' || !path.isAbsolute(directory)) throw new Error('目标目录须使用绝对路径。');
  const stat=await workspace.statAt(directory);
  if(!stat?.isDirectory() || stat.isSymbolicLink() || path.relative(directory,await fs.realpath(directory)) ||
      expected && workspace.identity(stat)!==expected) throw new Error('目标目录包含链接或已被替换。');
  return workspace.identity(stat);
}

function parentPaths(hashes) {
  const parents=new Set();
  for(const file of hashes.keys()) {
    let parent=path.posix.dirname(file);
    while(parent!=='.' && !parents.has(parent)) {
      parents.add(parent);
      parent=path.posix.dirname(parent);
    }
  }
  return parents;
}

async function snapshot(root,strict=false,transaction) {
  const identity=await checkDirectory(root);
  const entries=new Map();
  const hashes=await workspace.inventory(root,null,null,true,undefined,strict?entries:undefined,transaction);
  if(!strict) {
    for(const [file,hash] of hashes) {
      const stat=await workspace.statAt(path.join(root,file));
      if(!stat?.isFile() || stat.nlink!==(transaction?.installed.has(file)?2n:1n))
        throw new Error('原项目文件已被替换或存在硬链接：'+file);
      entries.set(file,{hash,identity:workspace.identity(stat),mode:Number(stat.mode & 0o777n),
        version:[String(stat.mtimeNs),String(stat.ctimeNs)]});
    }
  } else {
    const parents=parentPaths(hashes);
    for(const [name,entry] of entries) {
      if(!entry.hash && !parents.has(name)) throw new Error('草稿出现范围外目录：'+name);
      if(entry.version && process.platform==='win32') entry.version=entry.version.slice(0,1);
    }
  }
  await checkDirectory(root,identity);
  return {hashes,entries,version:digest([identity,order(entries)])};
}

async function checkedFile(directory,file,hash) {
  const data=await workspace.readRegular(directory,file);
  if(data?.hash!==hash || data && data.links!==1n) throw new Error('文件路径、身份或内容已变化：'+file);
  if(data) checkText(file,data.bytes);
  return data;
}

async function verifyScope(location,allowed,original,draft) {
  const writable=new Set(allowed);
  const files=workspace.delta(original.hashes,draft.hashes);
  for(const file of files) {
    if(!writable.has(file) || !draft.hashes.has(file)) throw new Error('草稿越界修改或删除了文件：'+file);
  }
  const scripts=await packageScripts(location.cwd,draft.hashes);
  const inputs=new Set();
  for(const command of Object.values(scripts || {})) {
    if(typeof command!=='string') continue;
    for(const file of nodeInputs(command) || []) inputs.add(folded(file));
    for(const match of command.matchAll(/(?:^|[\s"'=])(?:\.[\\/])?([^\s"';&|]+\.(?:[cm]?[jt]s|py|go))(?=$|[\s"';&|])/giu))
      inputs.add(folded(match[1].replaceAll('\\','/')));
  }
  const originalParents=parentPaths(original.hashes);
  const protectedEntries=[];
  for(const [name,entry] of draft.entries) {
    if(entry.hash ? !writable.has(name) : originalParents.has(name)) protectedEntries.push([name,entry]);
  }
  for(const file of allowed) {
    if(inputs.has(folded(file))) throw new Error('可改文件与项目脚本或测试输入冲突：'+file);
    const originalFile=await checkedFile(location.root,file,original.hashes.get(file));
    const candidate=await checkedFile(location.cwd,file,draft.hashes.get(file));
    if(originalFile && (!(originalFile.mode & 0o200) || originalFile.mode!==candidate?.mode) ||
        !originalFile && candidate && candidate.mode!==(process.platform==='win32'?0o666:0o600))
      throw new Error('目标文件只读或文件权限已变化：'+file);
  }
  return {files,protectedVersion:digest(order(protectedEntries))};
}

async function lockedDraft(proposals,id,project,action) {
  await checkDirectory(project);
  const location=await proposals.locate(id,project,false);
  return workspace.locked(location.locks,'goal-'+location.key,async()=>{
    const manifest=await proposals.metadata(location);
    if(manifest.scope!=='development' || manifest.named || manifest.last || manifest.file ||
        (await workspace.statAt(location.manifest))?.nlink!==1n)
      throw new Error('目标草稿身份无效或已采纳。');
    return action(location,manifest);
  });
}

async function fromDirectory(directory,action) {
  await checkDirectory(directory);
  const folder=path.dirname(directory),home=path.dirname(folder);
  if(path.basename(directory)!=='project' || path.basename(home)!=='proposal-workspaces' ||
      !/^[a-f\d]{64}$/.test(path.basename(folder))) throw new Error('只能操作工作台的目标草稿。');
  const data=await workspace.readRegular(folder,'manifest.json');
  if(!data || data.links!==1n) throw new Error('缺少目标草稿记录。');
  const reference=JSON.parse(data.bytes.toString('utf8'));
  const proposals=new ProposalWorkspaces(path.dirname(home));
  return lockedDraft(proposals,reference.id,reference.root,(location,manifest)=>{
    if(directory!==location.cwd || !manifest.goal) throw new Error('目标草稿目录与授权不匹配。');
    return action(location,manifest);
  });
}

async function readState(location,manifest,paths,baseline,initial=false) {
  const goal=manifest.goal;
  if(!initial && (!goal || goal.baseline!==baseline || !baseline ||
      JSON.stringify(paths)!==JSON.stringify(goal.allowedPaths))) throw new Error('目标草稿授权范围或基线已变化。');
  await checkDirectory(location.root,location.identity);
  await checkDirectory(location.cwd,manifest.draftIdentity);
  const original=await snapshot(location.root);
  if(workspace.delta(new Map(manifest.baseline),original.hashes).length || !initial && original.version!==baseline)
    throw workspace.staleReview('原项目已偏离目标基线，请重新核对。');
  const draft=await snapshot(location.cwd,true);
  const {files,protectedVersion}=await verifyScope(location,paths,original,draft);
  if(initial?files.length:protectedVersion!==goal.protectedVersion)
    throw new Error('目标草稿中的受保护文件或目录已变化。');
  await checkDirectory(location.root,location.identity);
  await checkDirectory(location.cwd,manifest.draftIdentity);
  const reviewKey=digest([location.id,original.version,paths,draft.version,files]);
  const changes=files.map(file=>({path:file,action:original.hashes.has(file)?'modified':'added',
    before:original.hashes.get(file) || null,after:draft.hashes.get(file)}));
  return {original,draft,protectedVersion,view:{directory:location.cwd,reviewKey,files,version:draft.version,
    contentVersion:digest(order(draft.hashes)),changes}};
}

async function prepareDraft(proposals,id,project,allowedPaths,assertProject) {
  const paths=normalizePaths(allowedPaths);
  await checkDirectory(project);
  assertProject?.();
  await proposals.createDevelopment(id,project,assertProject);
  assertProject?.();
  return lockedDraft(proposals,id,project,async(location,manifest)=>{
    const state=await readState(location,manifest,paths,manifest.goal?.baseline,!manifest.goal);
    assertProject?.();
    const baseline=state.original.version;
    if(!manifest.goal) {
      manifest.goal={allowedPaths:paths,baseline,protectedVersion:state.protectedVersion};
      await workspace.writeJSON(location.manifest,manifest);
    }
    return {directory:location.cwd,baseline};
  });
}

async function inspectDraft(proposals,id,project,allowedPaths,baseline) {
  const paths=normalizePaths(allowedPaths);
  return lockedDraft(proposals,id,project,async(location,manifest)=>
    (await readState(location,manifest,paths,baseline)).view);
}

async function verifyInstalled(root,prior,expected,files,strict) {
  const stages=(await fs.readdir(root)).filter(name=>/^\.agentdeck-apply-[0-9a-f-]{36}$/.test(name));
  if(stages.length!==1) throw new Error('无法确认本次目标写入的暂存目录。');
  const stage=await workspace.checkedFolder(root,stages[0]);
  const installed=new Map();
  for(const [index,file] of files.entries()) {
    const payload=await workspace.readRegular(stage,index+'.new');
    if(payload?.hash!==expected.get(file) || payload.links!==2n) throw new Error('目标写入内容已变化：'+file);
    installed.set(file,payload.identity);
  }
  const current=await snapshot(root,strict,{stage:stages[0],installed});
  if(workspace.delta(expected,current.hashes).length) throw new Error('目标写入期间发生了其他文件改动。');
  for(const [file,entry] of prior.entries) {
    if(!installed.has(file) && JSON.stringify(entry)!==JSON.stringify(current.entries.get(file)))
      throw new Error('写入期间受保护文件发生变化：'+file);
  }
  for(const [file,identity] of installed) {
    const entry=current.entries.get(file);
    const mode=prior.entries.get(file)?.mode ?? (process.platform==='win32'?0o666:0o600);
    if(entry?.identity!==identity || entry.mode!==mode) throw new Error('写入文件身份或权限不一致：'+file);
  }
}

async function acceptChanges(proposals,id,root,prior,expected,strict,verify,authorize) {
  authorize?.();
  const files=workspace.delta(prior.hashes,expected);
  const preview=await proposals.diff(id,root);
  if(JSON.stringify(preview.files)!==JSON.stringify(files)) throw workspace.staleReview('待采纳的目标文件清单已变化。');
  let installing=false;
  return proposals.accept(id,root,preview.reviewKey,async()=>{
    await verify();
    if(installing) await verifyInstalled(root,prior,expected,files,strict);
    else if((await snapshot(root,strict)).version!==prior.version) throw workspace.staleReview('写入前目标版本已变化。');
    installing=true;
  },prior.hashes,authorize);
}

async function adoptDraft(proposals,id,project,allowedPaths,baseline,reviewKey,authorize) {
  authorize?.();
  const paths=normalizePaths(allowedPaths);
  return lockedDraft(proposals,id,project,async(location,manifest)=>{
    const {original,draft,view}=await readState(location,manifest,paths,baseline);
    if(!reviewKey || reviewKey!==view.reviewKey) throw workspace.staleReview('目标草稿与已复核版本不符。');
    if(!view.files.length) return [];
    return acceptChanges(proposals,id,location.root,original,draft.hashes,false,async()=>{
      const latest=await proposals.metadata(location);
      if(digest(latest)!==digest(manifest) || (await snapshot(location.cwd,true)).version!==draft.version)
        throw workspace.staleReview('采纳期间目标草稿已变化。');
    },authorize);
  });
}

function editBatch(paths,edits) {
  if(!Array.isArray(edits) || edits.length>paths.length) throw new Error('目标修改数量超出授权文件范围。');
  const batch=new Map();
  for(const edit of edits) {
    if(!edit || typeof edit!=='object' || Array.isArray(edit) || Object.keys(edit).some(key=>!['path','content'].includes(key)) ||
        typeof edit.content!=='string' || !edit.content.isWellFormed() || edit.content.length>1024*1024)
      throw new Error('目标修改只接受路径和完整的 UTF-8 文件内容。');
    const file=writablePath(edit.path);
    if(!paths.includes(file) || batch.has(file)) throw new Error('目标修改越界或文件重复：'+file);
    const bytes=Buffer.from(edit.content,'utf8');
    checkText(file,bytes);
    batch.set(file,bytes);
  }
  return batch;
}

async function stageFiles(directory,batch,draft) {
  const expected=new Map(draft.hashes);
  for(const [file,bytes] of batch) {
    const hash=createHash('sha256').update(bytes).digest('hex');
    if(expected.get(file)===hash) continue;
    let parent=directory;
    for(const part of file.split('/').slice(0,-1)) parent=await workspace.checkedFolder(parent,part,true);
    const target=path.join(directory,file);
    const data=await checkedFile(directory,file,expected.get(file));
    if(data) await fs.unlink(target);
    await fs.writeFile(target,bytes,{flag:'wx',mode:data?.mode ?? 0o600});
    expected.set(file,hash);
  }
  return expected;
}

async function applyEdits(directory,allowedPaths,edits,authorize,expectedVersion) {
  authorize?.();
  const paths=normalizePaths(allowedPaths),batch=editBatch(paths,edits);
  return fromDirectory(directory,async(location,manifest)=>{
    const {original,draft,view}=await readState(location,manifest,paths,manifest.goal.baseline);
    if(expectedVersion!==undefined && draft.version!==expectedVersion) throw workspace.staleReview('应用前草稿版本已偏移。');
    authorize?.();
    if(!batch.size) return expectedVersion?{files:[],view}:[];
    const staging=await fs.mkdtemp(path.join(path.dirname(location.home),'goal-edit-'));
    const identity=await checkDirectory(staging);
    const editor=new ProposalWorkspaces(staging);
    try {
      const copy=await editor.createDevelopment(location.id,directory);
      const expected=await stageFiles(copy,batch,draft);
      if(!workspace.delta(draft.hashes,expected).length) return expectedVersion?{files:[],view}:[];
      const files=await acceptChanges(editor,location.id,directory,draft,expected,true,async()=>{
        await checkDirectory(directory,manifest.draftIdentity);
        if((await snapshot(location.root)).version!==original.version)
          throw workspace.staleReview('应用修改期间原项目已变化。');
      },authorize);
      if(!expectedVersion) return files;
      const verified=await readState(location,manifest,paths,manifest.goal.baseline);
      if(workspace.delta(expected,verified.draft.hashes).length) throw workspace.staleReview('应用后草稿与预期的完整文件清单不符。');
      authorize?.();
      return {files,view:verified.view};
    } finally {
      await checkDirectory(staging,identity);
      const journals=path.join(staging,'proposal-workspaces','transactions');
      if(!await workspace.statAt(journals) || !(await fs.readdir(journals)).length)
        await fs.rm(staging,{recursive:true,force:true,maxRetries:3});
    }
  });
}

async function testInputs(commands,location,scriptId,hashes) {
  if(!isProjectTestScriptId(scriptId)) throw new Error('请选择可信的项目测试。');
  if(isLocalProjectTestId(scriptId)) {
    const original=await commands.entry(location.root,scriptId,'tests');
    const entry=await commands.entry(location.cwd,scriptId,'tests');
    if(!entry.files?.length || !sameList(original.files,entry.files) || entry.files.some(file=>!hashes.has(file)))
      throw new Error('目标草稿与原项目的本机测试清单不一致。');
    return entry.files;
  }
  const scripts=await packageScripts(location.cwd,hashes);
  let tests;
  if(scriptId==='node:test' && !scripts) {
    const entry=await commands.entry(location.cwd,scriptId,'tests');
    const original=await commands.entry(location.root,scriptId,'tests');
    if(original.kind!==entry.kind || JSON.stringify(original.args)!==JSON.stringify(entry.args))
      throw new Error('目标草稿与原项目的 Node 测试清单不一致。');
    if(entry.kind==='node' && entry.args[0]==='--test' && entry.args[1]==='--')
      tests=entry.args.slice(2).map(file=>workspace.safeRelative(file.replace(/^\.\//u,'')));
  } else if(scripts && scriptId.startsWith('npm:')) {
    const name=scriptId.slice(4);
    if(Object.hasOwn(scripts,name) && !Object.hasOwn(scripts,'pre'+name) && !Object.hasOwn(scripts,'post'+name))
      tests=nodeInputs(scripts[name]);
  }
  if(!tests?.length || tests.some(file=>!hashes.has(file)))
    throw new Error('目标测试只支持受保护的 node --test 文件清单，不允许脚本串联、前后置命令或缺失文件。');
  return tests;
}

async function testDraft(commands,directory,scriptId,signal,assertProject) {
  signal?.throwIfAborted();
  return fromDirectory(directory,async(location,manifest)=>{
    const {allowedPaths,baseline}=manifest.goal;
    const paths=normalizePaths(allowedPaths);
    const {draft}=await readState(location,manifest,paths,baseline);
    assertProject?.();
    const tests=await testInputs(commands,location,scriptId,draft.hashes);
    if(tests.some(file=>paths.includes(file))) throw new Error('测试输入不能作为可写文件。');
    const held=process.platform==='win32'?await holdNamedFiles([...draft.hashes.keys()].map(file=>path.join(directory,file)),signal):null;
    try {
      const effective=held?AbortSignal.any([signal,held.signal].filter(Boolean)):signal;
      effective?.throwIfAborted();
      if((await snapshot(directory,true)).version!==draft.version) throw new Error('测试前目标草稿已变化。');
      const verify=()=>{
        effective?.throwIfAborted();
        assertProject?.();
        const fs=require('node:fs');
        const folder=fs.lstatSync(directory,{bigint:true});
        if(!folder.isDirectory() || folder.isSymbolicLink() || workspace.identity(folder)!==manifest.draftIdentity ||
            path.relative(directory,fs.realpathSync.native(directory))) throw new Error('测试前目标草稿目录已变化。');
      };
      verify();
      const result=isLocalProjectTestId(scriptId)
        ?await commands.runLocalTest(directory,scriptId,tests,{signal:effective,assertProject:verify})
        :await commands.runNamedTest(directory,scriptId,tests,{signal:effective,assertProject:verify});
      effective?.throwIfAborted();
      if(!isTestProcessResult(result) || result.scriptId!==scriptId || result.project!==directory)
        throw new Error('缺少本次目标草稿的真实测试进程回执。');
      if((await readState(location,manifest,paths,baseline)).draft.version!==draft.version)
        throw new Error('测试期间目标草稿已变化。');
      effective?.throwIfAborted();
      if(result.state==='passed' && !completeCases(result)) {
        result.state='unverified';
        result.error='测试退出码为 0，但缺少完整的有效用例回执。请核对跳过、待办或未执行的测试。';
      }
      Object.defineProperty(result,'testManifest',{value:digest(tests.map(file=>[file,draft.hashes.get(file)]))});
      return result;
    } finally {
      await held?.close();
    }
  });
}

module.exports={normalizePaths,prepareDraft,inspectDraft,applyEdits,testDraft,adoptDraft};
