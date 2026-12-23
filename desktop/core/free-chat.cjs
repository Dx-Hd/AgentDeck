'use strict';
const {randomUUID}=require('node:crypto');
const fsSync=require('node:fs');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);
const {providerBinding,checkChatModel}=require('./model-routing.cjs');
const {within}=require('./workspace.cjs');
const {directoryId}=require('./relay-lock.cjs');
const {normalizeCriteria}=require('./delivery-criteria.cjs');
const {resolveDispatchPermissions}=require('./dispatch-permissions.cjs');

const defaultGoal='请根据自由对话中用户明确提出的需求，在当前项目中完成开发和验证。范围不明确时先向我确认。';

function contextOf(messages){
  const turns=[];
  let left=32000;
  for(const item of [...messages].reverse()){
    if(item.status!=='done')continue;
    const pair={用户:item.question,助手:item.answer};
    const size=JSON.stringify(pair).length;
    if(size>left){
      if(!turns.length)turns.unshift({用户:item.question,助手:item.answer.slice(0,Math.max(0,left-item.question.length-100))+'…（节选）'});
      break;
    }
    left-=size;
    turns.unshift(pair);
  }
  return JSON.stringify(turns);
}
async function isolated(job){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-chat-'));
  try{return await job(root);}
  finally{await fs.rm(root,{recursive:true,force:true,maxRetries:3}).catch(()=>{});}
}

function ensureDirectory(target) {
  if(typeof target!=='string'||!target.trim()) return '';
  const resolved=path.resolve(target.trim());
  let stat;
  try {stat=fsSync.statSync(resolved);}
  catch {throw new Error('所选项目文件夹不存在或无法访问。');}
  if(!stat.isDirectory()) throw new Error('所选路径不是有效文件夹。');
  return resolved;
}

