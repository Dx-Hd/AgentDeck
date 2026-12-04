'use strict';

const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const reopened=app.commandLine.hasSwitch('agentdeck-saved-review-reopened');
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-saved-review-[a-f\d]{32}$/.test(path.basename(root)) ||
    path.basename(profile)!=='profile' || fs.existsSync(database)!==reopened ||
    [root,profile].some(dir=>fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink())) {
  console.error('隔离测试目录与启动阶段不匹配。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'),'desktop');
const project=path.join(root,'project'),boundary=path.join(root,'saved-receipt.json');
const marker='SAVED_REVIEW_WINDOW_TEST',session='saved-original-review-session';
const {Store}=require(path.join(desktop,'core/store.cjs'));
const {ProjectVerification}=require(path.join(desktop,'core/project-verification.cjs'));
const {CodexWorkspaceRoutingError}=require(path.join(desktop,'core/provider-errors.cjs'));
const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
const reviews=[];
let writes=0,failSave=reopened;

if(!reopened) {
  fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'delivery.test.cjs'),`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    fs.appendFileSync('test-count.txt','test\\n');
    require('node:test')('${marker}',()=>assert.equal(fs.readFileSync('delivery.txt','utf8'),'writer\\n'));
  `);
  const seed=new Store(database);
  try {
    seed.set('project',project);
    seed.set('tools',{codex:path.join(root,'unused-codex.exe'),antigravity:path.join(root,'unused-agy.exe')});
    seed.saveProjectTeam(project,{roleIds:['manager','developer','reviewer'],autoReviewTest:'node:test',requiredTest:'node:test'});
  } finally {seed.close();}
  const test=ProjectVerification.prototype.runAutomaticReviewTest;
  ProjectVerification.prototype.runAutomaticReviewTest=async function(thread,run,...args) {
    const receipt=await test.call(this,thread,run,...args);
    const saved=this.engine.store.readArchivedThread(thread.id).runs.at(-1).verifications.at(-1);
    assert.deepEqual([saved.id,saved.state,saved.exitCode,saved.reviewContinuation.state],[receipt.id,'passed',0,'pending']);
    assert.match(saved.log,new RegExp(marker));
    assert.deepEqual([writes,reviews.length],[1,1]);
    fs.writeFileSync(boundary,JSON.stringify({threadId:thread.id,runId:run.id,id:saved.id,startedAt:saved.startedAt,
      finishedAt:saved.finishedAt,log:saved.log,role:reviews[0].role,stepId:saved.reviewContinuation.stepId}));
    console.log('PASS 实际测试退出码 0，数据库已保存通过回执，在原审查接回前关闭窗口。');
    app.exit(0);
    return null;
  };
} else {
  const save=Store.prototype.save;
  Store.prototype.save=function(thread) {
    if(failSave && thread.runs.some(run=>run.verifications?.some(record=>record.savedReviewProof?.claimedAt))) {
      failSave=false;
      throw new Error('回归模拟领取保存失败');
    }
    return save.call(this,thread);
  };
}

