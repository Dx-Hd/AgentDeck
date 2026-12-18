'use strict';

const http=require('node:http');
const {pairingAddress}=require('../ui/device-pairing.mjs');
const {randomBytes}=require('node:crypto');

const local='127.0.0.1';
const headers={'Cache-Control':'no-store, max-age=0','Referrer-Policy':'same-origin',
  'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Cross-Origin-Resource-Policy':'same-origin','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'};
const time=at=>new Date(at).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});
const html=value=>String(value).replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

// Match the local, address-only symbol used by the real workbench.
function qr(url) {
  const qr=pairingAddress(url);
  if(!qr) return '<p>请在手机浏览器输入下方地址。</p>';
  return '<svg role="img" aria-label="仅含手机访问地址" width="205" height="205" viewBox="0 0 '+
    qr.size+' '+qr.size+'" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/>'+
    '<path fill="#101820" d="'+qr.path+'"/></svg>';
}

function form(route,label) {
  return '<form method="post" action="'+html(route)+'"><button>'+html(label)+'</button></form>';
}

function card(field,peer,base) {
  const {family,observed,revision}=peer;
  const button=(op,label)=>form(base+'/'+family+'/'+op+'/'+revision,label);
  const browser=family==='iPhone'?'Safari':'Chrome';
  const title='<h2>'+family+' · '+browser+'</h2>';
  const other=field.peers.find(item=>item!==peer);
  const foreground='<p>请让 '+browser+' 保持在前台，停留在原标签页。不要手动刷新、切换应用或标签页，也不要锁屏。</p>';
  if(!field.status(peer)) return title+'<p>此通道已断开。原授权不能恢复。请结束本次记录。</p>';
  if(!peer.deviceId) {
    const valid=Date.now()<peer.codeExpiresAt;
    return title+(valid?qr(peer.url)+'<p>'+html(peer.url)+'</p><strong>'+html(peer.code)+'</strong><p>输入一次性配对码，点「连接」。'+
      time(peer.codeExpiresAt)+' 前有效。</p>':'<p>配对码已过期。</p>')+
      ((peer.codes || 1)<4?button('pair','作废旧码并生成新码'):'<p>已达到本次配对码上限。</p>');
  }
  const issue=peer.problem==='read-not-interrupted'?'<p>未取得有效的读取超时记录。请保留本轮记录，不要重复提交审批或处理意见。</p>':
    peer.problem?'<p>浏览器或操作记录与演练要求不符，请核对本轮记录。</p>':'';
  if(observed.revoked) return title+issue+'<p>授权已撤销。'+(observed.denied?'已观察到原设备读取被拒绝。请确认摘要和输入已清除。':
    '请保持原标签页在前台，等待手机自动读取，核对摘要已清除。')+'</p>';
  const revoke=button('revoke','立即撤销本机对该手机的授权');
  if(issue) return title+issue+'<p>请在电脑撤权，等待原设备读取被拒绝后结束本轮。</p>'+revoke;
  let next='';
  if(!observed.summary) next='请在手机原标签页等待首次自动读取。若手机提示「请手动重试读取」，再点「重试读取」。';
  else if(!observed.approval || !observed.decision) {
    next=(!observed.approval && !observed.decision?
      '<p>先竖屏查看「夜间报告」，持续目标应显示首轮通过。切至横屏，再切到后台 5 秒后返回，核对摘要恢复。</p>':'')+
      '<p>'+(other?'请两台手机依次操作，轮到本机时先点「刷新摘要」。':'')+'切回「全部」，按本卡编号核对，每项只提交一次。</p>'+
      (observed.approval?'<p>✓ 人工项已核对</p>':'<p>项目任务 <code>'+peer.workRef+'</code> 的详情应为新增 1、修改 1。若符合，在第 '+
        peer.item+' 项填 <strong>'+peer.approvalText+'</strong>，确认该项通过。</p>')+
      (observed.decision?'<p>✓ 处理意见已收到</p>':'<p>「需关注」中的只读任务 <code>'+peer.decisionRef+'</code> 应有「待决策」。填 <strong>'+
        peer.decisionText+'</strong> 并发送处理意见。</p>');
  } else if(!observed.renewed) next='<p>已核对审批和处理意见。只延长此浏览器的现有权限，最多续期一次。</p>'+
    button('renew','确认续期 15 分钟');
  else if(!observed.renewalRead) next='请保持手机前台，等待自动读取，核对新的到期时间。';
  else if(!peer.arm && !observed.readHeld) next=foreground+'<p>下一次自动读取会暂缓响应。实际网络设置和授权保持不变。</p>'+button('timeout','模拟一次读取超时');
  else if(!observed.recovered) next=foreground+(observed.timeout?
    '<p>已观察到读取超时，请等待自动恢复。仅在手机提示「请手动重试读取」时，点一次「重试读取」。</p>':
    observed.readHeld?'<p>正在等待本次读取超时。读取开始约 12 秒后，观察摘要和输入是否清空，随后自动恢复。不要重复提交操作。</p>':
    '<p>已准备模拟超时。请等待手机自动读取，正常轮询间隔约 10 秒。</p>');
  else if(other?.observed.revoked) next=observed.otherRevokedStillReadable?
    '已确认另一台撤权后本机仍可读取。请在电脑撤权，核对清屏。':
    '另一台手机已被撤权。请让本机保持前台，等待自动读取成功后再撤权。';
  else if(other) next='本机已恢复读取。两台手机先只撤销其中一台的授权，另一台仍能读取后再撤权。';
  else next='已恢复读取。请在电脑点下方撤权，保持手机前台，核对清屏。';
  return title+'<p>仅限本次演练项目 · '+time(peer.expiresAt)+' 到期</p>'+next+revoke;
}

