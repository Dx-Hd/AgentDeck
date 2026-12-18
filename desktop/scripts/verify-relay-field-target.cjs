'use strict';

// Optional receiver console for the attended lab. It is opened by the
// operator on the receiving computer. Only a loopback form can accept or
// decline. No remote endpoint can supply a short code or a fingerprint.
const assert=require('node:assert/strict');
const http=require('node:http');
const {once}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {listDevicePeers,deviceNetwork}=require('../core/device-network.cjs');
const {windowsPeers,panelTarget}=require('./verify-relay-field.cjs');
const local='127.0.0.1';
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&#39;'}[c]));

function parse(args) {
  const [flag,site,port,key]=args;
  assert.ok(args.length===4 && flag==='--receive');
  assert.match(site,/^http:\/\/100\.\d{1,3}\.\d{1,3}\.\d{1,3}:\d{4,5}\/[a-f0-9]{12}$/);
  const origin=new URL(site);
  assert.ok(origin.href===site && Number(origin.port)>=1024);
  assert.ok(/^\d{5}$/.test(port) && Number(port)>=49152 && Number(port)<=65535);
  assert.match(key,/^[a-f0-9]{40}$/);
  return {site,host:origin.hostname,port:Number(port),base:'/'+key};
}

function verifiedPage(receiver) {
  const side=receiver?'接收电脑':'来源电脑';
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>AgentDeck · 验收完成</title>'+
    '<style>body{margin:48px auto;padding:0 20px;max-width:720px;background:#f3f7f6;color:#173538;font:18px/1.6 "Microsoft YaHei",sans-serif}'+
    'h1{color:#086c5e;font-size:24px}</style><h1>AgentDeck · '+side+'验收完成</h1>'+
    '<p>双方签名回执已核对，本机记录已保存。</p><p>本轮双机验收使用临时项目和模拟模型。可以关闭本页。</p></html>';
}

// Two 2-second refresh opportunities for loopback pages only. The final
// document has no refresh, so it remains readable after the listener exits.
function showVerified(view) {
  view.verified=true;
  return new Promise(resolve=>setTimeout(resolve,4500));
}

async function confirmResponse(result,signal) {
  assert.ok(result.status===200 && await result.text()==='verified');
  signal.throwIfAborted();
}

function receiverPage(view,base) {
  if(view.verified===true) return verifiedPage(true);
  const {round,pin,wait,logs,feedback}=view;
  const form=wait?'<form method="post" action="'+base+'/proof/'+round+'" autocomplete="off">'+
    '<label>请从来源电脑独立核对第 '+round+' 份包的 16 位指纹<br><input id="proof" name="proof" maxlength="32" required autocomplete="off"></label>'+
    '<button>'+(round===1?'确认接管':'确认拒收')+'</button></form>':'';
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+(!wait?'<meta http-equiv="refresh" content="2">':'')+
    '<title>AgentDeck · 仅接收电脑</title><style>body{margin:28px auto;padding:0 18px;max-width:860px;background:#f3f7f6;color:#173538;font:18px/1.5 "Microsoft YaHei",sans-serif}'+
    'b,input{font:700 27px Consolas,monospace;color:#086c5e}input,button{border-radius:8px;padding:12px;border:1px solid #aac9c5}button{font:inherit;color:#fff;background:#086c5e;cursor:pointer;margin:10px}h1{font-size:24px}</style>'+
    '<h1>AgentDeck · 双机验收 / 接收电脑</h1><p>合成项目 · 模拟执行 · 短码只提供给来源端，请勿截图或转发。</p>'+
    (pin?'<p>第 '+round+' 个短码　<b>'+escape(pin)+'</b></p>':'')+
    logs.slice(-2).map(row=>'<p>'+escape(row)+'</p>').join('')+form+
    (feedback?'<p>'+escape(feedback)+'</p>':'')+
    '<form method="post" action="'+base+'/stop"><button>结束本轮验收</button></form></html>';
}

function receiverIO(view,signal) {
  return {
    progress:text=>{view.pin='';view.logs.push(text);},
    showPin(n,pin){view.round=n;view.pin=pin;},
    readProof(n) {
      signal.throwIfAborted();
      assert.ok(n===view.round && !view.wait);
      const gate=Promise.withResolvers();
      view.wait=gate.resolve;
      const cancel=()=>gate.reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
      return gate.promise.finally(()=>signal.removeEventListener('abort',cancel));
    },
  };
}

