'use strict';

// node desktop/tests/smoke-react-verification.cjs <resources/app> <evidence directory>
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {createHash}=require('node:crypto');

const formSource=[
  "import React,{useState} from 'react'; import {createRoot} from 'react-dom/client';",
  "function Search(){const [q,setQ]=useState('原值'),[result,setResult]=useState('等待搜索');",
  "const input=React.useRef(false),click=React.useRef(false);",
  "return <form onSubmit={async e=>{e.preventDefault();const r=await fetch('/orders?q='+encodeURIComponent(q));",
  "const row=await r.json();setResult(row.name+' · '+row.count+' 件 · '+(input.current&&click.current?'真实输入':'未记录输入'));}}>",
  "<label>商品 <input id='q' value={q} onChange={e=>{input.current=e.nativeEvent.isTrusted;setQ(e.target.value)}}/></label>",
  "<button id='go' onClick={e=>{click.current=e.nativeEvent.isTrusted}}>搜索</button><output id='result'>{result}</output></form>}",
  "createRoot(document.getElementById('app')).render(<Search/>);",
].join('\n');

async function inspect() {
  const {app,BrowserWindow}=require('electron');
  const http=require('node:http');
  const bundle=fs.realpathSync(process.env.AGENTDECK_REACT_APP);
  const {LocalBrowser}=require(path.join(bundle,'desktop/core/local-browser.cjs'));
  const runner=new LocalBrowser(BrowserWindow);
  const queries=[];
  const compiled=fs.readFileSync(path.join(app.getPath('userData'),'app.js'));
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/app.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(compiled);return;}
    if(url.pathname==='/orders'){
      const name=url.searchParams.get('q');queries.push(name);
      setTimeout(()=>{res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({name,count:3}));},75);
      return;
    }
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end('<!doctype html><meta charset="utf-8"><title>订单查询</title><style>body{font:24px sans-serif;padding:36px}output{display:block;margin:20px 0}</style><div id="app"></div><script src="/app.js"></script>');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try {
    const url='http://127.0.0.1:'+server.address().port+'/';
    const steps=[{action:'fill',selector:'#q',value:''},{action:'fill',selector:'#q',value:'水杯'},{action:'click',selector:'#go'},
      {action:'assertText',selector:'#result',value:'水杯 · 3 件 · 真实输入'}];
    const result=await runner.run({url,steps},new AbortController().signal);
    assert.equal(result.state,'passed',JSON.stringify(result.results));
    assert.deepEqual(queries,['水杯']);
    assert.equal(result.image?.readUInt16BE(0),0xffd8);
    const imageSHA256=createHash('sha256').update(result.image).digest('hex');
    const evidence=process.env.AGENTDECK_REACT_EVIDENCE;
    fs.mkdirSync(evidence,{recursive:true});
    fs.writeFileSync(path.join(evidence,'React搜索结果.jpg'),result.image);
    const report={version:require(path.join(bundle,'package.json')).version,react:require('react').version,chromium:process.versions.chrome,
      sourceSHA256:createHash('sha256').update(fs.readFileSync(path.join(bundle,'desktop/core/local-browser.cjs'))).digest('hex'),
      observedAt:new Date().toISOString(),state:result.state,queries,steps:result.results,imageSHA256};
    fs.writeFileSync(path.join(evidence,'React受控组件验收.json'),JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({state:report.state,queries,react:report.react,imageSHA256}));
  } finally {runner.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}

if(process.versions.electron) {
  const {app}=require('electron');
  app.whenReady().then(inspect).then(()=>app.exit(0),error=>{console.error(error);app.exit(1);});
} else {
  const [appPath,evidence]=process.argv.slice(2);
  if(!appPath || !evidence || !path.isAbsolute(appPath) || !path.isAbsolute(evidence)) throw new Error('Provide the packaged resources/app and an evidence directory.');
  const temp=fs.realpathSync(os.tmpdir()),profile=fs.mkdtempSync(path.join(temp,'agentdeck-react-run-'));
  try {
    require('esbuild').buildSync({stdin:{contents:formSource,resolveDir:path.resolve(__dirname,'../..'),loader:'jsx'},bundle:true,
      define:{'process.env.NODE_ENV':'"production"'},outfile:path.join(profile,'app.js')});
    const env={...process.env,AGENTDECK_REACT_APP:appPath,AGENTDECK_REACT_EVIDENCE:evidence,ELECTRON_DISABLE_SECURITY_WARNINGS:'true'};
    delete env.ELECTRON_RUN_AS_NODE;
    const child=require('node:child_process').spawnSync(require('electron'),[__filename,'--user-data-dir='+profile],{env,stdio:'inherit',timeout:50000,windowsHide:true});
    assert.equal(child.status,0,String(child.error || 'React 浏览器验收未完成。'));
  } finally {
    if(fs.realpathSync(profile)===profile && path.dirname(profile)===temp && /^agentdeck-react-run-[a-zA-Z0-9]+$/.test(path.basename(profile))) {
      fs.rmSync(profile,{recursive:true,force:true,maxRetries:6,retryDelay:80});
    }
  }
}
