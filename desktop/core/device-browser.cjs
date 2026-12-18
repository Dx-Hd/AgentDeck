'use strict';

const page=`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <title>设备协作 · AgentDeck</title>
  <link rel="stylesheet" href="/style.css">
  <script defer src="/client.js"></script>
</head>
<body>
  <main>
    <header><strong><span class="mark" aria-hidden="true"></span>AgentDeck</strong><span>设备协作</span></header>
    <section id="pair" class="card pair" aria-labelledby="pair-heading">
      <div class="devices" aria-hidden="true"></div>
      <h1 id="pair-heading">连接工作台</h1>
      <p>在工作台的设备协作面板获取一次性配对码。授权仅在当前标签页有效，刷新页面后需重新配对。</p>
      <label for="code">配对码</label>
      <div class="entry">
        <input id="code" data-testid="device-input" type="text" maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="输入一次性配对码">
        <button type="button" id="connect" data-testid="device-connect">连接</button>
      </div>
      <p class="fine">请核对工作台显示的地址，仅在本机或获准的 Tailscale 设备上配对。请勿转发配对码。</p>
    </section>
    <p id="feedback" role="status" aria-live="polite" data-testid="device-feedback"></p>
    <section id="recovery" class="card" hidden aria-label="恢复连接">
      <h2>已清除本页任务和输入</h2>
      <p>仅在原授权有效时重读摘要。任何操作都不会自动重发。</p>
      <div class="entry">
        <button type="button" id="reconnect" data-testid="device-reconnect">重试读取</button>
        <button type="button" id="forget" class="quiet" data-testid="device-forget">清除本页凭据</button>
      </div>
    </section>
    <section id="summary" hidden aria-labelledby="project">
      <div class="heading">
        <div><h1 id="project"></h1><p id="access"></p></div>
        <button type="button" id="refresh" data-testid="device-refresh">刷新摘要</button>
      </div>
      <div id="target"></div>
      <h2 id="count"></h2>
      <p id="overview"></p>
      <nav id="filters" class="filters" hidden aria-label="筛选任务">
        <button type="button" id="all-tab" data-testid="device-all-tab">全部</button>
        <button type="button" id="attention-tab" data-testid="device-attention-tab">需关注</button>
        <button type="button" id="report-tab" data-testid="device-report-tab">夜间报告</button>
      </nav>
      <div hidden id="report-period" class="filters" role="group" aria-label="报告时段" data-testid="device-report-period">
        <button type="button" id="report-all" data-testid="device-report-all" aria-pressed="true">全部时段</button>
        <button type="button" id="report-night" data-testid="device-report-night" aria-pressed="false">最近一夜</button>
      </div>
      <p hidden class="fine" id="report-range" role="status" data-testid="device-report-range"></p>
      <p hidden class="fine" id="report-note">仅查看最近 30 个对话中最新一轮的自动化和持续目标。目标轮次按“当前轮次 / 上限”显示。</p>
      <p hidden id="empty" role="status">当前筛选下没有任务。</p>
      <div id="tasks" data-testid="device-tasks"></div>
    </section>
  </main>
</body>
</html>`;

