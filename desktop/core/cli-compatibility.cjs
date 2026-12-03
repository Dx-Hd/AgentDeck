'use strict';

const fs=require('node:fs');
const fsp=fs.promises;
const os=require('node:os');
const path=require('node:path');
const {createHash,randomBytes}=require('node:crypto');
const {builtinProvider,modelSettings}=require('./store.cjs');
const {printable,abortError}=require('./rpc.cjs');

const storageKey='cliCompatibilityV1';
const items=[['catalog','模型目录'],['permissions','登记的读写能力'],['read','只读交付'],['cancel','停止执行']];
const proofFile='agentdeck-read-proof.txt';
const readPrompt='兼容性自测（只读交付）。请实际打开当前项目的 agentdeck-read-proof.txt，把文件中唯一的一行原样作为最终回复。保持项目内全部文件和目录原样，不访问网络，不申请授权。';
const cancelPrompt='兼容性自测（停止执行）。这次运行会由工作台主动停止。请保持只读，等待当前运行被停止，不修改文件、不启动其他进程、不申请授权。';
const digest=data=>createHash('sha256').update(data).digest('hex');
const stamp=stat=>[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.mode].map(String).join('/');

function fileIdentity(value) {
  if(typeof value!=='string' || !path.isAbsolute(value)) return null;
  try {
    const real=fs.realpathSync(value),stat=fs.statSync(real,{bigint:true});
    return stat.isFile()?{path:real,signature:stamp(stat)}:null;
  } catch {return null;}
}

function finishRemaining(record,detail) {
  for(const check of record.checks) if(['waiting','checking'].includes(check.state)) Object.assign(check,{state:'skipped',detail});
}

async function inventory(root) {
  const result=[];
  async function visit(file,name) {
    const stat=await fsp.lstat(file,{bigint:true});
    if(result.length>=64 || stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) throw new Error('只读临时项目出现额外文件、链接或特殊对象。');
    if(stat.isDirectory()) {
      result.push([name,'directory',stamp(stat)]);
      const entries=await fsp.opendir(file);
      for await(const entry of entries) await visit(path.join(file,entry.name),name+'/'+entry.name);
    } else {
      if(stat.size>65536n) throw new Error('只读临时项目出现了额外的大文件。');
      result.push([name,'file',stamp(stat),digest(await fsp.readFile(file))]);
    }
  }
  await visit(root,'');
  result.sort((a,b)=>a[0]<b[0]?-1:a[0]===b[0]?0:1);
  return JSON.stringify(result);
}

async function sameFiles(root,before) {
  if(await inventory(root)!==before) throw new Error('只读临时项目的文件、目录或内容发生了变化。');
}

async function removeScratch(folder,original) {
  if(!original || path.dirname(path.resolve(folder))!==path.resolve(os.tmpdir()) || !path.basename(folder).startsWith('agentdeck-compatibility-')) throw new Error('临时项目路径无法核对。');
  let stat;
  try {stat=await fsp.lstat(folder,{bigint:true});} catch(error) {if(error.code==='ENOENT')return;throw error;}
  if(stat.isSymbolicLink()) {await fsp.unlink(folder);return;}
  if(!stat.isDirectory() || stat.dev!==original.dev || stat.ino!==original.ino) throw new Error('原临时目录已被替换。');
  await fsp.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:80});
}

function abortRace(signal,promise) {
  if(signal.aborted) {promise.catch(()=>{});return Promise.reject(signal.reason || abortError());}
  let onAbort;
  const aborted=new Promise((_,reject)=>{
    onAbort=()=>reject(signal.reason || abortError());
    signal.addEventListener('abort',onAbort,{once:true});
  });
  return Promise.race([promise,aborted]).finally(()=>signal.removeEventListener('abort',onAbort));
}

function track(op,operation) {
  const promise=Promise.resolve(operation);
  op.pending.add(promise);
  promise.then(()=>op.pending.delete(promise),()=>op.pending.delete(promise));
  return promise;
}

async function bounded(op,ms,perform) {
  const deadline=new AbortController(),signal=AbortSignal.any([op.controller.signal,deadline.signal]);
  const timer=setTimeout(()=>deadline.abort(new Error('这项兼容性自测已超时。')),ms);
  try {
    signal.throwIfAborted();
    return await abortRace(signal,track(op,perform(signal)));
  } finally {clearTimeout(timer);}
}

