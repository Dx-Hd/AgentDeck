'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../../core/engine.cjs');
const {Store}=require('../../core/store.cjs');
const {ProposalWorkspaces}=require('../../core/proposal-workspace.cjs');
const {ProjectCommands}=require('../../core/project-commands.cjs');

const script='node:test';
const file={id:'answer',kind:'file',text:'标题内容精确为完成',required:true,path:'title.txt',contains:'完成',freshness:'changed'};
const check={id:'regression',kind:'test',text:'执行项目回归',required:true,scriptId:script};
const manual={id:'user',kind:'manual',text:'由用户确认显示',required:true};
const acceptance=(...items)=>({version:1,items});
const config=()=>({version:2,durationMinutes:30,parallelism:2,decompose:false,maxActions:32,maxRounds:5,maxReworks:3,
  allowedPaths:['title.txt'],prohibited:['不得覆盖其他配置'],deadline:Date.now()+3600000,acceptance:acceptance(file)});
const review=()=>({text:JSON.stringify({approved:true,detail:'已核对原要求和验收记录。'})});
const proposal=(content='完成',name='title.txt')=>({text:JSON.stringify({summary:'更新交付文件',edits:[{path:name,content}]})});
const benchmark={scriptId:script,samples:3,minImprovementPercent:5};

async function until(check,label,timeout=60000) {
  const end=Date.now()+timeout;
  for(;;) {
    const value=await check();
    if(value) return value;
    assert.ok(Date.now()<end,'等待超时 '+label);
    await delay(10);
  }
}

async function workspace(t,{testBody="require('node:test')('真实用例',()=>{});",initial='待办'}={}) {
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'ad-long-goal-')));
  const project=path.join(root,'fixture');
  const filePath=path.join(project,file.path);
  const db=path.join(root,'workspace.sqlite');
  await fs.mkdir(project);
  await fs.writeFile(filePath,initial);
  await fs.writeFile(path.join(project,'check.test.cjs'),testBody);
  const f={root,project,filePath,db,calls:[],events:[],initial};
  f.workflow={id:'long-goal',name:'跨时段交付验证',project,text:'请修改 title.txt，保留其他文件，并核验最终交付。',
    steps:[{id:'title',roleId:'developer',kind:'work',access:'write',goal:'更新 title.txt 后交付',dependsOn:[]}]};
  f.open=async()=>{
    f.store=new Store(db);
    const providers={probeTools:async()=>[],runStep:async input=>{
      assert.notEqual(input.project,project);
      assert.equal(input.role.access,'read');
      assert.equal(input.sessionId,undefined);
      input.beforePrompt(input.role);
      const kind=input.schema?.properties?.approved?'review':input.schema?.properties?.edits?'write':'analysis';
      f.calls.push(kind);
      f.events.push({kind,at:Date.now(),role:input.role.id});
      if(f.handler) return f.handler(kind,input);
      return kind==='analysis'?{text:'分析完成，保留原流程约束。'}:kind==='review'?review():proposal();
    }};
    if(f.bound) providers.goalChargeBound=f.bound;
    f.engine=new Engine(f.store,providers,()=>{},new ProposalWorkspaces(root,f.store.relayLock));
    f.engine.goalTrial=true;
    f.engine.goalCommands=new ProjectCommands();
    await f.engine.setProject(project);
  };
  f.close=async()=>{
    if(!f.store?.db.isOpen) return;
    await f.engine.stop();
    await f.engine.goalCommands.close();
    assert.equal(f.engine.goalCommands.active.size,0);
    assert.equal(f.engine.timers.size,0);
    assert.equal(f.store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    f.store.close();
  };
  f.reopen=async checkpoint=>{
    await f.close();
    if(checkpoint) {
      const writer=new Store(db);
      try {writer.save(checkpoint);} finally {writer.close();}
    }
    await f.open();
    await f.engine.recoverDeliveries();
    await f.engine.recoverAutomationRuns();
  };
  f.start=async(overrides={},source)=>{
    f.ids=await f.engine.dispatchWorkflow({project,workflow:f.workflow,goal:{...config(),...overrides},source});
    return f.ids;
  };
  f.thread=()=>f.engine.resolve(f.ids).thread;
  f.run=()=>f.engine.resolve(f.ids).run;
  f.report=()=>f.engine.goalOverview({project}).find(item=>item.runId===f.ids.runId);
  f.change=(action,extra={})=>f.engine.changeGoal({...f.ids,action,version:f.run().goal.version,...extra});
  f.settle=async(timeout=60000)=>{
    await until(()=>!f.engine.active.has(f.ids.runId) && !['running','queued'].includes(f.run().state),'等待目标收尾',timeout);
    return f.run();
  };
  f.read=()=>fs.readFile(filePath,'utf8');
  f.cleanup=async()=>{
    await f.close();
    assert.equal(path.dirname(root),await fs.realpath(os.tmpdir()));
    assert.match(path.basename(root),/^ad-long-goal-[\w-]{6}$/);
    assert.equal(await fs.realpath(root),root);
    await fs.rm(root,{recursive:true,force:true,maxRetries:5});
  };
  if(t) t.after(f.cleanup);
  await f.open();
  return f;
}

module.exports={script,workspace,until,proposal,review,config,acceptance,file,check,manual,benchmark};
