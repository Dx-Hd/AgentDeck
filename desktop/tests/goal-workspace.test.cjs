'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {ProjectCommands,isTestProcessResult}=require('../core/project-commands.cjs');
const {normalizePaths,prepareDraft,inspectDraft,applyEdits,testDraft,adoptDraft}=require('../core/goal-workspace.cjs');

const read=(directory,file)=>fs.readFile(path.join(directory,file),'utf8');
const write=(directory,file,content)=>fs.writeFile(path.join(directory,file),content);
const edit=(file,content)=>({path:file,content});

async function fixture(context) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-goal-')));
  const project=path.join(root,'shop'),data=path.join(root,'data');
  const proposals=new ProposalWorkspaces(data),commands=new ProjectCommands({testTimeoutMs:15000});
  context.after(async()=>{
    await commands.close();
    await fs.rm(root,{recursive:true,force:true,maxRetries:3});
  });
  await fs.cp(path.join(__dirname,'..','sample'),project,{recursive:true});
  await write(project,'.agentdeck-sample','1');
  const id=randomUUID();
  const original=await read(project,'search.js');
  const revised=original.replace('暂无记录','未找到相关商品，请尝试其他关键词');
  async function start(paths=['search.js']) {
    const {directory,baseline}=await prepareDraft(proposals,id,project,paths);
    return {directory,baseline,paths,
      inspect:()=>inspectDraft(proposals,id,project,paths,baseline),
      apply:edits=>applyEdits(directory,paths,edits),
      adopt:key=>adoptDraft(proposals,id,project,paths,baseline,key)};
  }
  return {root,project,data,proposals,commands,id,original,revised,start};
}

test('goal paths are exact UTF-8 source files with no aliases, test inputs, scripts or secrets',()=>{
  assert.deepEqual(normalizePaths([]),[]);
  assert.deepEqual(normalizePaths(['search.js','src\\商品.ts','文档/说明.md']),['search.js','src/商品.ts','文档/说明.md']);
  for(const file of ['',null,'/search.js','../search.js','src\\..\\search.js','./index.html','src//a.js',
    'C:\\dir\\a.js','\\\\server\\shop\\a.js','a.js:stream.txt','CON.js','com¹.txt','a. /b.js','src/*.js',
    'a[0].js','demo.png','data\u0000.txt','file\ud800.js','.git/config.json','.github/workflows/run.yml',
    '.env.local','tokens/config.js','credentials.json','private-key.txt','keys/public.js','node_modules/pkg/main.js',
    'package.json','package-lock.json','pnpm-lock.yaml','deploy.cmd','scripts/release.js','tools/task.ps1',
    'test/a.js','src/__tests__/a.cjs','search.TEST.cjs','search.spec.js','test-data/input.json','fixtures/inputs.txt'])
    assert.throws(()=>normalizePaths([file]),String(file));
  for(const paths of [null,'search.js',['a.js','A.js'],['src/a.js','Src/b.js'],['a.js','a.js/b.js'],
    ['café.js','cafe\u0301.js'],['a\\b.js','a/b.js']]) assert.throws(()=>normalizePaths(paths));
});

test('a real node:test run in the isolated sample returns the process receipt and only explicit adoption changes the shop',async context=>{
  const {project,commands,id,data,original,revised,start}=await fixture(context);
  const {directory,baseline,paths,inspect,apply,adopt}=await start();
  assert.notEqual(directory,project);
  assert.match(baseline,/^[0-9a-f]{64}$/);
  const initial=await inspect();
  assert.deepEqual(initial.files,[]);
  assert.deepEqual(await apply([edit('search.js',revised)]),['search.js']);
  const changed=await inspect();
  assert.deepEqual(changed.files,['search.js']);
  assert.notEqual(changed.version,initial.version);
  assert.notEqual(changed.reviewKey,initial.reviewKey);
  assert.deepEqual(await apply([edit('search.js',revised)]),[]);
  assert.deepEqual(await inspectDraft(new ProposalWorkspaces(data),id,project,paths,baseline),changed);
  const result=await testDraft(commands,directory,'node:test',new AbortController().signal);
  assert.equal(isTestProcessResult(result),true);
  assert.equal(result.project,directory);
  assert.equal(result.state,'passed',result.log);
  assert.equal(result.exitCode,0);
  assert.match(result.command,/--permission.*--test-isolation=none.*search\.test\.cjs/);
  assert.deepEqual(await inspect(),changed);
  assert.equal(await read(project,'search.js'),original);
  await assert.rejects(adopt(initial.reviewKey),/版本/);
  await assert.rejects(adopt(undefined),/版本/);
  assert.deepEqual(await adopt(changed.reviewKey),['search.js']);
  assert.equal(await read(project,'search.js'),revised);
  assert.equal(await read(project,'search.test.cjs'),await read(directory,'search.test.cjs'));
  await assert.rejects(apply([edit('search.js',original)]),/已采纳/);
});

