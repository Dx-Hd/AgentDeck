'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID,createHash}=require('node:crypto');
const {spawn,execFile}=require('node:child_process');
const exec=require('node:util').promisify(execFile);
const {antigravityQuota}=require('./account-quota.cjs');
const key='agyAccountsV1';
const native='local';
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const hash=value=>createHash('sha256').update(value.toLowerCase()).digest('hex');
const fail=message=>{throw new Error(message)};
function profile(root,id,mode='unified') {
  if(id===native) return {id,args:[],home:os.homedir()};
  if(!uuid.test(id)) fail('账号目录无效。');
  const home=path.join(root,id),gemini=path.join(home,'.gemini');
  const env={...process.env};
  for(const name of Object.keys(env)) if(/^(?:AGY_|ANTIGRAVITY_|GEMINI_|GOOGLE_|USERPROFILE$|HOME$)/i.test(name)) delete env[name];
  Object.assign(env,{HOME:home,USERPROFILE:home,AGY_CLI_FORCE_FILE_TOKEN_STORAGE:'true',AGY_CLI_DISABLE_AUTO_UPDATE:'true'});
  if(mode==='classic')env.AGY_UNIFIED_LOGIN='false';
  return {id,home,gemini,env,mode,args:['--gemini_dir',gemini]};
}
async function command(binary,p,args,signal) {
  return exec(binary,[...p.args,...args],{cwd:p.home,env:p.env,signal,windowsHide:true,timeout:20000,maxBuffer:512*1024});
}
async function identity(binary,p,signal) {
  let output;
  try {
    const {stdout,stderr}=await command(binary,p,['login','--status'],signal);
    output=stdout+stderr;
  } catch(e) {
    if(e.code===1&&/not signed in/i.test(e.stdout+e.stderr)) return null;
    fail('无法确认登录身份，请检查官方 CLI。');
  }
  const email=output.match(/Signed in as\s+([^\s@]+@[^\s@]+)\s+\(Google OAuth\)/i)?.[1];
  if(!email) fail('无法核验 Google 登录身份。');
  return {fingerprint:hash(email),label:email[0]+'***@'+email.split('@')[1]};
}
function verificationLink(error) {
  const text=String(error?.stderr||'');
  if(!/verify your account/i.test(text))return null;
  for(const raw of text.match(/https:\/\/[^\s<>"']+/gi)||[]) {
    try {
      const url=new URL(raw);
      if(url.origin==='https://accounts.google.com'&&!url.username&&!url.password&&
          url.pathname==='/v3/signin/continue'&&url.searchParams.has('plt'))return url.href;
    } catch {}
  }
  return null;
}
async function usage(binary,p,signal) {
  const {stdout}=await command(binary,p,['usage','--json'],signal);
  return antigravityQuota(JSON.parse(stdout));
}
const messages={
  accountPlan:'Google 未接受本次套餐选择。若已确认使用个人 Gmail，可查看下方兼容登录说明。工作或学校账号请确认组织已授权的套餐。',
  plan:'官方 CLI 要求选择套餐，但未能完成选择。请重新添加，并确认授权后的套餐选项。',
  info:'Google 已返回授权结果，但 CLI 获取账号资料失败。请检查网络及账号权限。',
  refresh:'Google 未提供持续登录所需的授权，请重新添加并确认授权。',
  state:'授权页面与本次登录不匹配。请重新添加，并只使用新链接。',
  invalid:'Google 未接受授权码，可能已过期或使用过。请重新添加，用新页面刚生成的授权码。',
  denied:'Google 未批准这次授权。请检查所选账号的授权权限。',
  network:'CLI 无法连接 Google 授权服务，请检查网络或代理后重新添加。',
  storage:'CLI 无法在独立目录保存登录，请检查磁盘空间和写入权限。',
  exchange:'Google 授权码兑换失败，请重新添加。若再次出现，请反馈此提示。',
  timeout:'官方 CLI 等待授权超时，请重新添加账号。'
};
function reasonOf(text) {
  if(/account is required for[^\r\n]{0,140}personal plan|personal plan[^\r\n]{0,240}personal google account/i.test(text))return 'accountPlan';
  if(/plan selection|no plan selected|enter plan number|select a plan/i.test(text))return 'plan';
  if(/no refresh token/i.test(text))return 'refresh';
  if(/fetch user info/i.test(text))return 'info';
  if(/state mismatch|invalid state/i.test(text))return 'state';
  if(/invalid_grant|malformed auth code|expired or revoked|invalid code/i.test(text))return 'invalid';
  if(/access_denied|access denied by|forbidden|not eligible/i.test(text))return 'denied';
  if(/dial tcp|network|timeout|timed out|proxyconnect|connection reset|connection refused|tls handshake|no such host|x509|unexpected EOF/i.test(text))return 'network';
  if(/permission denied|access is denied|disk full|failed to (save|store|write|persist|initialize token storage|create token store)|no space left/i.test(text))return 'storage';
  if(/token exchange failed/i.test(text))return 'exchange';
  return '';
}
function prepareAnswer(raw,link) {
  const bad={retry:'请粘贴 Google 授权完成页的授权码或完整回调地址。'};
  if(typeof raw!=='string'||raw.length>8192||!raw.trim())return bad;
  let text=raw.trim();
  if(/[\r\n\0]/.test(text))return bad;
  const start=new URL(link);
  if(/^https?:/i.test(text)) {
    let url;
    try {url=new URL(text);}catch{return bad;}
    const dest=new URL(start.searchParams.get('redirect_uri'));
    if(url.origin!==dest.origin||url.pathname!==dest.pathname||url.username||url.password)
      return {retry:'这是登录链接或其他页面地址。请完成 Google 授权，再复制结果页面的授权码。'};
    if(url.searchParams.has('error'))return {retry:messages.denied};
    if(!url.searchParams.get('state')||url.searchParams.get('state')!==start.searchParams.get('state')||url.searchParams.getAll('state').length!==1)
      return {retry:'这个回调地址属于其他登录。请用当前链接完成授权，再粘贴本次的结果。'};
    if(url.searchParams.getAll('code').length!==1)return bad;
    // Keep the whole callback so that the CLI also verifies OAuth state.
    return {answer:text};
  }
  if(/^code=/.test(text))text=text.slice(5);
  try{text=decodeURIComponent(text);}catch{return bad;}
  if(!/^[\w./~+-]{12,2048}$/.test(text))return bad;
  return {answer:text};
}
function planMenu(output) {
  const clean=output.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').replace(/\r/g,'');
  const prompt=clean.match(/Enter plan number\s*\(1-(\d{1,3}),\s*or q to cancel\):/i);
  if(!prompt)return null;
  const lines=clean.slice(0,prompt.index).split('\n');
  const header=lines.findLastIndex(l=>/Select a plan(?: for .*)?:\s*$/i.test(l));
  if(header<0)return null;
  const choices=[];
  for(const line of lines.slice(header+1)) {
    const match=line.match(/^\s*(\d+)[.)]\s+(.+?)\s*$/);
    if(!match)continue;
    const number=Number(match[1]);
    if(number!==choices.length+1)return null;
    const label=match[2].replace(/https?:\/\/\S+|\S+@\S+|[A-Za-z0-9_./+-]{32,}/gi,'…').slice(0,200);
    choices.push({number,label});
  }
  return choices.length&&choices.length===Number(prompt[1])?choices:null;
}

// A successful code exchange can lead to a second, interactive billing-plan prompt.
function loginInput(child,done) {
  let pending=null,buffer='';
  const receive=chunk=>{
    if(!pending)return;
    buffer=(buffer+chunk.toString()).slice(-16384);
    const plans=planMenu(buffer);
    if(plans) {
      const resolve=pending;
      pending=null;buffer='';
      resolve({plans});
    }
  };
  child.stdout.on('data',receive);child.stderr.on('data',receive);
  return async answer=>{
    if(pending)throw new Error('请等待官方 CLI 返回。');
    const menu=new Promise(resolve=>{pending=resolve;});
    if(child.stdin.writable)child.stdin.write(answer+'\n');
    try{return await Promise.race([menu,done.then(ok=>({ok}))]);}
    finally{pending=null;buffer='';}
  };
}
// Only retain diagnostic vocabulary. Never persist arbitrary CLI output, even
// when the command fails in the middle of a callback or an OAuth response.
const diagnosticWords=new Set(('workspace managed unmanaged consumer non-personal organization enterprise individual switch different another choose payment payments eligible eligibility license administrator sign gmail error failed failure unexpected unknown invalid unsupported required unable unavailable incomplete missing denied forbidden permission cannot could not open read write create mkdir access is the a an or with on in to for from no of file directory system find path specified long too exists keyring storage persist save store token refresh exchange returned received response rejected account user info email authenticated authentication authorization authenticate sign signed login google oauth callback state mismatch billing plan select selection interactive terminal stdin stdout onboarding cancelled canceled waiting timed out timeout network connection proxy refused reset http tls certificate request server returned status code project license cloud organization business personal terms agree consent service enable disabled country region supported browser credentials client configuration init initialize context deadline exceeded closed eof rate limit quota exhausted internal input parse redirect url scheme malformed valid expired grant bad request scopes scope restricted admin policy refresh_token invalid_grant access_denied invalid_request invalid_client invalid_scope account_disabled').split(' '));
function diagnosticSummary(raw) {
  const result=[];
  for(const line of raw.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'').split(/\r?\n/)) {
    if(!/error|fail|denied|unable|cannot|invalid|requires?|not supported|not available|cancel|fatal|panic|exception/i.test(line))continue;
    const safe=line.replace(/https?:\S+|\S+@\S+|(?:bearer|authorization:)\s+\S+|[^\s]*[\\/=][^\s]*/gi,' ');
    const terms=(safe.toLowerCase().match(/[a-z0-9_-]+/g)||[]).filter(t=>diagnosticWords.has(t)||/^[45]\d\d$/.test(t));
    if(terms.length)result.push(terms.slice(0,35).join(' '));
  }
  return [...new Set(result)].slice(-4);
}
function resolveTerminalScript() {
  const direct=path.join(__dirname,'agy-login-terminal.cjs');
  if(fs.existsSync(direct)) return direct;
  return path.join(__dirname,'core','agy-login-terminal.cjs');
}
function beginLogin(binary,p) {
  const terminal=process.platform==='win32';
  const child=terminal?spawn(process.execPath,[resolveTerminalScript(),binary,p.gemini],{
    cwd:p.home,env:{...p.env,ELECTRON_RUN_AS_NODE:'1'},windowsHide:true,stdio:'pipe'
  }):spawn(binary,[...p.args,'login','--no-browser'],{cwd:p.home,env:p.env,windowsHide:true,stdio:'pipe'});
  const stop=()=>{if(terminal)child.stdin.end();else child.kill();};
  let text='',ready=false,reason='',tail='';
  const diagnostic=chunk=>{
    if(!ready)return;
    tail=(tail+chunk.toString()).slice(-8192);
    const type=reasonOf(tail);
    if(type&&(!reason||reason==='exchange'||type==='accountPlan'))reason=type;
  };
  child.stderr.on('data',diagnostic);child.stdout.on('data',diagnostic);
  const link=new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{stop();reject(new Error('登录地址获取超时。'));},20000);
    function read(b) {
      if(ready) return;
      text=(text+b.toString()).slice(-16384);
      const match=text.match(/https:\/\/accounts\.google\.com\/[^\s\x1b]+(?=\s|\x1b)/);
      if(match) {ready=true;clearTimeout(timer);text='';resolve(match[0]);}
    }
    child.stdout.on('data',read);child.stderr.on('data',read);
    child.once('close',()=>{clearTimeout(timer);if(!ready)reject(new Error('官方 CLI 未返回 Google 登录地址。'));});
  });
  child.stdin.on('error',()=>{});
  const done=new Promise(resolve=>{
    child.once('error',()=>resolve(false));
    child.once('close',code=>resolve(code===0));
  });
  return {child,link,done,stop,submit:loginInput(child,done),
    report:()=>({at:new Date().toISOString(),transport:terminal?'conpty':'pipe',exit:child.exitCode,
      reason:reason||'unclassified',details:diagnosticSummary(tail)}),
    issue:()=>messages[reason]||('CLI 登录失败（退出码 '+(child.exitCode??'中断')+'）。'+
      (diagnosticSummary(tail).join(' · ')||'未收到可识别的错误描述。'))};
}
function createAccounts(store,dataDir,io={identity,usage,beginLogin}) {
  const root=path.join(process.env.LOCALAPPDATA||dataDir,'AgentDeck','GoogleProfiles',hash(dataDir).slice(0,20));
  let config=store.settings.get(key)??{selected:native,rows:[{id:native,name:'本机默认'}],bindings:{}};
  let busy=0,changing=false,login=null,closed=false;
  const get=id=>config.rows.find(r=>r.id===id)||fail('账号已不存在，请刷新。');
  function save(next) {if(closed)fail('工作台已关闭。');store.set(key,next);config=next;}
  function route(role) {
    const id=Object.hasOwn(config.bindings,role?.id)?config.bindings[role.id]:config.selected;
    return profile(root,id,get(id).mode);
  }
  async function check(binary,row,signal) {
    const p=profile(root,row.id,row.mode);
    const who=await io.identity(binary,p,signal);
    if(!who) fail('账号尚未登录。');
    if(row.fingerprint&&who.fingerprint!==row.fingerprint) fail('账号身份已变化，请重新添加。');
    return who;
  }
  async function verification(binary,id) {
    const row=get(id),who=await check(binary,row);
    let link;
    try {await io.usage(binary,profile(root,id,row.mode));}
    catch(e){link=verificationLink(e);}
    if(!link||get(id)!==row||(await check(binary,row)).fingerprint!==who.fingerprint)
      fail('验证状态已变化，请刷新额度后再查看。');
    return link;
  }
  async function read(binary,signal) {
    const current=config;
    const identities=new Map();
    const accounts=await Promise.all(current.rows.map(async r=>{
      const info={id:r.id,name:r.name,mode:r.mode};
      try {
        const who=await check(binary,r,signal);
        identities.set(r.id,who.fingerprint);
        const p=profile(root,r.id,r.mode);
        let q;
        try {q=await io.usage(binary,p,signal);}
        catch (error) {
          if(verificationLink(error)){
            const after=await check(binary,r,signal);
            if(after.fingerprint!==who.fingerprint)return {...info,status:'changed'};
            return {...info,status:'verificationRequired',label:who.label,signedIn:true};
          }
          if(signal?.aborted||config!==current)return {...info,status:'cancelled'};
          const verified=await check(binary,r,signal);
          if(verified.fingerprint!==who.fingerprint)return {...info,status:'changed'};
          try {q=await io.usage(binary,p,signal);}
          catch (retry){q={status:verificationLink(retry)?'verificationRequired':'quotaUnavailable'};}
        }
        const after=await check(binary,r,signal);
        if(after.fingerprint!==who.fingerprint) return {...info,status:'changed'};
        return {...info,...q,label:who.label,signedIn:true};
      } catch {return {...info,status:'failed'};}
    }));
    if(current!==config||signal?.aborted) return {status:'cancelled'};
    // A desktop sign-in can change the native CLI identity after an isolated account was added.
    const seen=new Map();
    for(const row of [...accounts].sort((a,b)=>Number(b.id===current.selected)-Number(a.id===current.selected))){
      const fingerprint=identities.get(row.id);
      if(!row.signedIn||!fingerprint)continue;
      const first=seen.get(fingerprint);
      if(!first){seen.set(fingerprint,row);continue;}
      if(first.status!=='ready'&&row.status==='ready'){
        seen.set(fingerprint,row);
        first.duplicateOf=row.name;
      }else row.duplicateOf=first.name;
    }
    for(const row of accounts)if(row.duplicateOf){
      row.status='duplicate';
      delete row.windows;
    }
    const item=accounts.find(r=>r.id===current.selected);
    return {status:item?.status||'failed',windows:item?.windows||[],source:'Antigravity CLI · '+(item?.name||''),
      accounts,selected:current.selected,bindings:current.bindings};
  }
  function cancel() {
    const job=login;
    if(!job) return;
    login=null;clearTimeout(job.timer);
    if(job.child.exitCode===null) job.stop();
    if(!job.restore)void job.done.then(()=>fs.rm(job.p.home,{recursive:true,force:true,maxRetries:3})).catch(()=>{});
  }
  async function action(engine,binary,req) {
    const {op,id,name,role,code}=req||{};
    if(closed||changing) fail('账号操作进行中，请稍后重试。');
    if(op==='cancel') {cancel();return true;}
    const blocked=()=>{if(busy||engine.hasActiveWork())fail('请等工作台任务结束后再更改账号。');};
    changing=true;
    try {
      if(op==='add') {
        if(login) fail('请先完成或取消上次登录。');
        const restore=id?get(id):null;
        if(restore){
          blocked();
          if(id===native||!restore.fingerprint)fail('请在官方 CLI 登录本机账号。');
        }else if(config.rows.length>=10) fail('最多可管理 10 个账号。');
        const p=restore?profile(root,id,restore.mode):profile(root,randomUUID(),req.mode==='classic'?'classic':'unified');
        await fs.mkdir(p.gemini,{recursive:true,mode:0o700});
        try {
          const existing=await io.identity(binary,p);
          if(existing&&!restore) fail('隔离检查未通过，已阻止登录。');
          if(restore&&existing?.fingerprint===restore.fingerprint)fail('该账号已登录，请刷新额度。');
          const job={...io.beginLogin(binary,p),p,binary,restore};
          login=job;
          job.timer=setTimeout(cancel,600000);
          const url=await job.link;
          if(p.mode==='classic'){
            const scopes=new URL(url).searchParams.get('scope')?.split(' ')||[];
            if(!scopes.includes('https://www.googleapis.com/auth/cloud-platform')||!scopes.includes('openid'))
              fail('当前 CLI 未提供预期的兼容登录，请使用默认入口。');
          }
          return {url};
        } catch(e) {if(login)cancel();else if(!restore)await fs.rm(p.home,{recursive:true,force:true});throw e;}
      }
      if(op==='finish'||op==='plan') {
        const job=login;
        if(!job||job.binary!==binary) fail('登录已失效，请重新添加。');
        if(op==='plan'&&!job.plans?.some(p=>p.number===req.number))fail('请选择本次登录提供的套餐。');
        if(op==='finish'&&job.plans)fail('请先完成套餐选择。');
        const parsed=op==='plan'?{answer:String(req.number)}:prepareAnswer(code,await job.link);
        if(parsed.retry)return parsed;
        clearTimeout(job.timer);
        const deadline=setTimeout(()=>{job.timedOut=true;job.stop();},60000);
        try {
          const {ok,plans}=await job.submit(parsed.answer);
          if(login!==job)fail('本次登录已取消。');
          if(plans){
            job.plans=plans;
            job.timer=setTimeout(cancel,600000);
            return {plans};
          }
          const who=await io.identity(binary,job.p);
          if(!who){
            if(job.report)await fs.writeFile(path.join(root,'last-login-error.json'),JSON.stringify(job.report()),{mode:0o600}).catch(()=>{});
            fail(job.timedOut?messages.timeout:ok?'CLI 已退出，但独立目录没有登录记录。':job.issue());
          }
          if(job.restore){
            if(login!==job||get(job.p.id).fingerprint!==who.fingerprint)fail('登录身份与原账号不同，请重新登录原账号。');
            login=null;engine.catalogs.clear();return true;
          }
          const local=await io.identity(binary,profile(root,native));
          if(local?.fingerprint===who.fingerprint||config.rows.some(r=>r.fingerprint===who.fingerprint)) fail('这个账号已经在列表中。');
          if(login!==job) fail('登录已过期。');
          save({...config,rows:[...config.rows,{id:job.p.id,name:'账号 '+config.rows.length,mode:job.p.mode,fingerprint:who.fingerprint}]});
          clearTimeout(job.timer);login=null;return true;
        } catch(e){cancel();throw e;} finally {clearTimeout(deadline);}
      }
      if(op==='bind'&&id==='') {
        blocked();const bindings={...config.bindings};delete bindings[role];save({...config,bindings});return true;
      }
      const row=get(id);
      if(op==='rename') {
        if(typeof name!=='string'||!name.trim()||name.length>28||/[\x00-\x1f]/.test(name)) fail('请输入 1 至 28 字的备注。');
        save({...config,rows:config.rows.map(r=>r===row?{...r,name:name.trim()}:r)});return true;
      }
      blocked();
      if(op==='remove') {
        if(login?.restore?.id===id)fail('请先完成或取消登录。');
        if(id===native||config.selected===id||Object.values(config.bindings).includes(id)) fail('请先切换默认账号并解除职位绑定。');
        const p=profile(root,id);
        await fs.rm(p.home,{recursive:true,force:true,maxRetries:3});
        save({...config,rows:config.rows.filter(r=>r!==row)});return true;
      }
      if(!['select','bind'].includes(op)) fail('未知账号操作。');
      await check(binary,row);blocked();
      if(op==='select') save({...config,selected:id});
      else {
        if(!store.roles.some(r=>r.id===role)) fail('职位不存在。');
        save({...config,bindings:{...config.bindings,[role]:id}});
      }
      engine.catalogs.clear();
      return true;
    } finally {changing=false;}
  }
  async function dispatch(options,run) {
    const explicit=options.chatAccount;
    const p=explicit?profile(root,explicit.id,get(explicit.id).mode):route(options.role);
    if(explicit||p.id!==native) {
      const expected=get(p.id);
      p.validate=async binary=>{
        const who=await check(binary,expected,options.signal);
        if(explicit&&who.fingerprint!==explicit.fingerprint)fail('账号已变化，请重新选择。');
      };
    }
    const tag='agy@'+p.id+':';
    const session=options.sessionId;
    if(session&&((session.startsWith('agy@')&&!session.startsWith(tag))||(!session.startsWith('agy@')&&p.id!==native)))
      fail('这段会话属于其他反重力账号。请切回原账号或新建对话。');
    const mark=value=>value?.sessionId&&p.id!==native?{...value,sessionId:tag+value.sessionId}:value;
    const wrap=fn=>fn?(v,...args)=>fn(mark(v),...args):fn;
    busy++;
    try {
      return mark(await run({...options,agyProfile:p,sessionId:session?.startsWith(tag)?session.slice(tag.length):session,
        onUpdate:wrap(options.onUpdate),beforePrompt:wrap(options.beforePrompt)}));
    } finally {busy--;}
  }
  async function chatAccounts(binary,signal){
    const current=config;
    const rows=await Promise.all(current.rows.map(async row=>{
      try {
        const who=await check(binary,row,signal);
        return {id:row.id,name:row.name,label:who.label,fingerprint:who.fingerprint,selected:row.id===current.selected};
      } catch {return {id:row.id,name:row.name,unavailable:true};}
    }));
    if(current!==config||closed)fail('账号已变化，请重新读取。');
    const unique=new Map();
    for(const row of rows)if(row.unavailable||row.selected||!unique.has(row.fingerprint))unique.set(row.fingerprint||row.id,row);
    return [...unique.values()];
  }
  return {action,read,dispatch,verification,chatAccounts,close(){closed=true;cancel();}};
}
module.exports={verificationLink,createAccounts,profile,identity,usage,beginLogin,prepareAnswer,reasonOf,planMenu,loginInput,diagnosticSummary};