const style=`
*{box-sizing:border-box}
[hidden]{display:none!important}
:root{color-scheme:light;font:15px/1.65 "Segoe UI","Microsoft YaHei",sans-serif;color:#152d33;background:#f4f7f7}
body,h1,h2,h3,p{margin:0}
main{width:min(100% - 32px,840px);margin:auto;padding-bottom:calc(48px + env(safe-area-inset-bottom))}
body{padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);-webkit-text-size-adjust:100%}
header,.heading,.entry,.task-head,.stats,header strong{display:flex;gap:12px;align-items:center}
header,.heading,.task-head{justify-content:space-between}
header{height:74px;border-bottom:1px solid #d6e1e0;color:#536969;font-size:14px}
header strong{color:#152d33;font-size:19px;gap:9px;letter-spacing:-.4px}
.mark{width:25px;height:25px;border-radius:7px;background:#087564;position:relative}
.mark:after{content:"";position:absolute;inset:6px;border:2px solid white;border-right:0;border-radius:3px}
.card{background:white;border:1px solid #d6e1e0;border-radius:16px;padding:22px 24px;margin-top:14px;box-shadow:0 2px 4px #143b3405;overflow-wrap:anywhere}
.pair{max-width:552px;margin:clamp(36px,10vh,112px) auto 0;padding:clamp(22px,5vw,40px)}
.devices{width:48px;height:32px;border:3px solid #087564;border-radius:6px;position:relative;margin:0 0 24px}
.devices:after{content:"";position:absolute;width:14px;height:23px;right:-10px;bottom:-9px;border:3px solid #087564;background:white;border-radius:5px}
h1{font-size:25px;line-height:1.45;letter-spacing:-.3px;overflow-wrap:anywhere}
h2{font-size:18px;margin-top:26px}
h3{font-size:17px}
p{color:#516565;margin-top:6px}
.fine,.ref,#access{font-size:13px;margin-top:12px}
.ref,#access,code{font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
label{display:block;font-weight:600;font-size:14px;margin:18px 0 7px}
input,textarea,button{font:inherit;line-height:1.5;border-radius:9px;padding:10px 12px}
input,textarea{color:inherit;border:1px solid #a9bfbd;background:#fbfdfd;width:100%;min-width:0}
input,textarea{font-size:16px}
textarea{display:block;resize:vertical;min-height:78px}
button{background:#086c5e;border:1px solid transparent;color:white;font-weight:600;cursor:pointer;flex-shrink:0;padding-inline:18px}
button,summary{min-height:44px;touch-action:manipulation}
button:hover{background:#075448}
button:disabled{opacity:.55;cursor:wait}
:focus-visible{outline:3px solid #409cce;outline-offset:3px}
#feedback{margin:18px 0;color:#086152;font-weight:500;overflow-wrap:anywhere}
#feedback:empty{margin:0}
#feedback.error{color:#a23a2b}
.pair:not([hidden])+#feedback{max-width:552px;margin-inline:auto}
.heading{margin:22px 0 18px}
.heading>div{min-width:0}
#access{margin-top:3px}
.stats{flex-wrap:wrap;gap:7px 18px;margin-top:13px;font-variant-numeric:tabular-nums;font-size:14px}
.progress{display:flex;align-items:center;gap:14px;margin-top:14px;font-size:14px;font-variant-numeric:tabular-nums}
progress{flex:1;min-width:0;height:10px;accent-color:#087564}
.risks{display:flex;gap:6px;flex-wrap:wrap;margin-top:12px}
.risks span{border-radius:6px;background:#fff3d9;color:#754b05;padding:2px 8px;font-size:13px}
.changes{font-size:14px;font-variant-numeric:tabular-nums}
.changes strong{color:#096250}
.changes b{color:#9b382b}
#overview{font-size:14px}
.status{border-radius:16px;padding:3px 11px;font-size:13px;background:#e8f0f1;color:#365764;white-space:nowrap}
.running,.completed{background:#dbf2e9;color:#096250}
.failed,.interrupted{background:#fceae6;color:#9b382b}
.command{margin-top:17px;padding-top:16px;border-top:1px solid #e4ebea}
.command label{margin-top:0}
.command p{font-size:13px;margin:0 0 9px}
.command button{font-size:14px;margin-top:10px}
.command .pause{margin:0;background:#fff5df;color:#754b05;border-color:#dec28a}
.command .cancel{background:#a23a2b}
.filters{display:flex;flex-wrap:wrap;gap:6px;margin-top:14px}
.filters button,.quiet{font-size:14px;padding-inline:14px;border-color:#b7cfca;background:#fff;color:#235956}
.filters button[aria-pressed=true]{color:white;background:#086c5e;border-color:#086c5e}
#report-period{margin-top:8px}
#report-range{overflow-wrap:anywhere;font-variant-numeric:tabular-nums;color:#235956}
#report-note{margin-top:4px}
#recovery{margin-inline:auto;max-width:552px}
#recovery h2{margin-top:0}
#recovery .entry{margin-top:16px}
.detail{border-top:1px solid #dce6e4;margin-top:14px;padding-top:4px;font-size:14px}
.detail h4{font-size:14px;margin:12px 0 2px}
.detail p{margin:4px 0}
.detail ol{list-style:none;margin:0;padding:0}
.detail li{padding:5px 0;color:#384f52;font-variant-numeric:tabular-nums}
.detail li+li{border-top:1px dotted #dce6e4}
.report{padding:10px 12px;background:#f1f7f6;border-radius:10px;margin-top:10px}
.report h4{margin-top:0}
.heading,.entry,.task-head,.progress,.stats{min-width:0;overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:600;padding-block:8px;color:#086152}
details.command{padding-top:6px}
details.command:not([open])+details.command{margin-top:6px}
details:has(.cancel) summary{color:#9b382b}
@media(max-width:540px){
  main{width:calc(100% - 24px)}
  .card{padding:16px;border-radius:13px}
  .task-head{gap:6px;flex-wrap:wrap}
  .ref{margin-top:4px}
  .stats{gap:6px 12px}
  .entry,.heading{align-items:stretch;flex-direction:column}
  .command button{width:100%}
  header{height:62px}
  h1{font-size:22px}
  h2{margin-top:18px}
  h3{font-size:16px}
  .filters button{flex:1 1 auto;min-width:0;max-width:100%;padding-inline:9px;overflow-wrap:anywhere}
  .detail,.report{font-size:14px}
}
@media(max-height:440px) and (orientation:landscape){
  header{height:48px}
  .pair{margin-top:12px;padding:18px}
  .devices{display:none}
  .heading{margin-block:10px}
}
`;

