'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {spawn}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {ProjectCommands}=require('../core/project-commands.cjs');

async function fixture(t,options) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-commands-'));
  const commands=new ProjectCommands(options);
  t.after(async()=>{await commands.close();await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:50});});
  async function project(name,scripts) {
    const folder=path.join(root,name);await fs.mkdir(folder);
    if(scripts) await fs.writeFile(path.join(folder,'package.json'),JSON.stringify({name:'local-fixture',version:'1.0.0',private:true,scripts}));
    return folder;
  }
  return {root,commands,project};
}

async function until(read,timeout=14000) {
  const end=Date.now()+timeout;
  do {const value=await read();if(value) return value;await delay(25);} while(Date.now()<end);
  throw new Error('Fixture did not become ready');
}
function socketOpen(port) {
  return new Promise(resolve=>{
    const connection=net.connect({host:'127.0.0.1',port});
    const finish=answer=>{connection.destroy();resolve(answer);};
    connection.once('connect',()=>finish(true));connection.once('error',()=>finish(false));connection.setTimeout(350,()=>finish(false));
  });
}
const serverCode=[
  "const fs=require('node:fs'),http=require('node:http');",
  "const server=http.createServer((req,res)=>res.end('PROJECT:'+process.cwd()));",
  "server.listen(0,'127.0.0.1',()=>{",
  "  const {port}=server.address(); fs.writeFileSync('listener.json',JSON.stringify({port,pid:process.pid}));",
  "  console.log('Remote: https://example.invalid:9999/');console.log('Local: http://127.0.0.1:'+port+'/');",
  "});",
].join('\n');

test('catalog only exposes declared test/service IDs, executes npm scripts in the real cwd and preserves the numeric exit code and bounded output',async t=>{
  const f=await fixture(t);const dir=await f.project('项目 & space',{
    test:'node pass.cjs','test:unit':'node pass.cjs','test:fail':'node fail.cjs',check:'node pass.cjs',lint:'node pass.cjs',
    dev:'node service.cjs',start:'node service.cjs',preview:'node service.cjs',serve:'node service.cjs',
    deploy:'node forbidden.cjs','test:unit & deploy':'node forbidden.cjs',
  });
  await fs.writeFile(path.join(dir,'pass.cjs'),"console.log('cwd='+process.cwd());console.error('stderr-confirmed');");
  await fs.writeFile(path.join(dir,'fail.cjs'),"process.stdout.write('x'.repeat(90000)+'\\nstream-tail\\n');process.stderr.write('expected failure\\n');process.exitCode=7;");
  await fs.writeFile(path.join(dir,'forbidden.cjs'),"require('node:fs').writeFileSync('unexpected','ran');");
  const available=await f.commands.catalog(dir);
  assert.deepEqual(available.tests.map(item=>item.id),['npm:test','npm:test:unit','npm:test:fail','npm:check','npm:lint']);
  assert.deepEqual(available.servers.map(item=>item.id),['npm:dev','npm:start','npm:preview','npm:serve']);
  assert.deepEqual(available.tests[0],{id:'npm:test',label:'test',command:'npm test'});
  await assert.rejects(f.commands.runTest(dir,'npm:deploy'),/测试清单/);
  await assert.rejects(f.commands.runTest(dir,'npm:test & node forbidden.cjs'),/测试清单/);
  await assert.rejects(f.commands.startServer(dir,'npm:test'),/服务清单/);
  const good=await f.commands.runTest(dir,'npm:test');
  assert.equal(good.state,'passed',good.log);assert.equal(good.exitCode,0);assert.ok(good.log.includes('cwd='+dir));assert.ok(good.log.includes('stderr-confirmed'));
  assert.ok(good.finishedAt>=good.startedAt);
  const bad=await f.commands.runTest(dir,'npm:test:fail');
  assert.equal(bad.state,'failed');assert.equal(bad.exitCode,7);assert.ok(bad.log.includes('stream-tail'));assert.ok(bad.log.includes('expected failure'));
  assert.ok(bad.log.length<=65536);await assert.rejects(fs.access(path.join(dir,'unexpected')));
  await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({scripts:{test:'node pass.cjs'}}));
  await assert.rejects(f.commands.runTest(dir,'npm:test:fail'),/测试清单/);
});

