'use strict';

// Independent test console. The peer can read a fixed set of test sources and
// return one signed receipt. Only this computer can enter the short codes.
const http=require('node:http');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomBytes,randomInt}=require('node:crypto');
const assert=require('node:assert/strict');
const {deviceNetwork,listDevicePeers}=require('../core/device-network.cjs');
const {panelSource,windowsPeers}=require('./verify-relay-field.cjs');
const {verifyPair}=require('./verify-relay-field-proof.cjs');
const {verifiedPage,showVerified}=require('./verify-relay-field-target.cjs');
const {sources,instructions}=require('./field-source-copy.cjs');

const rand=n=>randomBytes(n).toString('hex');
const esc=value=>String(value).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));
const local='127.0.0.1';
const html=(title,body,refresh=false)=>'<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
  (refresh?'<meta http-equiv="refresh" content="2">':'')+
  '<title>AgentDeck · 双机验收</title><style>body{margin:34px auto;max-width:790px;padding:0 24px;font:17px/1.6 "Microsoft YaHei",sans-serif;color:#15383c;background:#f2f7f6}h1{font-size:26px}h2{font-size:19px}code,b{font:700 21px Consolas,monospace;color:#096753}textarea,input,button{font:inherit;border:1px solid #aac9c5;padding:10px;border-radius:8px}textarea{font:15px/1.4 Consolas,monospace;width:96%;overflow-wrap:anywhere}input{width:65%;font-family:Consolas}button{background:#096753;color:#fff;cursor:pointer}section{padding:18px;background:white;border-radius:10px;margin:12px 0}small{display:block;overflow-wrap:anywhere}</style><h1>AgentDeck · '+title+'</h1>'+body+'</html>';

function targetPage(url,files,folder,assisted) {
  const cmd=instructions(url,files.sha,folder);
  if(assisted) {
    const {port,key}=assisted;
    assert.ok(Number.isInteger(port) && port>=49152 && port<=65535 && /^[a-f0-9]{40}$/.test(key));
    const launch="node (Join-Path $env:TEMP '"+folder+"\\desktop\\scripts\\verify-relay-field-target.cjs') --receive "+url+" "+port+' '+key;
    const start=cmd.copy+'; if ($LASTEXITCODE -eq 0) { '+launch+' }';
    return html('接收电脑 · 协助验收','<section><h2>只需手动启动一次</h2><p>请先核对来源电脑与清单。复制下方一行，在本机已打开的 PowerShell 粘贴并回车。出现 OK 后，会启动一次 12 分钟内有效的隔离验收。</p>'+
      '<p>逐个核对 '+files.files.length+' 个测试文件，新建 %TEMP%\\'+folder+'，不覆盖现有文件。只用模拟模型，完成后返回签名验收记录，不自动接管。</p>'+
      '<textarea readonly rows="4" id="copy">'+esc(start)+'</textarea><small>清单 SHA-256　'+files.sha+'</small>'+
      '<button id="select">复制一次性启动命令</button> <span id="hint"></span></section>'+
      '<section><h2>核对本轮接收端控制页</h2><p>等启动窗口显示「本轮接收端控制页」。如提示系统已重新分配端口，只用启动窗口打印的实际链接。不要使用下方预选地址。</p>'+
      '<p>仅当启动窗口显示的端口为 <b>'+port+'</b> 时，点击下方链接。请按来源电脑的独立指纹确认接管和拒收。</p>'+
      '<a href="http://127.0.0.1:'+port+'/'+key+'" rel="noreferrer noopener">进入本机验收控制页</a></section>'+
      '<script>const area=document.getElementById("copy");area.onclick=()=>area.select();document.getElementById("select").onclick=()=>{area.select();let ok=false;try{ok=document.execCommand("copy")}catch{}document.getElementById("hint").textContent=ok?"已复制，请在 PowerShell 粘贴并回车":"请按 Ctrl+C 复制已选中的文字"}</script>');
  }
  return html('接收电脑','<p>本轮只在临时目录读取和核验源码。Git 和 Node.js 24.5+ 需已安装。请在 PowerShell 中分两步操作，每段点选文本框后按 Ctrl+A、Ctrl+C 复制。</p>'+
    '<section><h2>1　取回 '+files.files.length+' 个文件，逐个核对 SHA-256</h2><p>新目录 %TEMP%\\'+folder+'，约 '+Math.ceil(files.total/1024)+' KiB。此步不运行下载的源码。</p>'+
    '<textarea readonly rows="5">'+esc(cmd.copy)+'</textarea><small>清单 SHA-256　'+files.sha+'</small></section>'+
    '<section><h2>2　出现 OK 后启动目标端</h2><textarea readonly rows="2">'+esc(cmd.start)+'</textarea>'+
    '<p>选择来源电脑。把短码输入来源电脑的本机控制页，核对两端共同指纹，再把来源电脑显示的包指纹输入本机终端。第一轮接管，第二轮拒收。不要把短码发到聊天。</p></section>'+
    '<section><h2>3　核对回执</h2><p>终端显示「本端完成」后，复制最后一行 target.json 的完整路径，在下方选择文件时粘贴路径并打开。只返回这份签名的合成回执。</p>'+
    '<input type="file" accept=".json" id="receipt"><button id="upload">核对回执</button><p id="state" role="status"></p></section>'+
    '<script>document.querySelectorAll("textarea").forEach(t=>t.onclick=()=>t.select());'+
    'document.getElementById("upload").onclick=async function(){const s=document.getElementById("state"),file=document.getElementById("receipt").files[0];'+
    'if(!file||file.name!=="target.json"||file.size>65536){s.textContent="请选择本轮 target.json";return}this.disabled=true;try{const body=await file.text();const input=JSON.parse(body);'+
    'if(input.data?.format!=="AgentDeck-RelayField/1"||input.data.mode!=="tailscale-windows"||input.data.side!=="target"||!input.signature)throw Error();'+
    'const r=await fetch(location.pathname+"/receipt",{method:"POST",redirect:"error",credentials:"omit",headers:{"Content-Type":"application/json"},body});'+
    'if(r.ok){s.textContent="双方回执匹配。请关闭本页。";return}}catch{}s.textContent="核对未完成。等待来源端完成后再核对本轮回执。";this.disabled=false}</script>');
}

