'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {builtinProvider}=require('./store.cjs');

// Tool discovery, quota reads and catalog requests share the engine's existing
// cancellation state so refresh, binary replacement and shutdown stay ordered.
function adaptInitialRoles(engine) {
  if(engine.store.settings.has('roles') || engine.store.settings.has('initialRolesAdaptedV1')) return false;
  if(engine.store.threads?.size>0) return false;
  const available=engine.tools.filter(tool=>tool && tool.available);
  if(!available.length) return false;
  const availableIds=new Set(available.map(tool=>tool.id));
  if(engine.store.roles.every(role=>availableIds.has(role.provider))) {
    engine.store.set('initialRolesAdaptedV1',true);
    return false;
  }
  const writable=available.find(tool=>!tool.access || tool.access.includes('write'));
  const readable=writable || available[0];
  let changed=false;
  const nextRoles=engine.store.roles.map(role=>{
    if(availableIds.has(role.provider)) return role;
    const fallback=role.access==='write'?writable:readable;
    if(!fallback) return role;
    changed=true;
    return {...role,provider:fallback.id,model:'',effort:''};
  });
  if(changed) {
    engine.store.set('roles',nextRoles);
    engine.store.roles=nextRoles;
  }
  engine.store.set('initialRolesAdaptedV1',true);
  return changed;
}

async function refreshTools(engine) {
  const revision=++engine.toolRefresh;
  engine.catalogs.clear();
  if(engine.autoDiscoverBundled && typeof engine.adapters.autoDiscoverBundled==='function') {
    try {await engine.adapters.autoDiscoverBundled();} catch {}
  }
  const tools=await engine.adapters.probeTools(engine.overrides);
  if(revision===engine.toolRefresh) {
    if(engine.codexRateRead && engine.codexRateRead.binary!==tools.find(tool=>tool.id==='codex')?.path) engine.cancelCodexRateLimits();
    engine.tools=tools;
    if(engine.autoAdaptInitialRoles) engine.adaptInitialRoles();
    engine.onChange();
  }
  return engine.tools;
}

function readCodexRateLimits(engine,{id, path: expectedPath}, cwd) {
  if(engine.closing || typeof id!=='string' || !id || id.length>80) return {status:'cancelled'};
  const binary=engine.adapters.findBinary('codex',engine.overrides.codex);
  if(!binary || binary!==expectedPath) return {status:'unavailable'};
  const previous=engine.codexRateRead;
  if(previous && !previous.controller.signal.aborted && previous.binary===binary && previous.id===id) return previous.promise;
  engine.cancelCodexRateLimits();
  const controller=new AbortController();
  const job={id,binary,controller};
  job.promise=Promise.resolve(previous?.promise).catch(()=>{}).then(async()=>{
    if(controller.signal.aborted) return {status:'cancelled'};
    const result=await engine.adapters.readCodexRateLimits({binary,cwd,signal:controller.signal});
    return controller.signal.aborted?{status:'cancelled'}:result;
  }).finally(()=>{if(engine.codexRateRead===job) engine.codexRateRead=null;});
  engine.codexRateRead=job;
  return job.promise;
}

function cancelCodexRateLimits(engine,id) {
  const job=engine.codexRateRead;
  if(job && (id===undefined || job.id===id)) job.controller.abort();
  return job?.promise;
}

async function readAutomationCodexQuota(engine,cwd,signal,reservePercent,expectedBinary) {
  if (engine.closing || signal.aborted) return {status:'cancelled'};
  const override=engine.overrides.codex;
  const resolveCodex=()=>engine.adapters.findBinaryAsync
    ?engine.adapters.findBinaryAsync('codex',override)
    :engine.adapters.findBinary('codex',override);
  const binary=await resolveCodex();
  if (!binary || (expectedBinary !== undefined && binary !== expectedBinary)) return {status:'unavailable'};
  const result=await engine.adapters.readCodexRateLimits({binary,cwd,signal,reservePercent});
  if (engine.closing || signal.aborted) return {status:'cancelled'};
  return override===engine.overrides.codex && binary===(await resolveCodex())?result:{status:'unavailable'};
}

async function listModels(engine,provider,threadId,isolated=false,projectDirectory) {
  if(engine.closing) throw new Error('应用正在关闭。');
  if(!engine.store.hasProvider(provider)) throw new Error('执行工具无效。');
  const project=isolated?'':projectDirectory ?? (threadId ? engine.store.threads.get(threadId)?.project : engine.project);
  if(!project&&!isolated && builtinProvider(provider)) throw new Error('请先选择一个项目。');
  const overrides=engine.overrides;
  let expectedBinary, expectedFingerprint;
  if(provider==='codex' && overrides.codex) {
    if(engine.adapters.resolveModelBinary) {
      const resolution=await engine.adapters.resolveModelBinary(provider,overrides.codex);
      if(!resolution) throw new Error('未找到 Codex CLI，无法读取模型。');
      expectedBinary=resolution.path;
      expectedFingerprint=resolution.fingerprint;
    } else expectedBinary=engine.adapters.findBinary?.(provider,overrides.codex);
  }
  if(engine.closing) throw new Error('应用正在关闭。');
  const key=JSON.stringify([provider,project,overrides[provider] || '',engine.adapters.providerRevision?.(provider) || '',isolated,expectedBinary,expectedFingerprint]);
  const entry=engine.catalogs.get(key);
  if(entry && entry.expires>Date.now()) return entry.promise;
  for(const [id,item] of engine.catalogs) if(item.expires<=Date.now()) engine.catalogs.delete(id);
  const controller=new AbortController();
  engine.catalogRequests.add(controller);
  const promise=Promise.resolve().then(async()=>{
    const temporary=isolated?await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-models-')):'';
    try {
      controller.signal.throwIfAborted();
      return await engine.adapters.listModels({provider,project:temporary||project,overrides,signal:controller.signal,expectedBinary,expectedFingerprint});
    } finally {
      if(temporary&&path.dirname(path.resolve(temporary))===path.resolve(os.tmpdir())&&path.basename(temporary).startsWith('agentdeck-models-')) {
        await fs.rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});
      }
    }
  });
  engine.catalogs.set(key,{promise,expires:Date.now()+5*60*1000});
  try { return await promise; }
  catch(error) {
    if(engine.catalogs.get(key)?.promise===promise) engine.catalogs.delete(key);
    throw error;
  } finally { engine.catalogRequests.delete(controller); }
}

module.exports={adaptInitialRoles,refreshTools,readCodexRateLimits,cancelCodexRateLimits,readAutomationCodexQuota,listModels};
