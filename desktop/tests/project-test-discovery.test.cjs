'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {ProjectCommands,isProjectTestScriptId,isTestProcessResult}=require('../core/project-commands.cjs');
const {isLocalProjectTestId,completeCases}=require('../core/project-test-script.cjs');

async function fixture(t) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-catalog-')));
  const commands=new ProjectCommands();
  t.after(async()=>{
    await commands.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  const put=async (name,text)=>{
    const file=path.join(root,name);
    await fs.mkdir(path.dirname(file),{recursive:true});
    await fs.writeFile(file,text);
  };
  return {root,commands,put,catalog:()=>commands.catalog(root)};
}

test('parent project hints are advisory, bounded to one level and do not follow directory links',async t=>{
  const {root,commands,put,catalog}=await fixture(t);
  await put('node_modules/demo/package.json','not JSON');
  await put('unrelated/deeper/verify.py','raise Exception()');
  await put('notes/index.html','<p>source documentation</p>');
  await put('短剧 工作台/verify.py','raise Exception()');
  await put('短剧 工作台/index.html','<p>demo</p>');
  await fs.symlink(path.join(root,'unrelated','deeper'),path.join(root,'link'),process.platform==='win32'?'junction':'dir');
  const {recommendation,tests}=await catalog();
  assert.equal(recommendation.projectHint,path.join(root,'短剧 工作台'));
  assert.equal(recommendation.scriptId,'');
  assert.deepEqual(tests,[]);
  await assert.rejects(commands.runTest(root,'python:verify'),/测试清单/);
  await put('another/verify.py','pass');
  assert.equal((await catalog()).recommendation.projectHint,undefined);
});

test('standalone verify.py is opt-in process evidence, never unittest or browser evidence',async t=>{
  const {root,commands,put,catalog}=await fixture(t);
  await put('index.html','<p>demo</p>');
  await put('verify_storyboard.py','ok=True');
  await put('verify.py',[
    'import sys, pathlib, os',
    'from verify_storyboard import ok',
    'assert ok and sys.flags.no_user_site and sys.flags.ignore_environment and sys.dont_write_bytecode',
    'assert "AGENTDECK_UNRELATED_TEST_VALUE" not in os.environ',
    'assert len(sys.argv) == 1',
    'pathlib.Path("attempt").write_text("done")',
    'print("项目校验通过")',
  ].join('\n'));
  const {recommendation,tests}=await catalog();
  assert.deepEqual(recommendation.stack,['Python','Web']);
  assert.equal(recommendation.browser,true);
  assert.match(recommendation.reason,/浏览器/);
  assert.equal(recommendation.scriptId,'python:verify');
  assert.deepEqual(tests.map(row=>row.id),['python:verify']);
  await assert.rejects(fs.stat(path.join(root,'attempt')),{code:'ENOENT'});
  assert.equal(isProjectTestScriptId('python:verify'),true);
  assert.equal(isLocalProjectTestId('python:verify'),false);
  assert.equal(isProjectTestScriptId('python:verify --help'),false);
  await assert.rejects(commands.runNamedTest(root,'python:verify',[]),/Node/);
  const result=await commands.runTest(root,'python:verify');
  assert.equal(result.state,'passed',result.error || result.log);
  assert.equal(isTestProcessResult(result),true);
  assert.equal(completeCases(result),false);
  assert.equal(completeCases({...result,nodeTest:{complete:true,manifest:'a'.repeat(64),passed:1,skipped:0}}),false);
  assert.match(result.log,/项目校验通过/);
  await put('verify.py','raise SystemExit(9)');
  const failed=await commands.runTest(root,'python:verify');
  assert.equal(failed.state,'failed');
  assert.equal(failed.exitCode,9);
  await fs.link(path.join(root,'verify.py'),path.join(root,'linked.py'));
  await assert.rejects(commands.runTest(root,'python:verify'),/测试清单/);
});

test('browser discovery never promotes a headed, configured or chained script to an automatic recommendation',async t=>{
  const {put,catalog}=await fixture(t);
  await put('package.json',JSON.stringify({scripts:{test:'npx playwright test --headed'}}));
  assert.equal((await catalog()).recommendation.scriptId,'');
  const manifest=scripts=>put('package.json',JSON.stringify({devDependencies:{'@playwright/test':'1'},scripts}));
  for(const scripts of [
    {test:'playwright test --headed'},
    {test:'playwright test --ui'},
    {test:'playwright test && echo done'},
    {test:'playwright test',pretest:'node setup.js'},
    {test:'node test.js'},
  ]) {
    await manifest(scripts);
    const {recommendation}=await catalog();
    assert.equal(recommendation.browser,true);
    assert.equal(recommendation.scriptId,'');
  }
  await manifest({'test:e2e':'playwright test'});
  assert.equal((await catalog()).recommendation.scriptId,'npm:test:e2e');
  await put('playwright.config.ts','throw Error("never import this configuration")');
  assert.equal((await catalog()).recommendation.scriptId,'');
});

test('only locally enrolled AgentDeck workspaces receive the Electron review recommendation',async t=>{
  const {root,put,catalog}=await fixture(t);
  const previous=process.env.LOCALAPPDATA;
  t.after(()=>{
    if(previous===undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA=previous;
  });
  process.env.LOCALAPPDATA=path.join(root,'local');
  await put('package.json',JSON.stringify({scripts:{test:'node --test'}}));
  assert.equal((await catalog()).recommendation.scriptId,'npm:test');
  const manifest={devDependencies:{electron:'1'},scripts:{'test:review':'node desktop/scripts/test-review.mjs'}};
  await put('package.json',JSON.stringify(manifest));
  const {recommendation}=await catalog();
  assert.equal(recommendation.scriptId,'');
  assert.equal(recommendation.browser,true);
  await put('local/AgentDeck/self-development.json',JSON.stringify({projects:[root]}));
  assert.equal((await catalog()).recommendation.scriptId,'npm:test:review');
  manifest.scripts['test:review']='electron .';
  await put('package.json',JSON.stringify(manifest));
  assert.equal((await catalog()).recommendation.scriptId,'');
});
