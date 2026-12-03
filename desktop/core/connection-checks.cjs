'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {rolesForRun,builtinProvider}=require('./store.cjs');
const {providerFailure}=require('./provider-errors.cjs');

class ConnectionChecks {
  constructor(adapters,{initial={},overrides=()=>({}),persist=()=>{},change=()=>{},timeout=60_000}={}) {
    this.adapters=adapters;this.overrides=overrides;this.persist=persist;this.change=change;this.timeout=timeout;
    this.active=new Map();this.closing=false;this.results={};
    this.hasProvider=id=>adapters.hasProvider?adapters.hasProvider(id):builtinProvider(id);
    for(const provider of Object.keys(initial || {}).filter(this.hasProvider)) {
      const prior=initial?.[provider];
      if(!prior || typeof prior!=='object' || !this.current(provider,prior)) continue;
      this.results[provider]=prior.status==='checking'?{...prior,status:'interrupted',finishedAt:Date.now(),title:'上次实测中断',hint:'重新实测可以确认当前线路。'}:{...prior};
    }
  }
  current(id,record) {
    const revision=this.adapters.providerRevision?.(id);
    return this.hasProvider(id) && (!revision || record.adapterRevision===revision);
  }
  snapshot() { return structuredClone(Object.fromEntries(Object.entries(this.results).filter(([id,result])=>this.current(id,result)))); }
  save(provider,result) {
    if(!this.current(provider,result)) return;
    this.results[provider]=result;this.persist(this.snapshot());this.change();
  }
  async check({provider,model='',effort=''}={}) {
    if(this.closing) throw new Error('应用正在关闭。');
    if(!this.hasProvider(provider)) throw new Error('请选择可用的执行工具。');
    if(this.active.has(provider)) throw new Error('该工具正在实测，请等待结果或先停止。');
    const role=rolesForRun([{id:'connection',name:'连接实测',provider,access:'read',model:'',effort:'',enabled:true}],{connection:{provider,model,effort}},this.hasProvider)[0];
    const overrides={...this.overrides()};
    const binary=this.adapters.findBinary?.(provider,overrides[provider]) || overrides[provider] || '';
    const record={provider,requestedModel:role.model,requestedEffort:role.effort,model:role.model,effort:role.effort,binary,
      status:'checking',startedAt:Date.now(),title:'正在等待模型回复',hint:'本次只发送一条极短请求，不读取项目文件。'};
    const revision=this.adapters.providerRevision?.(provider);
    if(revision) record.adapterRevision=revision;
    const operation={controller:new AbortController(),promise:null};
    this.active.set(provider,operation);this.save(provider,record);
    operation.promise=(async()=>{
      let result;
      try {result=await this.perform(role,overrides,record,operation.controller);}
      catch(error) {result={...record,status:'failed',finishedAt:Date.now(),...providerFailure(error),error:String(error?.message||error).slice(0,3000)};}
      this.active.delete(provider);
      // Publish a retryable result only after the previous probe has released
      // its resources. An immediate UI retry must not see a hidden active job.
      this.save(provider,result);
      return result;
    })();
    return operation.promise;
  }
  async perform(role,overrides,record,controller) {
    let temporary='',timedOut=false,abortListener,result;
    const timer=setTimeout(()=>{timedOut=true;controller.abort();},this.timeout);
    try {
      temporary=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-connection-'));
      controller.signal.throwIfAborted();
      const marker='AGENTDECK_CONNECTION_OK_'+randomUUID().replaceAll('-','');
      const aborted=new Promise((_,reject)=>{
        abortListener=()=>reject(new Error(timedOut?'CONNECTION_CHECK_TIMEOUT':'已停止实测。'));
        controller.signal.addEventListener('abort',abortListener,{once:true});
      });
      const reply=await Promise.race([this.adapters.runStep({role,project:temporary,overrides,signal:controller.signal,
        prompt:'连接实测。请只回复以下字符串，不添加解释、引号或代码块。不读取或修改文件，不调用工具，不访问网络。\n'+marker,
        onUpdate:()=>{}}),aborted]);
      controller.signal.throwIfAborted();
      if(reply?.text?.trim()!==marker) throw new Error('CLI 已返回，但未收到预期的模型回复。'+(reply?.text?' 返回内容：'+reply.text.slice(0,500):'返回内容为空。'));
      const external=this.adapters.isBuiltin && !this.adapters.isBuiltin(role.provider);
      result={...record,status:'passed',finishedAt:Date.now(),durationMs:Date.now()-record.startedAt,
        model:reply.model || record.model,effort:reply.effort ?? record.effort,title:external?'适配器已返回实测回执':'模型回复正常',
        hint:external?'已收到该适配器对本次请求的正确回复。':'仅代表本次所选模型的实测结果；更换网络、账号或模型后请重新实测。'};
    } catch(error) {
      const cancelled=controller.signal.aborted&&!timedOut;
      const failure=timedOut?providerFailure('CONNECTION_CHECK_TIMEOUT'):providerFailure(error);
      result={...record,status:cancelled?'cancelled':'failed',finishedAt:Date.now(),durationMs:Date.now()-record.startedAt,
        ...(cancelled?{title:'已停止实测',hint:'可以随时重新实测当前模型。'}:failure),
        error:cancelled?'':timedOut?'60 秒内未收到模型完成回复。':String(error?.message || error).slice(0,3000)};
    } finally {
      clearTimeout(timer);
      if(abortListener) controller.signal.removeEventListener('abort',abortListener);
      // Only remove the unique, owned probe directory, never the user's project.
      if(temporary && path.dirname(path.resolve(temporary))===path.resolve(os.tmpdir()) && path.basename(temporary).startsWith('agentdeck-connection-')) {
        await fs.rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});
      }
    }
    return result;
  }
  async cancel(provider) {
    const operation=this.active.get(provider);
    if(!operation) return;
    operation.controller.abort();await operation.promise;
  }
  async invalidate(provider) {
    await this.cancel(provider);
    delete this.results[provider];this.persist(this.snapshot());this.change();
  }
  async stop() {
    this.closing=true;
    await Promise.allSettled([...this.active.keys()].map(provider=>this.cancel(provider)));
  }
}

module.exports={ConnectionChecks};