test('read-only drafts cannot be widened, rebound or used to modify the source directory',async context=>{
  const {project,proposals,id,revised,start}=await fixture(context);
  const {directory,baseline,inspect,apply}=await start([]);
  assert.deepEqual(await apply([]),[]);
  await assert.rejects(apply([edit('search.js',revised)]),/授权/);
  await assert.rejects(applyEdits(directory,['search.js'],[edit('search.js',revised)]),/授权/);
  await assert.rejects(applyEdits(project,['search.js'],[edit('search.js',revised)]),/草稿/);
  await assert.rejects(inspectDraft(proposals,id,project,[],'other'),/基线/);
  await assert.rejects(prepareDraft(proposals,id,project,['search.js']),/授权/);
  assert.deepEqual(await prepareDraft(proposals,id,project,[]),{directory,baseline});
  assert.deepEqual((await inspect()).files,[]);
});

test('a whole-file batch validates every input before writing and supports authorized nested additions',async context=>{
  const {project,original,revised,start}=await fixture(context);
  const {directory,apply,inspect,adopt}=await start(['search.js','src/new.js','docs/note.md']);
  const before=await inspect();
  for(const bad of [edit('search.js','second'),edit('search.test.cjs','test'),edit('other.js','extra'),
    edit('src/new.js',null),edit('src/new.js','\ud800'),edit('src/new.js','ok\0binary'),
    edit('src/new.js','超'.repeat(400000)),edit('src/new.js','-----BEGIN PRIVATE KEY-----'),
    {...edit('src/new.js','text'),mode:0o777}]) {
    await assert.rejects(apply([edit('search.js',revised),bad]));
    assert.equal(await read(directory,'search.js'),original);
  }
  assert.deepEqual(await inspect(),before);
  assert.deepEqual(await apply([edit('search.js',original),edit('src\\new.js','original\n'),edit('docs/note.md','首稿')]),
    ['docs/note.md','src/new.js']);
  assert.deepEqual(await apply([edit('src/new.js','修订\r\n')]),['src/new.js']);
  const changed=await inspect();
  assert.deepEqual(changed.files,['docs/note.md','src/new.js']);
  await assert.rejects(read(project,'src/new.js'),{code:'ENOENT'});
  assert.deepEqual(await adopt(changed.reviewKey),changed.files);
  assert.equal(await read(project,'src/new.js'),'修订\r\n');
  assert.equal(await read(project,'docs/note.md'),'首稿');
});