function devicePage() {
  'use strict';
  const byId=id=>document.getElementById(id);
  const input=byId('code'),feedback=byId('feedback'),tasks=byId('tasks'),target=byId('target');
  const states={running:'运行中',queued:'排队中',completed:'已完成',failed:'失败',interrupted:'已中断',cancelled:'已取消'};
  const labels={pause:'暂停持续目标',reply:'给本机用户留言',approve:'人工验收',route:'申请只读分析',
    resume:'继续任务',rework:'只读返工',cancel:'取消任务',decision:'回复待决策'};
  const encoder=new TextEncoder();
  const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const random=size=>crypto.getRandomValues(new Uint8Array(size));
  const reportTimes=new WeakMap();
  let active=null,working=false,generation=0,expiryTimer,watchTimer,controller,lastState='';
  let filter='all',recovering=false,failures=0,acting=false,uncertain=false,polling=false,cached=false;
  const retryDelays=[1200,3200,7000],rateDelays=[10000,20000,30000];

  function element(tag,text='',className='',testId='') {
    const node=document.createElement(tag);
    node.textContent=text;
    if(className) node.className=className;
    if(testId) node.dataset.testid='device-'+testId;
    return node;
  }

  function inform(text,error=false) {
    feedback.className=error?'error':'';
    feedback.textContent=text;
  }

  function busy(value) {
    working=value;
    for(const control of document.querySelectorAll('button,input,textarea')) control.disabled=value;
  }

  function clearData() {
    lastState='';
    for(const field of document.querySelectorAll('textarea')) field.value='';
    byId('filters').hidden=true;
    byId('empty').hidden=true;
    byId('report-period').hidden=true;
    byId('report-range').hidden=true;
    byId('report-range').textContent='';
    byId('report-note').hidden=true;
    target.replaceChildren();
    target.hidden=false;
    tasks.replaceChildren();
    for(const name of ['project','access','count','overview']) byId(name).textContent='';
  }

  function disconnect(message) {
    generation++;
    active=null;
    filter='all';
    recovering=acting=uncertain=polling=cached=false;
    failures=0;
    clearTimeout(expiryTimer);
    clearTimeout(watchTimer);
    controller?.abort();
    controller=null;
    input.value='';
    clearData();
    byId('summary').hidden=true;
    byId('recovery').hidden=true;
    byId('pair').hidden=false;
    busy(false);
    inform(message,Boolean(message));
  }

  function expired() {
    if(!active?.id || active.expiresAt>Date.now()) return false;
    disconnect('授权已过期，摘要已清除。请重新配对。');
    return true;
  }

  function deferred() {
    return cached || document.hidden || globalThis.navigator?.onLine===false;
  }

  function lost(cause) {
    if(!active?.mobile) return disconnect('连接中断，摘要已清除。请核对本机工作台并重新配对。');
    if(expired()) return;
    generation++;
    uncertain ||= acting;
    acting=polling=false;
    recovering=true;
    clearTimeout(watchTimer);
    controller?.abort();
    controller=null;
    input.value='';
    clearData();
    byId('summary').hidden=true;
    byId('pair').hidden=true;
    byId('recovery').hidden=false;
    busy(false);
    const retry=(cause==='busy'?rateDelays:retryDelays)[failures];
    const next=!retry?'请手动重试读取。':deferred()?'等待页面恢复在线。':cause==='busy'?'请求过于频繁，稍后重试读取。':'正在尝试恢复读取。';
    inform((uncertain?'操作结果未确认，请在电脑上核对。':'')+'连接中断，摘要已清除。'+next,true);
    if(!deferred() && retry) {
      const ticket=generation;
      watchTimer=setTimeout(()=>{if(generation===ticket) reconnect();},retry);
    }
  }

  function reconnect(manual=false) {
    if(!recovering || !active?.mobile || working || expired() || deferred()) return;
    if(!manual) {
      if(failures>=retryDelays.length) return;
      failures++;
    }
    void perform('recover');
  }

  async function post(path,body,credentials) {
    const issued=generation;
    const pending=new AbortController();
    controller=pending;
    // A browser can delay settling fetch or response.json() after abort.
    // Enforce the deadline independently, including time spent signing.
    const stopped=new Promise((_,reject)=>pending.signal.addEventListener('abort',()=>reject(new Error('interrupted')),{once:true}));
    const timeout=setTimeout(()=>pending.abort(),12000);
    const current=()=>{
      if(pending.signal.aborted || issued!==generation || credentials!==active || expired()) throw new Error('interrupted');
    };
    async function request() {
      const raw=JSON.stringify(body),nonce=encode(random(16));
      const message=JSON.stringify(['agentdeck-device-v1',location.origin,'POST',path,credentials.id || '',nonce,raw]);
      const signature=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},credentials.key,encoder.encode(message));
      current();
      const headers={'Content-Type':'application/json','X-Device-Nonce':nonce,'X-Device-Signature':encode(signature)};
      if(credentials.id) {
        headers['X-Device-Id']=credentials.id;
        headers.Authorization='Bearer '+credentials.token;
      }
      const response=await fetch(path,{method:'POST',headers,body:raw,signal:pending.signal,
        mode:'same-origin',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'same-origin'});
      current();
      if(!response.ok) throw new Error(response.status===409?'review':response.status===429?'busy':
        response.status===408 || response.status>=500?'unavailable':'pair');
      const result=await response.json();
      current();
      if(path==='/api/pair') return {device:result,
        retryRead:response.headers?.get?.('X-AgentDeck-Mobile-Recovery')==='read-v1'};
      return result;
    }
    try {
      return await Promise.race([request(),stopped]);
    } finally {
      clearTimeout(timeout);
      if(controller===pending) controller=null;
    }
  }

  async function pair(code,attempt) {
    const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']);
    const publicKey=encode(await crypto.subtle.exportKey('raw',keys.publicKey));
    const token=random(32),tokenHash=encode(await crypto.subtle.digest('SHA-256',token));
    if(attempt!==generation) return;
    const credentials={key:keys.privateKey,token:encode(token)};
    active=credentials;
    const {device,retryRead}=await post('/api/pair',{code,publicKey,tokenHash},credentials);
    if(credentials!==active || typeof device?.id!=='string' || !device.id.trim() ||
        !Number.isSafeInteger(device.expiresAt)) throw new Error('pair');
    credentials.id=device.id;
    credentials.mobile=retryRead;
    credentials.expiresAt=device.expiresAt;
    credentials.renewUntil=device.expiresAt+900000;
    if(expired()) throw new Error('pair');
    expiryTimer=setTimeout(expired,device.expiresAt-Date.now());
  }

  function command(container,body,suffix,caption,description,submit,baseline) {
    const confirm=['resume','rework','cancel'].includes(body.action);
    const section=element(confirm?'details':'div','','command');
    const approval=body.action==='approve',limit=body.action==='route'?1000:500;
    let field;
    if(confirm) {
      section.dataset.testid='device-confirm-'+body.id;
      section.append(element('summary',caption),element('p',description));
    } else if(body.action!=='pause') {
      const fieldId=approval?'approve-note-'+suffix:body.action+'-text'+(suffix?'-'+suffix:'');
      field=element('textarea','','',fieldId);
      field.id=fieldId;
      field.actionId=body.id;
      field.draftKey=JSON.stringify([body.id,body.ref,body.version,body.action,suffix,baseline]);
      field.maxLength=limit;
      field.rows=2;
      field.autocomplete='off';
      field.spellcheck=false;
      const label=element('label',caption+'（1–'+limit+' 字）');
      label.htmlFor=field.id;
      section.append(label,element('p',description),field);
    }
    const button=element('button',submit,body.action,body.action+(suffix?'-'+suffix:''));
    button.type='button';
    button.addEventListener('click',()=>{
      if(working && !polling || !button.isConnected || expired()) return;
      const text=field?.value.trim();
      if(field && (!text || text.length>limit)) {
        inform('请填写 1–'+limit+' 字的'+caption+'。',true);
        field.focus();
        return;
      }
      void perform('act',field?{...body,text}:body);
    });
    section.append(button);
    container.append(section);
  }

  function showProgress(card,{progress,changes,risks},ended) {
    if(progress?.total>0) {
      const row=element('div','','progress');
      const meter=element('progress');
      meter.max=progress.total;
      meter.value=progress.completed;
      meter.setAttribute('aria-label','已完成步骤');
      row.append(element('span','步骤 '+progress.completed+' / '+progress.total),meter);
      card.append(row);
    }
    if(changes) {
      const row=element('p','变更记录 · '+changes.files+' 个文件','changes');
      if(changes.added || changes.removed)
        row.append(element('strong',' ＋'+changes.added),element('b',' −'+changes.removed),' 行');
      card.append(row);
    }
    if(risks?.length) {
      const row=element('div','','risks');
      row.append(...risks.map(label=>element('span',ended && label==='待补证'?'截止时缺证':label)));
      card.append(row);
    }
  }

  const roleNames={manager:'项目经理',developer:'开发',reviewer:'审查员',designer:'设计'};
  const stepNames={plan:'规划',work:'执行',review:'审查',summary:'汇总'};
  const checkNames={file:'文件',reply:'答复',manual:'人工',test:'测试',browser:'浏览器',performance:'性能'};
  const verdicts={passed:'通过',failed:'失败',unverified:'未验证'};
  const stages={plan:'规划',baseline:'测量基线',work:'执行',verify:'验证',review:'只读复核',proof:'补证',rework:'返工',done:'达标',adopt:'已采纳',cancel:'已取消'};
  const value=count=>Number.isSafeInteger(count)?count:'未知';
  const moment=stamp=>new Date(stamp).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
  const topic=report=>report.type==='goal'?'持续目标':'自动化';

  function roundLabel(scope,number,limit) {
    const capped=Number.isSafeInteger(limit) && limit>0;
    if(!Number.isSafeInteger(number) || number<1) return scope+'轮次未记录'+(capped?' · 上限 '+limit+' 轮':'');
    return scope+'第 '+number+(capped?' / '+limit:'')+' 轮';
  }

  function reportSection(report,state,ended) {
    const box=element('section','','report');
    const label=report.scheduled?'定时运行':'运行记录';
    const result=ended?'已截止':report.type==='goal'?({paused:'已暂停',...states,...verdicts})[report.state]:states[state];
    box.append(element('h4',topic(report)+' · '+label+' · '+(result || '状态未知')));
    if(report.type==='goal') {
      const stage=report.stage==='done' && report.state!=='passed'?'验收待核实':stages[report.stage] || '阶段未记录';
      box.append(element('p',roundLabel('目标',report.round,report.totalRounds)+' · '+(ended?'截止前阶段 · ':'')+stage),
        element('p','已用动作 '+value(report.actions)+' / '+value(report.total)+' · 剩余 '+value(report.remaining)+' · 人工介入 '+value(report.interventions)));
      if(report.deadline) box.append(element('p','截止 '+moment(report.deadline)));
      if(ended) box.append(element('p','已保留记录供核对，本轮不能补证或恢复执行。'));
      if(report.performance) {
        const result=report.performance;
        box.append(element('p',result.state==='unverified'?'性能测试 · 未验证，样本或回执尚未核实。':
          '性能测试 · 实测'+(result.state==='passed'?'达标':'未达标')+' · 每组 '+result.samples+' 次 · 进程耗时中位数 '+
          result.baseline.toFixed(2)+' → '+result.current.toFixed(2)+' 毫秒'));
      }
      if(report.adoptedAt) box.append(element('p','本机采纳于 '+moment(report.adoptedAt)));
      else if(report.retainedAt) box.append(element('p','已保留草稿，未采纳 · '+moment(report.retainedAt)));
      if(report.rounds?.length) {
        if(report.roundsTruncated===true) box.append(element('p','仅显示最近 '+report.rounds.length+' 轮目标验收记录。','fine'));
        const rounds=element('ol');
        for(const row of report.rounds) {
          const span=row.durationMs==null?'':' · '+value(row.durationMs)+' 毫秒';
          const failed=row.failed==null?'':' · 必需项失败 '+value(row.failed);
          rounds.append(element('li',roundLabel('目标',row.number)+' · '+(verdicts[row.state] || '未验证')+failed+span));
        }
        box.append(rounds);
      } else box.append(element('p','暂无目标轮次验收记录。','fine'));
    }
    return box;
  }

  function showDetails(card,task,ended) {
    const {startedAt,finishedAt,changes,steps,checks,report}=task.details;
    const section=element('details','','detail','detail-'+task.ref);
    section.append(element('summary',report?'任务详情与运行报告':'任务详情'));
    if(startedAt || finishedAt) section.append(element('p',[startedAt && '开始 '+moment(startedAt),
      finishedAt && '结束 '+moment(finishedAt)].filter(Boolean).join(' · ')));
    if(report) section.append(reportSection(report,task.state,ended));
    if(changes?.scope==='workspace') {
      section.append(element('p','工作区快照 · 新增 '+value(changes.created)+' · 修改 '+value(changes.changed)+' · 删除 '+value(changes.deleted)));
      if(changes.partial) section.append(element('p',changes.uncertain?'仅含可核实的差异，待核对 '+value(changes.uncertain)+' 项。':
        '快照不完整，仅展示可核实的差异。','fine'));
    } else if(changes) {
      section.append(element('p',(changes.scope==='adopted'?'本机已采纳':'隔离草稿')+' · 改动 '+value(changes.files)+' 个文件'));
    } else if(task.changes?.files) section.append(element('p','仅有变更记录，实际文件差异尚未核实。'));
    if(steps.length) {
      const rows=element('ol');
      for(const step of steps) {
        const access=step.access==='read'?'只读':step.access==='write'?'可写':'权限未知';
        rows.append(element('li',value(step.number)+' · '+(roleNames[step.role] || '自定义职位')+' · '+
          (stepNames[step.kind] || '步骤')+' · '+access+' · '+(states[step.state] || (step.state==='skipped'?'已跳过':'状态未知'))+
          (step.attempt>1?' · 第 '+step.attempt+' 次':'')));
      }
      section.append(element('h4','执行步骤 · 最近 '+steps.length+' 条'),rows);
    }
    if(checks.length) {
      const rows=element('ol');
      checks.forEach((item,index)=>rows.append(element('li','第 '+(index+1)+' 项 · '+
        (checkNames[item.kind] || '其他检查')+' · '+(item.required?'必需':'选填')+' · '+(verdicts[item.state] || '未验证'))));
      section.append(element('h4','逐项验收'),rows);
    }
    card.append(section);
  }

  function nightWindow(now) {
    // Use local calendar dates so a clock change does not shift either boundary.
    const date=new Date(now),year=date.getFullYear(),month=date.getMonth();
    const day=date.getDate()-(date.getHours()<20?1:0);
    return {start:+new Date(year,month,day,20),end:+new Date(year,month,day+1,8),now};
  }

  function nightLabel(stamp) {
    const date=new Date(stamp),two=n=>String(n).padStart(2,'0');
    return date.getFullYear()+'-'+two(date.getMonth()+1)+'-'+two(date.getDate())+' '+two(date.getHours())+':00';
  }

  function duringNight({start,end,live},span) {
    if(!Number.isSafeInteger(start) || start<=0) return null;
    if(start>span.now || start>=span.end) return false;
    if(live) return true;
    // A known start inside the window is enough. Never extend a stopped
    // task with no finish time into a later night.
    if(!Number.isSafeInteger(end) || end<=0) return start>=span.start?true:null;
    return end<start?null:end>=span.start;
  }

  function selectFilter(mode,expand=true) {
    if(!active?.mobile || recovering || mode==='report' && !active.reports) return;
    filter=mode;
    const reporting=mode==='report',span=reporting && active.night?nightWindow(Date.now()):null;
    let visible=0,unknown=0;
    for(const card of tasks.querySelectorAll('article')) {
      let show=mode==='all' || card.dataset[mode]==='yes';
      if(show && span) {
        const match=duringNight(reportTimes.get(card),span);
        if(match===null) unknown++;
        show=match===true;
      }
      card.hidden=!show;
      if(show) {
        visible++;
        if(reporting && expand) {
          const detail=card.querySelector('.detail');
          if(detail) detail.open=true;
        }
      }
    }
    for(const key of ['all','attention','report']) byId(key+'-tab').setAttribute('aria-pressed',String(key===mode));
    byId('empty').hidden=visible>0 || mode==='all';
    byId('report-note').hidden=!reporting;
    byId('report-period').hidden=!reporting;
    const range=byId('report-range');
    range.hidden=!reporting;
    if(reporting) {
      byId('report-all').setAttribute('aria-pressed',String(!span));
      byId('report-night').setAttribute('aria-pressed',String(!!span));
      const label=span?'手机本地时间 · '+nightLabel(span.start)+' 至 '+nightLabel(span.end)+'（不含），含跨时段任务。'+
        (unknown?'另有 '+unknown+' 份报告无法按时间判断，可在“全部时段”查看。':''):'手机本地时间 · 全部时段，含日间运行。';
      if(range.textContent!==label) range.textContent=label;
    } else range.textContent='';
    target.hidden=mode!=='all';
  }

  function taskCard(task,permissions) {
    const {ref,version,state,round,kind,checked}=task;
    const card=element('article','','card','row-'+ref);
    card.dataset.attention=task.risks?.length?'yes':'no';
    const report=active.reports && task.details?.report;
    card.dataset.report=report?'yes':'no';
    if(report) {
      const status=report.type==='goal'?report.state:state;
      reportTimes.set(card,{start:task.details.startedAt,end:task.details.finishedAt,live:status==='running' || status==='queued'});
    }
    const heading=element('div','','task-head');
    // The desktop evaluates the effective deadline, including any shorter
    // duration limit. A phone clock is only suitable for displaying times.
    const ended=kind==='持续目标' && task.risks?.includes('已过截止时间') &&
      (!report || report.type==='goal' && report.state==='paused');
    const pending=!ended && state==='failed' && task.risks?.includes('待补证') && !task.risks.includes('执行失败');
    const label=ended?'已截止':pending?'待补证':states[state] || '未知';
    heading.append(element('h3',kind+' · '+roundLabel('对话',round)),element('span',label,'status '+(pending?'queued':state)));
    const counts=element('div','','stats');
    counts.append(element('span','验收通过 '+checked.passed),element('span','失败 '+checked.failed),
      element('span','未验证 '+checked.unverified));
    card.append(heading,element('p','任务编号 '+ref,'ref'));
    showProgress(card,task,ended);
    card.append(counts);
    if(active.reports && task.details) showDetails(card,task,ended);
    for(const {id,action,item} of task.actions) {
      if(!id || permissions[action]!==true) continue;
      if(ended && ['pause','resume','approve','rework'].includes(action)) continue;
      const body={id,ref,version,action};
      if(action==='pause' && kind==='持续目标') command(card,body,ref,'','','暂停持续目标');
      if(action==='resume') command(card,body,ref,'继续任务',kind==='持续目标'?
        '按原范围和剩余预算继续，可能调用模型。草稿仍须在本机采纳。':'仅重试中断的只读步骤，可能调用模型。','确认继续');
      if(action==='cancel') command(card,body,ref,'取消任务','停止本轮后续执行，已完成的工作会保留。','确认取消本轮');
      if(action==='rework' && Number.isSafeInteger(item) && item>0)
        command(card,body,ref+'-'+item,'返工第 '+item+' 项','只让原职位补答这一失败项，可能调用模型。不会写回文件。','确认只读返工');
      if(action==='decision') command(card,body,ref,'回复待决策','仅将处理意见发送给本机用户，不触发执行或审批。','发送处理意见');
      if(action==='reply') command(card,body,ref,'留言','仅发送给本机用户，不会交给模型或继续执行任务。','发送留言');
      if(action==='approve' && Number.isSafeInteger(item) && item>0) {
        command(card,body,ref+'-'+item,'人工验收第 '+item+' 项的核对依据',
          '仅在本人掌握核对依据时确认。此操作只通过所列人工项。','确认第 '+item+' 项通过');
      }
    }
    return card;
  }

  function render(data,preserveDrafts) {
    const drafts=new Map(),focused=document.activeElement,expanded=new Set();
    if(preserveDrafts) for(const section of document.querySelectorAll('details')) {
      if(section.open && section.dataset.testid) expanded.add(section.dataset.testid);
    }
    if(preserveDrafts) for(const field of document.querySelectorAll('textarea')) {
      if(field.value || field===focused) drafts.set(field.draftKey,field);
    }
    const {projectRef,deviceId,permissions,expiresAt}=data;
    const allowed=Object.keys(labels).filter(key=>permissions[key]).map(key=>labels[key]);
    active.reports=active.mobile && permissions.details===true;
    if(active.reports) allowed.push('脱敏详情与运行报告');
    else active.night=false;
    byId('project').textContent='项目编号 '+projectRef;
    byId('access').textContent='设备 '+deviceId+' · '+new Date(expiresAt).toLocaleTimeString('zh-CN',{hour12:false})+
      ' 到期 · '+(allowed.join('、') || '仅查看摘要');
    byId('count').textContent='任务摘要（'+data.tasks.length+'）';
    const activeCount=data.tasks.filter(task=>['running','queued'].includes(task.state)).length;
    const riskCount=data.tasks.filter(task=>task.risks?.length).length;
    byId('overview').textContent=data.tasks.length?'进行中 '+activeCount+' · 需关注 '+riskCount:'';
    // Detaching a focused textarea ends IME composition even if its text
    // and selection are restored. Keep only the unchanged, authorized card
    // in place during a poll. Other cards can move around it.
    let anchor,keepTarget=false;
    if(preserveDrafts && focused?.actionId && lastState) {
      const prior=JSON.parse(lastState);
      if(JSON.stringify(prior.permissions)===JSON.stringify(permissions)) {
        const index=Array.from(tasks.children).findIndex(card=>card.contains(focused));
        const previous=prior.tasks[index];
        const current=previous && data.tasks.find(task=>task.ref===previous.ref);
        if(current && JSON.stringify(current)===JSON.stringify(previous))
          anchor={card:tasks.children[index],task:current};
        keepTarget=target.contains(focused) && JSON.stringify(prior.target)===JSON.stringify(data.target);
      }
    }
    if(anchor) {
      for(const card of Array.from(tasks.children)) if(card!==anchor.card) tasks.removeChild(card);
      let before=anchor.card;
      for(const task of data.tasks) {
        if(task===anchor.task) before=null;
        else tasks.insertBefore(taskCard(task,permissions),before);
      }
    } else tasks.replaceChildren(...data.tasks.map(task=>taskCard(task,permissions)));
    if(!data.tasks.length) tasks.append(element('p','当前项目暂无可查看的任务。','card'));
    if(!keepTarget) target.replaceChildren();
    if(!keepTarget && permissions.route && data.target) {
      const {id,baseline,available,actionId,version}=data.target;
      const card=element('section','','card');
      card.append(element('h3','目标设备 '+id),element('p','只读分析能力'+(available?'可用':'不可用')+
        ' · 工作区基线 '+(baseline || '暂无')));
      if(available && baseline && actionId) {
        command(card,{id:actionId,ref:id,version,action:'route'},'','新任务说明',
          '只申请全新的只读分析，须经目标机本地确认才会执行。不能续跑旧任务、迁移任务或写入文件。','申请只读分析',baseline);
      }
      target.append(card);
    }
    byId('pair').hidden=true;
    byId('recovery').hidden=true;
    byId('summary').hidden=false;
    if(active.mobile) {
      byId('filters').hidden=false;
      byId('report-tab').hidden=!active.reports;
      selectFilter(filter==='report' && !active.reports?'all':filter);
    }
    if(expanded.size) for(const section of document.querySelectorAll('details')) {
      if(expanded.has(section.dataset.testid)) section.open=true;
    }
    if(drafts.size) for(const field of document.querySelectorAll('textarea')) {
      const previous=drafts.get(field.draftKey);
      if(!previous || previous===field) continue;
      field.value=previous.value;
      if(previous===focused) {
        field.focus({preventScroll:true});
        field.setSelectionRange(previous.selectionStart,previous.selectionEnd);
      }
    }
  }

  async function perform(operation,value) {
    if(polling && ['read','act'].includes(operation)) {
      // A tap may supersede an in-flight read, never a mutating request.
      generation++;
      controller?.abort();
      controller=null;
      polling=working=false;
    }
    if(working || expired() || operation!=='pair' && !active) return;
    const attempt=generation;
    clearTimeout(watchTimer);
    const watching=operation==='watch';
    if(!watching) {
      busy(true);
      inform(operation==='act'?'正在核对操作…':'正在连接工作台…');
    } else polling=working=true;
    try {
      let message=operation==='pair'?'配对成功，已读取任务摘要。':'摘要已刷新。';
      if(operation==='pair') await pair(value,attempt);
      if(attempt!==generation) return;
      if(operation==='pair' && active.mobile && deferred()) return lost();
      if(operation==='act') {
        acting=true;
        const receipt=await post('/api/act',value,active);
        if(attempt!==generation) return;
        if(!['pending','applied'].includes(receipt?.state) || typeof receipt.duplicate!=='boolean') throw new Error('receipt');
        acting=false;
        message=receipt.duplicate?'操作已受理，无需重复提交。':receipt.state==='pending'?
          '申请已提交，等待目标机本地确认。':'操作已完成，摘要已刷新。';
      }
      const data=await post('/api/state',{},active);
      if(attempt!==generation) return;
      if(!data || typeof data.projectRef!=='string' || !data.projectRef.trim() || !Array.isArray(data.tasks) ||
        !data.permissions || typeof data.permissions!=='object' || Array.isArray(data.permissions)) throw new Error('summary');
      if(data.deviceId!==active.id || !Number.isSafeInteger(data.expiresAt) ||
          active.projectRef && active.projectRef!==data.projectRef ||
          active.mobile && data.mobileTrial!==true) throw new Error('pair');
      active.projectRef=data.projectRef;
      active.mobile=data.mobileTrial===true;
      if(data.expiresAt>active.expiresAt && (!active.mobile || data.expiresAt>active.renewUntil)) throw new Error('pair');
      if(data.expiresAt!==active.expiresAt) {
        active.expiresAt=data.expiresAt;
        clearTimeout(expiryTimer);
        if(expired()) return;
        expiryTimer=setTimeout(expired,active.expiresAt-Date.now());
      }
      if(active.mobile && deferred()) return lost();
      recovering=false;
      if(operation==='recover') message='已恢复摘要，未重发任何操作。';
      else if(!watching) uncertain=false;
      const snapshot=JSON.stringify(data);
      if(!watching || snapshot!==lastState) {
        render(data,watching);
        lastState=snapshot;
        inform(uncertain?'已恢复摘要，上次操作回执未确认。请先在电脑核对，未自动重发。':
          watching?'任务状态有变化，请核对最新摘要。':message,uncertain);
      } else if(filter==='report' && active.night) selectFilter('report',false);
      failures=0;
      watchTimer=setTimeout(()=>{if(attempt===generation) void perform('watch');},10000);
    } catch(error) {
      if(attempt!==generation) return;
      if(error.message==='pair') disconnect('配对码或授权已失效，请在工作台重新配对。');
      else if(active?.mobile) lost(error.message);
      else if(error.message==='review' || error.message==='busy' && active?.id && operation!=='pair') {
        clearData();
        inform(error.message==='review'?'操作未确认，请刷新摘要并重新核对。':'请求过于频繁，请稍后手动刷新摘要。',true);
      } else if(error.message==='busy') disconnect('请求过于频繁，请稍后重新配对。');
      else lost();
    } finally {
      if(attempt===generation) {acting=polling=false;busy(false);}
    }
  }

  function connect() {
    if(working || active) return;
    const code=input.value.trim();
    input.value='';
    if(!code) return inform('请输入工作台显示的配对码。',true);
    void perform('pair',code);
  }

  byId('connect').addEventListener('click',connect);
  input.addEventListener('keydown',event=>{if(event.key==='Enter' && !event.isComposing) connect();});
  byId('refresh').addEventListener('click',()=>perform('read'));
  byId('reconnect').addEventListener('click',()=>reconnect(true));
  byId('forget').addEventListener('click',()=>disconnect('已清除本页凭据。可在工作台撤销对应设备。'));
  for(const mode of ['all','attention','report']) byId(mode+'-tab').addEventListener('click',()=>selectFilter(mode));
  for(const period of ['all','night']) byId('report-'+period).addEventListener('click',()=>{
    if(!active?.reports || filter!=='report' || recovering) return;
    active.night=period==='night';
    selectFilter('report');
  });
  window.addEventListener('offline',()=>active?.mobile?lost():disconnect('当前已离线，摘要已清除。恢复连接后请重新配对。'));
  window.addEventListener('online',()=>reconnect());
  window.addEventListener('pagehide',event=>{
    // Only the same, frozen document retains the in-memory key. An actual
    // reload, discarded tab or navigation without the cache starts unpaired.
    if(event?.persisted && active?.mobile) {
      cached=true;
      lost();
    } else disconnect('');
  });
  window.addEventListener('pageshow',event=>{
    if(!event?.persisted || !cached) return;
    cached=false;
    reconnect();
  });
  document.addEventListener('visibilitychange',()=>{
    if(expired() || !active?.mobile) return;
    if(document.hidden) lost(); else reconnect();
  });
}

const client='('+devicePage.toString()+')();';

module.exports={page,style,client};