test('a project without package.json executes its actual named Node fixtures and skips unrelated code and links',async t=>{
  const f=await fixture(t);const dir=await f.project('node example');
  await fs.mkdir(path.join(dir,'tests'));
  await fs.writeFile(path.join(dir,'search.test.cjs'),"require('node:test')('search fixture',()=>require('node:assert/strict').equal(2+2,4));");
  await fs.writeFile(path.join(dir,'tests','中文 组合.test.mjs'),"import test from 'node:test'; test('nested fixture',()=>{});");
  await fs.writeFile(path.join(dir,'unrelated.cjs'),"throw Error('must not run');");
  const choices=await f.commands.catalog(dir);assert.deepEqual(choices.tests.map(t=>t.id),['node:test']);assert.deepEqual(choices.servers,[]);
  const run=await f.commands.runTest(dir,'node:test');assert.equal(run.state,'passed',run.log);assert.equal(run.exitCode,0);
  assert.ok(run.log.includes('search fixture'));assert.ok(run.log.includes('nested fixture'));
  await fs.writeFile(path.join(dir,'search.test.cjs'),"require('node:test')('real rejection',()=>{throw Error('fixture proof')})");
  const bad=await f.commands.runTest(dir,'node:test');assert.equal(bad.state,'failed');assert.notEqual(bad.exitCode,0);assert.ok(bad.log.includes('fixture proof'));
  await fs.writeFile(path.join(dir,'package.json'),'{bad json');
  await assert.rejects(f.commands.catalog(dir),/JSON/);
});

test('real streamed test output keeps the exact log through 64 KiB and preserves Unicode-safe head and tail above it',async t=>{
  const f=await fixture(t),dir=await f.project('streamed output',{test:'node output.cjs'});
  await fs.writeFile(path.join(dir,'.npmrc'),'loglevel=silent\n');
  await fs.writeFile(path.join(dir,'output.cjs'),`
    const fs=require('node:fs/promises');
    const {setTimeout:delay}=require('node:timers/promises');
    (async()=>{
      const {parts,exitCode}=JSON.parse(await fs.readFile('output.json','utf8'));
      for(const part of parts) {
        await new Promise((resolve,reject)=>process.stdout.write(part,error=>error?reject(error):resolve()));
        await delay(10);
      }
      process.exitCode=exitCode;
    })().catch(error=>{console.error(error);process.exitCode=1;});
  `);
  const first='FIRST-TEST-EVIDENCE\n',last='\nLAST-TEST-EVIDENCE\n';
  const marker='\n… 中间输出已省略 …\n',limit=65536;
  async function run(parts,exitCode=0) {
    await fs.writeFile(path.join(dir,'output.json'),JSON.stringify({parts,exitCode}));
    const result=await f.commands.runTest(dir,'npm:test');
    assert.equal(result.state,exitCode?'failed':'passed',result.error || '');
    assert.equal(result.exitCode,exitCode);
    assert.equal(result.log.isWellFormed(),true);
    return result.log;
  }
  assert.equal(await run([first,'短输出 🧪',last]),first+'短输出 🧪'+last);
  for(const length of [limit-1,limit,limit+1]) {
    const middle='a'.repeat(length-first.length-last.length);
    const original=first+middle+last;
    const log=await run([first,middle.slice(0,32000),middle.slice(32000),last]);
    assert.equal(log,length<=limit?original:original.slice(0,3000)+marker+original.slice(3000+marker.length+1));
  }
  const head=first+'h'.repeat(2999-first.length);
  const tailLimit=limit-head.length-marker.length;
  const tail='t'.repeat(tailLimit-1-last.length)+last;
  const log=await run([head,'🧪','A'.repeat(40000),'B'.repeat(40000),'🌙',tail.slice(0,30000),tail.slice(30000)],7);
  assert.equal(log,head+marker+tail);
  assert.equal(log.length,limit-1);
});

test('two real npm servers stay isolated by project; starting twice reuses one PID and stopping or closing releases their ports',async t=>{
  const updates=[];const f=await fixture(t,{onChange:(project,state)=>updates.push([project,state.state])});
  const a=await f.project('first repo',{dev:'node service.cjs',preview:'node service.cjs'}),b=await f.project('second repo',{dev:'node service.cjs'});
  await Promise.all([
    fs.writeFile(path.join(a,'service.cjs'),"console.log('early server output');console.log('x'.repeat(70000));\n"+serverCode),
    fs.writeFile(path.join(b,'service.cjs'),serverCode),
  ]);
  const [a1,a2,b1]=await Promise.all([f.commands.startServer(a,'npm:dev'),f.commands.startServer(a,'npm:dev'),f.commands.startServer(b,'npm:dev')]);
  assert.equal(a1.pid,a2.pid);assert.notEqual(a1.pid,b1.pid);assert.equal(a1.state,'running');
  await assert.rejects(f.commands.startServer(a,'npm:preview'),/先停止/);
  const [urlA,urlB]=await Promise.all([a,b].map(dir=>until(()=>f.commands.serverState(dir).url)));
  assert.notEqual(urlA,urlB);
  assert.equal(await (await fetch(urlA)).text(),'PROJECT:'+a);assert.equal(await (await fetch(urlB)).text(),'PROJECT:'+b);
  const longLog=f.commands.serverState(a).log;
  assert.equal(longLog.length,65536);assert.match(longLog,/^… 已截去较早的输出 …\n/);
  assert.doesNotMatch(longLog,/early server output/);assert.ok(longLog.includes(urlA));
  const [portA,portB]=[urlA,urlB].map(url=>Number(new URL(url).port));
  assert.ok(f.commands.serverState(b).log.includes('Remote:'));assert.ok(!urlB.includes('example.invalid'));
  assert.equal((await f.commands.stopServer(b)).state,'stopped');assert.equal(await socketOpen(portB),false);
  assert.equal(await socketOpen(portA),true);assert.equal(f.commands.serverState(b).url,undefined);
  await f.commands.close();assert.equal(await socketOpen(portA),false);
  assert.ok(updates.some(([dir,state])=>dir===a && state==='stopped'));
  await assert.rejects(f.commands.startServer(a,'npm:dev'),/关闭/);
});