test('hard links, directory junctions and replacement draft directories cannot redirect goal writes',async context=>{
  const {root,project,original,revised,start}=await fixture(context);
  const {directory,inspect,apply}=await start(['search.js','src/other.js']);
  const outside=path.join(root,'other');
  await fs.mkdir(outside);
  await write(outside,'other.js','outside');
  await fs.symlink(outside,path.join(directory,'src'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(apply([edit('src/other.js','not allowed')]),/链接|重定向/);
  await fs.unlink(path.join(directory,'src'));
  await fs.link(path.join(directory,'search.js'),path.join(outside,'linked.js'));
  await assert.rejects(apply([edit('search.js',revised)]),/硬链接/);
  assert.equal(await read(outside,'linked.js'),original);
  assert.equal(await read(outside,'other.js'),'outside');
  await fs.unlink(path.join(outside,'linked.js'));
  const parked=path.join(root,'parked');
  await fs.rename(directory,parked);
  await fs.cp(parked,directory,{recursive:true});
  await assert.rejects(inspect(),/替换/);
  await assert.rejects(apply([edit('search.js',revised)]),/替换/);
  assert.equal(await read(project,'search.js'),original);
});

test('inspection rejects out-of-scope, hidden, deleted, non-text and permission changes',async context=>{
  const {start,original}=await fixture(context);
  const {directory,inspect}=await start();
  await write(directory,'.ignored.txt','extra');
  await assert.rejects(inspect(),/路径/);
  await fs.unlink(path.join(directory,'.ignored.txt'));
  await fs.mkdir(path.join(directory,'empty'));
  await assert.rejects(inspect(),/范围外目录/);
  await fs.rmdir(path.join(directory,'empty'));
  await write(directory,'other.js','extra');
  await assert.rejects(inspect(),/越界/);
  await fs.unlink(path.join(directory,'other.js'));
  const source=path.join(directory,'search.js');
  await fs.unlink(source);
  await assert.rejects(inspect(),/删除/);
  await write(directory,'search.js',Buffer.from([0xff,0xee]));
  await assert.rejects(inspect(),/UTF-8/);
  await write(directory,'search.js',original);
  await fs.chmod(source,0o444);
  try {await assert.rejects(inspect(),/权限/);}
  finally {await fs.chmod(source,0o644);}
  const tests=await read(directory,'search.test.cjs');
  await fs.rename(path.join(directory,'search.test.cjs'),path.join(path.dirname(directory),'prior.cjs'));
  await write(directory,'search.test.cjs',tests);
  await assert.rejects(inspect(),/保护/);
});

test('managed project drift invalidates both pending edits and adoption even when a different file changed',async context=>{
  const {project,start,original,revised}=await fixture(context);
  const {directory,inspect,apply,adopt}=await start();
  await apply([edit('search.js',revised)]);
  const reviewed=await inspect();
  await write(directory,'search.js',revised+'\n');
  await assert.rejects(adopt(reviewed.reviewKey),/版本/);
  const latest=await inspect();
  await write(project,'index.html','用户编辑');
  await assert.rejects(inspect(),/原项目/);
  await assert.rejects(apply([edit('search.js',original)]),/原项目/);
  await assert.rejects(adopt(latest.reviewKey),/原项目/);
  assert.equal(await read(project,'search.js'),original);
  assert.equal(await read(project,'index.html'),'用户编辑');
});

test('failed installation of the second file rolls back both draft editing and adoption',async context=>{
  const {project,original,revised,start}=await fixture(context);
  const {directory,inspect,apply,adopt}=await start(['index.html','search.js']);
  const page=await read(project,'index.html');
  const changes=[edit('index.html','<p>新页面</p>'),edit('search.js',revised)];
  const link=fs.link;
  let blocked=directory;
  context.mock.method(fs,'link',async(from,to)=>{
    if(blocked && to===path.join(blocked,'search.js') && from.endsWith('.new')) throw new Error('模拟安装失败');
    return link(from,to);
  });
  await assert.rejects(apply(changes),/模拟安装失败/);
  assert.equal(await read(directory,'index.html'),page);
  assert.equal(await read(directory,'search.js'),original);
  assert.deepEqual((await inspect()).files,[]);
  blocked=null;
  assert.deepEqual(await apply(changes),['index.html','search.js']);
  blocked=project;
  await assert.rejects(adopt((await inspect()).reviewKey),/模拟安装失败/);
  assert.equal(await read(project,'index.html'),page);
  assert.equal(await read(project,'search.js'),original);
  assert.equal(await read(directory,'search.js'),revised);
});

test('concurrent changes to test evidence during adoption roll back only goal files',async context=>{
  const {project,original,revised,start}=await fixture(context);
  const {inspect,apply,adopt}=await start();
  await apply([edit('search.js',revised)]);
  const review=await inspect();
  const link=fs.link;
  context.mock.method(fs,'link',async(from,to)=>{
    await link(from,to);
    if(to===path.join(project,'search.js') && from.endsWith('.new')) await write(project,'search.test.cjs','用户修改');
  });
  await assert.rejects(adopt(review.reviewKey),/变化|改动/);
  assert.equal(await read(project,'search.test.cjs'),'用户修改');
  assert.equal(await read(project,'search.js'),original);
});

test('only explicit Node test files from the original npm manifest run and a failing process keeps its receipt',async context=>{
  const {project,start,commands}=await fixture(context);
  await fs.copyFile(path.join(project,'search.test.cjs'),path.join(project,'proof.cjs'));
  const scripts={test:'node --test ./proof.cjs','test:extra':'node --test proof.cjs && exit 0',start:'node ./boot.js',
    check:'node --test proof.cjs',precheck:'node setup.js',verify:'node --test missing.cjs'};
  await write(project,'package.json',JSON.stringify({scripts}));
  await assert.rejects(start(['proof.cjs']),/测试输入/);
  await assert.rejects(start(['boot.js']),/脚本/);
  const {directory,apply}=await start();
  for(const id of ['npm:test:extra','npm:check','npm:verify','npm:start','node:test'])
    await assert.rejects(testDraft(commands,directory,id),/测试|清单/);
  await apply([edit('search.js','module.exports={};')]);
  const result=await testDraft(commands,directory,'npm:test');
  assert.equal(isTestProcessResult(result),true);
  assert.equal(result.state,'failed');
  assert.notEqual(result.exitCode,0);
  assert.match(result.command,/--test-isolation=none.*proof\.cjs/);
  await write(directory,'proof.cjs','');
  await assert.rejects(testDraft(commands,directory,'npm:test'),/越界/);
});

test('automatic discovery cannot silently omit a test excluded from development copies',async context=>{
  const {project,commands,start}=await fixture(context);
  await write(project,'.hidden.test.cjs','throw new Error("must not be omitted");');
  const {directory}=await start([]);
  const launch=context.mock.method(commands,'runNamedTest',()=>assert.fail('不能启动缺少输入的测试'));
  await assert.rejects(testDraft(commands,directory,'node:test'),/测试清单不一致/);
  assert.equal(launch.mock.callCount(),0);
});

test('cancelled tests do not start and a fabricated pass is rejected',async context=>{
  const {commands,start}=await fixture(context);
  const {directory}=await start([]);
  const launch=context.mock.method(commands,'runNamedTest',async()=>({state:'passed',exitCode:0,project:directory,scriptId:'node:test'}));
  await assert.rejects(testDraft(commands,directory,'node:test',AbortSignal.abort()),{name:'AbortError'});
  assert.equal(launch.mock.callCount(),0);
  await assert.rejects(testDraft(commands,directory,'node:test'),/真实测试进程/);
  assert.equal(launch.mock.callCount(),1);
});
