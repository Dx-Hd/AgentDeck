'use strict';
const {mergeModelLimits,effortLimits}=require('./model-limits.cjs');
const {projectTeamKey}=require('./project-team.cjs');
const budget=require('./goal-cost.cjs');
const {createHash}=require('node:crypto');

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn, execFile} = require('node:child_process');
const {printable, abortError} = require('./rpc.cjs');
const {directory} = require('./workspace.cjs');
const {measuredUsage} = require('./session-context.cjs');

const protocol = 'agentdeck-cli-v1';
const reserved = new Set(['codex','antigravity','constructor','prototype']);
const validText = (value, max) => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= max && !/[\x00-\x1f\x7f]/.test(value);
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const effortId = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value);

function executablePath(value) {
  if (!validText(value,4096) || !path.isAbsolute(value)) throw new Error('CLI 程序需要填写本机绝对路径。');
  try {
    const file = fs.realpathSync(value);
    const windows = process.platform === 'win32';
    if (windows && path.extname(file).toLowerCase() !== '.exe') throw new Error();
    fs.accessSync(file,windows ? fs.constants.F_OK : fs.constants.X_OK);
    if (!fs.statSync(file).isFile()) throw new Error();
    return file;
  } catch { throw new Error('CLI 可执行文件无效或不存在：'+value); }
}

function accessList(value) {
  if (!Array.isArray(value) || !value.includes('read') || value.some(v=>v!=='read' && v!=='write') ||
      new Set(value).size !== value.length) throw new Error('适配器必须支持 read，允许写入时另加 write。');
  return value.includes('write') ? ['read','write'] : ['read'];
}

function manifest(input) {
  if (!isObject(input) || input.schemaVersion !== 1 || input.protocol !== protocol) throw new Error('需要版本 1 的 AgentDeck CLI 接口清单。');
  for (const key of Object.keys(input)) {
    if (!['schemaVersion','protocol','id','name','description','executable','args','access'].includes(key)) throw new Error('清单中有不支持的字段：'+key);
  }
  if (typeof input.id!=='string' || !/^[a-z][a-z0-9-]{1,39}$/.test(input.id) || reserved.has(input.id)) throw new Error('CLI 标识需为 2 至 40 位小写字母、数字或短横线，并避开内置名称。');
  if (!validText(input.name,60)) throw new Error('请提供 1 至 60 字的工具名。');
  const description=input.description ?? '';
  if (typeof description!=='string' || description.length>500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(description)) throw new Error('CLI 说明格式不正确。');
  const args=input.args ?? [];
  if (!Array.isArray(args) || args.length>32 || args.some(a=>typeof a!=='string' || a.length>4096 || /[\x00-\x1f\x7f]/.test(a))) throw new Error('CLI 参数须为最多 32 个纯文本参数。');
  return {schemaVersion:1,protocol,id:input.id,name:input.name.trim(),description:description.trim(),
    executable:executablePath(input.executable),args:[...args],access:accessList(input.access)};
}

