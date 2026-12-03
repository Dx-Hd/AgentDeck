'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {seed}=require('./history-1.6-data.cjs');

const unique={diff:'H19-LAST-HUNK-蓝柜',file:'补件清单-H19-0189.txt',attemptReply:'H19-旧尝试-答复原文',
  attemptError:'H19-旧尝试-核验失败',punctuation:'%_[]*"19"?',one:'隼',two:'霁岚'};
function corpus(bundle,folder){
  const f=seed(bundle,folder),db=new DatabaseSync(f.database);
  try{
    const prior=db.prepare('SELECT body FROM threads WHERE id=?'),update=db.prepare('UPDATE threads SET body=? WHERE id=?');
    const [a,b]=f.selected;
    const one=JSON.parse(prior.get(a.id).body),two=JSON.parse(prior.get(b.id).body);
    const r=one.runs.find(run=>run.id===a.runId),s=r.steps.find(step=>step.id===a.stepId);
    // Keep the tag beyond the normal 240-line diff fold. The match must land on that real line.
    s.diff+='\n'+Array.from({length:60},(_,i)=>'-原注记 '+i+'\n+新注记 '+i).join('\n')+'\n+'+unique.diff;
    s.files.push('馆藏/'+unique.file);
    const file=path.join(a.project,'馆藏',unique.file);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'旧馆藏补件已整理。\n');
    s.attempt=2;
    s.attemptHistory=[{attempt:1,state:'failed',startedAt:r.createdAt-2000,finishedAt:r.createdAt-1000,provider:s.provider,model:s.model,effort:'',
      output:'此前未完成的回复。'+unique.attemptReply+'。',error:unique.attemptError+'，字面记录 '+unique.punctuation+'，'+unique.one+'和'+unique.two+'均已登记。',
      diff:'',files:[],detail:'旧尝试未通过。'}];
    const rb=two.runs.find(run=>run.id===b.runId),older=rb.verifications[0];
    rb.verifications.push({...older,id:'39d22f5f-1e11-47a3-9c64-250900000019',log:'更新的归档日志，仅用于区分前一条记录。',
      startedAt:older.startedAt+100,finishedAt:older.finishedAt+109});
    db.exec('BEGIN');update.run(JSON.stringify(one),one.id);update.run(JSON.stringify(two),two.id);db.exec('COMMIT');
    const digest=createHash('sha256');let bytes=0,threads=0;
    for(const {body} of db.prepare('SELECT body FROM threads ORDER BY id').iterate()){
      digest.update(body).update('\n');bytes+=Buffer.byteLength(body);threads++;
    }
    f.stats={...f.stats,utf8BodyBytes:bytes,oldRowsSHA256:digest.digest('hex')};assert.equal(threads,500);
    const archive={threadId:a.id,runId:a.runId},step={...archive,stepId:a.stepId};
    f.cases=[
      {id:'title',query:b.title,field:'title',scope:'thread',threadId:b.id},
      {id:'prompt',query:'H16PROMPT-000-1',field:'prompt',scope:'run',...archive},
      {id:'longReply',query:a.tail,field:'reply',scope:'step',attempt:2,...step},
      {id:'deepDiff',query:unique.diff,field:'diff',scope:'step',attempt:2,...step},
      {id:'file',query:unique.file,field:'file',scope:'step',attempt:2,...step},
      {id:'olderTestLog',query:b.verification,field:'verification',scope:'verification',threadId:b.id,runId:b.runId,recordId:b.recordId},
      {id:'oldAttemptReply',query:unique.attemptReply,field:'reply',scope:'attempt',attempt:1,...step},
      {id:'oldAttemptError',query:unique.attemptError,field:'error',scope:'attempt',attempt:1,...step}
    ];
    f.special={...unique,proof:a.proof,a,b};
    return f;
  }finally{db.close();}
}
module.exports={corpus};