function panelPage(field,base) {
  return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="refresh" content="4">'+
    '<title>AgentDeck · 手机验收</title><style>body{font:16px/1.65 "Segoe UI","Microsoft YaHei",sans-serif;margin:24px auto;'+
    'padding:0 18px;max-width:1100px;background:#f4f7f7;color:#152d33}h1{font-size:24px}h2{font-size:20px;margin:0}'+
    'main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(390px,100%),1fr));gap:15px}article{padding:20px;'+
    'border:1px solid #d6e1e0;border-radius:14px;background:#fff;overflow-wrap:anywhere}strong,code{font:700 20px Consolas,monospace;color:#086c5e}'+
    'p{margin:10px 0}button{font:inherit;border:0;color:white;border-radius:8px;background:#086c5e;padding:9px 16px;cursor:pointer}'+
    'form{margin:14px 0 0}form[action*="/revoke/"] button{background:#9b382b}</style>'+
    '<h1>AgentDeck · '+(field.simulation?'本机模拟':'手机验收')+'</h1><p>本页只在电脑使用。请勿分享地址或配对码。手机可看脱敏详情、回复待决策并确认本次演练的人工项。时间按北京时间显示。</p>'+
    '<main>'+field.peers.map(peer=>'<article>'+card(field,peer,base)+'</article>').join('')+'</main>'+
    '<p>电脑控制页每 4 秒自动更新。正常结束前，请核对电脑卡片上的撤权拒绝记录和手机清屏情况。</p>'+
    form(base+'/finish','结束共享并保存本次记录')+'</html>';
}

async function openPanel(field,finish) {
  const base='/'+randomBytes(24).toString('hex');
  let origin;
  const server=http.createServer({requestTimeout:5000,headersTimeout:5000,maxHeaderSize:8192},async(req,res)=>{
    const send=(status,body='',extra={})=>{
      res.writeHead(status,{...headers,'Content-Type':'text/html; charset=utf-8',...extra});
      res.end(body);
    };
    if(req.socket.remoteAddress!==local || req.socket.localAddress!==local ||
       'http://'+req.headers.host!==origin || req.headers['transfer-encoding'] ||
       req.headers.origin && req.headers.origin!==origin ||
       req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']) ||
       Number(req.headers['content-length'] || 0)!==0 ||
       Object.values(req.headersDistinct).some(values=>values.length!==1)) return send(403);
    try {
      if(req.method==='GET' && req.url===base) return send(200,panelPage(field,base));
      if(req.method!=='POST' || req.headers.origin!==origin || !req.url.startsWith(base+'/') ||
         req.headers['sec-fetch-site'] && req.headers['sec-fetch-site']!=='same-origin') return send(403);
      if(req.url===base+'/finish') {
        res.once('finish',finish);
        return send(200,'<!doctype html><meta charset="utf-8"><p>正在结束共享。请在本机核对记录结果，可关闭本页。</p>');
      }
      const match=/^\/(iPhone|Android)\/(pair|renew|timeout|revoke)\/(\d+)$/.exec(req.url.slice(base.length));
      if(!match) return send(404);
      await field.control(match[1],match[2],Number(match[3]));
      send(303,'',{Location:base});
    } catch {send(409,'<!doctype html><meta charset="utf-8"><p>状态已变化，操作未确认。请返回电脑控制页核对当前步骤，不要刷新手机页面或重复提交。</p>');}
  });
  server.maxConnections=8;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(0,local,()=>{server.off('error',reject);resolve();});
  });
  origin='http://'+local+':'+server.address().port;
  return {url:origin+base,close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}

module.exports={openPanel,panelPage};
