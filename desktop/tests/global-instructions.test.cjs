'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {FreeChat}=require('../core/free-chat.cjs');
const {createGlobalInstructions}=require('../core/global-instructions.cjs');
const {plannerPrompt,workerPrompt}=require('../core/planning.cjs');

test('global AGENT.md persists preferences and injects into team and free chat prompts',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-global-agent-'));
  const projectDir=path.join(root,'proj');
  await fs.mkdir(projectDir,{recursive:true});
  const store=new Store(path.join(root,'test.sqlite'));
  const globalInstructions=createGlobalInstructions(store,root);
  const requests=[];
  const adapters={
    listModels:async()=>({models:[{id:'test'}]}),
    runStep:async o=>{
      o.beforePrompt({model:o.role.model});
      requests.push(o);
      return {text:'ok'};
    },
  };
  const engine=new Engine(store,adapters);
  engine.tools=[{id:'codex',available:true,name:'Codex'}];
  engine.globalInstructions=globalInstructions;
  const free=new FreeChat(engine,null,globalInstructions);
  t.after(async()=>{await free.close();await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true});});

  const initial=globalInstructions.read();
  assert.equal(initial.exists,false);
  assert.equal(initial.applyToTeam,true);
  assert.equal(initial.applyToFreeChat,true);
  assert.equal(initial.freeChatUseGlobalExperience,true);

  const saved=globalInstructions.save({content:'始终先给结论再给步骤。',applyToTeam:true,applyToFreeChat:true,freeChatUseGlobalExperience:true});
  assert.equal(saved.exists,true);
  assert.equal(await fs.readFile(path.join(root,'AGENT.md'),'utf8'),'始终先给结论再给步骤。');

  const role=store.roles[0];
  const run={id:'r1',prompt:'分析一下',mentions:[],roles:store.roles,steps:[]};
  const thread={id:'t1',project:projectDir,runs:[run]};
  const step={id:'s1',roleId:role.id,roleName:role.name,role,access:'read',goal:'分析',dependsOn:[]};
  assert.match(plannerPrompt(thread,run,step,[],undefined,undefined,globalInstructions.promptText('team')),/始终先给结论再给步骤/);
  assert.match(workerPrompt(thread,run,step,null,[],undefined,role,undefined,undefined,globalInstructions.promptText('team')),/始终先给结论再给步骤/);

  store.projectExperience.saveManualGlobal({topic:'回复风格',body:'保持输出精炼直接'});
  const listed=store.projectExperience.listGlobal();
  assert.equal(listed.length,1);
  assert.equal(listed[0].manual,true);
  assert.equal(store.projectExperience.list(projectDir).some(item=>item.topic==='回复风格'),true);

  const {ticket}=await free.options({provider:'codex'});
  const chat1=free.start({text:'你好',ticket,model:'test'});
  await free.jobs.get(chat1.id).done;
  assert.match(requests[0].prompt,/始终先给结论再给步骤/);
  assert.match(requests[0].prompt,/保持输出精炼直接/);

  globalInstructions.save({applyToTeam:false,applyToFreeChat:false,freeChatUseGlobalExperience:false});
  assert.equal(globalInstructions.promptText('team'),'');
  assert.equal(globalInstructions.promptText('free'),'');
  const chat2=free.start({id:chat1.id,text:'再问一次',ticket,model:'test'});
  await free.jobs.get(chat2.id).done;
  assert.doesNotMatch(requests[1].prompt,/始终先给结论再给步骤/);
  assert.doesNotMatch(requests[1].prompt,/保持输出精炼直接/);

  const edited=store.projectExperience.saveManualGlobal({id:listed[0].id,topic:'回复风格',body:'优先给出关键命令'});
  assert.equal(edited[0].body,'优先给出关键命令');
  assert.equal(edited[0].version,2);

  const afterRemove=store.projectExperience.removeGlobal(listed[0].id);
  assert.equal(afterRemove.length,0);
});

test('manual global experience enforces generic safety rules and blocks duplicate topics',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-global-exp-'));
  const store=new Store(path.join(root,'test.sqlite'));
  t.after(()=>{store.close();return fs.rm(root,{recursive:true,force:true});});

  assert.throws(()=>store.projectExperience.saveManualGlobal({topic:'凭据',body:'api_key=sk-1234567890'}),/通用经验/);
  store.projectExperience.saveManualGlobal({topic:'代码检查',body:'修改后运行相关的单元测试'});
  assert.throws(()=>store.projectExperience.saveManualGlobal({topic:'代码检查',body:'重复主题'}),/同主题/);
});

test('project-level AGENTS.md auto-loading respects toggle across team and free chat',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-proj-agents-'));
  const projectDir=path.join(root,'my-proj');
  await fs.mkdir(projectDir,{recursive:true});
  await fs.writeFile(path.join(projectDir,'AGENTS.md'),'项目规范：使用 2 空格缩进。','utf8');
  const store=new Store(path.join(root,'test.sqlite'));
  const globalInstructions=createGlobalInstructions(store,root);
  globalInstructions.save({content:'全局规范：先说结论。',applyToTeam:true,applyToFreeChat:true,readProjectAgentsMd:true});
  const requests=[];
  const adapters={
    listModels:async()=>({models:[{id:'test'}]}),
    runStep:async o=>{
      o.beforePrompt({model:o.role.model});
      requests.push(o);
      return {text:'ok'};
    },
  };
  const engine=new Engine(store,adapters);
  engine.tools=[{id:'codex',available:true,name:'Codex'}];
  engine.globalInstructions=globalInstructions;
  const free=new FreeChat(engine,null,globalInstructions);
  t.after(async()=>{await free.close();await engine.stop();store.close();await fs.rm(root,{recursive:true,force:true});});

  const combined=globalInstructions.promptText('team',projectDir);
  assert.match(combined,/全局规范：先说结论/);
  assert.match(combined,/项目规范：使用 2 空格缩进/);

  const {ticket}=await free.options({provider:'codex'});
  const chat1=free.start({text:'检查规范',ticket,model:'test',project:projectDir,access:'read'});
  await free.jobs.get(chat1.id).done;
  assert.match(requests[0].prompt,/全局规范：先说结论/);
  assert.match(requests[0].prompt,/项目规范：使用 2 空格缩进/);

  globalInstructions.save({readProjectAgentsMd:false});
  const onlyGlobal=globalInstructions.promptText('team',projectDir);
  assert.match(onlyGlobal,/全局规范：先说结论/);
  assert.doesNotMatch(onlyGlobal,/项目规范：使用 2 空格缩进/);

  const chat2=free.start({id:chat1.id,text:'再检查',ticket,model:'test',project:projectDir,access:'read'});
  await free.jobs.get(chat2.id).done;
  assert.doesNotMatch(requests[1].prompt,/项目规范：使用 2 空格缩进/);
});