// One request per native process. A response is committed only after a clean exit.
// Both output and lifetime are bounded, including when the adapter stops reading stdin.
async function request(def, method, params, cwd, signal, onLifecycle) {
  if (signal?.aborted) throw abortError();
  const binary=executablePath(def.executable);
  const timeout=method==='run' ? 30*60*1000 : 8000;
  const packet=JSON.stringify({protocol,method,params})+'\n';
  return new Promise((resolve,reject)=>{
    // A portable workbench can be launched through a directory junction.
    // Compare actual paths on both sides or an adapter can start a second GUI.
    const ownRuntime=process.versions.electron && binary.toLowerCase()===executablePath(process.execPath).toLowerCase();
    const env=ownRuntime?{...process.env,ELECTRON_RUN_AS_NODE:'1'}:process.env;
    const child=spawn(binary,def.args,{cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
    const chunks=[];
    let count=0, diagnostic='', failure, stopping=false;
    function terminate(error) {
      failure ??= error;
      if (stopping || !child.pid || child.exitCode!==null || child.signalCode!==null) return;
      stopping=true;
      onLifecycle?.({type:'stopping',pid:child.pid,method:'terminate-process'});
      if (process.platform==='win32') {
        const terminator=path.join(process.env.SystemRoot || 'C:\\Windows','System32','taskkill.exe');
        execFile(terminator,['/pid',String(child.pid),'/t','/f'],{windowsHide:true,timeout:4000},()=>{
          if(child.exitCode===null && child.signalCode===null) child.kill();
        });
      } else child.kill('SIGKILL');
    }
    const abort=()=>terminate(abortError());
    const timer=setTimeout(()=>terminate(new Error(def.name+' 接口等待超时。')),timeout);
    signal?.addEventListener('abort',abort,{once:true});
    child.once('error',err=>{failure=err;});
    child.stdin.once('error',err=>{if(err.code!=='EPIPE') terminate(err);});
    child.stdout.on('data',part=>{
      count+=part.length;
      if (count>2*1024*1024) return terminate(new Error('CLI 回复超过 2 MiB。'));
      chunks.push(part);
    });
    child.stderr.on('data',part=>{diagnostic=(diagnostic+part.toString('utf8')).slice(-4096);});
    child.once('close',(code,exitSignal)=>{
      clearTimeout(timer); signal?.removeEventListener('abort',abort);
      onLifecycle?.({type:'closed',pid:child.pid,code,signal:exitSignal});
      if (failure) return reject(failure);
      if (code!==0) return reject(new Error(def.name+' 异常退出（'+code+'）。'+printable(diagnostic)));
      try {
        let response;
        try { response=JSON.parse(Buffer.concat(chunks).toString('utf8').trim(),(key,value,context)=>{
          if((key==='maxPerRequest' || key==='maximum' || key==='amount' && params.chargeLimit) &&
              !budget.exactAmount(value,context?.source)) throw new Error('无效的金额精度');
          return value;
        }); }
        catch { throw new Error('CLI 没有返回有效的单条 JSON 协议回复。'); }
        if (response?.protocol!==protocol || typeof response.ok!=='boolean') throw new Error('CLI 返回的协议版本或完成标识不正确。');
        if (!response.ok) throw new Error(printable(response.error)||def.name+' 请求失败。');
        if (!isObject(response.result)) throw new Error('CLI 返回的 result 无效。');
        resolve(response.result);
      } catch (error) {reject(error);}
    });
    child.stdin.end(packet,()=>{if(child.pid && !failure) onLifecycle?.({type:'submitted',pid:child.pid,method});});
    if (signal?.aborted) abort();
  });
}

function catalog(result,def) {
  if (result.id!==def.id) throw new Error('握手返回的 CLI 标识与清单不一致。');
  let access;
  try {access=accessList(result.access);} catch(error) {throw Object.assign(error,{code:'ADAPTER_ACCESS_MISMATCH'});}
  if (access.join()!==def.access.join()) throw Object.assign(new Error('握手返回的文件权限与清单不一致。'),{code:'ADAPTER_ACCESS_MISMATCH'});
  if (!Array.isArray(result.models) || !result.models.length || result.models.length>512) throw new Error('CLI 应返回 1 至 512 个模型。');
  const ids=new Set();
  const models=result.models.map(item=>{
    if (!validText(item?.id,120) || item.id.trim()!==item.id || ids.has(item.id)) throw new Error('模型标识为空、重复或含无效字符。');
    ids.add(item.id);
    if (item.label!==undefined && !validText(item.label,150)) throw new Error('模型名称无效。');
    const efforts=item.efforts ?? [];
    if (!Array.isArray(efforts) || efforts.length>24 || !(efforts.every(effortId)) || new Set(efforts).size!==efforts.length) throw new Error('CLI 返回了无效的思考强度。');
    if (item.defaultEffort && !efforts.includes(item.defaultEffort)) throw new Error('默认思考强度不在模型允许的档位中。');
    const restrictions=item.effortLimits;
    if(restrictions!==undefined && (!isObject(restrictions) ||
        Object.entries(restrictions).some(([id,rule])=>!efforts.includes(id) || !isObject(rule))))
      throw new Error('CLI 思考强度限制与模型目录不符。');
    const perEffort=restrictions && Object.fromEntries(Object.entries(restrictions)
      .map(([id,rule])=>[id,mergeModelLimits(rule,rule.limits)]));
    return {id:item.id,label:item.label || item.id,efforts,defaultEffort:item.defaultEffort || '',
      ...mergeModelLimits(item,item.limits,item.hidden?{available:false}:null),...(perEffort?{effortLimits:perEffort}:{})};
  });
  const chosen=models.find(item=>item.id===result.defaultModel);
  if (!chosen) throw new Error('CLI 返回的默认模型不在模型目录内。');
  const costControl=budget.control(result.costControl);
  return {provider:def.id,defaultModel:chosen.id,defaultEffort:chosen.defaultEffort,models,
    ...mergeModelLimits({access},result,result.limits),...(costControl?{costControl}:{})};
}

async function describe(def,signal) {
  const folder=await fsp.mkdtemp(path.join(os.tmpdir(),'agentdeck-cli-handshake-'));
  try { return catalog(await request(def,'describe',{},folder,signal),def); }
  finally { await fsp.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:80}); }
}

