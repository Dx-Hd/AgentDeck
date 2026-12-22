'use strict';
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {directory,within,readVersionedFile}=require('./workspace.cjs');

const keyOf=root=>process.platform==='win32'?root.toLowerCase():root;
const skipped=/^(?:\.|node_modules$|venv$|__pycache__$|vendor$|coverage$|dist$|build$|target$)/i;
const mime=new Map(Object.entries({
  '.html':'text/html','.htm':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript',
  '.png':'image/png','.ico':'image/x-icon','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml',
  '.webp':'image/webp','.avif':'image/avif','.gif':'image/gif','.woff2':'font/woff2','.woff':'font/woff',
  '.ttf':'font/ttf','.mp4':'video/mp4','.webm':'video/webm','.mp3':'audio/mpeg','.wav':'audio/wav'
}));

async function localFile(root,name,limit) {
  const target=path.join(root,name);
  if(!within(root,target)) return;
  try {
    const stat=await fs.lstat(target,{bigint:true});
    if(stat.isFile() && stat.nlink===1n && stat.size<=limit && !path.relative(target,await fs.realpath(target)))
      return {target,stat};
  } catch(error) { if(!['ENOENT','ENOTDIR','EACCES','EPERM'].includes(error.code)) throw error; }
}

async function pythonEntry(root) {
  const file=await localFile(root,'app.py',1024*1024);
  if(!file) return;
  const source=(await readVersionedFile(file.target,file.stat,{contents:true})).bytes.toString('utf8');
  const loopback=/\b(?:Threading)?HTTPServer\s*\(\s*\(\s*['"]127\.0\.0\.1['"]\s*,\s*int\(\s*sys\.argv\[\s*1\s*\]\s*\)/.test(source);
  if(loopback && /\bserve_forever\s*\(/.test(source)) return {
    id:'python:app',label:'Python · app.py',command:'python -B -u app.py 0',autoStart:true,
    kind:'python',args:['-B','-u','app.py','0']
  };
  if(/^\s*app\s*=\s*(?:flask\.)?Flask\s*\(/m.test(source) && /\b(?:from flask import|import flask)\b/.test(source)) {
    const args=['-B','-u','-m','flask','--app','app:app','run','--no-debugger','--no-reload','--host','127.0.0.1','--port','0'];
    return {id:'python:flask',label:'Flask · app.py',command:'python '+args.join(' '),kind:'python',args};
  }
}

async function entriesFor(commands,root) {
  const [python,index,scripts]=await Promise.all([
    pythonEntry(root),localFile(root,'index.html',32*1024*1024),commands.webScripts(root)
  ]);
  const priority=['dev','start','preview','serve'];
  const rank=entry=>priority.indexOf(entry.label)<0?priority.length:priority.indexOf(entry.label);
  const entries=scripts.sort((a,b)=>rank(a)-rank(b));
  if(python) entries.unshift(python);
  if(index) entries.push({id:'static:index',label:'静态网页 · index.html',command:'仅读取静态资源',
    autoStart:!entries.length && !await localFile(root,'app.py',Number.MAX_SAFE_INTEGER)});
  return entries;
}

async function discover(commands,root) {
  const entries=await entriesFor(commands,root);
  if(entries.length) return {scope:root,entries};
  const folders=(await fs.readdir(root,{withFileTypes:true})).filter(f=>f.isDirectory() && !skipped.test(f.name));
  const none={scope:root,entries,hint:'未找到支持的网页入口，请选择应用所在目录。'};
  if(folders.length>32) return none;
  let found;
  for(const folder of folders) {
    const scope=path.join(root,folder.name);
    let choices;
    try {
      if(path.relative(scope,await directory(scope))) continue;
      choices=await entriesFor(commands,scope);
    } catch { continue; }
    if(!choices.length) continue;
    if(found) return {...none,hint:'检测到多个子项目，请选择要运行的具体项目目录。'};
    const prefix='child:'+createHash('sha256').update(scope).digest('hex').slice(0,20)+':';
    found={scope,hint:'发现子项目「'+folder.name+'」，确认后可运行。',entries:choices.map(item=>({
      ...item,id:prefix+item.id,actualId:item.id,autoStart:false,label:folder.name+' / '+item.label
    }))};
  }
  return found || none;
}

async function serveStatic(root,req,res) {
  const host='127.0.0.1:'+req.socket.localPort;
  if(req.headers.host!==host || req.headers.origin && req.headers.origin!=='http://'+host ||
      !['GET','HEAD'].includes(req.method)) throw Error();
  const name=decodeURIComponent(req.url.split('?')[0]);
  if(!name.startsWith('/')) throw Error();
  const parts=(name==='/'?'index.html':name.slice(1)).split('/');
  if(!parts.every(item=>item && !/^(?:\.|node_modules$|__pycache__$|venv$)|[\\:\0-\x1f]|[. ]$/i.test(item))) throw Error();
  const type=mime.get(path.extname(name==='/'?'index.html':name).toLowerCase());
  if(!type) throw Error();
  const file=await localFile(root,parts.join(path.sep),32*1024*1024);
  if(!file) throw Error();
  const {bytes}=await readVersionedFile(file.target,file.stat,{contents:true});
  res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-store','Content-Length':bytes.length,
    'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
  res.end(req.method==='HEAD'?undefined:bytes);
}

function staticJob(commands,root,entry) {
  const state={project:root,state:'running',scriptId:entry.id,command:entry.command,startedAt:Date.now(),log:''};
  const job={root,state,server:true,done:false,ending:''};
  const server=http.createServer((req,res)=>serveStatic(root,req,res).catch(()=>{res.writeHead(404);res.end();}));
  const settle=(error)=>{
    if(job.done) return;
    job.done=true;
    delete state.url;
    state.finishedAt=Date.now();
    state.state=error?'failed':'stopped';
    if(error) state.error=error.message;
    commands.active.delete(job);
    commands.publish(job);
  };
  job.started=new Promise(resolve=>{
    server.once('error',error=>{settle(error);resolve();});
    server.listen(0,'127.0.0.1',()=>{
      if(!job.ending) {state.url='http://127.0.0.1:'+server.address().port+'/';commands.publish(job);}
      resolve();
    });
  });
  job.closeStatic=async()=>{
    job.ending='stop';
    await job.started;
    if(!job.done) await new Promise(resolve=>{
      server.close(()=>{settle();resolve();});
      server.closeAllConnections();
    });
    return {...state};
  };
  return job;
}

class ExperienceServer {
  constructor(commands) {
    this.commands=commands;
    this.owned=new Map();
    this.queue=new Map();
    this.closed=false;
  }
  describe(root,menu) {
    const owned=this.owned.get(keyOf(root));
    const state=this.commands.serverState(owned?.scope || root);
    const server={url:'',scriptId:'',log:'',error:'',...state};
    if(owned && state.scriptId===owned.actualId) server.scriptId=owned.id;
    const entries=menu.entries.map(({id,label,command,autoStart=false})=>({id,label,command,autoStart}));
    return {root,entries,recommendedId:entries[0]?.id || '',server,hint:menu.hint,
      ...(menu.scope!==root?{projectHint:menu.scope}:{})};
  }
  async inspect(project) {
    const root=await directory(project);
    try {return this.describe(root,await discover(this.commands,root));}
    catch(error) {
      // A manifest mid-edit must not strand the existing stop control.
      if(!this.owned.has(keyOf(root)) && this.commands.serverState(root).state!=='running') throw error;
      return this.describe(root,{scope:root,entries:[],hint:error.message});
    }
  }
  async change(project,action,id) {
    const root=await directory(project),key=keyOf(root);
    if(this.closed) throw new Error('运行服务正在关闭。');
    const task=(this.queue.get(key)||Promise.resolve()).catch(()=>{}).then(async()=>{
      const prior=this.owned.get(key);
      if(action==='stop'){
        await this.commands.stopServer(prior?.scope || root);
        this.owned.delete(key);
        const menu=await discover(this.commands,root).catch(error=>({scope:root,entries:[],hint:error.message}));
        return this.describe(root,menu);
      }
      const menu=await discover(this.commands,root),{scope}=menu;
      const entry=menu.entries.find(e=>id?e.id===id:e.autoStart);
      if(!entry) throw new Error('启动入口已变化，请重新选择项目命令。');
      if(action==='restart') await this.commands.stopServer(prior?.scope || root);
      else if(prior && prior.scope!==scope && this.commands.serverState(prior.scope).state==='running')
        throw new Error('请先停止当前运行的服务。');
      const actualId=entry.actualId || entry.id;
      const command=actualId.startsWith('npm:')?await this.commands.entry(scope,actualId,'servers'):{...entry,id:actualId};
      if(this.closed || path.relative(scope,await directory(scope)) || !within(root,scope)) throw new Error('运行目录已变化。');
      await this.commands.startManaged(scope,command,actualId==='static:index'?()=>staticJob(this.commands,scope,command):null);
      this.owned.set(key,{id:entry.id,actualId,scope});
      return this.describe(root,menu);
    });
    this.queue.set(key,task);
    try {return await task;} finally {if(this.queue.get(key)===task) this.queue.delete(key);}
  }
  start(project,id) {return this.change(project,'start',id);}
  restart(project,id) {return this.change(project,'restart',id);}
  async stop(project) {
    // Project removal may arrive after the folder was deleted or renamed.
    if(typeof project!=='string' || !path.isAbsolute(project)) throw new Error('请选择项目目录。');
    const key=keyOf(path.resolve(project)),owned=this.owned.get(key);
    if(owned && keyOf(await directory(project).catch(()=>''))!==key) {
      await this.commands.stopServer(owned.scope);
      this.owned.delete(key);
      return this.describe(project,{scope:project,entries:[],hint:'项目目录已变化，服务已停止。'});
    }
    return this.change(project,'stop');
  }
  async close() {
    this.closed=true;
    await Promise.allSettled(this.queue.values());
    await Promise.allSettled([...this.owned.values()].map(({scope})=>this.commands.stopServer(scope)));
    this.owned.clear();
  }
}

module.exports={ExperienceServer};