test('cancelling, timing out and closing tests terminate the real npm process tree and yield distinct states',async t=>{
  const f=await fixture(t),dir=await f.project('long process',{'test:hold':'node service.cjs'});await fs.writeFile(path.join(dir,'service.cjs'),serverCode);
  const running=new AbortController(),pending=f.commands.runTest(dir,'npm:test:hold',{signal:running.signal});
  const mark=path.join(dir,'listener.json');
  const real=await until(async()=>{try {return JSON.parse(await fs.readFile(mark,'utf8'));} catch {return null;}});
  assert.equal(await socketOpen(real.port),true);running.abort();
  const cancelled=await pending;assert.equal(cancelled.state,'interrupted');assert.equal(await socketOpen(real.port),false);
  const timeout=new ProjectCommands({testTimeoutMs:90});
  try {
    const result=await timeout.runTest(dir,'npm:test:hold');assert.equal(result.state,'failed');assert.match(result.error,/超时/);
  } finally {await timeout.close();}
  await fs.rm(mark,{force:true});
  const final=f.commands.runTest(dir,'npm:test:hold');
  const other=await until(async()=>{try {return JSON.parse(await fs.readFile(mark,'utf8'));} catch {return null;}});
  await f.commands.close();assert.equal((await final).state,'interrupted');assert.equal(await socketOpen(other.port),false);
});

test('Windows Job retires explicitly detached descendants when npm itself exits and when a newly spawned guard is immediately cancelled', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),dir=await f.project('detached',{dev:'node fork.cjs',preview:'node late.cjs'});
  const mark=path.join(dir,'listener.json');
  await fs.writeFile(path.join(dir,'service.cjs'),serverCode);
  await fs.writeFile(path.join(dir,'fork.cjs'),[
    "const fs=require('node:fs'),{spawn}=require('node:child_process');",
    "spawn(process.execPath,['service.cjs'],{detached:true,stdio:'ignore'}).unref();",
    "const timer=setInterval(()=>{if(fs.existsSync('listener.json')) clearInterval(timer);},20);",
  ].join('\n'));
  await fs.writeFile(path.join(dir,'late.cjs'),"setTimeout(()=>require('node:fs').writeFileSync('late','ran'),350);");
  let owned;
  try {
    await f.commands.startServer(dir,'npm:dev');
    owned=await until(async()=>{try {return JSON.parse(await fs.readFile(mark,'utf8'));} catch {return null;}});
    await until(()=>f.commands.serverState(dir).state==='stopped');
    assert.equal(f.commands.serverState(dir).exitCode,0);
    assert.equal(await socketOpen(owned.port),false);
    await f.commands.startServer(dir,'npm:preview');
    const stopped=await f.commands.stopServer(dir);assert.equal(stopped.state,'stopped');
    await delay(450);await assert.rejects(fs.access(path.join(dir,'late')));
  } finally {
    if(owned && await socketOpen(owned.port)) {try {process.kill(owned.pid);} catch {}}
  }
});

test('unexpected exit of the owning desktop process releases the Windows job and the project listener', {skip:process.platform!=='win32'},async t=>{
  const f=await fixture(t),dir=await f.project('owner exits',{dev:'node service.cjs'});
  await fs.writeFile(path.join(dir,'service.cjs'),serverCode);
  const entry=require.resolve('../core/project-commands.cjs');
  const code="const {ProjectCommands}=require(process.argv[1]);new ProjectCommands().startServer(process.argv[2],'npm:dev').catch(()=>process.exit(9));";
  const owner=spawn(process.execPath,['-e',code,entry,dir],{stdio:'ignore',windowsHide:true});
  const exited=new Promise(resolve=>owner.once('exit',resolve));let owned;
  try {
    owned=await until(async()=>{try {return JSON.parse(await fs.readFile(path.join(dir,'listener.json'),'utf8'));} catch {return null;}});
    assert.equal(await socketOpen(owned.port),true);owner.kill();await exited;
    await until(async()=>!(await socketOpen(owned.port)),5000);
  } finally {
    if(owner.exitCode===null && owner.signalCode===null) owner.kill();
    if(owned && await socketOpen(owned.port)) {try {process.kill(owned.pid);} catch {}}
  }
});
