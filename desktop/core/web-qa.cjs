'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {directory,within,readVersionedFile}=require('./workspace.cjs');
const {revisionScenario}=require('./web-qa-editor.cjs');

const origin='http://127.0.0.1:4181';
const mime={'.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.png':'image/png',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml',
  '.woff2':'font/woff2','.woff':'font/woff','.ico':'image/x-icon'};
class Failure extends Error {}
function check(ok,message) { if(!ok) throw new Failure(message); }
function brief(error) {return String(error?.message||error).split('\n')[0].slice(0,240);}

async function isFile(root,name) {
  try { return (await fs.lstat(path.join(root,name))).isFile(); }
  catch(error) { if(error.code==='ENOENT') return false; throw error; }
}

async function selectWebRoot(project) {
  const root=await directory(project);
  if(await isFile(root,'index.html')) return root;
  const entries=await fs.readdir(root,{withFileTypes:true});
  if(entries.length>256) throw new Error('请直接选择含 index.html 的项目目录。');
  const candidates=[];
  for(const entry of entries) {
    if(!entry.isDirectory() || /^(\.|node_modules$|venv$)/i.test(entry.name)) continue;
    const sub=path.join(root,entry.name);
    if(await isFile(sub,'index.html') && await isFile(sub,'app.py')) candidates.push(sub);
  }
  if(candidates.length!==1 || path.relative(candidates[0],await fs.realpath(candidates[0]))) {
    throw new Error('请直接选择含唯一 index.html 入口的项目目录。');
  }
  return candidates[0];
}

// Serve bounded copies of explicitly requested front-end assets, never a
// project web server, project dependencies or a general-purpose file URL.
async function snapshot(root,signal) {
  const files=new Map();
  let remaining=16*1024*1024;
  async function read(name) {
    const file=path.join(root,name);
    if(!within(root,file) || path.relative(file,await fs.realpath(file))) throw new Error('资源路径越界或有链接。');
    const stat=await fs.lstat(file,{bigint:true});
    if(!stat.isFile() || stat.nlink!==1n || stat.size>4n*1024n*1024n) throw new Error('资源不是独立小文件。');
    return readVersionedFile(file,stat,{signal,contents:true});
  }
  async function asset(name) {
    if(files.has(name)) return files.get(name);
    if(files.size>=128) throw new Error('资源数量超限。');
    const result=await read(name);
    remaining-=result.bytes.length;
    if(remaining<0) throw new Error('资源总量超限。');
    files.set(name,result);
    return result;
  }
  const index=await asset('index.html');
  const text=index.bytes.toString('utf8');
  const editor=await isFile(root,'app.py') &&
    (text.includes('短剧制作工作台') || (text.includes('/api/projects') && text.includes('script-editor-input')));
  const scenario=editor?revisionScenario():null;
  const blocked=new Set();
  async function intercept(route) {
    const req=route.request(),url=new URL(req.url());
    if(url.origin===origin) {
      if(scenario && await scenario.respond(route,url.pathname)) return;
      if(req.method()==='GET') {
        if(url.pathname==='/index.html' || url.pathname==='/') {
          return route.fulfill({contentType:'text/html; charset=utf-8',body:index.bytes});
        }
        if(url.pathname==='/favicon.ico') return route.fulfill({status:204});
        const name=decodeURIComponent(url.pathname.slice(1));
        const type=mime[path.extname(name).toLowerCase()];
        if(type && !name.split('/').some(part=>!part || /^(\.|node_modules$)/i.test(part) || /[:\\\0]/.test(part))) {
          const result=await asset(name);
          return route.fulfill({contentType:type,body:result.bytes});
        }
      }
    }
    blocked.add(url.origin===origin?'本地接口或资源未模拟':'外部请求被阻止');
    await route.abort();
  }
  async function verify() {
    for(const [name,original] of files) {
      if((await read(name)).hash!==original.hash) throw new Error('测试期间页面或脚本发生变化。');
    }
  }
  return {scenario,intercept,blocked,verify,hash:index.hash};
}

async function staticSmoke(page,checks) {
  await page.waitForLoadState('load');
  const body=page.locator('body');
  const visible=await body.isVisible() &&
    ((await body.innerText()).trim() || await page.locator('img:visible,canvas:visible,svg:visible,input:visible').count());
  if(!visible) throw new Error('首页缺少可见内容或依赖未启动的构建服务。');
  checks.push('首页显示可见内容');
  const input=page.locator('input:not([type]):visible,input[type=search]:visible,input[type=text]:visible,textarea:visible').first();
  if(await input.count() && await input.isEditable()) {
    await input.fill('AgentDeck');
    if(await input.inputValue()!=='AgentDeck') throw new Error('页面使用了自定义输入格式，需要专门用例。');
    checks.push('文本输入及回读');
  } else {
    await page.keyboard.press('Tab');
    if(!await page.locator('body :focus').count()) throw new Error('没有可验证的交互控件。');
    checks.push('键盘焦点可进入控件');
  }
}