providers.createProviders=(...args)=>({...createProviders(...args),async runStep(call) {
  if(call.schema?.properties.tasks) return {text:JSON.stringify({reply:'先实施再核对',tasks:[
    {key:'edit',role:'developer',goal:'保存交付文件',after:[]},
    {key:'check',role:'reviewer',goal:'核对原测试回执',after:['edit']},
  ]})};
  if(call.role.access==='write') {
    writes++;
    fs.appendFileSync(path.join(call.project,'delivery.txt'),'writer\n');
  }
  if(call.schema?.properties.verdict) {
    reviews.push({role:call.role,sessionId:call.sessionId,prompt:call.prompt});
    if(reopened && reviews.length===1) throw new CodexWorkspaceRoutingError('workspace routing discovery failed');
    return {sessionId:reopened?'reopened-review-session':session,text:JSON.stringify({
      verdict:reopened?'pass':'unverified',summary:reopened?'已核对原测试回执':'原审查待验证',checks:[],
    })};
  }
  return {text:'已汇总'};
}});
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>item.webContents.getURL().endsWith('/compiled/index.html')));
  win.webContents.setBackgroundThrottling(false);
  const dom=(fn,...args)=>win.webContents.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const read=(id,key='textContent')=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const click=async id=>{
    await wait(id,()=>read(id,'tagName'));
    await dom(id=>document.querySelector('[data-testid="'+id+'"]').click(),id);
  };
  await wait('工作台已加载',()=>read('new-thread','tagName'));
  if(!reopened) {
    await dom(()=>window.agentDeck.send({text:'请 @开发工程师 写交付文件，再请 @审查员 核对测试。'}));
    await wait('保存测试回执并关闭窗口',()=>false);
    return;
  }
  const {role,stepId,log,startedAt,finishedAt,...ref}=JSON.parse(fs.readFileSync(boundary,'utf8'));
  const run=async()=>(await dom(threadId=>window.agentDeck.threadDetail({threadId}),ref.threadId)).thread.runs.find(item=>item.id===ref.runId);
  await click('thread-'+ref.threadId);
  await click('open-verification-'+ref.runId);
  const button='verification-continue-saved-'+ref.id,logId='verification-log-'+ref.id;
  await wait('可领取原测试回执',async()=>(await read(button,'disabled'))===false);
  assert.equal(await read(button),'用这次结果继续审查');
  assert.equal(await read(logId),log);
  await click(button);
  await wait('领取失败原因显示在窗口',()=>dom(()=>[...document.querySelectorAll('[role="alert"]')]
    .some(item=>item.textContent.includes('回归模拟领取保存失败'))));
  assert.equal(await read(logId),log);
  assert.equal((await run()).steps.find(item=>item.id===stepId).verdict,'unverified');
  await wait('保存失败后可重新领取',async()=>(await read(button,'disabled'))===false);
  await dom(id=>{const target=document.querySelector('[data-testid="'+id+'"]');target.click();target.click();},button);
  const completed=await wait('原审查已完成',async()=>{const current=await run();return current.state==='completed' && current;});
  await assert.rejects(dom(ref=>window.agentDeck.verificationContinueReview(ref),ref),/已接回/);
  const [receipt]=completed.verifications,step=completed.steps.find(item=>item.id===stepId);
  assert.deepEqual([completed.verifications.length,receipt.id,receipt.startedAt,receipt.finishedAt,receipt.log,receipt.reviewContinuation.state],
    [1,ref.id,startedAt,finishedAt,log,'resumed']);
  assert.deepEqual([step.attempt,step.attemptHistory[0].verdict,step.verdict],[2,'unverified','pass']);
  assert.deepEqual([step.reviewSessionRecovery.verificationId,step.reviewSessionRecovery.state,step.sessionId],
    [ref.id,'completed','reopened-review-session']);
  assert.equal(reviews.length,2);
  assert.deepEqual([reviews[0].role,reviews[0].sessionId],[role,session]);
  assert.deepEqual(reviews[1],{...reviews[0],sessionId:undefined});
  assert.ok(reviews[0].prompt.includes('触发继续原审查的验证回执\n自动补测 · 通过 · node:test · 结束时间 '+new Date(finishedAt).toISOString()+' · 退出码 0'));
  assert.ok(reviews[0].prompt.includes(marker));
  assert.equal(writes,0);
  assert.equal(fs.readFileSync(path.join(project,'delivery.txt'),'utf8'),'writer\n');
  assert.equal(fs.readFileSync(path.join(project,'test-count.txt'),'utf8'),'test\n');
  await wait('领取按钮消失',async()=>!await read(button,'tagName'));
  assert.equal(await read(logId),log);
  async function assertRecovery(id) {
    const entries=await wait('原审查显示路由错误和恢复结果',async()=>{
      const entries=await dom(id=>[...document.querySelectorAll('[data-testid="'+id+'"]')].map(item=>item.textContent),id);
      return entries.length && entries;
    });
    assert.equal(entries.length,1);
    const [recoveryText]=entries;
    assert.match(recoveryText,/workspace routing discovery failed/);
    assert.match(recoveryText,/重开后已完成审查/);
  }
  await assertRecovery('review-session-recovery-'+stepId);
  await dom(id=>document.querySelector('[data-testid="reply-'+id+'"] .inspect-link').click(),stepId);
  await assertRecovery('detail-review-session-recovery-'+stepId);
  console.log('PASS 重开窗口只领取原回执一次，路由错误后原职位恢复审查，审查记录可见，测试与写入均为一次。');
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
