'use strict';

// Run with test-windows-ui.mjs --suite smoke-run-experience.cjs on the right-hand display.
const {app,BrowserWindow,dialog,screen,shell}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const net=require('node:net');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');

const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-run-experience-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || process.env.AGENTDECK_DATA_DIR!==profile ||
    fs.existsSync(path.join(profile,'workspace.sqlite')) || (fs.existsSync(profile) && fs.lstatSync(profile).isSymbolicLink()) || fs.lstatSync(root).isSymbolicLink() || !process.env.AGENTDECK_SMOKE_APP ||
    !process.env.AGENTDECK_UI_TEST_DISPLAY_ID || process.env.AGENTDECK_UI_TEST_PRESERVE_FOCUS!=='1' ||
    process.env.AGENTDECK_UI_TEST_PRIMARY==='1' || process.env.AGENTDECK_UI_TEST_NATIVE_FOCUS==='1') {
  console.error('运行体验测试需要新建隔离目录及右侧副屏不激活模式。');app.exit(1);return;
}
const desktop=path.join(process.env.AGENTDECK_SMOKE_APP,'desktop');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const project=path.join(fs.realpathSync(root),'体验项目');
fs.mkdirSync(project);
fs.mkdirSync(profile,{recursive:true});
const database=path.join(profile,'workspace.sqlite');
const store=new Store(database);
try {
  store.set('project',project);
  const stamp=Date.now();
  store.save({id:'trial-project',title:'分镜编辑体验',project,createdAt:stamp,updatedAt:stamp,runs:[{
    id:'ready',state:'completed',prompt:'请改进分镜编辑体验',createdAt:stamp,finishedAt:stamp,steps:[
      {id:'edit',kind:'work',roleId:'developer',roleName:'开发工程师',provider:'codex',access:'write',goal:'分镜编辑',
        dependsOn:[],state:'completed',output:'已完成分镜编辑功能。',files:['index.html'],diff:''}
    ]}]});
} finally {store.close();}

const page='<!doctype html><meta charset="utf-8"><title>本机服务演练</title>'+
  '<form><input id="name"><button id="ok">提交</button></form><output id="echo"></output>'+
  '<script>document.querySelector("form").onsubmit=async event=>{event.preventDefault();'+
  'const res=await fetch("/echo",{method:"POST",body:document.querySelector("#name").value});'+
  'document.querySelector("#echo").textContent=await res.text()};</script>';
