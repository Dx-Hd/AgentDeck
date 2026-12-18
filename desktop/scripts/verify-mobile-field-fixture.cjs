'use strict';

const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');

function requireFact(value,message='本次演练的本机记录不符合预期。') {
  if(!value) throw new Error(message);
}

// Every state shown to the phone comes from the ordinary Engine, including
// the failed tasks, changed-file snapshots and actual manual approval receipts.
// Only the model adapter is synthetic. It has no CLI, network or login path.
async function createFixture(families) {
  const parent=await fs.realpath(os.tmpdir());
  const root=await fs.mkdtemp(path.join(parent,'ad-mobile-field-'));
  const project=path.join(root,'demo');
  const stamp=await fs.lstat(root,{bigint:true});
  const files=new Map();
  const identity=stat=>[stat.dev,stat.ino,stat.birthtimeNs].join('-');
  let prepared=false;
  async function inspect(folder) {
    for(const name of await fs.readdir(folder)) {
      const file=path.join(folder,name),stat=await fs.lstat(file,{bigint:true});
      requireFact(!stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile() && stat.nlink===1n) &&
        (prepared?files.get(file)===identity(stat):!files.has(file) || files.get(file)===identity(stat)),
      '演练文件身份变化，已停止清理。');
      if(!prepared) files.set(file,identity(stat));
      if(stat.isDirectory()) await inspect(file);
    }
  }
  let engine,store,operation='',calls=0;
  async function close() {
    try {await engine?.stop();}
    finally {
      if(store?.db.isOpen) store.close();
      const current=await fs.lstat(root,{bigint:true});
      requireFact(path.dirname(root)===parent && /^ad-mobile-field-[\w-]{6}$/.test(path.basename(root)) &&
        await fs.realpath(root)===root && current.isDirectory() && !current.isSymbolicLink() &&
        current.dev===stamp.dev && current.ino===stamp.ino && current.birthtimeNs===stamp.birthtimeNs,
      '演练目录身份变化，已停止清理。');
      await inspect(root);
      await fs.rm(root,{recursive:true,force:true,maxRetries:4});
    }
  }
  try {
    await fs.mkdir(project);
    files.set(project,identity(await fs.lstat(project,{bigint:true})));
    await fs.writeFile(path.join(project,'sample.txt'),'before\n',{flag:'wx'});
    store=new Store(path.join(root,'sample.sqlite'));
    const adapter={async runStep(call) {
      calls++;
      call.beforePrompt?.(call.role);
      if(operation==='changes' && call.project===project && call.role.access==='write') {
        await fs.writeFile(path.join(project,'sample.txt'),'after\n');
        await fs.writeFile(path.join(project,'added.txt'),'new\n',{flag:'wx'});
        return {text:'演练文件已更新。'};
      }
      requireFact(call.role.access==='read');
      if(operation==='decision') throw new Error('本机演练故障，等待处理意见。');
      requireFact(operation==='goal');
      if(call.schema?.properties?.approved) return {text:JSON.stringify({approved:true,detail:'已复核样例目标。'})};
      return {text:'目标样例已核对'};
    }};
    engine=new Engine(store,adapter,()=>{},new ProposalWorkspaces(root));
    engine.tools=[{id:'codex',available:true,access:['read','write'],path:'synthetic'}];
    await engine.setProject(project);
    async function settle(ids) {
      const {run}=engine.resolve(ids);
      const limit=Date.now()+12000;
      while(engine.active.has(run.id) || ['running','queued'].includes(run.state)) {
        requireFact(Date.now()<limit,'演练工作台准备超时。');
        await delay(10);
      }
      return {...ids,run};
    }
    operation='changes';
    const approval=await settle(await engine.send({text:'@开发工程师 请修改项目文件，禁止二次委派。',
      acceptance:{version:1,items:families.map((family,i)=>({id:'observe-'+(i+1),kind:'manual',required:true,
        text:family+' 在详情核对新增 1 个文件、修改 1 个文件。'}))}}));
    requireFact(approval.run.steps.length===1 && approval.run.steps[0].state==='completed' &&
      approval.run.taskChanges?.length===2 && approval.run.deliveryChecks.at(-1).state==='unverified');
    operation='decision';
    const decisions=new Map();
    for(const family of families) {
      const task=await settle(await engine.send({text:'@开发工程师 请只读核对演练任务，禁止二次委派。'}));
      requireFact(task.run.state==='failed' && task.run.steps.length===1 && task.run.steps[0].access==='read');
      decisions.set(family,task);
    }
    operation='goal';
    const workflow={id:'mobile-field',name:'演练目标',project,text:'只读核对演练结果',
      steps:[{id:'review-sample',roleId:'developer',kind:'work',access:'read',goal:'核对样例',dependsOn:[]}]};
    const goal={version:2,parallelism:1,durationMinutes:10,allowedPaths:[],deadline:Date.now()+600000,
      maxRounds:2,maxActions:10,maxReworks:1,acceptance:{version:1,items:[
        {id:'check',kind:'reply',required:true,text:'答复包含指定标记',replyContains:'目标样例已核对'}]}};
    const report=await settle(await engine.dispatchWorkflow({project,workflow,goal}));
    requireFact(report.run.goal.state==='passed' && report.run.goal.rounds.length===1 &&
      report.run.goal.rounds[0].state==='passed','隔离目标没有取得真实的工作台核验结果。');
    operation='';
    const initialCalls=calls;
    await inspect(root);
    prepared=true;
    return {project,engine,approval,report,decisions,close,quiet:()=>calls===initialCalls};
  } catch(error) {
    await close();
    throw error;
  }
}

module.exports={createFixture,requireFact};
