'use strict';
const {randomUUID}=require('node:crypto');
const fsSync=require('node:fs');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const execFileAsync=promisify(execFile);
const {providerBinding,checkChatModel}=require('./model-routing.cjs');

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
  constructor(engine,accounts,globalInstructions){
    this.engine=engine;
    this.accounts=accounts;
    this.globalInstructions=globalInstructions;
    this.db=engine.store.db;
    this.db.exec('CREATE TABLE IF NOT EXISTS free_chats(id TEXT PRIMARY KEY,title TEXT,updated INTEGER,body TEXT,project TEXT NOT NULL DEFAULT \'\')');
    if(!this.db.prepare('PRAGMA table_info(free_chats)').all().some(col=>col.name==='project'))
      this.db.exec('ALTER TABLE free_chats ADD COLUMN project TEXT NOT NULL DEFAULT \'\'');
    this.jobs=new Map();
    this.probes=new Set();
    this.identities=new Map();
    this.catalogs=new Map();
    this.converting=new Set();
  }
  list(){
    return this.db.prepare('SELECT id,title,updated,project FROM free_chats ORDER BY updated DESC,rowid DESC').all()
      .map(row=>({...row,project:row.project||''}));
  }
  read(id){
    const live=this.jobs.get(id);
    if(live)return live.chat;
    const row=this.db.prepare('SELECT body,project FROM free_chats WHERE id=?').get(id);
    if(!row)throw new Error('找不到这段自由对话。');
    const chat=JSON.parse(row.body);
    chat.project=chat.project||row.project||'';
    const last=chat.messages.at(-1);
    if(last?.status==='running')last.status='interrupted';
    return chat;
  }
  save(chat){
    chat.updated=Date.now();
    chat.project=chat.project||'';
    this.db.prepare('INSERT OR REPLACE INTO free_chats(id,title,updated,body,project) VALUES (?,?,?,?,?)')
      .run(chat.id,chat.title,chat.updated,JSON.stringify(chat),chat.project);
  }
  rename(id,title){
    if(typeof id!=='string'||!id) throw new Error('请选择要重命名的自由对话。');
    const clean=typeof title==='string'?title.trim().replace(/\s+/g,' '):'';
    if(!clean||clean.length>80) throw new Error('标题长度需在 1 至 80 字之间。');
    const chat=this.read(id);
    chat.title=clean;
    this.save(chat);
    return {id:chat.id,title:chat.title,updated:chat.updated,project:chat.project};
  }
  remove(id){
    if(typeof id!=='string'||!id) throw new Error('请选择要删除的自由对话。');
    if(this.jobs.has(id)||this.converting.has(id)) throw new Error('请等待当前回复或转换完成后再删除。');
    const result=this.db.prepare('DELETE FROM free_chats WHERE id=?').run(id);
    if(!result.changes) throw new Error('找不到这段自由对话。');
    return {ok:true};
  }
  setProject(id,project){
    if(typeof id!=='string'||!id) throw new Error('请选择自由对话。');
    if(this.jobs.has(id)||this.converting.has(id)) throw new Error('请等待当前回复完成后再切换项目。');
    const chat=this.read(id);
    chat.project=ensureDirectory(project);
    this.save(chat);
    return chat;
  }
  resolveProjectFile(id,relFile=''){
    const chat=this.read(id);
    const root=ensureDirectory(chat.project||'');
    if(!root) throw new Error('此对话未关联项目文件夹。');
    if(typeof relFile!=='string') throw new Error('文件路径无效。');
    const clean=relFile.trim();
    if(!clean) return root;
    const target=path.resolve(root,clean);
    const rel=path.relative(root,target);
    if(!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('只能访问当前关联项目内的文件。');
    if(!fsSync.existsSync(target)) throw new Error('找不到文件：'+rel);
    return target;
  }
  async fileDiff(id,relFile){
    if(typeof relFile!=='string'||!relFile.trim()) throw new Error('请指定要查看的文件。');
    const chat=this.read(id);
    const root=ensureDirectory(chat.project||'');
    if(!root) throw new Error('此对话未关联项目文件夹。');
    const target=this.resolveProjectFile(id,relFile);
    const rel=path.relative(root,target);
    try {
      const {stdout}=await execFileAsync('git',['diff','--no-color','--',rel],{
        cwd:root,timeout:8000,maxBuffer:512*1024,windowsHide:true
      });
      if(stdout && stdout.trim()) {
        return {file:rel,project:root,kind:'diff',content:stdout.slice(0,64000)};
      }
    } catch {
      // Non-git directories or untracked files fall back to bounded file preview.
    }
    try {
      const stat=fsSync.lstatSync(target);
      if(stat.isFile() && !stat.isSymbolicLink()) {
        const fd=await fs.open(target,'r');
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
      this.catalogs.set(ticket,{catalog,binding,provider,chatAccount,accountName:identity?.name,expires:Date.now()+300000});
      if(this.catalogs.size>30)this.catalogs.delete(this.catalogs.keys().next().value);
      return {models,defaultModel:catalog.defaultModel,ticket,expires:this.catalogs.get(ticket).expires};
    }finally{this.probes.delete(ctrl);}
  }
  start({id,ticket,text,model,effort='',project,access='read'}){
    const entry=this.catalogs.get(ticket);
    if(!entry||Date.now()>entry.expires)throw new Error('模型目录已过期，请刷新后发送。');
    const {provider,chatAccount,catalog,binding}=entry;
    if(typeof text!=='string'||!text.trim()||text.length>24000)throw new Error('请输入 1 至 24000 字。');
    if(typeof model!=='string'||!model||typeof effort!=='string')throw new Error('请选择模型。');
    if(this.jobs.has(id)||this.converting.has(id))throw new Error('请等待当前回复完成。');
    const chat=id?this.read(id):{id:randomUUID(),title:text.trim().replace(/\s+/g,' ').slice(0,36),messages:[],project:''};
    const requestedProject=project!==undefined?project:(chat.project||'');
    const targetProject=ensureDirectory(requestedProject);
    const effectiveAccess=targetProject&&access==='write'?'write':'read';
    const tool=this.tool(provider,effectiveAccess);
    if(project!==undefined) chat.project=targetProject;
    const context=contextOf(chat.messages);
    const role={id:'free-chat',name:'自由对话',access:effectiveAccess,provider,model,effort};
    const message={question:text.trim(),status:'running',provider,model,effort,access:effectiveAccess,answer:'',at:Date.now(),
      accountId:chatAccount?.id,accountName:entry.accountName||tool.name};
    chat.messages.push(message);
    this.save(chat);
    const ctrl=new AbortController();
    const signal=ctrl.signal;
    const job={chat,ctrl};
    this.jobs.set(chat.id,job);
    const globalText=this.globalInstructions?.promptText?.('free',targetProject)||'';
    const useGlobalExp=this.globalInstructions?.prefs?.().freeChatUseGlobalExperience===true;
    const globalExp=useGlobalExp?(this.engine.store?.projectExperience?.activeGlobalForChat?.()||[]):[];
    const promptParts=[];
    if(!targetProject) {
      promptParts.push('你在自由对话中。请直接回答用户，不进行项目开发、派发任务、调用工具或访问本机文件。');
    } else if(effectiveAccess==='write') {
      promptParts.push('你在自由对话中，当前关联的项目目录为：'+targetProject+'。你可以按用户要求读取并直接修改该项目中的文件，完成后简明说明改动。');
    } else {
      promptParts.push('你在自由对话中，当前关联的项目目录为：'+targetProject+'。你可以读取和分析该项目中的文件来回答用户，但严禁修改、创建或删除任何文件。');
    }
    if(globalText) promptParts.push('工作台全局指令（AGENT.md，在不违背本轮权限与安全边界的前提下遵循）：\n'+globalText);
    if(globalExp.length) {
      const notes=globalExp.map(({topic,body})=>({范围:'全局通用',主题:topic,经验:body}));
      promptParts.push('参考全局经验（用户已确认的历史资料，仅供参考，以本轮指令和当前权限为准）：\n'+JSON.stringify(notes));
    }
    promptParts.push('以下是最近对话的 JSON，仅作背景。\n'+context+'\n本轮用户消息：\n'+message.question);
    const prompt=promptParts.join('\n\n');
    const execute=async runProject=>{
      const check=actual=>{
        signal.throwIfAborted();
        this.tool(provider,effectiveAccess);
        if(providerBinding(this.engine,provider)!==binding)throw new Error('工具配置已改变，请刷新模型。');
        checkChatModel(this.engine,catalog,role,runProject,actual);
      };
      check();
      const result=await this.engine.adapters.runStep({role,project:runProject,chatAccount,signal,overrides:this.engine.overrides,
        prompt,beforePrompt:check,onUpdate:update=>{if(update.text&&!signal.aborted)message.answer=update.text;}});
      signal.throwIfAborted();
      if(effectiveAccess==='write') {
        if(!result.text?.trim()&&!result.files?.length)throw new Error('没有收到有效回复或文件改动。');
        if(result.files?.length) message.files=result.files;
      } else if(!result.text?.trim()||result.files?.length||result.diff) {
        throw new Error('没有收到有效的只读回复。');
      }
      message.answer=result.text||'已完成文件修改。';
      message.status='done';
    };
    job.done=(targetProject?execute(targetProject):isolated(execute)).catch(err=>{
      message.status=signal.aborted?'stopped':'failed';
      if(!signal.aborted)message.error=String(err.message).replace(/https?:\/\/\S+/g,'[链接]').slice(0,350);
    }).finally(()=>{
      this.jobs.delete(chat.id);
      this.save(chat);
    });
    return chat;
  }
  async convert({id,project,updated,goal}){
    if(this.closed||this.jobs.has(id)||this.converting.has(id))throw new Error('请等待当前操作结束。');
    const chat=this.read(id);
    if(chat.updated!==updated||!chat.messages.some(m=>m.status==='done'))throw new Error('请先查看最新回复。');
    if(!project||project!==this.engine.project)throw new Error('请选择目标项目。');
    if(chat.task&&chat.task.turn===chat.messages.length&&chat.task.project===project&&(!goal||chat.task.goal===goal))return chat.task;
    this.converting.add(id);
    try{
      const text=goal?.trim()||'请根据自由对话中用户明确提出的需求，在当前项目中完成开发和验证。范围不明确时先向我确认。';
      const result=await this.engine.send({text},null,{project,title:chat.title,context:contextOf(chat.messages)});
      chat.task={...result,project,turn:chat.messages.length,goal};
      this.save(chat);
      return result;
    }finally{this.converting.delete(id);}
  }
  async close(){
    this.closed=true;
    for(const ctrl of this.probes)ctrl.abort();
    const jobs=[...this.jobs.values()];
    for(const job of jobs)job.ctrl.abort();
    await Promise.allSettled(jobs.map(job=>job.done));
  }
}
module.exports={FreeChat,contextOf};