// An adapter must lock the rate and ceiling without receiving the prompt.
// Bind the grant to the exact outbound bytes, not to an account's monthly cap.
async function reserveCharge(def,params,signal) {
  const {chargeLimit,model,effort,access}=params;
  const requestHash=createHash('sha256').update(JSON.stringify(params)).digest('hex');
  const started=Date.now();
  const folder=await fsp.mkdtemp(path.join(os.tmpdir(),'agentdeck-cli-reserve-'));
  let receipt;
  try {
    receipt=await request(def,'reserveCharge',{chargeLimit,model,effort,access,requestHash},folder,signal);
  } finally {await fsp.rm(folder,{recursive:true,force:true,maxRetries:3,retryDelay:80});}
  if(receipt.enforcement!=='hard' || receipt.scope!=='request' || receipt.version!==2 ||
      receipt.id!==chargeLimit.id || receipt.maximum!==chargeLimit.maximum ||
      receipt.currency!==chargeLimit.currency || receipt.requestHash!==requestHash ||
      !Number.isSafeInteger(receipt.expiresAt) || Date.now()<started || receipt.expiresAt<=Date.now() ||
      receipt.expiresAt>Date.now()+60000)
    throw new Error('未能核实单次费用上限，未发送模型请求。');
  return {requestHash,expiresAt:receipt.expiresAt};
}

// A direct run, connection test or manual retry may not have gone through
// model-group selection. An adapter can start requiring a hard limit after
// installation. Check without the project, session or prompt before run.
async function ordinaryAdmission(def,role,root,signal) {
  const catalog=await describe(def,signal);
  if(catalog.costControl) throw new Error('此工具现已启用计费上限。请重新校验适配器并为本次目标授权费用，未发送任务。');
  const model=catalog.models.find(item=>item.id===(role.model || catalog.defaultModel));
  if(!model || role.effort && !model.efforts.includes(role.effort))
    throw new Error('所选 CLI 模型或思考强度已不在当前目录中，未发送任务。');
  const effort=role.effort || model.defaultEffort || '';
  const limits=mergeModelLimits(catalog,model,effortLimits(model,effort));
  if(limits.available===false || limits.connected===false || limits.workspaceAvailable===false ||
      limits.access && !limits.access.includes(role.access) ||
      limits.workspace && projectTeamKey(limits.workspace)!==projectTeamKey(root) ||
      limits.workspaces && !limits.workspaces.some(item=>projectTeamKey(item)===projectTeamKey(root)))
    throw new Error('所选 CLI 模型当前不可用，或没有本项目要求的文件权限，未发送任务。');
  if(limits.quotaExhausted) throw new Error('所选 CLI 模型额度已耗尽，未发送任务。');
  return {limits,effort};
}

