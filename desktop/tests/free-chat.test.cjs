'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {FreeChat}=require('../core/free-chat.cjs');
const {plannerPrompt}=require('../core/planning.cjs');
const {createAccounts}=require('../core/agy-accounts.cjs');

async function fixture(t){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-free-test-'));
  const store=new Store(path.join(root,'test.sqlite'));
  const requests=[];
  const adapters={
    listModels:async()=>({models:[{id:'test'},{id:'paid',paid:true}]}),
    runStep:async o=>{
      o.beforePrompt({model:o.role.model});
      requests.push(o);
      return {text:'reply-'+requests.length};
    }
  };
  const engine=new Engine(store,adapters);
  engine.tools=[{id:'codex',available:true,name:'Codex'}];
  const free=new FreeChat(engine);
  t.after(async()=>{await free.close();await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true});});
  const {ticket}=await free.options({provider:'codex'});
  async function talk(text,id,model='test'){
    const chat=free.start({text,id,ticket,model});
    await free.jobs.get(chat.id).done;
    return free.read(chat.id);
  }
  return {root,engine,store,free,requests,talk,ticket};
}

test('projectless chat stays outside the team queue and hands off exactly once',async t=>{
  const {root,engine,store,talk,requests}=await fixture(t);
  const first=await talk('@开发工程师 只讨论');
  const second=await talk('继续',first.id);
  assert.equal(requests.length,2);
  assert.equal(requests[0].role.access,'read');
  assert.notEqual(requests[0].project,root);
  assert.match(requests[1].prompt,/reply-1/);
  assert.equal(store.db.prepare('SELECT count(*) n FROM threads').get().n,0);
  const restored=new FreeChat(engine);
  assert.equal(restored.read(first.id).messages.length,2);
  const input={id:first.id,updated:second.updated,project:root,goal:'开发一个主题选择器'};
  await assert.rejects(restored.convert(input),/目标项目/);
  await engine.setProject(root);
  let count=0;
  engine.enqueue=()=>count++;
  const result=await restored.convert(input);
  const thread=store.threads.get(result.threadId),run=thread.runs[0];
  assert.deepEqual(run.mentions,[]);
  assert.match(plannerPrompt(thread,run,run.steps[0]),/reply-2/);
  const again=await restored.convert({...input,goal:'',updated:restored.read(first.id).updated});
  assert.equal(result.threadId,again.threadId);
  assert.equal(count,1);
});

test('conversion preview leaves the active project untouched and dispatches the confirmed goal and context once',async t=>{
  const {root,engine,store,free,talk}=await fixture(t);
  const first=path.join(root,'first','app'),second=path.join(root,'second','app');
  for(const dir of [first,second])await fs.mkdir(dir,{recursive:true});
  const current=await engine.setProject(first);
  const chat=await talk('讨论搜索提示');
  const ref={id:chat.id,updated:chat.updated};
  const empty=free.previewConversion(ref);
  assert.equal(empty.project,'');
  assert.equal(empty.ticket,undefined);
  assert.throws(()=>free.previewConversion({...ref,project:second}),/工作台列表/);
  const target=await fs.realpath(second);
  const cancelled=free.previewConversion(ref,target);
  free.cancelConversion(cancelled.ticket);
  await assert.rejects(free.convert({...ref,project:target,ticket:cancelled.ticket,goal:'已取消'},()=>assert.fail('cancel switched project')),/任务草稿/);
  const {project,ticket,context}=free.previewConversion(ref,target);
  free.cancelConversion(cancelled.ticket);
  assert.equal(project,target);
  assert.equal(engine.project,current);
  assert.deepEqual(store.selectedProjects,[current]);
  assert.equal(store.threads.size,0);
  let switches=0;
  const select=(dir,listedOnly)=>{
    switches++;
    return engine.setProject(dir,{listedOnly});
  };
  const input={...ref,project,ticket,goal:'只读分析搜索页面，不修改文件。',acceptance:{replyContains:'结论'}};
  await assert.rejects(free.convert({...input,project:current},select),/任务草稿/);
  await assert.rejects(free.convert({...input,goal:'  '},select),/任务目标/);
  assert.equal(switches,0);
  engine.enqueue=()=>{};
  const submitted=free.convert(input,select);
  await assert.rejects(free.convert(input,select),/等待当前操作/);
  const result=await submitted;
  const thread=store.threads.get(result.threadId),run=thread.runs[0];
  assert.equal(thread.project,target);
  assert.equal(engine.project,target);
  assert.equal(run.prompt,input.goal);
  assert.equal(run.reviewOnly,true);
  assert.equal(run.acceptance.replyContains,'结论');
  assert.deepEqual(JSON.parse(run.chatContext),context);
  assert.equal(free.read(chat.id).project,'');
  await assert.rejects(free.convert(input,select),/任务草稿/);
  const again={...input,updated:free.read(chat.id).updated};
  const repeated=free.previewConversion(again);
  const existing=await free.convert({...again,ticket:repeated.ticket},select);
  assert.equal(existing.threadId,result.threadId);
  assert.equal(store.threads.size,1);
  assert.equal(switches,1);
});

