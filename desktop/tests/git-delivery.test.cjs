'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {createHash}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const {GitDelivery}=require('../core/git-delivery.cjs');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');

const execute=promisify(execFile);
const hash=value=>value===null?null:createHash('sha256').update(value).digest('hex');
const change=(file,before,after)=>({file,before:hash(before),after:hash(after)});
const git=(root,...args)=>execute('git',['--no-optional-locks','-c','core.quotepath=false','-C',root,...args],{windowsHide:true,encoding:'utf8'}).then(r=>r.stdout);

async function fixture(t,initial) {
  const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'agentdeck-git-test-'));
  t.after(async()=>{
    const checked=await fs.realpath(root);
    assert.equal(path.dirname(checked),temp);
    assert.match(path.basename(checked),/^agentdeck-git-test-[\w-]+$/);
    await fs.rm(checked,{recursive:true,force:true,maxRetries:3,retryDelay:60});
  });
  const project=path.join(root,'中文 样例'),remote=path.join(root,'remote.git');
  await Promise.all([fs.mkdir(project),fs.mkdir(remote)]);
  await git(project,'init','-b','main');
  await git(project,'config','user.name','AgentDeck test');
  await git(project,'config','user.email','agentdeck-fixture@example.invalid');
  await git(project,'config','commit.gpgsign','false');
  await git(project,'config','core.autocrlf','false');
  if (initial) {
    for (const [name,body] of Object.entries(initial)) await fs.writeFile(path.join(project,name),body);
    await git(project,'add','--',...Object.keys(initial));
    await git(project,'commit','-m','fixture baseline');
  }
  await git(remote,'init','--bare','-b','main');
  await git(project,'remote','add','origin',remote);
  return {project,remote,delivery:new GitDelivery()};
}

