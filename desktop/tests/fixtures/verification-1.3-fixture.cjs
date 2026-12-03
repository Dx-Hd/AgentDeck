'use strict';

// Copied into each disposable sample project as project.cjs.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {setTimeout:delay}=require('node:timers/promises');

async function run() {
  const cfg=JSON.parse(fs.readFileSync(path.join(__dirname,'fixture.json'),'utf8'));
  const stopFile=path.join(__dirname,'..','stop-fixture');
  const audit=(event,fields={})=>fs.appendFileSync(path.join(__dirname,'..','verification-ledger.jsonl'),
    JSON.stringify({project:cfg.name,event,at:Date.now(),pid:process.pid,...fields})+'\n');
  const mode=process.argv[2];
  if(mode==='role') {
    const packet=JSON.parse(fs.readFileSync(0,'utf8'));
    if(packet.protocol!=='agentdeck-cli-v1') throw Error('Unexpected provider packet');
    let result;
    if(packet.method==='describe') result={id:'verify-fixture',access:['read'],defaultModel:'reader',models:[{id:'reader',label:'本机验收员'}]};
    else if(packet.method==='run' && packet.params.role.id==='reviewer' && packet.params.access==='read'){
      result={text:'项目已就绪，可核对项目脚本与本地服务。',model:'reader',access:'read'};
      audit('role',{cwd:fs.realpathSync(process.cwd())});
    } else throw Error('Unexpected provider role');
    process.stdout.write(JSON.stringify({protocol:packet.protocol,ok:true,result})+'\n');return;
  }
  if(mode==='pass' || mode==='fail' || mode==='slow') {
    const code=mode==='fail'?7:0;
    audit('test',{mode,code,cwd:fs.realpathSync(process.cwd())});
    process.stdout.write('CHECK-BEGIN '+cfg.name+' '+mode+'\n');
    if(mode==='slow') {
      const deadline=Date.now()+45000;
      while(Date.now()<deadline&&!fs.existsSync(stopFile))await delay(100);
    }
    if(code) process.stderr.write('库存抽查记录缺少签收 · FIXTURE-FAIL-7\n');
    else process.stdout.write('库存抽查记录已签收 · FIXTURE-PASS-13\n');
    process.exitCode=code;return;
  }
  if(mode!=='serve') throw Error('Unknown fixture command');
  const page=`<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>${cfg.name} · 书目库存</title><style>
  *{box-sizing:border-box}body{margin:0;background:#f7f6f2;color:#232b29;font:17px "Microsoft YaHei UI",sans-serif}main{max-width:720px;margin:58px auto;padding:36px 42px;background:white;border:1px solid #d2d7d3;border-radius:14px}h1{font-size:31px;line-height:1.25;margin:0 0 28px}label{display:block;margin:0 0 8px}form{display:flex;gap:10px}input,button{font:inherit;padding:9px 13px;border:1px solid #66766d;border-radius:6px}input{min-width:0;flex:1}button{background:#255142;border-color:#255142;color:white}#result{margin:24px 0 0;padding:18px;background:#eef4ef;border-radius:6px}
  </style></head><body><main><h1>${cfg.name} · 书目库存</h1><label for="query">书名关键词</label><form><input type="search" id="query"><button id="search" type="submit">查询库存</button></form><div id="result" role="status">请输入书名查询库存。</div></main>
  <script>
  const input=document.querySelector('#query'),button=document.querySelector('#search'),result=document.querySelector('#result');
  const isolation={bridge:typeof window.agentDeck,node:typeof window.require,process:typeof window.process};
  fetch('/page-ready',{method:'POST',body:JSON.stringify(isolation)}).catch(()=>{});
  let trustedInput=false,trustedClick=false;
  input.addEventListener('input',e=>{trustedInput=e.isTrusted});
  button.addEventListener('click',e=>{trustedClick=e.isTrusted});
  document.querySelector('form').addEventListener('submit',async e=>{
    e.preventDefault();result.textContent='正在读取库存…';
    const params=new URLSearchParams({q:input.value,input:String(trustedInput),click:String(trustedClick)});
    const data=await fetch('/inventory?'+params).then(r=>r.json());result.textContent=data.text;
  });
  </script></body></html>`;
  const server=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    if(url.pathname==='/page-ready' && req.method==='POST') {
      let data='';for await (const part of req)data+=part;
      audit('page',{isolation:JSON.parse(data)});res.writeHead(204);res.end();return;
    }
    if(url.pathname==='/inventory'){
      const q=url.searchParams.get('q'),trustedInput=url.searchParams.get('input')==='true',trustedClick=url.searchParams.get('click')==='true';
      const text=q==='银河'?'查到《银河列车》，在库 '+cfg.stock+' 本':'没有符合条件的书目。';
      await delay(220);audit('search',{q,trustedInput,trustedClick,text});
      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({text}));return;
    }
    if(url.pathname==='/'){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});res.end(page);return;}
    res.writeHead(404);res.end();
  });
  server.listen(0,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+server.address().port;
    audit('server',{url});console.log('Project ready '+url+'/');
  });
  const cleanup=setInterval(()=>{if(fs.existsSync(stopFile)){clearInterval(cleanup);server.closeAllConnections();server.close();}},120);
  cleanup.unref();
}
run().catch(error=>{console.error(error);process.exitCode=1;});