test('conversion refuses stale previews after directory replacement or an intervening change to the conversation or team',async t=>{
  const {root,engine,store,free,talk}=await fixture(t);
  const dir=path.join(root,'project');
  await fs.mkdir(dir);
  const project=await engine.setProject(dir);
  const chat=await talk('说明项目用途');
  const ref={id:chat.id,updated:chat.updated,project,goal:'总结说明'};
  const select=(dir,listedOnly)=>engine.setProject(dir,{listedOnly});
  const preview=()=>({...ref,ticket:free.previewConversion(ref).ticket});
  const replaced=preview();
  await fs.rename(project,path.join(root,'moved'));
  await fs.mkdir(project);
  await assert.rejects(free.convert(replaced,select),/目录.*变化/);
  const pending=preview();
  await assert.rejects(free.convert(pending,async (...args)=>{
    const selected=await select(...args);
    store.roles=store.roles.map(r=>r.id==='developer'?{...r,access:'read'}:r);
    return selected;
  }),/团队配置已变化/);
  const stale=preview();
  await talk('换一个问题',chat.id);
  await assert.rejects(free.convert(stale,select),/最新回复|对话.*已变化/);
  assert.equal(store.threads.size,0);
});

test('blocked models and stopped turns cannot silently enter later context',async t=>{
  const {engine,free,talk,requests,ticket}=await fixture(t);
  const bad=await talk('blocked','','paid');
  assert.equal(bad.messages[0].status,'failed');
  assert.equal(requests.length,0);
  const next=await talk('ok',bad.id);
  assert.doesNotMatch(requests[0].prompt,/blocked/);
  const job=free.start({text:'stop',ticket,id:next.id,model:'test'});
  const live=free.jobs.get(job.id);
  live.ctrl.abort();await live.done;
  assert.equal(free.read(job.id).messages.at(-1).status,'stopped');
  assert.equal(engine.active.size,0);
});

test('explicit chat account is independent of team selection and fails closed after identity change',async()=>{
  const id=require('crypto').randomUUID();
  const cfg={rows:[{id:'local'},{id,fingerprint:'b'}],bindings:{},selected:'local'};
  let current='b';
  const m=createAccounts({settings:new Map([['agyAccountsV1',cfg]])},os.tmpdir(),{
    identity:async(_,p)=>({fingerprint:p.id==='local'?'a':current})
  });
  const ask=()=>m.dispatch({chatAccount:{id,fingerprint:'b'}},async({agyProfile:p})=>{
    assert.equal(p.id,id);
    await p.validate('agy');
  });
  await ask();current='a';
  await assert.rejects(ask(),/身份/);
  assert.equal(cfg.selected,'local');
  assert.equal((await m.chatAccounts('agy'))[1].unavailable,true);
});

test('re-login keeps the original isolated directory, account and binding even on cancel',async t=>{
  const id=require('crypto').randomUUID();
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-login-test-'));
  const cfg={rows:[{id:'local'},{id,fingerprint:'b'}],bindings:{design:id},selected:'local'};
  const engine={catalogs:new Map(),hasActiveWork:()=>false};
  let home,signed=false;
  const m=createAccounts({settings:new Map([['agyAccountsV1',cfg]])},root,{
    identity:async()=>signed?{fingerprint:'b'}:null,
    beginLogin(_,p){
      home=p.home;
      return {link:Promise.resolve('https://accounts.google.com/'),child:{exitCode:null},stop(){},
        done:Promise.resolve(),submit:async()=>{signed=true;return {ok:true};}};
    }
  });
  await m.action(engine,'agy',{op:'add',id});
  assert.equal(path.basename(home),id);
  t.after(async()=>{m.close();await fs.rm(home,{recursive:true,force:true});await fs.rm(root,{recursive:true,force:true});});
  await fs.writeFile(path.join(home,'test.txt'),'keep');
  await m.action(engine,'agy',{op:'cancel'});
  await m.action(engine,'agy',{op:'add',id});
  await m.action(engine,'agy',{op:'finish',code:'4/fake-example-123'});
  assert.equal(signed,true);
  assert.equal(await fs.readFile(path.join(home,'test.txt'),'utf8'),'keep');
  assert.equal(cfg.bindings.design,id);
});