fs.writeFileSync(path.join(project,'index.html'),page);
const python=[
  'import sys, uuid',
  'from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer',
  'from pathlib import Path',
  'instance=uuid.uuid4().hex',
  'class Handler(BaseHTTPRequestHandler):',
  '    def reply(self, data, mime):',
  '        self.send_response(200)',
  '        self.send_header("Content-Type",mime+"; charset=utf-8")',
  '        self.send_header("Content-Length",str(len(data)))',
  '        self.send_header("Cache-Control","no-store")',
  '        self.end_headers()',
  '        self.wfile.write(data)',
  '    def do_GET(self):',
  '        html=Path("index.html").read_text(encoding="utf-8")',
  '        self.reply((html+f"<div id=server>{instance}</div><div id=load>{uuid.uuid4().hex}</div>").encode(),"text/html")',
  '    def do_POST(self):',
  '        if self.path!="/echo": return self.send_error(404)',
  '        self.reply(self.rfile.read(int(self.headers["Content-Length"])),"text/plain")',
  'if __name__=="__main__":',
  "    server = ThreadingHTTPServer(('127.0.0.1',int(sys.argv[1]) if len(sys.argv)>1 else 8765),Handler)",
  "    print('http://127.0.0.1:'+str(server.server_port),flush=True)",
  '    server.serve_forever()',
].join('\n');
fs.writeFileSync(path.join(project,'app.py'),python);
let modelCalls=0;
const externalCalls=[];
const providers=require(path.join(desktop,'core/providers.cjs'));
const create=providers.createProviders;
providers.createProviders=(...args)=>({...create(...args),
  findBinary:()=>process.execPath,
  probeTools:async()=>['codex','antigravity'].map(id=>({id,name:id,path:process.execPath,available:true,access:['read','write']})),
  listModels:async()=>({defaultModel:'local',models:[{id:'local'}]}),
  readCodexRateLimits:async()=>({status:'unknown'}),
  async runStep(){modelCalls++;throw new Error('体验反馈不应自动调用模型。');},
});
shell.openExternal=async url=>{externalCalls.push(url);};
dialog.showErrorBox=(title,message)=>{console.error(title,message);app.exit(1);};
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+14000;
  while(Date.now()<end) {
    const result=await read();
    if(result) return result;
    await delay(50);
  }
  throw new Error('等待超时：'+label);
}
function checkDisplay(win) {
  const display=screen.getDisplayMatching(win.getBounds());
  const primary=screen.getPrimaryDisplay().bounds;
  assert.equal(display.id,Number(process.env.AGENTDECK_UI_TEST_DISPLAY_ID));
  assert.ok(display.bounds.x>=primary.x+primary.width);
  assert.ok(win.isVisible() && !win.isFocused());
  console.log('PASS 右侧副屏可见且未激活',display.id,win.getBounds());
}
async function info(frame) {
  if(!frame || !/^http:\/\/127\.0\.0\.1:\d+\//.test(frame.url)) return;
  try {
    const data=await frame.executeJavaScript('({server:document.querySelector("#server")?.innerText,load:document.querySelector("#load")?.innerText,url:location.href,bridge:typeof window.agentDeck,node:typeof window.require})');
    return data?.server && data.load ? {...data,frame}:null;
  } catch {return null;} // A frame may be destroyed while the service restarts.
}
async function interact(data) {
  assert.equal(data.bridge,'undefined');
  assert.equal(data.node,'undefined');
  await data.frame.executeJavaScript('document.querySelector("#name").value="分镜 01";document.querySelector("#ok").click()',true);
  await wait('同源请求返回表单结果',()=>data.frame.executeJavaScript('document.querySelector("#echo").innerText==="分镜 01"'));
}
function portClosed(url) {
  const {hostname,port}=new URL(url);
  assert.equal(hostname,'127.0.0.1');
  assert.ok(port);
  return new Promise(resolve=>{
    const socket=net.createConnection({host:hostname,port:Number(port)});
    function finish(closed) {socket.destroy();resolve(closed);}
    socket.on('error',error=>finish(error.code==='ECONNREFUSED'));
    socket.setTimeout(4000,()=>finish(false));
    socket.once('connect',()=>finish(false));
  });
}
async function verify() {
  await app.whenReady();
  const win=await wait('主窗口',()=>BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const selector=name=>'[data-testid="'+name+'"]';
  const id=name=>'run-experience'+(name?'-'+name:'');
  const query=(name,key)=>dom((sel,k)=>document.querySelector(sel)?.[k],selector(id(name)),key);
  async function click(name) {
    await wait(id(name),()=>dom(sel=>{
      const button=document.querySelector(sel);
      return button && !button.disabled && button.getClientRects().length>0;
    },selector(id(name))));
    await dom(sel=>document.querySelector(sel).click(),selector(id(name)));
  }
  async function write(name,text) {
    await wait(name,()=>dom(sel=>document.querySelector(sel)?.tagName,selector(name)));
    await dom((sel,content)=>{
      const field=document.querySelector(sel);
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,content);
      field.dispatchEvent(new Event('input',{bubbles:true}));
    },selector(name),text);
    await wait('输入文字',()=>dom((sel,v)=>document.querySelector(sel)?.value===v,selector(name),text));
  }
  const frame=()=>info(web.mainFrame.framesInSubtree.find(f=>/^http:\/\/127\.0\.0\.1:\d+\//.test(f.url)));
  const draft='保留我的草稿',feedback='请把镜头名称提示放在输入框旁。';
  await write('prompt',draft);
  await click('');
  const first=await wait('识别 Python，自动启动并加载嵌入页面',frame);
  checkDisplay(win);
  await interact(first);
  await click('refresh');
  const refreshed=await wait('刷新嵌入页面',async()=>{const next=await frame();return next && next.load!==first.load && next;});
  assert.equal(refreshed.server,first.server);
  assert.ok(await query('browser','tagName'));
  await refreshed.frame.executeJavaScript("history.pushState({},'', '/review?project=12')",true);
  await click('browser');
  await wait('浏览器地址',()=>externalCalls.length===1);
  assert.equal(externalCalls[0],new URL('/review?project=12',refreshed.url).href);
  console.log('PASS 浏览器调用被拦截，地址为当前子页面，未实际启动系统浏览器。');
  console.log('PASS 运行体验启动 Python 动态端口，嵌入页面可提交表单，刷新不重启服务。');
  await click('restart');
  const restarted=await wait('重启替换服务实例',async()=>{const next=await frame();return next && next.server!==first.server && next;});
  await interact(restarted);
  await click('window');
  const popup=await wait('独立窗口',()=>BrowserWindow.getAllWindows().find(w=>w!==win && w.isVisible() && w.webContents.getURL()===restarted.url));
  checkDisplay(popup);
  const outside=await wait('独立窗口服务',()=>info(popup.webContents.mainFrame));
  assert.equal(outside.server,restarted.server);
  await interact(outside);
  popup.close();
  console.log('PASS 重启切换实例，独立窗口可交互且没有工作台桥接权限。');
  await click('feedback');
  await write(id('feedback-text'),feedback);
  await click('feedback-submit');
  await wait('反馈确认后关闭面板',async()=>!await query('dialog','open'));
  await wait('保留草稿并带回反馈',()=>dom((a,b)=>{const text=document.querySelector('#task-prompt')?.value;return text?.includes(a)&&text.includes(b);},draft,feedback));
  await click('');
  const reopened=await wait('重开体验沿用原服务',frame);
  assert.equal(reopened.server,restarted.server);
  await click('stop');
  await wait('停止后隐藏嵌入页面',async()=>!await query('frame','tagName'));
  await wait('真实端口已关闭',()=>portClosed(reopened.url));
  if(new URL(first.url).port!==new URL(reopened.url).port)
    await wait('重启前的旧服务不再监听',()=>portClosed(first.url));
  const existing=require('node:http').createServer((req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8');
    res.end('<div id="server">existing</div><div id="load">external</div>');
  });
  await new Promise(resolve=>existing.listen(0,'127.0.0.1',resolve));
  try {
    const address='http://127.0.0.1:'+existing.address().port+'/storyboard?project=1';
    await click('connect-toggle');
    await write(id('address'),address);
    await click('connect');
    const attached=await wait('连接已有体验页',frame);
    assert.equal(attached.url,address);
    assert.equal(await query('stop','textContent'),'断开');
    assert.ok(!await query('restart','tagName'));
    await click('stop');
    await wait('断开并返回入口',()=>query('start','tagName'));
    assert.equal(await portClosed(address),false);
    console.log('PASS 连接已有服务保留项目页面，断开后原端口仍可访问。');
  } finally {existing.close();existing.closeAllConnections();}
  await click('close');
  await wait('交付对话',()=>dom(sel=>document.querySelector(sel)?.tagName,selector('thread-trial-project')));
  await dom(sel=>document.querySelector(sel).click(),selector('thread-trial-project'));
  await click('ready');
  await wait('已交付结果立即体验',frame);
  await click('feedback');
  await write(id('feedback-text'),'优化操作体验');
  await click('feedback-submit');
  await wait('反馈绑定原任务',()=>dom(()=>document.querySelector('#task-prompt')?.value.includes('请改进分镜编辑体验')));
  console.log('PASS 从交付结果打开立即体验，反馈带回原任务上下文。');
  assert.equal(modelCalls,0);
  assert.equal(externalCalls.length,1);
  assert.equal(fs.readFileSync(path.join(project,'index.html'),'utf8'),page);
  assert.equal(fs.readFileSync(path.join(project,'app.py'),'utf8'),python);
  console.log('PASS 反馈保留原草稿且未派活，面板关闭后复用服务，停止后端口拒绝连接。');
  app.quit();
}
verify().catch(async error=>{
  console.error(error);
  const win=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('/compiled/index.html'));
  if(win) {
    const diagnostics=await win.webContents.executeJavaScript(
      'Array.from(document.querySelectorAll(\'[data-testid^="run-experience"]\')).map(el=>[el.dataset.testid,el.disabled,el.src || el.textContent.slice(0,160)])'
    ).catch(()=>[]);
    console.error('运行体验入口状态',JSON.stringify(diagnostics));
  }
  app.exit(1);
});