async function openReceiver({port,base},view,stop) {
  let origin;
  const server=http.createServer({requestTimeout:6000,headersTimeout:5000,maxHeaderSize:8192},(req,res)=>{
    const send=(status,body='',extra={})=>{
      res.writeHead(status,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',
        'Referrer-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
        'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",...extra});
      res.end(body);
    };
    (async()=>{
      if(req.socket.remoteAddress!==local || req.socket.localAddress!==local || 'http://'+req.headers.host!==origin ||
        req.headers['transfer-encoding'] || Object.values(req.headersDistinct).some(values=>values.length!==1) ||
        req.headers.origin && req.headers.origin!==origin) return send(403);
      if(req.method==='GET' && req.url===base) return send(200,receiverPage(view,base));
      if(req.method!=='POST' || req.headers.origin!==origin || !/^\d+$/.test(req.headers['content-length']) ||
         Number(req.headers['content-length'])>128) return send(403);
      if(view.verified) return send(409);
      if(req.url===base+'/stop') {res.once('finish',stop);return send(200,'已终止验收。');}
      if(!view.wait || req.url!==base+'/proof/'+view.round ||
        req.headers['content-type']!=='application/x-www-form-urlencoded') return send(409);
      const gate=view.wait;
      let data='';
      for await(const chunk of req) data+=chunk;
      const proof=new URLSearchParams(data).get('proof')?.replace(/[ -]/g,'').toUpperCase();
      if(!proof || !/^[A-F0-9]{16}$/.test(proof) || gate!==view.wait)
        return send(400,'指纹应为 16 位。请返回重新核对。');
      view.wait=null;
      gate(proof);
      send(303,'',{Location:base});
    })().catch(()=>{if(!res.headersSent) send(409);});
  });
  server.maxConnections=6;
  // A port suggested by the source computer may be reserved on Windows
  // here. Only the loopback form can fall back, never the peer transport.
  const listen=at=>once(server.listen(at,local),'listening');
  try {await listen(port);}
  catch(error) {
    if(!port || !['EACCES','EADDRINUSE'].includes(error.code)) throw error;
    await listen(0);
  }
  origin='http://'+local+':'+server.address().port;
  return {url:origin+base,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}

async function start(options) {
  assert.equal(process.platform,'win32');
  const peers=windowsPeers(await listDevicePeers());
  let network;
  for(const peer of peers) {
    const binding=await deviceNetwork({peerId:peer.id},{windowsOnly:true});
    if(binding.remoteAddress===options.host) {assert.ok(!network);network=binding;}
  }
  assert.ok(network && await network.verify());
  const view={logs:[]},cancel=new AbortController(),stop=()=>cancel.abort();
  const ui=await openReceiver(options,view,stop);
  process.once('SIGINT',stop);
  try {
    if(Number(new URL(ui.url).port)!==options.port)
      console.log('预选的本机端口不可用，系统已重新分配。请勿打开原链接，只使用下方控制页。');
    console.log('本轮接收端控制页 '+ui.url);
    const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(12*60000)]);
    const record=await panelTarget(network.peerId,receiverIO(view,signal),signal);
    const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'ad-field8-receipt-'));
    const file=path.join(dir,'target.json');
    fs.writeFileSync(file,JSON.stringify(record,null,2)+'\n',{flag:'wx',flush:true});
    console.log('接收端签名回执已保存，等待来源端核对。'+file);
    assert.ok(await network.verify());
    const result=await fetch(options.site+'/receipt',{method:'POST',headers:{Origin:new URL(options.site).origin,
      'Content-Type':'application/json'},body:JSON.stringify(record),redirect:'error',credentials:'omit',
      signal:AbortSignal.any([signal,AbortSignal.timeout(20000)])});
    await confirmResponse(result,signal);
    console.log('来源端已核对两份签名回执。');
    await showVerified(view);
  } finally {
    process.off('SIGINT',stop);
    stop();
    await ui.close();
  }
}

if(require.main===module) {
  if(process.argv[2]!=='--receive') console.log('请按本轮定向验收页的接收说明操作。');
  else Promise.resolve().then(()=>start(parse(process.argv.slice(2)))).catch(error=>{
    const site=String(error.stack).split('\n').find(text=>text.includes('.cjs:'))?.match(/[\w-]+\.cjs:\d+/)?.[0];
    console.error('未完成，请核对本轮连接及回执。',site || '',error.code || '');
    process.exitCode=1;
  });
}

module.exports={parse,receiverIO,receiverPage,openReceiver,verifiedPage,showVerified,confirmResponse};