test('converted task runs the team engine with a copy of the conversation',async t=>{
  const {root,engine,talk,free,store}=await fixture(t);
  const chat=await talk('设计一个主题菜单');
  await engine.setProject(root);
  let observed='';
  engine.adapters.runStep=async o=>{
    observed=o.prompt;
    return {text:JSON.stringify({reply:'收到',tasks:[]})};
  };
  const result=await free.convert({id:chat.id,updated:chat.updated,project:root,goal:'先给出建议，先不动代码'});
  const run=store.threads.get(result.threadId).runs[0];
  for(let i=0;i<100&&['running','queued'].includes(run.state);i++)await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(run.state,'completed',run.error);
  assert.match(observed,/设计一个主题菜单/);
  assert.match(observed,/reply-1/);
});

test('free chat supports project binding, read/write access, rename and delete',async t=>{
  const {root,engine,store,free,requests,ticket}=await fixture(t);
  const projectDir=path.join(root,'proj-a');
  await fs.mkdir(projectDir,{recursive:true});
  engine.tools=[{id:'codex',available:true,name:'Codex',access:['read','write']}];
  engine.adapters.runStep=async o=>{
    o.beforePrompt({model:o.role.model});
    requests.push(o);
    if(o.role.access==='write') return {text:'updated file',files:['README.md']};
    return {text:'read-only reply'};
  };
  const chat1=free.start({text:'看看项目',ticket,model:'test',project:projectDir,access:'read'});
  await free.jobs.get(chat1.id).done;
  assert.equal(requests[0].project,path.resolve(projectDir));
  assert.equal(requests[0].role.access,'read');
  assert.match(requests[0].prompt,/严禁修改/);
  assert.equal(free.list().find(item=>item.id===chat1.id).project,path.resolve(projectDir));

  const chat2=free.start({id:chat1.id,text:'改一下 README',ticket,model:'test',project:projectDir,access:'write'});
  await free.jobs.get(chat2.id).done;
  assert.equal(requests[1].role.access,'write');
  assert.match(requests[1].prompt,/直接修改/);
  const loaded=free.read(chat1.id);
  assert.deepEqual(loaded.messages.at(-1).files,['README.md']);
  assert.equal(loaded.messages.at(-1).access,'write');

  const renamed=free.rename(chat1.id,'项目 A 讨论');
  assert.equal(renamed.title,'项目 A 讨论');
  assert.equal(free.list().find(item=>item.id===chat1.id).title,'项目 A 讨论');

  const unbound=free.setProject(chat1.id,'');
  assert.equal(unbound.project,'');
  assert.equal(free.list().find(item=>item.id===chat1.id).project,'');

  free.remove(chat1.id);
  assert.equal(free.list().some(item=>item.id===chat1.id),false);
  assert.equal(store.db.prepare('SELECT count(*) n FROM free_chats').get().n,0);
});

