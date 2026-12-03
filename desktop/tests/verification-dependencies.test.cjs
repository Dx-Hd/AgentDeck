'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {copyInstalledDependencies}=require('../core/verification-dependencies.cjs');

async function fixture(t) {
  const parent=await fs.mkdtemp(path.join(os.tmpdir(),'ad-deps-'));
  const original=path.join(parent,'original'),scratch=path.join(parent,'merged');
  await Promise.all([fs.mkdir(original),fs.mkdir(scratch)]);
  t.after(async()=>{if(path.dirname(parent)===os.tmpdir() && path.basename(parent).startsWith('ad-deps-')) await fs.rm(parent,{recursive:true,force:true,maxRetries:3,retryDelay:100});});
  return {parent,original,scratch};
}

test('a real npm test imports installed ESM and a linked workspace in the disposable copy and cannot modify the original cache',async t=>{
  const {original,scratch}=await fixture(t);
  for(const root of [original,scratch]) {
    const workspace=path.join(root,'packages','library');
    await fs.mkdir(workspace,{recursive:true});
    await fs.writeFile(path.join(root,'package.json'),JSON.stringify({name:'app',scripts:{test:'node check.mjs'}}));
    await fs.writeFile(path.join(root,'check.mjs'),[
      "import {title} from 'local-esm';",
      "import {answer} from 'workspace-library';",
      "import {writeFile} from 'node:fs/promises';",
      "if(title!=='from dependency' || answer!==42) process.exit(2);",
      "await writeFile('node_modules/local-esm/cache','private change');",
      "console.log('BARE_ESM_AND_WORKSPACE_OK');",
    ].join('\n'));
    await fs.writeFile(path.join(workspace,'package.json'),JSON.stringify({name:'workspace-library',type:'module',exports:'./index.js'}));
    await fs.writeFile(path.join(workspace,'index.js'),"export {answer} from 'nested';");
  }
  const deps=path.join(original,'node_modules'),esm=path.join(deps,'local-esm'),workspace=path.join(original,'packages','library');
  const nested=path.join(workspace,'node_modules','nested');
  for(const [dir,name,source] of [[esm,'local-esm',"export const title='from dependency';"],[nested,'nested','export const answer=42;']]) {
    await fs.mkdir(dir,{recursive:true});
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({name,type:'module',exports:'./index.js'}));
    await fs.writeFile(path.join(dir,'index.js'),source);
  }
  await fs.writeFile(path.join(esm,'cache'),'untouched');
  await fs.symlink(workspace,path.join(deps,'workspace-library'),process.platform==='win32'?'junction':'dir');
  const commands=new ProjectCommands();
  t.after(()=>commands.close());
  const before=await commands.runTest(scratch,'npm:test');
  assert.equal(before.state,'failed');assert.match(before.log,/ERR_MODULE_NOT_FOUND/);
  const initial=await fs.stat(path.join(esm,'cache'));
  const copied=await copyInstalledDependencies(original,scratch);
  assert.deepEqual(copied,{files:5,links:1});
  assert.equal(await fs.realpath(path.join(scratch,'node_modules','workspace-library')),await fs.realpath(path.join(scratch,'packages','library')));
  const after=await commands.runTest(scratch,'npm:test');
  assert.equal(after.exitCode,0,after.log);assert.match(after.log,/BARE_ESM_AND_WORKSPACE_OK/);
  assert.equal(await fs.readFile(path.join(scratch,'node_modules','local-esm','cache'),'utf8'),'private change');
  assert.equal(await fs.readFile(path.join(esm,'cache'),'utf8'),'untouched');
  assert.equal((await fs.stat(path.join(esm,'cache'))).mtimeMs,initial.mtimeMs);
});

test('an externally linked dependency never takes the temporary test into another project',async t=>{
  const {parent,original,scratch}=await fixture(t);
  const external=path.join(parent,'other-project'),deps=path.join(original,'node_modules');
  await Promise.all([fs.mkdir(external),fs.mkdir(deps)]);
  await fs.symlink(external,path.join(deps,'outside'),process.platform==='win32'?'junction':'dir');
  await assert.rejects(copyInstalledDependencies(original,scratch),/指向项目外/);
  await assert.rejects(fs.lstat(path.join(scratch,'node_modules','outside')),{code:'ENOENT'});
  await assert.rejects(copyInstalledDependencies(original,original),/必须独立/);
});
