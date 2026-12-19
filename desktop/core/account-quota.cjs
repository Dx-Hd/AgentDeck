'use strict';
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs/promises');
const {promisify}=require('node:util');
const exec=promisify(require('node:child_process').execFile);

function windowOf(group,label,value,reset,now) {
  if(!Number.isFinite(value)||value<0||value>100) return null;
  const ms=reset==null || reset===''?null:Date.parse(reset);
  if(ms!==null && (!Number.isFinite(ms)||ms<=now)) return null;
  return {group,label,remainingPercent:value,resetsAt:ms===null?null:ms/1000};
}

function antigravityQuota(data,now=Date.now()) {
  const groups=data?.command?.data?.groups;
  if(data?.status!=='SUCCESS'||!Array.isArray(groups)) return {status:'invalid'};
  const windows=[];
  for(const group of groups.slice(0,12)) {
    if(!Array.isArray(group?.buckets)||typeof group.name!=='string') continue;
    for(const b of group.buckets.slice(0,12)) {
      if(!Number.isFinite(b?.remaining_fraction)) continue;
      const label=b.window==='weekly'?'每周':b.window==='5h'?'5 小时':null;
      if(!label) continue;
      const item=windowOf(group.name.slice(0,64),label,b.remaining_fraction*100,b.reset_time,now);
      if(item) windows.push(item);
    }
  }
  return windows.length?{status:'ready',windows,source:'Antigravity CLI'}:{status:'invalid'};
}

function claudeQuota(accounts,now=Date.now()) {
  if(!Array.isArray(accounts)) return {status:'invalid'};
  const active=accounts.filter(a=>a?.agent==='claude'&&a.active===true&&a.on!==false);
  if(active.length!==1) return {status:active.length?'ambiguous':'missing'};
  const account=active[0];
  if(account.error) return {status:'failed'};
  const windows=[];
  for(const w of Array.isArray(account.windows)?account.windows.slice(0,24):[]) {
    if(!w||w.text||typeof w.name!=='string') continue;
    const group=/sonnet/i.test(w.name)?'Sonnet':/opus/i.test(w.name)?'Opus':'Claude';
    const label=/^weekly$|^7[ -]?days?$/i.test(w.name)?'每周':
      /^(5[ -]?(h|hours?)|session)$/i.test(w.name)?'5 小时':w.name.slice(0,48);
    const percent=w.remaining??(Number.isFinite(w.used)?100-w.used:null);
    const item=windowOf(group,label,percent,w.resetsAt,now);
    if(item) windows.push(item);
  }
  return windows.length?{status:'ready',windows,source:'Magpie · Claude 订阅'}:{status:'missing'};
}

async function routeNote() {
  try {
    const dir=process.env.CLAUDE_CONFIG_DIR||path.join(os.homedir(),'.claude');
    if(!path.isAbsolute(dir)) return '';
    const settings=JSON.parse(await fs.readFile(path.join(dir,'settings.json'),'utf8'));
    const model=process.env.ANTHROPIC_MODEL||settings.env?.ANTHROPIC_MODEL||settings.model;
    return /^codex\//i.test(model)?'Claude Code 默认模型走 Codex，以下仅显示 Claude 独立订阅。':'';
  } catch {return '';}
}

async function query(id,tool,signal) {
  const claude=id==='claude-code';
  const note=claude?await routeNote():'';
  const binary=claude?path.join(process.env.LOCALAPPDATA||'','Programs','magpie','magpie.com'):tool.path;
  if(!path.isAbsolute(binary)) return {status:'unavailable',note};
  try {
    const args=claude?['accounts','claude','--json']:['usage','--json'];
    const {stdout}=await exec(binary,args,{cwd:os.homedir(),windowsHide:true,timeout:20000,
      maxBuffer:512*1024,signal,encoding:'utf8'});
    const data=JSON.parse(stdout);
    return {...(claude?claudeQuota(data):antigravityQuota(data)),note};
  } catch(error) {
    const status=error.code==='ENOENT'?'unavailable':error.killed?'timeout':
      error instanceof SyntaxError?'invalid':!claude&&/unknown command|unknown flag/i.test(error.stderr)?'unsupported':'failed';
    return {status,note};
  }
}

// No paths or command lines are accepted from the renderer.
function createQuotaReader(run=query) {
  const pending=new Map();
  function read(engine,id,accounts) {
    if(!['claude-code','antigravity'].includes(id)||!engine||engine.closing) return {status:'unavailable'};
    const tool=engine.tools.find(t=>t.id===id);
    if(!tool?.path||!tool.available) return {status:'unavailable'};
    const prior=pending.get(id);
    if(prior?.tool===tool) return prior.promise;
    prior?.controller.abort();
    const controller=new AbortController();
    const job={tool,controller};
    pending.set(id,job);
    job.promise=Promise.resolve().then(()=>accounts&&id==='antigravity'
      ?accounts.read(tool.path,controller.signal):run(id,tool,controller.signal)).then(result=>
      controller.signal.aborted||engine.closing||!engine.tools.includes(tool)?
        {status:'cancelled'}:{...result,at:Date.now(),path:tool.path}
    ).finally(()=>{if(pending.get(id)===job) pending.delete(id);});
    return job.promise;
  }
  return {read,cancel(){for(const task of pending.values()) task.controller.abort();pending.clear();}};
}

module.exports={createQuotaReader,antigravityQuota,claudeQuota};
