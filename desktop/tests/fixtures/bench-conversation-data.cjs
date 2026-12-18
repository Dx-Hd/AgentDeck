'use strict';

// Shared deterministic *inputs* only. The renderer reports what was actually
// selected and rendered. It never receives a reference DOM or a database body.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {createHash}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const {fixtureThread}=require('../bench-history.cjs');

const project='C:\\AgentDeckHistoryFixture\\conversation';
const draft='核对长对话中的旧内容。';
const chunks=['校','对','中📘','。','修订结果📗','，已','核对','全','文。',
  '\n'+Array.from({length:84},(_,i)=>'第 '+(i+1)+' 段 · 在合成项目中逐行核对长期历史和最新内容，保留用户的原始记录。').join('\n')+'\n末行校验标记 · END-096'];
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

function corpus() {
  const long={...fixtureThread(110),title:'长对话 · 连续校对',project,runs:[]};
  for(let i=0;long.runs.length<95;i++)
    for(const run of fixtureThread(i).runs) if(long.runs.length<95) long.runs.push(run);
  const short={...fixtureThread(104),title:'短对话 · 选择对照',project};
  short.runs=short.runs.slice(0,1);
  const run=fixtureThread(111).runs[0],step=run.steps[0];
  step.role={...step.role,access:'read'};
  Object.assign(run,{prompt:'第 96 轮 · 只读校对合成文本',state:'running',steps:[step],roles:[step.role],mentions:[step.roleId]});
  Object.assign(step,{state:'running',output:'开始',diff:'',files:[],detail:'正在校对',access:'read',goal:'校对合成文本'});
  delete run.finishedAt;
  delete step.finishedAt;
  long.createdAt=long.runs[0].createdAt;
  return {long,short,run};
}

function activate(engine) {
  const {long,run}=corpus();
  const thread=engine.store.threads.get(long.id);
  assert.equal(thread.runs.length,95);
  assert.equal(digest(thread.runs),digest(long.runs));
  // Store recovery is complete before adding the synthetic active round.
  // No enqueue(), real CLI, model request or fake model receipt is involved.
  thread.runs.push(run);
  engine.save(thread);
  return {thread,run,step:run.steps[0]};
}

function update(step,index) {
  const previous=step.output;
  step.output=index===4?chunks[index]:previous+chunks[index];
  step.diff=index===4?'重新核对\n':step.diff+'片段 '+(index+1)+'\n';
}

function finish(run) {
  const step=run.steps[0];
  assert.equal(step.state,'running');
  step.detail='已完成';
  run.state=step.state='completed';
  run.finishedAt=step.finishedAt=step.startedAt+30000;
}

function replyText(output,expanded=false) {
  return output.length>2200 && !expanded?output.slice(0,1900)+'…':output.trimEnd();
}

function projection(thread,text='',expanded=false) {
  const last=thread.runs.at(-1).steps[0];
  return {id:thread.id,title:thread.title,project:thread.project,draft:text,runs:thread.runs.map(run=>({
    id:run.id,prompt:run.prompt,replies:run.steps.map(step=>[step.id,replyText(step.output,step===last && expanded)])
      .sort(([a],[b])=>a<b?-1:a>b?1:0),
  }))};
}

function plan() {
  const {long,short,run}=corpus();
  long.runs.push(run);
  function view(thread) {
    const last=thread.runs.at(-1),writer=last.steps[0];
    return {id:thread.id,run:last.id,writer:writer.id,expect:replyText(writer.output)};
  }
  const views={long:view(long),short:view(short)};
  const step=run.steps[0],first=digest(projection(long)),typed=digest(projection(long,draft));
  const sequence=chunks.map((_,index)=>{update(step,index);return step.output;});
  finish(run);
  assert.ok(step.output.length>2200 && step.output.endsWith('END-096'));
  const expanded=digest(projection(long,draft,true));
  return {views,first,short:digest(projection(short)),typed,sequence,folded:digest(projection(long,draft)),expanded,
    reopened:digest(projection(long)),reopenedExpanded:digest(projection(long,'',true))};
}

// All 95 archived rounds and the short control include complete step bytes,
// including text rendered inside a closed details element and non-visible diffs.
function verifyDatabase(file,completed) {
  const info=fs.lstatSync(file);
  assert.ok(info.isFile() && info.nlink===1);
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA query_only=ON');
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    assert.equal(db.prepare('SELECT count(*) AS n FROM thread_stream_v1').get().n,0);
    assert.equal(db.prepare('SELECT count(*) AS n FROM threads').get().n,2);
    const {long,short,run}=corpus();
    if(completed) {
      long.runs.push(run);
      chunks.forEach((_,index)=>update(run.steps[0],index));
      finish(run);
    }
    const read=id=>JSON.parse(db.prepare('SELECT body FROM threads WHERE id=?').get(id).body);
    const a=read(long.id),b=read(short.id);
    assert.ok(Number.isSafeInteger(a.updatedAt) && a.updatedAt>b.updatedAt);
    if(completed) long.updatedAt=a.updatedAt; // Engine.save uses its real wall clock.
    assert.equal(digest(b),digest(short),'短对话发生改写');
    assert.equal(digest(a),digest(long),'长对话正文、步骤、差异或状态不符');
    return {rounds:a.runs.length,steps:a.runs.reduce((n,row)=>n+row.steps.length,0),
      sha256:digest([a.runs,b]),storedSha256:digest([a,b])};
  } finally {db.close();}
}

module.exports={corpus,activate,draft,chunks,update,finish,project,digest,plan,projection,replyText,verifyDatabase};
