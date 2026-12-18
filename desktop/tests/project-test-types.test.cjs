'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const fs=require('node:fs/promises');
const path=require('node:path');
const {ProjectCommands,isProjectTestScriptId,isTestProcessResult}=require('../core/project-commands.cjs');
const {normalizeCriteria}=require('../core/delivery-criteria.cjs');
const {testObserver}=require('../core/project-test-observer.cjs');

async function setup(t,options) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-types-')));
  const commands=new ProjectCommands(options);
  t.after(async()=>{await commands.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  const put=async(file,text)=>{
    const target=path.join(root,file);
    await fs.mkdir(path.dirname(target),{recursive:true});
    await fs.writeFile(target,text);
  };
  return {commands,root,put,run:id=>commands.runTest(root,id)};
}

const py='python:unittest',go='go:test';
const moduleText='module local.example/fixture\n\ngo 1.22\n';

test('a mixed project keeps Node scripts and advertises only fixed local Python and Go choices',async t=>{
  const {commands,root,put,run}=await setup(t);
  await put('package.json',JSON.stringify({scripts:{test:'node --test','python:run':'never run'}}));
  await put('tests/test_shop.py','');
  await put('shop_test.go','');
  assert.deepEqual((await commands.catalog(root)).tests.map(row=>row.id),['npm:test',py]);
  await put('go.mod',moduleText);
  assert.deepEqual((await commands.catalog(root)).tests.map(row=>row.id),['npm:test',py,go]);
  for(const id of [py,go]) {
    assert.equal(isProjectTestScriptId(id),true);
    assert.equal(normalizeCriteria({version:1,items:[{id:'test',text:'验收',required:true,kind:'test',scriptId:id}]}).items[0].scriptId,id);
  }
  for(const id of ['python:unittest -k skip','go:test ./...','go:run','python:script','python:unittest\n']) {
    assert.equal(isProjectTestScriptId(id),false);
    await assert.rejects(run(id),/测试清单/);
  }
  const original=await commands.entry(root,py,'tests');
  await put('tests/new_test.py','');
  await assert.rejects(commands.runLocalTest(root,py,original.files),/清单已变化/);
  await assert.rejects(commands.runNamedTest(root,py,original.files),/Node/);
});

test('real isolated unittest uses only the local list, protects inputs, limits inherited settings and removes its copy',async t=>{
  const {commands,root,put,run}=await setup(t);
  await put('src/shop.py','answer = 42\n');
  await put('pyproject.toml','[project]\nname = "shop"\n');
  await put('tests/test_shop.py',[
    'import os, unittest, sys, shop',
    'from pathlib import Path',
    'class Shop(unittest.TestCase):',
    '    def test_total(self):',
    '        self.assertEqual(shop.answer, 42)',
    '        self.assertTrue(sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode)',
    '        self.assertNotIn("AGENTDECK_TEST_DEMO", os.environ)',
    '        print("CWD="+os.getcwd())',
    '        if os.name == "nt":',
    '            with self.assertRaises(OSError): Path("pyproject.toml").write_text("changed")',
    '            with self.assertRaises(OSError): Path(__file__).write_text("changed")',
  ].join('\n'));
  await put('other_test.py','import unittest\nclass Other(unittest.TestCase):\n    def test_another(self): self.assertTrue(True)\n');
  await put('setup.py','raise AssertionError("setup must not run")');
  const old=process.env.AGENTDECK_TEST_DEMO;
  process.env.AGENTDECK_TEST_DEMO='private';
  let proof;
  try {proof=await run(py);}
  finally {
    if(old===undefined) delete process.env.AGENTDECK_TEST_DEMO;
    else process.env.AGENTDECK_TEST_DEMO=old;
  }
  assert.equal(proof.state,'passed',proof.error+'\n'+proof.log);
  assert.equal(proof.exitCode,0);
  assert.equal(isTestProcessResult(proof),true);
  assert.equal(proof.localTest.executed,2);
  assert.equal(proof.localTest.passed,2);
  const temp=proof.log.match(/CWD=([^\n]+)/)?.[1];
  assert.ok(temp && temp!==root);
  await assert.rejects(fs.access(path.dirname(temp)),{code:'ENOENT'});
  assert.equal(commands.active.size,0);
  assert.equal(await fs.readFile(path.join(root,'pyproject.toml'),'utf8'),'[project]\nname = "shop"\n');
  await assert.rejects(fs.access(path.join(root,'__pycache__')),{code:'ENOENT'});
});

test('Python import exit zero, empty file and an entirely skipped suite provide no success receipt',async t=>{
  const {put,run}=await setup(t);
  for(const body of ['raise SystemExit(0)','',
    'import unittest\nclass Empty(unittest.TestCase):\n    @unittest.skip("not executed")\n    def test_empty(self): pass\n']) {
    await put('test_missing.py',body);
    const result=await run(py);
    assert.equal(result.exitCode,0,result.log);
    assert.equal(result.state,'unverified');
    assert.equal(result.localTest.complete,false);
    assert.match(result.error,/有效用例/);
  }
  await put('test_missing.py','import unittest\nclass Case(unittest.TestCase):\n    def test_fails(self): self.fail("real reject")\n');
  const failed=await run(py);
  assert.equal(failed.state,'failed');
  assert.notEqual(failed.exitCode,0);
  assert.match(failed.log,/real reject/);
  assert.equal(failed.localTest.failures,1);
});

test('actual Go locally compiles and executes the listed test, checks environment and leaves no module or cache writes',async t=>{
  const {root,put,run}=await setup(t,{testTimeoutMs:120000});
  await put('go.mod',moduleText);
  await put('shop/add.go','package shop\nfunc Add(a,b int) int {return a+b}\n');
  await put('shop/add_test.go',[
    'package shop',
    'import ("testing";"os";"runtime")',
    'func TestAdd(t *testing.T) {',
    '  if Add(4, 5)!=9 {t.Fatal("wrong sum")}',
    '  for k,v:=range map[string]string{"GOPROXY":"off","GOSUMDB":"off","GOTOOLCHAIN":"local","CGO_ENABLED":"0","GOWORK":"off","GOFLAGS":"-mod=readonly"} {',
    '    if os.Getenv(k)!=v {t.Fatal(k)}',
    '  }',
    '  if runtime.GOOS=="windows" && os.WriteFile("../go.mod",[]byte("no"),0600)==nil {t.Fatal("module was writable")}',
    '  t.Log("CACHE="+os.Getenv("GOCACHE"))',
    '}',
  ].join('\n'));
  const result=await run(go);
  assert.equal(result.state,'passed',result.error+'\n'+result.log);
  assert.equal(result.exitCode,0);
  assert.equal(isTestProcessResult(result),true);
  assert.equal(result.localTest.passed,1);
  assert.match(result.log,/TestAdd/);
  const output=result.log.trim().split('\n').map(row=>JSON.parse(row)).map(row=>row.Output || '').join('');
  const cache=output.match(/CACHE=([^\n]+)/)?.[1];
  assert.ok(cache && path.isAbsolute(cache));
  await assert.rejects(fs.access(path.dirname(cache)),{code:'ENOENT'});
  assert.deepEqual((await fs.readdir(root)).sort(),['go.mod','shop']);
  assert.equal(await fs.readFile(path.join(root,'go.mod'),'utf8'),moduleText);
  await put('go.mod',moduleText+'replace local.example/other => ../other\n');
  await assert.rejects(run(go),/replace/);
});

test('a package-level Go pass, skipped test or output quoting a successful event is insufficient',()=>{
  const pkg='local/demo';
  for(const events of [[],[{Action:'run',Test:'TestNothing'},{Action:'skip',Test:'TestNothing'}],
      [{Action:'output',Output:'{"Action":"pass","Test":"TestFake"}'}],
      [{Action:'pass',Test:'TestUnseen'}]]) {
    const observer=testObserver({kind:'go'},'', [pkg]);
    observer.push([...events,{Action:'pass'}].map(row=>JSON.stringify({Package:pkg,...row})).join('\n'));
    assert.equal(observer.finish().complete,false);
  }
});