class FreeChat {
  constructor(engine,accounts,globalInstructions,dataDir='',onChange=null,skills=null){
    this.engine=engine;
    this.accounts=accounts;
    this.globalInstructions=globalInstructions;
    this.skills=skills || engine?.skills || null;
    this.onChange=typeof onChange==='function'?onChange:null;
    this.notifyTimers=new Map();
    this.dataDir='';
    if(typeof dataDir==='string' && dataDir.trim()){
      try { this.dataDir=fsSync.realpathSync(dataDir); }
      catch { this.dataDir=path.resolve(dataDir); }
    }
    this.db=engine.store.db;
    this.db.exec('CREATE TABLE IF NOT EXISTS free_chats(id TEXT PRIMARY KEY,title TEXT,updated INTEGER,body TEXT,project TEXT NOT NULL DEFAULT \'\')');
    if(!this.db.prepare('PRAGMA table_info(free_chats)').all().some(col=>col.name==='project'))
      this.db.exec('ALTER TABLE free_chats ADD COLUMN project TEXT NOT NULL DEFAULT \'\'');
    if(!this.db.prepare('PRAGMA table_info(free_chats)').all().some(col=>col.name==='archived_at'))
      this.db.exec('ALTER TABLE free_chats ADD COLUMN archived_at INTEGER NOT NULL DEFAULT 0');
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_free_chats_archived_updated ON free_chats(archived_at,updated DESC)');
    this.jobs=new Map();
    this.probes=new Set();
    this.identities=new Map();
    this.catalogs=new Map();
    this.converting=new Set();
  }
  list(options={}){
    const includeArchived=options?.includeArchived===true;
    const sql=includeArchived
      ?'SELECT id,title,updated,project,archived_at FROM free_chats ORDER BY updated DESC,rowid DESC'
      :'SELECT id,title,updated,project,archived_at FROM free_chats WHERE archived_at=0 ORDER BY updated DESC,rowid DESC';
    return this.db.prepare(sql).all()
      .map(row=>({id:row.id,title:row.title,updated:row.updated,project:row.project||'',archivedAt:Number(row.archived_at)||0,running:this.jobs.has(row.id)}));
  }
  read(id){
    const live=this.jobs.get(id);
    if(live)return live.chat;
    const row=this.db.prepare('SELECT body,project,archived_at FROM free_chats WHERE id=?').get(id);
    if(!row)throw new Error('找不到这段自由对话。');
    const chat=JSON.parse(row.body);
    chat.project=chat.project||row.project||'';
    chat.archivedAt=Number(row.archived_at)||Number(chat.archivedAt)||0;
    const last=chat.messages.at(-1);
    if(last?.status==='running')last.status='interrupted';
    return chat;
  }
  // A running job appends one UUID-bound turn. Earlier turns are immutable
  // until the job finishes. Send full metadata even if the title changed.
  readUpdate(id,lastId){
    const chat=this.read(id);
    if(!lastId || chat.messages.length<2) return chat;
    const {messages,...info}=chat;
    const latest=messages.at(-1);
    if(latest?.status!=='running' || latest.id!==lastId) return chat;
    return {...info,count:messages.length,latest};
  }
  save(chat){
    chat.updated=Date.now();
    chat.project=chat.project||'';
    const archivedAt=Number(chat.archivedAt)||0;
    chat.archivedAt=archivedAt;
    this.db.prepare('INSERT OR REPLACE INTO free_chats(id,title,updated,body,project,archived_at) VALUES (?,?,?,?,?,?)')
      .run(chat.id,chat.title,chat.updated,JSON.stringify(chat),chat.project,archivedAt);
  }
  notify(id,immediate=false){
    if(!this.onChange || typeof id!=='string' || !id) return;
    if(immediate){
      const timer=this.notifyTimers.get(id);
      if(timer){clearTimeout(timer);this.notifyTimers.delete(id);}
      try{this.onChange(id);}catch{}
      return;
    }
    if(this.notifyTimers.has(id)) return;
    const timer=setTimeout(()=>{
      this.notifyTimers.delete(id);
      try{this.onChange(id);}catch{}
    },100);
    timer.unref?.();
    this.notifyTimers.set(id,timer);
  }
  archive(id,archived=true){
    if(typeof id!=='string'||!id) throw new Error('请选择要归档的自由对话。');
    if(this.jobs.has(id)||this.converting.has(id)) throw new Error('请等待当前回复或转换完成后再归档。');
    const chat=this.read(id);
    chat.archivedAt=archived?Date.now():0;
    this.db.prepare('UPDATE free_chats SET archived_at=?,body=? WHERE id=?').run(chat.archivedAt,JSON.stringify(chat),id);
    this.notify(id,true);
    return {id:chat.id,title:chat.title,updated:chat.updated,project:chat.project,archivedAt:chat.archivedAt};
  }
  rename(id,title){
    if(typeof id!=='string'||!id) throw new Error('请选择要重命名的自由对话。');
    if(this.converting.has(id)) throw new Error('请等待任务转换完成后再重命名。');
    const clean=typeof title==='string'?title.trim().replace(/\s+/g,' '):'';
    if(!clean||clean.length>80) throw new Error('标题长度需在 1 至 80 字之间。');
    const chat=this.read(id);
    chat.title=clean;
    this.save(chat);
    this.notify(id,true);
    return {id:chat.id,title:chat.title,updated:chat.updated,project:chat.project};
  }
  remove(id){
    if(typeof id!=='string'||!id) throw new Error('请选择要删除的自由对话。');
    if(this.jobs.has(id)||this.converting.has(id)) throw new Error('请等待当前回复或转换完成后再删除。');
    const result=this.db.prepare('DELETE FROM free_chats WHERE id=?').run(id);
    if(!result.changes) throw new Error('找不到这段自由对话。');
    this.notify(id,true);
    return {ok:true};
  }
  validateProject(rawProject,{write=false}={}){
    const target=ensureDirectory(rawProject);
    if(!target) return '';
    const realTarget=fsSync.realpathSync(target);
    if(this.dataDir && (within(this.dataDir,realTarget) || within(realTarget,this.dataDir))){
      throw new Error('不能将工作台数据目录作为自由对话项目。');
    }
    if(this.engine?.store?.isProjectRemoved?.(target)){
      throw new Error('该项目已从工作台移除，请先重新添加后再使用。');
    }
    if(write) this.engine?.store?.relayLock?.assert?.(target);
    return target;
  }
  setProject(id,project){
    if(typeof id!=='string'||!id) throw new Error('请选择自由对话。');
    if(this.jobs.has(id)||this.converting.has(id)) throw new Error('请等待当前回复完成后再切换项目。');
    const chat=this.read(id);
    chat.project=this.validateProject(project);
    this.save(chat);
    this.notify(id,true);
    return chat;
  }
  resolveProjectFile(id,relFile=''){
    const chat=this.read(id);
    const root=ensureDirectory(chat.project||'');
    if(!root) throw new Error('此对话未关联项目文件夹。');
    if(typeof relFile!=='string') throw new Error('文件路径无效。');
    const clean=relFile.trim();
    if(!clean) return root;
    const realRoot=fsSync.realpathSync(root);
    const target=path.resolve(root,clean);
    const rel=path.relative(root,target);
    if(!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('只能访问当前关联项目内的文件。');
    if(!fsSync.existsSync(target)) throw new Error('找不到文件：'+rel);
    const realTarget=fsSync.realpathSync(target);
    if(!within(realRoot,realTarget)) throw new Error('只能访问当前关联项目内的文件。');
    return target;
  }
  async fileDiff(id,relFile){
    if(typeof relFile!=='string'||!relFile.trim()) throw new Error('请指定要查看的文件。');
    const chat=this.read(id);
    const root=ensureDirectory(chat.project||'');
    if(!root) throw new Error('此对话未关联项目文件夹。');
    const target=this.resolveProjectFile(id,relFile);
    const realRoot=await fs.realpath(root);
    const realTarget=await fs.realpath(target);
    if(!within(realRoot,realTarget)) throw new Error('只能访问当前关联项目内的文件。');
    const rel=path.relative(realRoot,realTarget);
    const env={...process.env,LC_ALL:'C',GIT_TERMINAL_PROMPT:'0',GIT_LFS_SKIP_SMUDGE:'1'};
    try {
      const {stdout}=await execFileAsync('git',['-c','core.fsmonitor=false','diff','--no-color','--no-ext-diff','--no-textconv','--',rel],{
        cwd:realRoot,env,timeout:8000,maxBuffer:512*1024,windowsHide:true
      });
      if(stdout && stdout.trim()) {
        return {file:rel,project:root,kind:'diff',content:stdout.slice(0,64000)};
      }
    } catch {
      // Non-git directories or untracked files fall back to bounded file preview.
    }
    try {
      const stat=fsSync.lstatSync(realTarget);
      if(stat.isFile() && !stat.isSymbolicLink()) {
        const fd=await fs.open(realTarget,'r');
        try {
          const buf=Buffer.alloc(Math.min(16384,stat.size));
          const {bytesRead}=await fd.read(buf,0,buf.length,0);
          return {file:rel,project:root,kind:'preview',content:buf.subarray(0,bytesRead).toString('utf8')};
        } finally {await fd.close();}
      }
    } catch {
      // Fall through to empty result if unreadable.
    }
    return {file:rel,project:root,kind:'empty',content:''};
  }
  tool(provider,access='read'){
    const tool=this.engine.tools.find(t=>t.id===provider&&t.available);
    const need=access==='write'?'write':'read';
    if(this.closed||!tool||!['antigravity','codex','claude-code'].includes(provider)||
       tool.access&&!tool.access.includes(need))
      throw new Error(need==='write'?'当前工具不支持修改文件，请切换为只读或选择其他工具。':'请选择已连接且支持只读的工具。');
    return tool;
  }
  async options({provider,accountId,token}){
    const tool=this.tool(provider);
    const ctrl=new AbortController();
    this.probes.add(ctrl);
    const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(60000)]);
    try{
      if(provider==='antigravity'&&!accountId){
        const rows=await this.accounts.chatAccounts(tool.path,signal);
        return rows.map(({fingerprint,...row})=>{
          if(row.unavailable){this.identities.delete(row.id);return row;}
          const prior=this.identities.get(row.id);
          this.identities.set(row.id,{fingerprint,name:row.name+' · '+row.label,token:prior?.fingerprint===fingerprint?prior.token:randomUUID()});
          return {...row,token:this.identities.get(row.id).token};
        });
      }
      const identity=provider==='antigravity'?this.identities.get(accountId):null;
      if(provider==='antigravity'&&(!identity||identity.token!==token))throw new Error('请重新读取账号。');
      const chatAccount=identity?{id:accountId,fingerprint:identity.fingerprint}:undefined;
      const binding=providerBinding(this.engine,provider);
      const catalog=await isolated(project=>this.engine.adapters.listModels({
        project,provider,signal,overrides:this.engine.overrides,chatAccount
      }));
      signal.throwIfAborted();
      if(!catalog?.models?.length||catalog.provider&&catalog.provider!==provider)throw new Error('没有可用模型。');
      const models=catalog.models.filter(m=>!m.hidden).map(({id,label,efforts,defaultEffort})=>({id,label,efforts,defaultEffort}));
      const ticket=randomUUID();
      this.catalogs.set(ticket,{catalog,binding,provider,chatAccount,accountName:identity?.name,expires:Date.now()+2*60*60*1000});
      if(this.catalogs.size>30)this.catalogs.delete(this.catalogs.keys().next().value);
      return {models,defaultModel:catalog.defaultModel,ticket,expires:this.catalogs.get(ticket).expires};
    }finally{this.probes.delete(ctrl);}
  }
  emptyDir(){
    if(!this.dataDir) return null;
    const dir=path.join(this.dataDir,'free-chat-empty');
    fsSync.mkdirSync(dir,{recursive:true});
    return dir;
  }
  start({id,ticket,text,model,effort='',project,access='read',skillIds}){
    const entry=this.catalogs.get(ticket);
    if(!entry||Date.now()>entry.expires)throw new Error('模型目录已过期，请刷新后发送。');
    const {provider,chatAccount,catalog,binding}=entry;
    if(typeof text!=='string'||!text.trim()||text.length>24000)throw new Error('请输入 1 至 24000 字。');
    if(typeof model!=='string'||!model||typeof effort!=='string')throw new Error('请选择模型。');
    if(this.jobs.has(id)||this.converting.has(id))throw new Error('请等待当前回复完成。');
    const cleanSkillIds=Array.isArray(skillIds)?[...new Set(skillIds.filter(item=>typeof item==='string').map(item=>item.trim()).filter(item=>item && item.length<=64))].slice(0,3):[];
    const chat=id?this.read(id):{id:randomUUID(),title:text.trim().replace(/\s+/g,' ').slice(0,36),messages:[],project:''};
    const requestedProject=project!==undefined?project:(chat.project||'');
    const targetProject=this.validateProject(requestedProject,{write:Boolean(requestedProject && access==='write')});
    const effectiveAccess=targetProject&&access==='write'?'write':'read';
    const tool=this.tool(provider,effectiveAccess);
    if(project!==undefined) chat.project=targetProject;
    if(chat.archivedAt) chat.archivedAt=0;
    const accountId=chatAccount?.id || '';
    const canResume=Boolean(chat.session?.id &&
      chat.session.provider===provider &&
      chat.session.model===model &&
      (chat.session.effort||'')===effort &&
      (chat.session.project||'')===targetProject &&
      (chat.session.access||'read')===effectiveAccess &&
      (chat.session.accountId||'')===accountId);
    const context=contextOf(chat.messages);
    const role={id:'free-chat',name:'自由对话',access:effectiveAccess,provider,model,effort};
    const message={id:randomUUID(),question:text.trim(),status:'running',provider,model,effort,access:effectiveAccess,answer:'',at:Date.now(),
      accountId:chatAccount?.id,accountName:entry.accountName||tool.name,
      ...(cleanSkillIds.length?{skillIds:cleanSkillIds}:{})};
    chat.messages.push(message);
    this.save(chat);
    this.notify(chat.id,true);
    const ctrl=new AbortController();
    const signal=ctrl.signal;
    const job={chat,ctrl};
    this.jobs.set(chat.id,job);
    const globalText=this.globalInstructions?.promptText?.('free',targetProject)||'';
    const skillsText=this.skills?.promptForFree?.({projectDir:targetProject,prompt:message.question,explicitIds:cleanSkillIds})||'';
    const useGlobalExp=this.globalInstructions?.prefs?.().freeChatUseGlobalExperience===true;
    const globalExp=useGlobalExp?(this.engine.store?.projectExperience?.activeGlobalForChat?.()||[]):[];
    const buildPrompt=includeHistory=>{
      const parts=[];
      if(!targetProject) {
        parts.push('你在自由对话中。请直接回答用户，不进行项目开发、派发任务、调用工具或访问本机文件。');
      } else if(effectiveAccess==='write') {
        parts.push('你在自由对话中，当前关联的项目目录为：'+targetProject+'。你可以按用户要求读取并直接修改该项目中的文件，完成后简明说明改动。');
      } else {
        parts.push('你在自由对话中，当前关联的项目目录为：'+targetProject+'。你可以读取和分析该项目中的文件来回答用户，但严禁修改、创建或删除任何文件。');
      }
      if(globalText) parts.push('工作台全局指令（AGENT.md，在不违背本轮权限与安全边界的前提下遵循）：\n'+globalText);
      if(skillsText) parts.push(skillsText);
      if(globalExp.length) {
        const notes=globalExp.map(({topic,body})=>({范围:'全局通用',主题:topic,经验:body}));
        parts.push('参考全局经验（用户已确认的历史资料，仅供参考，以本轮指令和当前权限为准）：\n'+JSON.stringify(notes));
      }
      if(includeHistory) parts.push('以下是最近对话的 JSON，仅作背景。\n'+context+'\n本轮用户消息：\n'+message.question);
      else parts.push('本轮用户消息：\n'+message.question);
      return parts.join('\n\n');
    };
    const execute=async runProject=>{
      const check=actual=>{
        signal.throwIfAborted();
        this.tool(provider,effectiveAccess);
        if(providerBinding(this.engine,provider)!==binding)throw new Error('工具配置已改变，请刷新模型。');
        checkChatModel(this.engine,catalog,role,runProject,actual);
      };
      check();
      const invoke=resumeSessionId=>this.engine.adapters.runStep({
        role,project:runProject,chatAccount,signal,overrides:this.engine.overrides,
        ...(resumeSessionId?{sessionId:resumeSessionId}:{}),
        prompt:buildPrompt(!resumeSessionId),
        beforePrompt:check,
        onUpdate:update=>{if(update.text&&!signal.aborted){message.answer=update.text;this.notify(chat.id,false);}},
      });
      let result;
      if(canResume) {
        try { result=await invoke(chat.session.id); }
        catch(error) {
          if(signal.aborted || !/session|thread|not found|does not exist|no rollout|unavailable|不可用|不存在|不支持恢复/i.test(String(error?.message||''))) throw error;
          delete chat.session;
          message.answer='';
          result=await invoke(undefined);
        }
      } else {
        result=await invoke(undefined);
      }
      signal.throwIfAborted();
      if(effectiveAccess==='write') {
        if(!result.text?.trim()&&!result.files?.length)throw new Error('没有收到有效回复或文件改动。');
        if(result.files?.length) message.files=result.files;
      } else if(!result.text?.trim()||result.files?.length||result.diff) {
        throw new Error('没有收到有效的只读回复。');
      }
      if(result.sessionId && typeof result.sessionId==='string') {
        chat.session={id:result.sessionId,provider,model,effort,project:targetProject,access:effectiveAccess,accountId};
      } else {
        delete chat.session;
      }
      message.answer=result.text||'已完成文件修改。';
      message.status='done';
    };
    const sandboxDir=targetProject?null:this.emptyDir();
    job.done=(targetProject?execute(targetProject):sandboxDir?execute(sandboxDir):isolated(execute)).catch(err=>{
      message.status=signal.aborted?'stopped':'failed';
      if(!signal.aborted)message.error=String(err.message).replace(/https?:\/\/\S+/g,'[链接]').slice(0,350);
    }).finally(()=>{
      this.jobs.delete(chat.id);
      try {
        this.save(chat);
      } catch(err) {
        console.error('自由对话保存失败',err?.message || String(err));
      }
      this.notify(chat.id,true);
    });
    return chat;
  }
  conversionSource(id,updated){
    if(this.closed||this.jobs.has(id)||this.converting.has(id))throw new Error('请等待当前操作结束。');
    const chat=this.read(id);
    if(chat.updated!==updated||!chat.messages.some(m=>m.status==='done'))throw new Error('请先查看最新回复。');
    return chat;
  }
  conversionScope(project,listedOnly){
    // Only the native picker can introduce a directory outside the existing list.
    this.engine.projectChoice(project,listedOnly);
    if(this.validateProject(project,{write:true})!==project || fsSync.realpathSync.native(project)!==project)
      throw new Error('目标项目路径已变化，请重新选择文件夹。');
    const store=this.engine.store;
    const team=store.projectTeam(project);
    const roles=store.projectRoles(project).map(({id,name,provider,access,enabled})=>({id,name,provider,access,enabled}));
    const tests=team && {requiredTest:team.requiredTest,autoReviewTest:team.autoReviewTest,autoReviewTiming:team.autoReviewTiming};
    return {directory:directoryId(project),roles,tests};
  }
  previewConversion({id,updated,project},pickedProject){
    const chat=this.conversionSource(id,updated);
    const target=pickedProject || project;
    const context=contextOf(chat.messages);
    this.conversionDraft=null;
    if(!target)return {project:'',context:JSON.parse(context),defaultGoal};
    const listedOnly=!pickedProject;
    const scope=this.conversionScope(target,listedOnly);
    const ticket=randomUUID();
    this.conversionDraft={id,updated,ticket,project:target,listedOnly,scope:JSON.stringify(scope),context};
    return {ticket,project:target,context:JSON.parse(context),defaultGoal,roles:scope.roles,team:scope.tests};
  }
  conversionTarget({id,updated,project,ticket}){
    const draft=this.conversionDraft;
    if(!draft||draft.id!==id||draft.updated!==updated||draft.project!==project||draft.ticket!==ticket)
      throw new Error('任务草稿已变化，请重新核对目标项目。');
    return draft;
  }
  cancelConversion(ticket){
    if(this.conversionDraft?.ticket===ticket)this.conversionDraft=null;
  }
  async convert(input,selectProject){
    const {id,project,updated,goal,acceptance}=input;
    const draft=selectProject?this.conversionTarget(input):null;
    const chat=this.conversionSource(id,updated);
    if(!project||(!draft&&project!==this.engine.project))throw new Error('请选择目标项目。');
    if(draft&&(typeof goal!=='string'||!goal.trim()||goal.length>24000)) throw new Error('请输入 1 至 24000 字的任务目标。');
    const text=goal?.trim()||defaultGoal;
    const spec=normalizeCriteria(acceptance);
    const context=contextOf(chat.messages);
    const assertCurrent=()=>{
      if(!draft)return;
      if(this.closed||this.conversionDraft!==draft||draft.context!==context||
          JSON.stringify(this.conversionScope(project,draft.listedOnly))!==draft.scope)
        throw new Error('目标目录、对话或团队配置已变化，请重新核对任务草稿。');
    };
    assertCurrent();
    const task=chat.task;
    if(task&&task.turn===chat.messages.length&&task.project===project&&this.engine.store.threads.has(task.threadId)){
      const sameGoal=(task.goal?.trim()||defaultGoal)===text;
      const sameChecks=JSON.stringify(task.acceptance||null)===JSON.stringify(spec||null);
      if(!goal||(sameGoal&&sameChecks)){
        this.cancelConversion(draft?.ticket);
        return task;
      }
    }
    if(spec&&resolveDispatchPermissions(text,this.engine.store.projectRoles(project)).namedRequest)
      throw new Error('具名文件保护沿用独立验收，请先清除本轮附加验收条件。');
    this.converting.add(id);
    try{
      if(draft&&await selectProject(project,draft.listedOnly)!==project)throw new Error('目标项目已变化，请重新确认。');
      const result=await this.engine.send({text,acceptance:spec},null,{project,title:chat.title,context,assertCurrent});
      chat.task={...result,project,turn:chat.messages.length,goal:text,...(spec?{acceptance:spec}:{})};
      this.save(chat);
      this.cancelConversion(draft?.ticket);
      this.notify(id,true);
      return result;
    }finally{this.converting.delete(id);}
  }
  async close(){
    this.closed=true;
    this.conversionDraft=null;
    for(const timer of this.notifyTimers.values()) clearTimeout(timer);
    this.notifyTimers.clear();
    for(const ctrl of this.probes)ctrl.abort();
    const jobs=[...this.jobs.values()];
    for(const job of jobs)job.ctrl.abort();
    await Promise.allSettled(jobs.map(job=>job.done));
  }
}
module.exports={FreeChat,contextOf};