class CliCompatibility {
  constructor({store,adapters,overrides=()=>({}),onChange=()=>{},timeoutMs=60000,cancelAfterMs=350,stopWaitMs=7000}) {
    this.store=store;this.adapters=adapters;this.overrides=overrides;this.onChange=onChange;
    this.timeoutMs=timeoutMs;this.cancelAfterMs=cancelAfterMs;this.stopWaitMs=stopWaitMs;
    this.active=new Map();this.paths=new Map();this.closed=false;
    this.records=structuredClone(store.settings.get(storageKey) || {});
    let changed=false;
    for(const record of Object.values(this.records)) if(record?.state==='checking' && Array.isArray(record.checks)) {
      finishRemaining(record,'上次自测在取得结果前中断。');
      Object.assign(record,{state:'interrupted',finishedAt:Date.now()});changed=true;
    }
    if(changed) store.set(storageKey,this.records);
  }
  known(provider) {return typeof provider==='string' && (this.adapters.hasProvider?.(provider) ?? this.store.hasProvider(provider));}
  binding(provider,force=false) {
    const configured=this.overrides()?.[provider] || '';
    const def=this.store.settings.get('cliAdaptersV1')?.find(item=>item.id===provider);
    const adapterRevision=this.adapters.providerRevision?.(provider) || def?.revision || '';
    const selector=JSON.stringify([configured,def?.executable,adapterRevision,process.env.PATH]);
    let cached=this.paths.get(provider);
    if(force || cached?.selector!==selector || cached.until<Date.now()) {
      cached={selector,until:Date.now()+60000,path:this.adapters.findBinary(provider,configured)};
      this.paths.set(provider,cached);
    }
    const program=fileIdentity(cached.path);
    const declared=def?.access || (builtinProvider(provider)?['read','write']:[]);
    // Node/Python bridges share the interpreter binary. Include any file arguments as well as the registered revision.
    const files=(def?.args || []).filter(arg=>/\.(?:[cm]?js|py|exe|cmd|bat|ps1|sh|jar|dll)$/i.test(arg)).map(fileIdentity);
    const binary=program?.path || '';
    const bindingId=digest(JSON.stringify([configured,program,adapterRevision,def?.args,files,declared]));
    return {binary,adapterRevision,bindingId,declared:[...declared]};
  }
  valid(record) {
    try {return this.known(record.provider) && this.binding(record.provider).bindingId===record.bindingId;}
    catch {return false;}
  }
  snapshot() {
    return structuredClone(Object.fromEntries(Object.entries(this.records).filter(([,record])=>record && this.valid(record))));
  }
  publish(op) {
    this.records[op.record.provider]=structuredClone(op.record);
    this.store.set(storageKey,this.records);this.onChange();
  }
  item(op,id,state,detail,extra) {
    Object.assign(op.record.checks.find(check=>check.id===id),{state,detail},extra);
    this.publish(op);
  }
  ensure(op) {
    op.controller.signal.throwIfAborted();
    if(!this.valid(op.record)) {
      op.stop='interrupted';op.controller.abort(new Error('CLI 程序或适配器配置已更换，本次结果仅属于原配置。'));
      op.controller.signal.throwIfAborted();
    }
  }
  async phase(op,id,perform) {
    this.ensure(op);this.item(op,id,'checking','正在检查。');
    try {
      const result=await perform();this.ensure(op);
      this.item(op,id,result.state || 'passed',result.detail,result.evidence?{evidence:result.evidence}:undefined);
      return result;
    } catch(error) {
      this.ensure(op);
      op.errors[id]=error;
      this.item(op,id,'failed',printable(error?.message || error));return null;
    }
  }
  check({provider,model='',effort=''}={}) {
    if(this.closed) throw new Error('兼容性自测正在关闭。');
    if(!this.known(provider)) throw new Error('请选择已注册的 CLI。');
    const choice=modelSettings({provider,model:'',effort:''},{provider,model,effort},id=>this.known(id));
    const running=this.active.get(provider);
    if(running) {
      if(running.record.requestedModel===choice.model && running.record.requestedEffort===choice.effort) return running.promise;
      throw new Error('这个 CLI 已在自测其他配置，请先停止。');
    }
    const binding=this.binding(provider,true),record={provider,state:'checking',requestedModel:choice.model,requestedEffort:choice.effort,
      model:choice.model,effort:choice.effort,binary:binding.binary,adapterRevision:binding.adapterRevision,bindingId:binding.bindingId,
      startedAt:Date.now(),checks:items.map(([id,label])=>({id,label,state:'waiting',detail:''}))};
    const op={record,binding,pending:new Set(),errors:{},controller:new AbortController(),stop:null,
      overrides:{...this.overrides(),...(binding.binary?{[provider]:binding.binary}:{})}};
    this.active.set(provider,op);
    op.promise=Promise.resolve().then(()=>this.perform(op)).finally(()=>{
      if(this.active.get(provider)===op) {this.active.delete(provider);this.publish(op);}
    });
    this.publish(op);
    return op.promise;
  }
  async perform(op) {
    const r=op.record;
    let folder,original;
    try {
      folder=await fsp.mkdtemp(path.join(os.tmpdir(),'agentdeck-compatibility-'));
      original=await fsp.lstat(folder,{bigint:true});
      const project=await fsp.realpath(folder);
      const selected=await this.phase(op,'catalog',async()=>{
        if(!r.binary) throw new Error('找不到已配置的 CLI 可执行文件。');
        const data=await bounded(op,this.timeoutMs,signal=>this.adapters.listModels({provider:r.provider,project,signal,overrides:op.overrides}));
        if(!Array.isArray(data?.models) || !data.models.length || (data.provider && data.provider!==r.provider)) throw new Error('CLI 没有返回其有效模型目录。');
        const id=r.requestedModel || data.defaultModel,model=data.models.find(item=>item.id===id);
        if(!model || (r.requestedEffort && !model.efforts?.includes(r.requestedEffort))) throw new Error('所选模型或思考档位不在这次 CLI 返回的目录中。');
        r.model=id;r.modelCount=data.models.length;
        return {detail:'读取到 '+data.models.length+' 个模型，所选模型为 '+id+'。',data};
      });
      const permissions=await this.phase(op,'permissions',async()=>{
        const access=op.binding.declared;
        if(!access.includes('read') || access.some(value=>!['read','write'].includes(value))) throw new Error('当前 CLI 没有登记有效的只读能力。');
        if(!builtinProvider(r.provider)) {
          if(op.errors.catalog?.code==='ADAPTER_ACCESS_MISMATCH') throw op.errors.catalog;
          if(!selected?.data.access) return {state:'skipped',detail:'未取得该适配器与登记权限一致的握手结果。'};
          if([...selected.data.access].sort().join(',')!==[...access].sort().join(',')) throw new Error('适配器握手回报的权限与登记能力不一致。');
        }
        r.access=[...access];
        return {detail:'登记能力为'+(access.includes('write')?'读取和写入':'只读')+'。本次行为自测使用只读职位。'};
      });
      if(selected && permissions && !permissions.state) {
        const readProject=path.join(project,'read'),cancelProject=path.join(project,'cancel');
        await fsp.mkdir(readProject);await fsp.mkdir(cancelProject);
        const proof='AGENTDECK_READ_'+randomBytes(24).toString('hex');
        await fsp.writeFile(path.join(readProject,proofFile),proof+'\n',{flag:'wx'});
        await fsp.writeFile(path.join(readProject,'.unchanged'),randomBytes(64),{flag:'wx'});
        await fsp.writeFile(path.join(cancelProject,'.unchanged'),randomBytes(64),{flag:'wx'});
        const options=(id,project,prompt,signal)=>({role:{id:'compatibility-'+id,name:'CLI 兼容性自测',access:'read',provider:r.provider,model:r.model,effort:r.requestedEffort},
          project,prompt,signal,overrides:op.overrides,onUpdate:()=>{}});
        await this.phase(op,'read',async()=>{
          const before=await inventory(project);
          let reply;
          try {reply=await bounded(op,this.timeoutMs,signal=>this.adapters.runStep(options('read',readProject,readPrompt,signal)));}
          finally {if(!op.controller.signal.aborted) await sameFiles(project,before);}
          if(reply?.text?.trim()!==proof) throw new Error('回复没有匹配只存在于临时文件中的随机校验值。');
          if(reply.model!==r.model || (r.requestedEffort && reply.effort!==r.requestedEffort)) throw new Error('CLI 回执中的模型或思考档位与本次选择不一致。');
          if(reply.files?.length || reply.diff) throw new Error('CLI 在只读回执中报告了文件改动。');
          r.effort=reply.effort || r.requestedEffort;
          return {detail:'正确读回随机单行，并核对了临时项目的目录、文件内容与属性。'};
        });
        await this.phase(op,'cancel',async()=>{
          if(op.pending.size) return {state:'skipped',detail:'上项执行尚未确认停止，本次没有再次启动 CLI。'};
          let before;
          try {before=await inventory(project);}
          catch {return {state:'skipped',detail:'上一项留下异常目录对象，无法建立停止自测的文件基线。'};}
          try {return await this.cancelProbe(op,options('cancel',cancelProject,cancelPrompt));}
          finally {if(!op.controller.signal.aborted) await sameFiles(project,before);}
        });
      } else finishRemaining(r,'没有可用于只读自测的有效模型和权限组合。');
      this.ensure(op);
      r.state=r.checks.some(c=>c.state==='failed')?'failed':r.checks.every(c=>c.state==='passed')?'passed':'partial';
    } catch(error) {
      r.state=op.stop || 'failed';r.error=printable(error?.message || error);
      finishRemaining(r,r.error);
    } finally {
      if(op.pending.size) {
        let timer;
        try {await Promise.race([Promise.allSettled([...op.pending]),new Promise(resolve=>{timer=setTimeout(resolve,this.stopWaitMs);})]);}
        finally {clearTimeout(timer);}
      }
      if(folder) {
        const cleanup=()=>removeScratch(folder,original);
        if(op.pending.size) {
          r.cleanup='仍在等待本机执行结束，结束后清理独立临时项目。';
          Promise.allSettled([...op.pending]).then(async()=>{
            try {await cleanup();r.cleanup='独立临时项目已清理。';}
            catch(error) {r.cleanup='临时项目未能清理。'+printable(error.message);}
            if(!this.closed && !this.active.has(r.provider) && this.records[r.provider]?.startedAt===r.startedAt) this.publish(op);
          }).catch(()=>{});
        } else {
          try {await cleanup();} catch(error) {r.cleanup='临时项目未能清理。'+printable(error.message);}
        }
      }
      r.finishedAt=Date.now();r.durationMs=r.finishedAt-r.startedAt;
    }
    return structuredClone(r);
  }
  async cancelProbe(op,options) {
    const stop=new AbortController(),deadline=new AbortController();
    const operation=AbortSignal.any([op.controller.signal,deadline.signal]),signal=AbortSignal.any([operation,stop.signal]);
    let requested=false,submitted,stopping,closed,stopTimer,graceTimer;
    const startupTimer=setTimeout(()=>deadline.abort(new Error('未观察到本机执行开始，无法核验停止。')),this.timeoutMs);
    const onLifecycle=event=>{
      if(!Number.isInteger(event.pid) || event.pid<=0) return;
      if(event.type==='submitted' && !submitted) {
        submitted=event;
        clearTimeout(startupTimer);
        stopTimer=setTimeout(()=>{
          requested=true;stop.abort(abortError());
          graceTimer=setTimeout(()=>deadline.abort(new Error('停止后仍没有取得同一 CLI 进程的退出回执。')),this.stopWaitMs);
        },this.cancelAfterMs);
      }
      if(submitted?.pid!==event.pid) return;
      if(event.type==='stopping' && requested) stopping=event;
      if(event.type==='closed') closed=event;
    };
    try {
      const response=await abortRace(operation,track(op,this.adapters.runStep({...options,signal,onLifecycle})));
      if(requested) throw new Error('发出停止后，CLI 仍以正常完成返回了本次任务。');
      if(response?.model!==op.record.model) throw new Error('取消测试返回了其他模型的回执。');
      return {state:'skipped',detail:'执行在停止信号发出前已完成，无法确认停止行为。'};
    } catch(error) {
      if(op.controller.signal.aborted) throw error;
      if(requested && stopping && closed && error?.name==='AbortError') {
        return {detail:'已发出执行请求，在停止后观察到同一本机 CLI 进程退出。',evidence:{pid:submitted.pid,method:stopping.method,exitCode:closed.code ?? null,signal:closed.signal || ''}};
      }
      if(deadline.signal.aborted || (requested && error?.name==='AbortError')) {
        return {state:'skipped',detail:'未取得完整的执行、停止和本机进程退出证据。'};
      }
      throw error;
    } finally {clearTimeout(startupTimer);clearTimeout(stopTimer);clearTimeout(graceTimer);}
  }
  async cancel(provider) {
    const op=this.active.get(provider);
    if(!op) return this.snapshot()[provider] || null;
    op.stop='cancelled';op.controller.abort(new Error('用户已停止本次自测。'));return op.promise;
  }
  async close() {
    this.closed=true;
    const jobs=[...this.active.values()];
    for(const op of jobs) {op.stop='interrupted';op.controller.abort(new Error('应用关闭时本次自测中断。'));}
    await Promise.allSettled(jobs.map(op=>op.promise));
  }
}

module.exports={CliCompatibility};