async function run(def,{role,project,prompt,sessionId,signal,onUpdate=()=>{},schema,onLifecycle,beforePrompt,chargeLimit}) {
  if(def.costControl && !chargeLimit) throw new Error('计费适配器需要本次目标明确授权的费用硬上限，未发送。');
  if (!def.access.includes(role.access)) throw new Error(def.name+' 未声明 '+role.access+' 工作权限，请选择支持的职位或工具。');
  if (!validText(role.name,100) || typeof prompt!=='string' || !prompt.trim()) throw new Error('CLI 职位或任务无效。');
  const root=await directory(project);
  onUpdate({detail:'正在等待 '+def.name+' 回执'});
  const admission=chargeLimit?await budget.beforeSubmission(def,chargeLimit,role,root,()=>describe(def,signal)):
    await ordinaryAdmission(def,role,root,signal);
  signal?.throwIfAborted();
  const params={project:root,prompt,role:{id:role.id,name:role.name},access:role.access,
    ...(chargeLimit?{chargeLimit}:{}),
    model:role.model || '',effort:role.effort || '',sessionId:sessionId || '',outputSchema:schema ?? null};
  const grant=chargeLimit?.version===2?await reserveCharge(def,params,signal):null;
  const approvedAt=Date.now();
  signal?.throwIfAborted();
  beforePrompt?.({sessionId,model:role.model,effort:role.effort,...admission});
  signal?.throwIfAborted();
  if(grant && (Date.now()<approvedAt || Date.now()>=grant.expiresAt ||
      grant.requestHash!==createHash('sha256').update(JSON.stringify(params)).digest('hex')))
    throw new Error('单次费用上限已失效，未发送模型请求。');
  const result=await request(def,'run',grant?{...params,grant}:params,root,signal,onLifecycle);
  if(chargeLimit) budget.confirmSettlement(chargeLimit,result,grant);
  try {
    if (result.access!==role.access) throw new Error('CLI 未确认本轮要求的文件权限。');
    if (!validText(result.model,120) || typeof result.text!=='string') throw new Error('CLI 未提供已使用的模型或有效正文。');
    if (role.model && result.model!==role.model) throw new Error('CLI 回报的模型与所选模型不符。');
    if (result.effort && !effortId(result.effort)) throw new Error('CLI 回报的思考强度无效。');
    if (role.effort && result.effort!==role.effort) throw new Error('CLI 回报的思考强度与所选档位不符。');
    if (result.sessionId && !validText(result.sessionId,512)) throw new Error('CLI 返回了无效会话标识。');
    if (result.files!==undefined && (!Array.isArray(result.files) || result.files.length>160 ||
        result.files.some(f=>!validText(f,2048) || path.isAbsolute(f) || f.split(/[\\/]/).includes('..')))) throw new Error('CLI 改动文件清单须使用项目内相对路径。');
    if (result.diff!==undefined && typeof result.diff!=='string') throw new Error('CLI 回报的文件差异无效。');
    if (role.access==='read' && (result.files?.length || result.diff)) throw new Error('CLI 在只读任务中回报了文件改动。');
    if (!result.text.trim()) {
      onUpdate({model:result.model,effort:result.effort,sessionId:result.sessionId,
        confirmedModel:result.model,confirmedEffort:result.effort || null});
      throw new Error('工具没有返回有效正文。');
    }
    return {text:result.text,model:result.model,effort:result.effort || '',
      ...(result.confirmedCost?{confirmedCost:{amount:result.confirmedCost.amount,currency:result.confirmedCost.currency}}:{}),
      confirmedModel:result.model,confirmedEffort:result.effort || null,
      sessionId:result.sessionId || '',
      contextUsage:measuredUsage(result.contextUsage),canCompact:false,files:result.files || [],diff:result.diff || ''};
  } catch(error) {
    if(chargeLimit) error.confirmedCost=result.confirmedCost;
    throw error;
  }
}

module.exports={protocol,manifest,executablePath,describe,run};