function sourcePage(state,base,assist=false) {
  if(state.verified===true) return verifiedPage(false);
  const {status,proof,round,wait,error,logs,received}=state;
  const waiting=!!wait && !error;
  const form=waiting?'<form action="'+base+'/pin/'+round+'" method="post" autocomplete="off"><label>目标端第 '+round+' 个短码<br>'+
    '<input name="pin" required maxlength="64" autocomplete="off" placeholder="请在两分钟内输入"></label> <button>确认连接</button></form>':'';
  const action=proof?'<section>第 '+proof.n+' 份包指纹　<b>'+esc(proof.value)+'</b><br>核对共同指纹一致后，在接收电脑输入上面的包指纹，'+
    (proof.n===1?'确认接管。等待对端完成续做和离线交还。':'确认拒收。')+'</section>':'';
  return html('来源电脑 · '+esc(state.name),'<p>在接收电脑浏览器打开 <code>'+esc(state.remoteURL)+'</code>，按页面提示取回本轮文件并启动目标端。地址限指定设备，30 分钟内有效。勿转发。</p>'+
    '<small>源码清单 SHA-256　'+state.sha+'</small><section>'+esc(status)+' · 已取回 '+received.size+' / '+state.count+' 个文件。</section>'+
    (error?'<section>本次未完成。'+esc(error)+'</section>':'')+
    logs.map(item=>'<p>'+esc(item)+'</p>').join('')+action+form+
    '<p>两轮均须单独核对，首次接管，第二次拒收。'+(assist?'接收电脑会自动回传本次签名记录。':'最后在接收电脑网页选择本次 target.json。')+'</p>'+
    '<form method="post" action="'+base+'/finish"><button>停止本轮验收</button></form>',!waiting && !error);
}

