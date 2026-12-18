'use strict';

const path=require('node:path');
const assert=require('node:assert/strict');

async function verify(root,project,load,{saved=false,signal,note}={}) {
  const {Store}=load('store'),{Engine}=load('engine');
  const {ProjectVerification}=load('project-verification'),{ProjectCommands}=load('project-commands');
  const store=new Store(':memory:');
  const engine=new Engine(store,{runStep:()=>assert.fail('不应执行模型')});
  const verification=new ProjectVerification({engine,commands:new ProjectCommands(),browser:{close(){}},dataDir:root});
  try {
    assert.equal(path.dirname(project),root);
    await engine.setProject(project);
    const started=Date.now()-5000;
    const write={id:'edit',roleId:'developer',kind:'work',access:'write',state:'completed',attempt:1,startedAt:started,
      finishedAt:started+100,files:['delivery.txt'],output:'完成写入'};
    const review={id:'review',roleId:'reviewer',kind:'review',access:'read',attempt:1,
      state:saved?'failed':'queued',role:{provider:'codex',access:'read',id:'reviewer'},
      ...(saved?{verdict:'unverified',startedAt:started+200,finishedAt:started+300}:{})};
    const item={id:'criteria-test',kind:'test',text:'核验本次交付',scriptId:'node:test',required:true};
    const run={id:'scan-run',createdAt:started,startedAt:started,state:saved?'failed':'running',steps:[write,review],
      autoReviewTest:item.scriptId,acceptance:{version:1,items:[item]}};
    const thread={id:'scan-thread',project,title:'工作区证明',createdAt:started,updatedAt:started,runs:[run]};
    store.save(thread);
    note?.({thread,run,review,write,item});
    const start=performance.now();
    const record=saved?await verification.begin(thread,run,{kind:'test',scriptId:item.scriptId,
      reviewContinuation:{stepId:review.id,expectedAttempt:1,state:'pending'}},signal):
      await verification.runPreReviewTest(thread,run,signal,[review]);
    const elapsed=performance.now()-start;
    const read=store.readArchivedThread(thread.id).runs[0].verifications[0];
    assert.deepEqual(read,JSON.parse(JSON.stringify(record)));
    assert.equal(record.workbenchTest,true);
    assert.equal(record.state,'passed',record.error);
    assert.equal(record.exitCode,0);
    assert.equal(verification.active.size,0);
    assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
    const workspace=(saved?record.savedReviewProof:record.preReview)?.workspace;
    const {verificationBinding,verificationSeal}=load('delivery-criteria');
    const binding=workspace && verificationBinding(thread,run,record,workspace);
    return {record,elapsed,workspace,valid:!!binding && record.criteriaBinding===verificationSeal(binding,record)};
  } finally {
    await verification.close();
    await engine.stop();
    store.close();
  }
}

module.exports={verify};
