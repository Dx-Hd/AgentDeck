'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const http=require('node:http');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ExperienceServer}=require('../core/experience-server.cjs');

async function fixture(t) {
  const tmp=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'ad-run-'));
  const project=path.join(tmp,'临时项目');
  await fs.mkdir(project);
  const commands=new ProjectCommands(),runtime=new ExperienceServer(commands);
  t.after(async()=>{await runtime.close();await commands.close();await fs.rm(tmp,{force:true,recursive:true,maxRetries:5});});
  const put=async(name,body)=>{
    const file=path.join(project,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,body);
  };
  const ready=async()=>{
    const end=Date.now()+15000;
    while(Date.now()<end){
      const {server}=await runtime.inspect(project);
      if(server.state!=='running') throw Error(server.error || server.log || '服务已结束');
      if(server.url) return server;
      await delay(50);
    }
    throw Error('未取得本机服务地址');
  };
  return {tmp,project,commands,runtime,put,ready};
}
function request(url,suffix='/',host) {
  return new Promise((resolve,reject)=>{
    const req=http.get(url,{path:suffix,agent:false,headers:host?{Host:host}:{}},res=>{
      let body='';
      res.setEncoding('utf8').on('data',chunk=>body+=chunk).on('end',()=>resolve([res.statusCode,body]));
    });
    req.setTimeout(3000,()=>req.destroy(Error('timeout')));
    req.on('error',reject);
  });
}

test('体验 · 静态网页热刷新，屏蔽隐藏文件、目录链接、硬链接、越界路径和非法 Host',async t=>{
  const {tmp,project,runtime,put,commands}=await fixture(t);
  await put('index.html','页面一');
  await put('secret.txt','hidden');
  await put('.env/index.html','hidden');
  await put('images/示例.svg','<svg/>');
  const outside=path.join(tmp,'other');
  await fs.mkdir(outside);await fs.writeFile(path.join(outside,'hidden.html'),'hidden');
  await fs.symlink(outside,path.join(project,'leak'),'junction');
  await fs.link(path.join(outside,'hidden.html'),path.join(project,'hard.html'));
  const menu=await runtime.inspect(project);
  assert.equal(menu.recommendedId,'static:index');
  assert.equal(menu.entries[0].autoStart,true);
  assert.equal(menu.server.state,'stopped');
  await assert.rejects(runtime.start(project,'static:secret'));
  const {server}=await runtime.start(project,menu.recommendedId);
  assert.equal(server.state,'running');
  assert.deepEqual(await request(server.url),[200,'页面一']);
  assert.deepEqual(await request(server.url,'/images/'+encodeURIComponent('示例.svg')),[200,'<svg/>']);
  await put('index.html','页面二');
  assert.deepEqual(await request(server.url),[200,'页面二']);
  for(const url of ['/secret.txt','/.env/index.html','/leak/hidden.html','/hard.html','/%2e%2e/other/hidden.html','/%C0']) {
    assert.equal((await request(server.url,url))[0],404,url);
  }
  assert.equal((await request(server.url,'/','example.com'))[0],404);
  await commands.close();
  await assert.rejects(request(server.url));
});

test('体验 · Python 监听随机端口，重启只替换本工作台的服务，停止清理子进程',async t=>{
  const {project,runtime,put,ready,commands}=await fixture(t);
  await put('app.py',[
    'from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler',
    'import sys',
    "server=ThreadingHTTPServer(('127.0.0.1',int(sys.argv[1]) if len(sys.argv)>1 else 0),SimpleHTTPRequestHandler)",
    "print('http://127.0.0.1:'+str(server.server_port),flush=True)",
    'server.serve_forever()'
  ].join('\n'));
  await put('index.html','后端首页');
  const info=await runtime.inspect(project);
  assert.equal(info.entries[0].autoStart,true);assert.equal(info.entries[1].autoStart,false);
  assert.equal(info.recommendedId,'python:app');
  await Promise.all([runtime.start(project,'python:app'),runtime.start(project,'python:app')]);
  const first=await ready();
  assert.equal(commands.active.size,1);
  assert.deepEqual(await request(first.url),[200,'后端首页']);
  await assert.rejects(runtime.start(project,'static:index'),/已有服务/);
  await runtime.restart(project,'python:app');
  const second=await ready();
  assert.notEqual(second.pid,first.pid);
  assert.deepEqual(await request(second.url),[200,'后端首页']);
  assert.equal((await runtime.stop(project)).server.state,'stopped');
  await assert.rejects(request(second.url));
  assert.equal(commands.active.size,0);
});

test('体验 · 父目录只允许明确选用唯一子项目，目录替换、链接或多项目均不得隐式启动',async t=>{
  const {project,runtime,put,tmp}=await fixture(t);
  await put('client/index.html','child');
  const {entries,projectHint}=await runtime.inspect(project);
  assert.equal(projectHint,path.join(project,'client'));
  assert.equal(entries[0].autoStart,false);
  await assert.rejects(runtime.start(project));
  const {server}=await runtime.start(project,entries[0].id);
  assert.deepEqual(await request(server.url),[200,'child']);
  await put('another/index.html','other');
  const menu=await runtime.inspect(project);
  assert.equal(menu.entries.length,0);
  await assert.rejects(runtime.restart(project,entries[0].id));
  await runtime.stop(project);
  await fs.rename(path.join(project,'client'),path.join(tmp,'external'));
  await fs.symlink(path.join(tmp,'external'),path.join(project,'client'),'junction');
  await assert.rejects(runtime.start(project,entries[0].id));
});

test('体验 · npm 只列出已声明的网页服务，关闭体验运行器后释放端口',async t=>{
  const {project,runtime,put,ready}=await fixture(t);
  await put('package.json',JSON.stringify({scripts:{start:'electron .',dev:'node site.js',preview:'vite --open',test:'node --test'}}));
  await put('site.js',"const s=require('node:http').createServer((_,r)=>r.end('npm'));s.listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+s.address().port));");
  const {entries}=await runtime.inspect(project);
  assert.deepEqual(entries.map(e=>e.id),['npm:dev']);assert.equal(entries[0].autoStart,false);
  await assert.rejects(runtime.start(project,'npm:test'));
  await runtime.start(project,'npm:dev');
  const server=await ready();
  assert.deepEqual(await request(server.url),[200,'npm']);
  await runtime.close();
  await assert.rejects(request(server.url));
  await assert.rejects(runtime.start(project,'npm:dev'));
});

test('体验 · 项目改名或清单写到一半时仍可释放服务',async t=>{
  const {tmp,project,runtime,put}=await fixture(t);
  await put('index.html','draft');
  const first=await runtime.start(project,'static:index');
  await put('package.json','{');
  assert.equal((await runtime.inspect(project)).server.state,'running');
  assert.equal((await runtime.stop(project)).server.state,'stopped');
  await assert.rejects(request(first.server.url));
  await put('package.json','{}');
  const second=await runtime.start(project,'static:index');
  await fs.rename(project,path.join(tmp,'moved'));
  await runtime.stop(project);
  await assert.rejects(request(second.server.url));
});