test('free chat resolves project files safely, previews diffs/files, and syncs with HistorySearchIndex',async t=>{
  const {execFileSync}=require('node:child_process');
  const {HistorySearchIndex}=require('../core/history-search-index.cjs');
  const {root,engine,free,ticket}=await fixture(t);
  const projectDir=path.join(root,'proj-diff');
  const outsideFile=path.join(root,'secret.txt');
  await fs.mkdir(projectDir,{recursive:true});
  await fs.writeFile(outsideFile,'outside','utf8');
  const readmePath=path.join(projectDir,'README.md');
  await fs.writeFile(readmePath,'line 1\n','utf8');
  execFileSync('git',['init','-q',projectDir],{windowsHide:true});
  execFileSync('git',['config','user.email','test@example.com'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['config','user.name','Test'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['add','README.md'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['commit','-q','-m','init'],{cwd:projectDir,windowsHide:true});

  engine.tools=[{id:'codex',available:true,name:'Codex',access:['read','write']}];
  engine.adapters.runStep=async o=>{
    o.beforePrompt({model:o.role.model});
    await fs.writeFile(readmePath,'line 1\nline 2 changed\n','utf8');
    return {text:'已更新自由对话文档 UNIQUE_FREE_TOKEN',files:['README.md','notes.txt']};
  };
  await fs.writeFile(path.join(projectDir,'notes.txt'),'plain note body','utf8');

  const chat=free.start({text:'改一下文档',ticket,model:'test',project:projectDir,access:'write'});
  await free.jobs.get(chat.id).done;

  assert.equal(free.resolveProjectFile(chat.id,''),path.resolve(projectDir));
  assert.equal(free.resolveProjectFile(chat.id,'README.md'),path.resolve(readmePath));
  assert.throws(()=>free.resolveProjectFile(chat.id,'../secret.txt'),/当前关联项目内/);

  const diff=await free.fileDiff(chat.id,'README.md');
  assert.equal(diff.kind,'diff');
  assert.match(diff.content,/line 2 changed/);

  const preview=await free.fileDiff(chat.id,'notes.txt');
  assert.equal(preview.kind,'preview');
  assert.equal(preview.content,'plain note body');

  const chatNoProj=free.start({text:'无项目搜索词 NO_PROJ_TOKEN',ticket,model:'test'});
  await free.jobs.get(chatNoProj.id).done;

  const index=new HistorySearchIndex({database:path.join(root,'test.sqlite')});
  try {
    const byReply=index.query({query:'UNIQUE_FREE_TOKEN',kind:'reply'});
    assert.equal(byReply.total,1);
    assert.equal(byReply.results[0].scope,'free-chat');
    assert.equal(byReply.results[0].freeChatId,chat.id);
    assert.equal(byReply.results[0].project,path.resolve(projectDir));

    const byProj=index.query({query:'README.md',kind:'file',project:projectDir});
    assert.equal(byProj.total,1);
    assert.equal(byProj.results[0].freeChatId,chat.id);

    const byNoProj=index.query({query:'NO_PROJ_TOKEN',kind:'prompt'});
    assert.equal(byNoProj.total,1);
    assert.equal(byNoProj.results[0].freeChatId,chatNoProj.id);
    assert.equal(byNoProj.results[0].project,'');

    free.remove(chatNoProj.id);
    assert.equal(index.query({query:'NO_PROJ_TOKEN'}).total,0);
  } finally {
    index.close();
  }
});

test('free chat enforces project boundaries, junction escapes, relay locks and safe git diff',async t=>{
  const {execFileSync}=require('node:child_process');
  const fsSync=require('node:fs');
  const {projectTeamKey}=require('../core/project-team.cjs');
  const {root,engine,store,ticket}=await fixture(t);
  const dataDir=path.join(root,'data');
  const dataSub=path.join(dataDir,'sub');
  const projectDir=path.join(root,'proj-sec');
  const outsideDir=path.join(root,'outside');
  const removedDir=path.join(root,'proj-removed');
  const lockedDir=path.join(root,'proj-locked');
  await fs.mkdir(dataSub,{recursive:true});
  await fs.mkdir(projectDir,{recursive:true});
  await fs.mkdir(outsideDir,{recursive:true});
  await fs.mkdir(removedDir,{recursive:true});
  await fs.mkdir(lockedDir,{recursive:true});
  await fs.writeFile(path.join(outsideDir,'secret.txt'),'secret','utf8');
  const linkDir=path.join(projectDir,'escape');
  await fs.symlink(outsideDir,linkDir,'junction');

  const readmePath=path.join(projectDir,'README.md');
  await fs.writeFile(readmePath,'v1\n','utf8');
  execFileSync('git',['init','-q',projectDir],{windowsHide:true});
  execFileSync('git',['config','user.email','test@example.com'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['config','user.name','Test'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['add','README.md'],{cwd:projectDir,windowsHide:true});
  execFileSync('git',['commit','-q','-m','init'],{cwd:projectDir,windowsHide:true});
  const marker=path.join(root,'ext-diff-ran.txt');
  const evilScript=path.join(root,'evil-diff.cjs');
  await fs.writeFile(evilScript,`require('node:fs').writeFileSync(${JSON.stringify(marker)},'ran');\n`,'utf8');
  execFileSync('git',['config','diff.external',`"${process.execPath.replaceAll('\\','/')}" "${evilScript.replaceAll('\\','/')}"`],{cwd:projectDir,windowsHide:true});
  await fs.writeFile(readmePath,'v1\nv2\n','utf8');

  engine.tools=[{id:'codex',available:true,name:'Codex',access:['read','write']}];
  const secureFree=new FreeChat(engine,null,null,dataDir);
  t.after(async()=>{await secureFree.close();});
  const {ticket:secureTicket}=await secureFree.options({provider:'codex'});

  // 1) dataDir itself and subdirectories are rejected by start and setProject
  assert.throws(()=>secureFree.start({text:'bad',ticket:secureTicket,model:'test',project:dataDir,access:'read'}),/数据目录/);
  assert.throws(()=>secureFree.start({text:'bad',ticket:secureTicket,model:'test',project:dataSub,access:'read'}),/数据目录/);

  const baseChat=secureFree.start({text:'init',ticket:secureTicket,model:'test',project:projectDir,access:'read'});
  await secureFree.jobs.get(baseChat.id).done;
  assert.throws(()=>secureFree.setProject(baseChat.id,dataDir),/数据目录/);
  assert.throws(()=>secureFree.setProject(baseChat.id,dataSub),/数据目录/);

  // 2) Junction escaping outside project root is rejected by resolveProjectFile and fileDiff
  assert.throws(()=>secureFree.resolveProjectFile(baseChat.id,'escape/secret.txt'),/当前关联项目内/);
  await assert.rejects(()=>secureFree.fileDiff(baseChat.id,'escape/secret.txt'),/当前关联项目内/);

  // 3) Malicious git diff.external is never executed
  const diff=await secureFree.fileDiff(baseChat.id,'README.md');
  assert.equal(diff.kind,'diff');
  assert.match(diff.content,/v2/);
  assert.equal(fsSync.existsSync(marker),false);

  // 4) Removed project is rejected by start and setProject
  store.set('removedProjectsV1',[projectTeamKey(removedDir)]);
  assert.throws(()=>secureFree.start({text:'bad',ticket:secureTicket,model:'test',project:removedDir,access:'read'}),/移除/);
  assert.throws(()=>secureFree.setProject(baseChat.id,removedDir),/移除/);

  // 5) Relay-locked project rejects write-mode start
  const realLocked=fsSync.realpathSync(lockedDir);
  const relayRecord={id:'relay-test-1',root:realLocked,phase:'outbound'};
  store.db.prepare('INSERT INTO task_relay(id,root,phase,body) VALUES (?,?,?,?)')
    .run(relayRecord.id,relayRecord.root,relayRecord.phase,JSON.stringify(relayRecord));
  assert.throws(()=>secureFree.start({text:'write locked',ticket:secureTicket,model:'test',project:lockedDir,access:'write'}),/只读|交接|锁定/);
});

test('free chat archive preserves order, blocks active runs, syncs history search, and auto-unarchives on send',async t=>{
  const {HistorySearchIndex}=require('../core/history-search-index.cjs');
  const {root,engine,free,ticket}=await fixture(t);

  const first=free.start({text:'归档测试一 ARCHIVE_FREE_ONE',ticket,model:'test'});
  await free.jobs.get(first.id).done;
  await new Promise(resolve=>setTimeout(resolve,15));
  const second=free.start({text:'归档测试二 ARCHIVE_FREE_TWO',ticket,model:'test'});
  await free.jobs.get(second.id).done;
  const origUpdated=free.read(first.id).updated;

  const archived=free.archive(first.id,true);
  assert.ok(archived.archivedAt>0);
  assert.equal(archived.updated,origUpdated);
  assert.equal(free.list().some(item=>item.id===first.id),false);
  assert.equal(free.list({includeArchived:true}).find(item=>item.id===first.id)?.archivedAt,archived.archivedAt);
  assert.equal(free.read(first.id).archivedAt,archived.archivedAt);

  const index=new HistorySearchIndex({database:path.join(root,'test.sqlite')});
  try {
    const withArch=index.query({query:'ARCHIVE_FREE_ONE',kind:'prompt'});
    assert.equal(withArch.total,1);
    assert.equal(withArch.results[0].archived,true);

    const withoutArch=index.query({query:'ARCHIVE_FREE_ONE',includeArchived:false});
    assert.equal(withoutArch.total,0);

    const activeOnly=index.query({query:'ARCHIVE_FREE_TWO',kind:'prompt',includeArchived:false});
    assert.equal(activeOnly.total,1);
    assert.equal('archived' in activeOnly.results[0],false);

    // Restore keeps original updated timestamp and order (second still ahead of first)
    const restored=free.archive(first.id,false);
    assert.equal(restored.archivedAt,0);
    assert.equal(restored.updated,origUpdated);
    assert.deepEqual(free.list().map(item=>item.id),[second.id,first.id]);
    const afterRestore=index.query({query:'ARCHIVE_FREE_ONE',kind:'prompt',includeArchived:false});
    assert.equal(afterRestore.total,1);
    assert.equal('archived' in afterRestore.results[0],false);

    // Re-archive then send a new message -> auto-unarchives
    free.archive(first.id,true);
    const continued=free.start({id:first.id,text:'继续聊 ARCHIVE_FREE_CONT',ticket,model:'test'});
    assert.throws(()=>free.archive(first.id,true),/等待当前回复/);
    await free.jobs.get(continued.id).done;
    assert.equal(free.read(first.id).archivedAt,0);
    assert.equal(free.list().some(item=>item.id===first.id),true);

    // Hard delete removes from DB and search index
    free.remove(first.id);
    assert.equal(index.query({query:'ARCHIVE_FREE_ONE'}).total,0);
  } finally {
    index.close();
  }
});

test('free chat emits push notifications and assigns stable message ids',async t=>{
  const {root,engine,ticket}=await fixture(t);
  const events=[];
  const notifiedFree=new FreeChat(engine,null,null,'',id=>events.push(id));
  t.after(async()=>{await notifiedFree.close();});
  engine.adapters.runStep=async o=>{
    o.beforePrompt({model:o.role.model});
    o.onUpdate({text:'partial'});
    return {text:'final'};
  };
  const {ticket:tk}=await notifiedFree.options({provider:'codex'});
  const started=notifiedFree.start({text:'push test',ticket:tk,model:'test'});
  assert.ok(started.messages[0].id);
  assert.equal(notifiedFree.list().find(item=>item.id===started.id)?.running,true);
  await notifiedFree.jobs.get(started.id).done;
  assert.equal(notifiedFree.list().find(item=>item.id===started.id)?.running,false);
  const loaded=notifiedFree.read(started.id);
  assert.equal(loaded.messages[0].id,started.messages[0].id);
  assert.equal(loaded.messages[0].answer,'final');
  assert.ok(events.filter(id=>id===started.id).length>=2);
  notifiedFree.archive(started.id,true);
  assert.ok(events.length>=3);
  notifiedFree.remove(started.id);
  assert.ok(events.length>=4);
});

test('free chat streaming keeps prior turns, updated title, replacements and full terminal state',async t=>{
  const {readChatUpdate}=await import('../ui/free-chat-update.mjs');
  const {free,talk,engine,ticket}=await fixture(t);
  const first=await talk('第一轮');
  const started=Promise.withResolvers(),done=Promise.withResolvers();
  engine.adapters.runStep=async options=>{
    options.beforePrompt({model:'test'});
    started.resolve(options);
    return done.promise;
  };
  const id=first.id;
  free.start({id,text:'第二轮',ticket,model:'test'});
  const job=free.jobs.get(id);
  const {onUpdate}=await started.promise;
  const api={chatRead:(...args)=>structuredClone(free.readUpdate(...args))};
  const before=await readChatUpdate(api,id);
  try {
    onUpdate({text:'正在考虑'});
    free.rename(id,'新标题');
    const next=await readChatUpdate(api,id,before);
    assert.strictEqual(next.messages[0],before.messages[0]);
    assert.equal(next.title,'新标题');
    assert.equal(next.messages[1].answer,'正在考虑');
    assert.equal(before.messages[1].answer,'');
    onUpdate({text:'完全替换'});
    assert.deepEqual(await readChatUpdate(api,id,next),free.read(id));
    assert.deepEqual(free.readUpdate(id,'stale'),free.read(id));
    const broken={chatRead:(key,lastId)=>lastId?{...api.chatRead(key,lastId),count:99}:api.chatRead(key)};
    assert.deepEqual(await readChatUpdate(broken,id,next),free.read(id));
  } finally {
    done.resolve({text:'最终答复'});
    await job.done;
  }
  const final=await readChatUpdate(api,id,before);
  assert.equal(final.messages[1].status,'done');
  assert.deepEqual(final,free.read(id));
});