function consoleIO(state,signal) {
  return {
    progress:text=>{state.logs.push(text);},
    readPin:n=>{
      assert.ok(!state.wait && (n===1 || n===2));
      signal.throwIfAborted();
      state.round=n;
      state.proof=null;
      state.status='等待接收电脑短码';
      const {promise,resolve,reject}=Promise.withResolvers();
      state.wait=resolve;
      const cancel=()=>reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
      return promise.finally(()=>signal.removeEventListener('abort',cancel));
    },
    showProof:(n,value)=>{
      assert.match(value,/^[A-F0-9]{16}$/);
      state.proof={n,value};
      state.status=n===1?'首包已送达，等待接管':'第二份包已送达，等待拒收';
      console.log('已送达第 '+n+' 份交接包。');
    },
  };
}

async function read(req,limit) {
  assert.ok(/^\d+$/.test(req.headers['content-length']) && Number(req.headers['content-length'])<=limit);
  let body='';
  req.setEncoding('utf8');
  for await(const text of req) {body+=text;assert.ok(body.length<=limit);}
  return body;
}

async function service(host,peer,pathPart,check,handler) {
  let origin;
  const base='/'+pathPart;
  const server=http.createServer({requestTimeout:15000,headersTimeout:8000,maxHeaderSize:8192},(req,res)=>{
    const send=(code,body='',type='text/plain',headers={})=>{
      if(res.headersSent) return;
      res.writeHead(code,{'Cache-Control':'no-store','Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff',
        'X-Frame-Options':'DENY','Content-Type':type+'; charset=utf-8',
        'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",...headers});
      res.end(body);
    };
    (async()=>{
      if(!origin || req.socket.remoteAddress!==peer || req.socket.localAddress!==host || 'http://'+req.headers.host!==origin ||
        req.headers['transfer-encoding'] || req.headers.origin && req.headers.origin!==origin ||
        req.method==='POST' && req.headers.origin!==origin || !['GET','POST'].includes(req.method) ||
        req.method==='GET' && Number(req.headers['content-length']||0)!==0 ||
        Object.values(req.headersDistinct).some(values=>values.length!==1) ||
        !(req.url===base || req.url.startsWith(base+'/')) || !await check()) return send(403);
      await handler(req,req.url.slice(base.length),send,base,res);
    })().catch(()=>send(409));
  });
  server.maxConnections=10;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,host,()=>{server.off('error',reject);resolve();});
  });
  origin='http://'+host+':'+server.address().port;
  return {url:origin+base,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}

function openSource(state,finish,assist=false) {
  return service(local,local,rand(20),async()=>true,async(req,route,send,base,res)=>{
    if(req.method==='GET' && !route) return send(200,sourcePage(state,base,assist),'text/html');
    if(state.verified) return send(409);
    if(req.method==='POST' && route==='/finish') {
      res.once('finish',finish);
      return send(200,'已停止验收。');
    }
    if(req.method==='POST' && route==='/pin/'+state.round && state.wait && !state.error) {
      const round=state.round;
      const pin=new URLSearchParams(await read(req,200)).get('pin')?.trim();
      if(!state.wait || round!==state.round || !/^[1-9]\d{3,4}[A-HJ-NP-Z2-9]{20}$/i.test(pin?.replace(/[ -]/g,'')))
        return send(400,'短码格式不符，请返回页面核对。');
      const provide=state.wait;state.wait=null;state.status='正在检查本次连接';provide(pin);
      return send(303,'','text/plain',{Location:base});
    }
    return send(404);
  });
}

function saveVerified(summary,target,save,res,signal,complete) {
  signal.throwIfAborted();
  assert.ok(summary.sourceMatches===true && !res.destroyed && !res.socket?.destroyed);
  save('target',target);
  save('result',summary);
  // Do not mark a disconnected upload as verified before sending the reply.
  res.once('finish',()=>{
    if(res.writableFinished && !signal.aborted) complete(summary);
  });
}