test('selected changes commit on a task branch while the working files and real index stay byte-for-byte intact',async t=>{
  const {project,remote,delivery}=await fixture(t,{'search.js':'old\n','remove.txt':'obsolete\n','staged.txt':'stage base\n','own.txt':'user base\n','unselected.txt':'also old\n'});
  const write=(name,value)=>fs.writeFile(path.join(project,name),value);
  const base=(await git(project,'rev-parse','HEAD')).trim();
  await write('search.js','new\n');
  await write('staged.txt','independent stage\n');
  await git(project,'add','--','staged.txt');
  await write('own.txt','independent save\n');
  await write('新 文档.txt','new file\n');
  await write('unselected.txt','also changed\n');
  await fs.unlink(path.join(project,'remove.txt'));
  const actualIndex=await fs.readFile(path.join(project,'.git','index'));
  const input={project,taskId:'run-A',files:['search.js','remove.txt','新 文档.txt'],changes:[
    change('search.js','old\n','new\n'),change('remove.txt','obsolete\n',null),change('新 文档.txt',null,'new file\n'),change('unselected.txt','also old\n','also changed\n'),
  ]};
  const preview=await delivery.preview(input);
  assert.equal(preview.state,'ready');
  assert.match(preview.diff,/-old\n\+new/);
  assert.match(preview.diff,/新 文档/);
  assert.doesNotMatch(preview.diff,/staged\.txt|own\.txt|unselected\.txt/);
  assert.deepEqual(await fs.readFile(path.join(project,'.git','index')),actualIndex);
  const receipt=await delivery.commit({...input,reviewKey:preview.reviewKey,message:'交付搜索'});
  assert.equal((await git(project,'rev-parse','HEAD')).trim(),base);
  assert.equal(receipt.baseCommit,base);
  assert.equal(receipt.baseBranch,'main');
  assert.match(receipt.branch,/^agentdeck\//);
  assert.deepEqual(receipt.files,input.files);
  assert.deepEqual((await git(project,'diff-tree','--no-commit-id','--name-only','-r',receipt.commit)).trim().split('\n'),['remove.txt','search.js','新 文档.txt']);
  assert.deepEqual(receipt,await delivery.commit({...input,reviewKey:preview.reviewKey,message:'交付搜索'}));
  assert.equal(await fs.readFile(path.join(project,'own.txt'),'utf8'),'independent save\n');
  assert.equal(await fs.readFile(path.join(project,'unselected.txt'),'utf8'),'also changed\n');
  assert.deepEqual(await fs.readFile(path.join(project,'.git','index')),actualIndex);
  const result=await delivery.push({project,receipt,remote:'origin'});
  assert.equal(result.remote,'origin');
  assert.equal((await git(remote,'rev-parse',receipt.branch)).trim(),receipt.commit);
  assert.deepEqual(await fs.readFile(path.join(project,'.git','index')),actualIndex);
});

test('same-file pre-existing edits, staged edits, and stale previews are kept apart from a clean selectable file',async t=>{
  const {project,delivery}=await fixture(t,{'prior.js':'git\n','staged.js':'git\n','valid.js':'A\n'});
  await fs.writeFile(path.join(project,'prior.js'),'previous work with task edit\n');
  await fs.writeFile(path.join(project,'staged.js'),'user staged\n');
  await git(project,'add','--','staged.js');
  await fs.writeFile(path.join(project,'staged.js'),'after task\n');
  await fs.writeFile(path.join(project,'valid.js'),'B\n');
  const input={project,taskId:'run-B',changes:[change('prior.js','previous work\n','previous work with task edit\n'),change('staged.js','git\n','after task\n'),change('valid.js','A\n','B\n')]};
  const preview=await delivery.preview(input);
  assert.deepEqual(preview.selectedFiles,['valid.js']);
  assert.match(preview.files[0].reason,/开始时已/);
  assert.match(preview.files[1].reason,/暂存区/);
  const blocked=await delivery.preview({...input,files:['prior.js']});
  assert.equal(blocked.state,'blocked');
  await fs.writeFile(path.join(project,'valid.js'),'concurrent edit\n');
  await assert.rejects(delivery.commit({...input,files:['valid.js'],reviewKey:preview.reviewKey,message:'stale'}),/取消选择|重新预览/);
  assert.equal((await git(project,'for-each-ref','--format=%(refname)','refs/heads/agentdeck')).trim(),'');
  assert.equal(await fs.readFile(path.join(project,'valid.js'),'utf8'),'concurrent edit\n');
});

test('a project in a linked worktree uses canonical Git line endings and updates the shared task branch',async t=>{
  const {project,delivery}=await fixture(t,{'.gitattributes':'*.js text eol=crlf\n','search.js':'old\n'});
  const linked=path.join(path.dirname(project),'linked worktree');
  await git(project,'worktree','add','-b','linked',linked);
  assert.equal(await fs.readFile(path.join(linked,'search.js'),'utf8'),'old\r\n');
  await fs.writeFile(path.join(linked,'search.js'),'new\r\n');
  const input={project:linked,taskId:'linked',changes:[change('search.js','old\r\n','new\r\n')]};
  const preview=await delivery.preview(input);
  assert.match(preview.diff,/-old\n\+new/);
  const receipt=await delivery.commit({...input,reviewKey:preview.reviewKey,message:'line endings'});
  assert.equal(await git(project,'show',receipt.commit+':search.js'),'new\n');
  assert.equal(receipt.baseBranch,'linked');
  assert.equal(await fs.readFile(path.join(linked,'search.js'),'utf8'),'new\r\n');
});

test('first commit in an unborn checkout can be reviewed and written without staging other files',async t=>{
  const {project,delivery}=await fixture(t,null);
  await fs.writeFile(path.join(project,'start.txt'),'first\n');
  const input={project,taskId:'new repo',changes:[change('start.txt',null,'first\n')]};
  const preview=await delivery.preview(input);
  assert.equal(preview.state,'ready');
  const receipt=await delivery.commit({...input,reviewKey:preview.reviewKey,message:'first commit'});
  assert.equal(receipt.baseCommit,'');
  assert.equal(await git(project,'show',receipt.commit+':start.txt'),'first\n');
  await assert.rejects(fs.stat(path.join(project,'.git','index')),{code:'ENOENT'});
});

test('local remote plus fake GitHub CLI gets one explicit draft and matches check status to the exact commit',async t=>{
  const {project,delivery}=await fixture(t,{'file.txt':'before\n'});
  await fs.writeFile(path.join(project,'file.txt'),'after\n');
  const input={project,taskId:'draft',changes:[change('file.txt','before\n','after\n')]};
  const preview=await delivery.preview(input),committed=await delivery.commit({...input,reviewKey:preview.reviewKey,message:'change'});
  const receipt=await delivery.push({project,receipt:committed,remote:'origin'});
  delivery.ghContext=async()=>({root:project,repository:'github.com/fixture/sample'});
  const commands=[];
  delivery.ghCommand=async (_root,args,options)=>{
    commands.push({args,options});
    const url='https://github.com/fixture/sample/pull/7';
    if (args[1]==='create') return {stdout:Buffer.from(url+'\n')};
    if (commands.length===1) return {stdout:Buffer.from('[]')};
    const row={url,number:7,state:'OPEN',isDraft:true,headRefName:receipt.branch,baseRefName:'main',statusCheckRollup:[{name:'test',conclusion:'SUCCESS'}]};
    return {stdout:Buffer.from(JSON.stringify([{...row,headRefOid:receipt.baseCommit},{...row,headRefOid:receipt.commit}]))};
  };
  const pr=await delivery.pullRequest({project,receipt,remote:'origin',title:'修改试用文件'});
  assert.equal(pr.pr.number,7);
  assert.equal(pr.pr.isDraft,true);
  assert.deepEqual(pr.pr.checks,[{name:'test',state:'SUCCESS'}]);
  assert.ok(commands[1].args.includes('--draft'));
  assert.equal(commands[1].args.at(-1),'-');
  assert.match(commands[1].options.input,new RegExp(receipt.commit));
  await delivery.pullRequest({project,receipt:pr,remote:'origin',title:'修改试用文件'});
  assert.equal(commands.filter(item=>item.args[1]==='create').length,1);
});

test('engine delivery reports real task bytes and verification, then reopens its saved Git commit',async t=>{
  const {project,delivery}=await fixture(t,{'search.js':'old\n','manual.txt':'base\n','staged.txt':'base\n'});
  await fs.writeFile(path.join(project,'manual.txt'),'manual before task\n');
  await fs.writeFile(path.join(project,'staged.txt'),'own stage\n');
  await git(project,'add','--','staged.txt');
  const indexFile=path.join(project,'.git','index'),index=await fs.readFile(indexFile);
  const db=path.join(path.dirname(project),'workspace.sqlite'),store=new Store(db);
  const engine=new Engine(store,{runStep:async ({project:cwd})=>{
    await fs.writeFile(path.join(cwd,'search.js'),'new reviewed text\n');
    return {text:'实际已交付。',files:['search.js']};
  }});
  engine.gitDelivery=delivery;
  try {
    await engine.setProject(project);
    const ref=await engine.send({text:'@开发工程师 比对并改写搜索提示，独立完成，禁止二次委派。',
      acceptance:{path:'search.js',contains:'new reviewed text',freshness:'changed'}});
    const {run}=engine.resolve(ref);
    for (let i=0;i<300 && (['queued','running'].includes(run.state) || engine.active.has(ref.runId));i++) await delay(10);
    assert.equal(run.state,'completed',run.error);
    assert.deepEqual(run.taskChanges,[change('search.js','old\n','new reviewed text\n')]);
    const options={...ref,files:['search.js']},preview=await engine.gitDeliveryPreview(options);
    assert.equal(preview.state,'ready',preview.reason);
    assert.equal(preview.evidence[0].state,'passed');
    const receipt=await engine.gitDeliveryAction('commit',{...options,reviewKey:preview.reviewKey,message:'搜索结果提示'});
    assert.deepEqual(receipt.evidence,preview.evidence);
    assert.equal(await git(project,'show',receipt.commit+':search.js'),'new reviewed text\n');
    assert.equal(await git(project,'show',receipt.commit+':manual.txt'),'base\n');
    assert.equal(await fs.readFile(path.join(project,'manual.txt'),'utf8'),'manual before task\n');
    assert.deepEqual(await fs.readFile(indexFile),index);
    const restarted=new Store(db);
    try {assert.deepEqual(restarted.threads.get(ref.threadId).runs[0].gitDelivery,JSON.parse(JSON.stringify(receipt)));}
    finally {restarted.close();}
  } finally {await engine.stop();store.close();}
});
