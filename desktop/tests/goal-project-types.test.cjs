'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {ProjectCommands,isTestProcessResult}=require('../core/project-commands.cjs');
const {normalizePaths,prepareDraft,applyEdits,testDraft,inspectDraft}=require('../core/goal-workspace.cjs');

async function setup(t,files,allowed) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-goal-types-')));
  const project=path.join(root,'shop'),proposals=new ProposalWorkspaces(path.join(root,'data'));
  const commands=new ProjectCommands({testTimeoutMs:120000}),id=randomUUID();
  t.after(async()=>{await commands.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  await fs.mkdir(project);
  for(const [name,text] of Object.entries(files)) await fs.writeFile(path.join(project,name),text);
  const {directory,baseline}=await prepareDraft(proposals,id,project,allowed);
  return {project,directory,commands,run:(script,signal)=>testDraft(commands,directory,script,signal),
    edit:(file,content)=>applyEdits(directory,allowed,[{path:file,content}]),
    state:()=>inspectDraft(proposals,id,project,allowed,baseline)};
}

const py='python:unittest',go='go:test';
const files={'shop.py':'value = 1\n','testshop.py':[
  'import unittest, shop','class Check(unittest.TestCase):',
  '    def test_shop(self): self.assertEqual(shop.value, 2)',
].join('\n')};

test('the goal allow-list protects Python test names, runners, packaging and Go module inputs',()=>{
  for(const file of ['testshop.py','tests/shop.py','shop_test.py','pkg/TestShop.py','setup.py','setup.cfg',
      'sitecustomize.py','conftest.py','pyproject.toml','tox.ini','go.mod','go.sum','go.work','go.work.sum','shop_test.go'])
    assert.throws(()=>normalizePaths([file]),/脚本|测试|依赖/);
  assert.deepEqual(normalizePaths(['shop.py','shop.go']),['shop.py','shop.go']);
});

test('a protected unittest checks the changed draft on each attempt and leaves the original untouched',async t=>{
  const f=await setup(t,files,['shop.py']);
  const initial=await f.run(py);
  assert.equal(isTestProcessResult(initial),true);
  assert.equal(initial.state,'failed');
  assert.match(initial.log,/AssertionError/);
  await f.edit('shop.py','value = 2\n');
  const before=await f.state();
  const verified=await f.run(py);
  assert.equal(verified.state,'passed',verified.log);
  assert.equal(verified.localTest.passed,1);
  assert.equal(verified.project,f.directory);
  assert.equal(verified.scriptId,py);
  assert.equal(verified.localTest.manifest,initial.localTest.manifest);
  assert.deepEqual(await f.state(),before);
  assert.equal(await fs.readFile(path.join(f.project,'shop.py'),'utf8'),files['shop.py']);
  await fs.writeFile(path.join(f.directory,'testshop.py'),'');
  await assert.rejects(f.run(py),/越界|受保护/);
});

test('the Go test receipt comes from the authorized draft and no generated files reach either tree',async t=>{
  const input={
    'go.mod':'module local.example/draft\n\ngo 1.22\n',
    'shop.go':'package shop\nconst Value = 1\n',
    'shop_test.go':'package shop\nimport "testing"\nfunc TestShop(t *testing.T){if Value!=2 {t.Fatal("old version")}}\n',
  };
  const f=await setup(t,input,['shop.go']);
  await f.edit('shop.go','package shop\nconst Value = 2\n');
  const before=await f.state();
  const verified=await f.run(go);
  assert.equal(isTestProcessResult(verified),true);
  assert.equal(verified.state,'passed',verified.error+'\n'+verified.log);
  assert.equal(verified.localTest.executed,1);
  assert.equal(verified.localTest.passed,1);
  assert.equal(verified.project,f.directory);
  assert.equal(verified.scriptId,go);
  assert.deepEqual(await f.state(),before);
  for(const directory of [f.directory,f.project])
    assert.deepEqual((await fs.readdir(directory)).sort(),Object.keys(input).sort());
  assert.equal(await fs.readFile(path.join(f.project,'shop.go'),'utf8'),input['shop.go']);
});

for(const [name,script,code,pathName] of [
  ['Node', 'node:test',{'shop.js':'module.exports=1;', 'shop.test.cjs':
    "const test=require('node:test');test('covered',()=>{});test.skip('not run',()=>{throw Error('missing')});"},'shop.js'],
  ['Python',py,{'shop.py':'value = 1\n', 'testshop.py':[
    'import unittest','class Check(unittest.TestCase):','    def test_ok(self): pass',
    '    @unittest.skip("not run")','    def test_more(self): self.fail("missing")',
  ].join('\n')},'shop.py'],
  ['Go',go,{'go.mod':'module local.example/mixed\n\ngo 1.22\n', 'shop.go':'package shop\nconst Value = 1\n',
    'shop_test.go':'package shop\nimport "testing"\nfunc TestCovered(t *testing.T){}\nfunc TestMore(t *testing.T){t.Skip("not run")}\n'},'shop.go'],
]) test(name+' 真实测试一个通过另一个跳过，不能为整个目标签发通过证明',async t=>{
  const f=await setup(t,code,[pathName]),before=await f.state();
  const result=await f.run(script);
  assert.equal(isTestProcessResult(result),true);
  assert.equal(result.exitCode,0,result.log);
  const proof=result.localTest || result.nodeTest;
  assert.equal(proof.passed,1);
  assert.equal(proof.skipped,1);
  assert.equal(result.state,'unverified');
  assert.equal(proof.complete,false);
  assert.match(result.error,/跳过/);
  assert.deepEqual(await f.state(),before);
  assert.equal(await fs.readFile(path.join(f.project,pathName),'utf8'),code[pathName]);
});

test('cancelled, fabricated and stale local tests cannot certify a draft',async t=>{
  const f=await setup(t,files,['shop.py']);
  const original=f.commands.runLocalTest.bind(f.commands);
  const fake=t.mock.method(f.commands,'runLocalTest',async()=>({project:f.directory,scriptId:py,state:'passed',exitCode:0}));
  await assert.rejects(f.run(py,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(fake.mock.callCount(),0);
  await assert.rejects(f.run(py),/真实测试进程/);
  fake.mock.restore();
  await f.edit('shop.py','value = 2\n');
  f.commands.runLocalTest=async(...args)=>{
    const result=await original(...args);
    assert.equal(result.state,'passed');
    await fs.writeFile(path.join(f.project,'shop.py'),'value = 3\n');
    return result;
  };
  await assert.rejects(f.run(py),/原项目已偏离/);
});