async function host(name,assist=false) {
  const [peer,...same]=windowsPeers(await listDevicePeers()).filter(item=>item.name===name);
  assert.ok(peer && same.length===0);
  const network=await deviceNetwork({peerId:peer.id},{windowsOnly:true});
  const files=sources();
  const assisted=assist?{port:randomInt(49152,65536),key:rand(20)}:null;
  const folder='ad-check-'+rand(6),done=Promise.withResolvers(),stop=new AbortController();
  const state={name,sha:files.sha,count:files.files.length,received:new Set(),logs:[],round:0,status:'等待目标电脑取回文件'};
  const finish=()=>{stop.abort();done.resolve();};
  let remote,panel,run,receipt,result,answering=false;
  const timeout=setTimeout(finish,30*60000);
  const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-pair-record-'));
  const save=(side,data)=>fs.writeFileSync(path.join(dir,side+'.json'),JSON.stringify(data,null,2)+'\n',{flag:'wx',flush:true});
  const abort=finish;
  process.once('SIGINT',abort);
  process.once('SIGTERM',abort);
  function start() {
    if(run) return;
    console.log('目标电脑已读取全部 '+files.files.length+' 个文件。');
    const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(12*60000)]);
    run=panelSource(peer.id,consoleIO(state,signal),signal).then(data=>{
      save('source',data);receipt=data;state.status=assist?'来源端完成，正在等待接收端回传签名回执':'来源端完成，请在目标电脑选择回执';state.proof=null;
      console.log('本端完成，等待签名回执。');
    }).catch(error=>{
      state.error='请核对文件版本、目标端、短码、有效期和本机运行环境。';
      state.status='演练停止';
      const lines=String(error.stack).split('\n').slice(1).filter(s=>s.includes('.cjs:')).slice(0,3);
      console.error('来源端未通过',error.name,lines);
    });
  }
  try {
    remote=await service(network.localAddress,network.remoteAddress,rand(6),network.verify,async(req,route,send,base,res)=>{
      if(answering || stop.signal.aborted) return send(409);
      if(req.method==='GET') {
        if(!route) return send(200,targetPage(remote.url,files,folder,assisted),'text/html');
        if(route==='/files') return send(200,files.manifest,'application/json');
        if(/^\/\d{1,3}$/.test(route)) {
          const i=Number(route.slice(1));
          if(files.files[i]) {
            res.once('finish',()=>{state.received.add(i);if(state.received.size===files.files.length) start();});
            return send(200,files.files[i].bytes,'application/octet-stream');
          }
        }
      }
      if(route==='/receipt' && run && req.method==='POST' && req.headers['content-type']==='application/json') {
        res.once('close',()=>{if(!res.writableFinished) finish();});
        const target=JSON.parse(await read(req,65536));
        // Closing the transfer channel precedes the source's final reopen and
        // integrity checks. The receiver can finish a few seconds earlier.
        if(!receipt) {
          let tick;
          try {await Promise.race([run,new Promise(resolve=>{tick=setTimeout(resolve,12000);})]);}
          finally {clearTimeout(tick);}
        }
        if(!receipt || !await network.verify() || answering || stop.signal.aborted) return send(409);
        const summary=verifyPair(receipt,target);
        saveVerified(summary,target,save,res,stop.signal,done.resolve);
        answering=true;
        return send(200,'verified');
      }
      return send(404);
    });
    state.remoteURL=remote.url;
    panel=await openSource(state,finish,assist);
    console.log('来源控制页 '+panel.url+'\n目标电脑 '+remote.url+'\n清单 '+files.sha+'\n回执目录 '+dir);
    result=await done.promise;
  } finally {
    clearTimeout(timeout);stop.abort();
    try {
      await Promise.all([run,remote?.close()]);
      if(result) await showVerified(state);
    } finally {
      await panel?.close();
      process.off('SIGINT',abort);process.off('SIGTERM',abort);
    }
  }
  if(!result) {console.log('未取得双端匹配回执。');process.exitCode=1;}
  else console.log(JSON.stringify(result));
}

if(require.main===module) {
  const [flag,name,...extra]=process.argv.slice(2);
  if(!['--field','--assisted-field'].includes(flag) || !name || extra.length)
    console.log('node desktop/scripts/field-pair-panel.cjs --field | --assisted-field "接收电脑名称"');
  else host(name,flag==='--assisted-field').catch(error=>{console.error('启动或核对未完成。',error.name,error.code || '');process.exitCode=1;});
}
module.exports={service,consoleIO,sourcePage,targetPage,openSource,saveVerified};
