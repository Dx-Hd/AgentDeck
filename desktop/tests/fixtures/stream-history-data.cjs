'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {fixtureThread}=require('../bench-history.cjs');
const sha=data=>createHash('sha256').update(data).digest('hex');
const stamp=Date.UTC(2025,2,8,7);
const baseDiff='diff --git a/清单.txt b/清单.txt\n--- a/清单.txt\n+++ b/清单.txt\n@@ -1,16 +1,16 @@\n'+
  Array.from({length:16},(_,i)=>' 原始书目行 '+(i+1)).join('\n');
const plan={sessionId:'d915747c-584d-4a6c-92ca-430b6b1ec020',model:'offline-stream',tag:'STREAM20-REQUEST',
  archiveMarker:'ARCHIVE-ONLY-荔枝馆编号071',shortMarker:'SHORT-ONLY-琥珀馆登记29',batches:[
    {mode:'append',value:'首批校对记录📗已载入，正在逐页复核原书目及上周的入库收据。',used:121,diff:baseDiff+'\n+草稿第一行'},
    {mode:'append',value:'第二批补上两处馆藏备注。',used:149,diff:baseDiff+'\n+草稿第一行\n+新增备注'},
    {mode:'replace',value:'整行修订📘已生效，旧草稿已撤回，后续以复核版清单为准。',used:173,diff:baseDiff.replace('1,16','1,17')+'\n+第三批替代行'},
    {mode:'append',value:'后台收到第四批馆藏号。',used:194,diff:baseDiff.replace('1,16','1,17')+'\n+第三批替代行\n+后台补项'},
    {mode:'append',value:'最后一批已复核，记入总册。',used:217,diff:baseDiff.replace('1,16','1,17')+'\n+第三批替代行\n+后台补项\n+已签收'}
  ]};
function seed(legacy,trial){
  const project=path.join(trial,'校对项目'),folder=path.join(trial,'seed'),database=path.join(folder,'workspace.sqlite');
  fs.mkdirSync(project);fs.mkdirSync(folder);
  for(const name of ['login','app-server'])fs.copyFileSync(path.join(__dirname,'stream-history-codex.cjs'),path.join(project,name));
  fs.writeFileSync(path.join(trial,'场景.json'),JSON.stringify(plan));
  const {Store}=require(path.join(legacy,'desktop/core/store.cjs')),store=new Store(database);
  const long=fixtureThread(0),short=fixtureThread(177);
  long.project=project;long.title='长对话 · 连续校对记录';long.runs=[];
  for(let i=0;long.runs.length<96;i++)for(const r of fixtureThread(i).runs)if(long.runs.length<96)long.runs.push(r);
  long.runs[0].steps[0].output=plan.archiveMarker+'\n'+long.runs[0].steps[0].output;
  long.updatedAt=stamp+9000000;short.project=project;short.title='短对话 · 当天的归档';short.runs=short.runs.slice(0,1);
  short.runs[0].steps=[short.runs[0].steps[1]];short.runs[0].steps[0].output=plan.shortMarker;short.runs[0].steps[0].dependsOn=[];
  short.updatedAt=stamp+8900000;
  const sharedRuns=[long.runs[0],long.runs.at(-1)];
  try{
    store.set('project',project);store.set('tools',{codex:fs.realpathSync(process.execPath),antigravity:path.join(trial,'absent-agy.exe')});
    store.updateRole({id:'reviewer',provider:'codex',model:plan.model,effort:'',access:'read'});
    const role=store.findRole('reviewer');
    for(const r of sharedRuns){
      const step=r.steps.at(-1);
      Object.assign(step,{role:{...role},roleId:role.id,roleName:role.name,access:'read',provider:role.provider,model:role.model,sessionId:plan.sessionId});
    }
    long.sessionContexts={[JSON.stringify(['','codex',plan.sessionId])]:{contextUsage:{used:71,capacity:4096}}};
    store.save(long);store.save(short);
  }finally{store.close();}
  const clone=label=>{
    const directory=path.join(trial,label);const profile=path.join(directory,'profile');
    fs.mkdirSync(profile,{recursive:true});fs.copyFileSync(database,path.join(profile,'workspace.sqlite'));
    return {directory,profile};
  };
  return {project,longId:long.id,shortId:short.id,shared:sharedRuns.map(r=>r.steps.at(-1).id),shortStep:short.runs[0].steps[0].id,
    archiveSteps:long.runs.reduce((n,r)=>n+r.steps.length,0),archiveSHA256:sha(JSON.stringify(long.runs)),seedBytes:fs.statSync(database).size,
    databaseSHA256:sha(fs.readFileSync(database)),legacy:clone('legacy'),candidate:clone('candidate')};
}
module.exports={plan,seed,sha};
