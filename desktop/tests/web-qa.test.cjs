'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const {existsSync}=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const http=require('node:http');
const {runWebQA}=require('../core/web-qa.cjs');

async function fixture(t) {
  const root=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'web-qa-'));
  t.after(()=>fs.rm(root,{force:true,recursive:true,maxRetries:3}));
  const project=path.join(root,'site');
  await fs.mkdir(project);
  return {project,dataDir:path.join(root,'evidence')};
}

test('browser evidence is never claimed for a missing or ambiguous project, or after cancellation',async t=>{
  const args=await fixture(t);
  assert.equal((await runWebQA(args)).state,'unverified');
  for(const child of ['app1','app2']) {
    const root=path.join(args.project,child);
    await fs.mkdir(root);
    await fs.writeFile(path.join(root,'app.py'),'raise Exception("do not run me")');
    await fs.writeFile(path.join(root,'index.html'),'<button>ok</button>');
  }
  assert.equal((await runWebQA(args)).state,'unverified');
  const stopped=await runWebQA({...args,signal:AbortSignal.abort()});
  assert.equal(stopped.state,'unverified');
  assert.match(stopped.summary,/已停止/);
  assert(!existsSync(args.dataDir));
});

const hasChrome=process.platform==='win32' && [process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA]
  .some(base=>base && existsSync(path.join(base,'Google','Chrome','Application','chrome.exe')));
if(hasChrome) test('headless Chrome tests the actual page, contains network requests and records script failures',async t=>{
  const args=await fixture(t);
  const index=path.join(args.project,'index.html');
  await fs.writeFile(index,'<main id="root"></main><script src="./ui.js"></script>');
  const js=path.join(args.project,'ui.js');
  await fs.writeFile(js,'document.querySelector("#root").innerHTML="<input type=search>"');
  const success=await runWebQA(args);
  assert.equal(success.state,'passed',success.summary);
  assert.match(success.summary,/文本输入及回读/);
  assert.match(success.summary,/仅首页冒烟/);
  assert((await fs.readFile(success.evidence)).subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')));

  await fs.writeFile(js,'throw new Error("smoke fixture failed")');
  const failed=await runWebQA(args);
  assert.equal(failed.state,'failed',failed.summary);
  assert.match(failed.summary,/smoke fixture failed/);
  assert.notEqual(failed.evidence,success.evidence);

  let hits=0;
  const server=http.createServer((_,response)=>{hits++;response.end();});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(()=>server.close());
  await fs.writeFile(index,'<input><script>fetch("http://127.0.0.1:'+server.address().port+'/paid",{mode:"no-cors"}).catch(()=>{})</script>');
  const blocked=await runWebQA(args);
  assert.equal(blocked.state,'unverified',blocked.summary);
  assert.match(blocked.summary,/请求被阻止/);
  assert.equal(hits,0);
  assert.deepEqual((await fs.readdir(args.project)).sort(),['index.html','ui.js']);
});