async function runWebQA({project,signal,dataDir}) {
  const checks=[],errors=[];
  let browser,page,source,evidence,root,version='',summary,state='unverified';
  const timeout=AbortSignal.timeout(35_000);
  const abort=signal?AbortSignal.any([signal,timeout]):timeout;
  const stop=()=>{void browser?.close().catch(()=>{});};
  try {
    abort.throwIfAborted();
    if(process.env.PWDEBUG && process.env.PWDEBUG!=='0') throw new Error('请先关闭 Playwright 调试显示模式。');
    root=await selectWebRoot(project);
    source=await snapshot(root,abort);
    let chromium;
    try {({chromium}=require('playwright-core'));}
    catch { throw new Error('工作台缺少 Playwright 运行组件。'); }
    abort.throwIfAborted();
    browser=await chromium.launch({channel:'chrome',headless:true,chromiumSandbox:true,timeout:10_000,
      args:['--disable-background-networking','--disable-sync','--no-first-run','--disable-extensions',
        '--proxy-server=http://127.0.0.1:1','--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND']});
    abort.addEventListener('abort',stop,{once:true});
    abort.throwIfAborted();
    version='Chrome '+browser.version()+' 无头模式';
    const context=await browser.newContext({offline:true,permissions:[],serviceWorkers:'block',acceptDownloads:false,
      viewport:{width:1440,height:980}});
    await context.routeWebSocket('**/*',ws=>{source.blocked.add('WebSocket 已阻止');void ws.close().catch(()=>{});});
    await context.route('**/*',async route=>{
      try {await source.intercept(route);}
      catch {source.blocked.add('本地资源无法安全读取');await route.abort().catch(()=>{});}
    });
    page=await context.newPage();
    page.setDefaultTimeout(4000);
    page.on('pageerror',error=>{if(errors.length<3) errors.push(brief(error));});
    page.on('console',event=>{
      if(event.type()==='error' && errors.length<3 && !event.text().startsWith('Failed to load resource:'))
        errors.push(brief(event.text()));
    });
    await page.goto(origin+'/index.html',{waitUntil:'load'});
    if(source.scenario) await source.scenario.exercise(page,check,checks);
    else await staticSmoke(page,checks);
    state='passed';
  } catch(error) {
    state=error instanceof Failure?'failed':'unverified';
    summary=error.name==='TimeoutError' && page?'未找到预期交互或响应，请核对页面与用例。'+brief(error):
      !browser && /browserType\.launch/.test(error.message)?'无法启动无头 Chrome，请检查 Chrome 安装和环境。'+brief(error):brief(error);
  } finally {
    if(page && !abort.aborted) {
      try {
        const folder=path.join(dataDir,'web-qa');
        if(!path.isAbsolute(dataDir) || within(path.resolve(project),folder)) throw new Error('截图目录必须在项目之外。');
        await fs.mkdir(folder,{recursive:true});
        if(path.relative(folder,await fs.realpath(folder))) throw new Error('截图目录包含链接。');
        const image=await page.screenshot({timeout:3200,type:'png'});
        const target=path.join(folder,randomUUID()+'.png');
        await fs.writeFile(target,image,{flag:'wx'});
        evidence=target;
      } catch(error) {
        if(state==='passed') { state='unverified';summary='截图未保存，'+brief(error); }
      }
    }
    abort.removeEventListener('abort',stop);
    await browser?.close().catch(()=>{});
  }
  if(errors.length) { state='failed';summary='页面脚本异常 '+errors.join(' / '); }
  if(source?.blocked.size) {state='unverified';summary=[...source.blocked].join('、')+'。'+(summary||'');}
  if(source) try { await source.verify(); } catch(error) { state='unverified';summary=brief(error); }
  if(abort.aborted) {state='unverified';summary=timeout.aborted?'浏览器验收超时。':'浏览器验收已停止。';}
  const scope=source?.scenario?'真实前端 + 隔离接口模拟，不覆盖真实后端、AI 和完整业务流程。':
    '仅首页冒烟，不覆盖业务流程和后端。';
  const calls=source?.scenario?.calls;
  const statuses=calls?.length?'模拟接口状态码 '+calls.slice(0,16).map(row=>row.split(' ').at(-1)).join(' → '):'';
  return {state,summary:[version,root && path.join(root,'index.html'),source && 'SHA-256 '+source.hash,
    ...checks,statuses,summary,scope].filter(Boolean).join(' · '),...(evidence?{evidence}:{})};
}

module.exports={runWebQA};
