'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs');
const {Engine}=require('../core/engine.cjs');
const {ProjectCommands}=require('../core/project-commands.cjs');
const {ProjectVerification}=require('../core/project-verification.cjs');
const QA=require('../core/smart-qa.cjs');

async function fixture(t,{outcomes=[],testerOutcomes=[],script=false,failFirst=false,mutate=false,qaResult=null}={}) {
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'ad-smart-qa-'));
  const dir=path.join(root,'project');
  await fs.mkdir(dir);
  const store=new Store(path.join(root,'store.sqlite'));
  const calls=[];
  let writes=0,checks=0,reviews=0,testerRuns=0;
  const reply=verdict=>({text:JSON.stringify({verdict,summary:'检查结论 '+verdict,checks:['回归']})});
  const engine=new Engine(store,{runStep:async({role,prompt,schema})=>{
    calls.push(role.name);
    if(schema?.properties.tasks) return {text:JSON.stringify({reply:'开发',tasks:[{key:'w',role:'developer',goal:'修改页面',after:[]}]})};
    if(role.id==='developer'){
      await fs.writeFile(path.join(dir,'data.txt'),String(++writes));
      return {text:'已修改'};
    }
    if(role.id===QA.tester.id) {
      assert.equal(role.access,'read');assert.equal(role.provider,'codex');
      if(mutate) await fs.appendFile(path.join(dir,'data.txt'),'x');
      const scripted=testerOutcomes[testerRuns++];
      return reply(scripted || (failFirst && writes===1?'fail':'pass'));
    }
    if(role.id==='reviewer') {
      if(!schema?.properties.verdict) return {text:'只读核对'};
      assert.match(prompt,/独立测试/);
      return reply(outcomes[reviews++]||'pass');
    }
    return {text:'已分析原因'};
  }});
  const commands=new ProjectCommands();
  const verification=new ProjectVerification({engine,commands,browser:{close(){}},dataDir:root});
  t.after(async()=>{await engine.stop();await verification.close();store.close();await fs.rm(root,{recursive:true,force:true,maxRetries:3});});
  engine.preReviewValidation=(...args)=>verification.runPreReviewTest(...args);
  engine.requiredValidation=(...args)=>verification.runRequired(...args);
  engine.qaChecks=async(project,signal,receipt)=>{
    checks++;
    if(qaResult) return typeof qaResult==='function'?qaResult(checks):qaResult;
    return script?QA.collectEvidence({project,signal,receipt,commands,dataDir:root}):{state:'passed',summary:'隔离测试记录'};
  };
  await engine.setProject(dir);
  const roleIds=['developer','reviewer'];
  const team={roleIds,smartQA:true};
  if(script) {
    await fs.writeFile(path.join(dir,'package.json'),JSON.stringify({scripts:{test:'node test.cjs'}}));
    await fs.writeFile(path.join(dir,'test.cjs'),"if(require('node:fs').readFileSync('data.txt','utf8')==='1')process.exit(9)");
    team.autoReviewTest='npm:test';team.autoReviewTiming='before-review';
  }
  store.saveProjectTeam(dir,team);
  const send=async text=>{
    const ref=await engine.send({text});
    const {run}=engine.resolve(ref);
    for(let i=0;i<1600 && ['queued','running'].includes(run.state);i++) await delay(15);
    return run;
  };
  return {send,store,dir,calls,counts:()=>[writes,checks,reviews]};
}
test('real failing script blocks a permissive reviewer and the repaired version is tested again',async t=>{
  const f=await fixture(t,{script:true,failFirst:true});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'completed',r.error);
  assert.deepEqual(f.counts(),[2,2,2]);
  assert.deepEqual(r.verifications.map(v=>v.exitCode),[9,0]);
  assert.deepEqual(f.calls,['开发工程师','测试工程师','审查员','开发工程师','测试工程师','审查员','项目经理']);
});
test('a plan missing a reviewer is repaired; two unsuccessful fixes stop at a read-only manager diagnosis',async t=>{
  const f=await fixture(t,{outcomes:['fail','fail','fail']});
  const r=await f.send('修改界面。');
  assert.equal(r.state,'failed',r.error);
  assert.deepEqual(f.counts(),[3,3,3]);
  assert.equal(r.steps.at(-1).qaDiagnosis,true);
  assert.equal(r.steps.at(-1).state,'completed');
  assert.equal(r.steps.at(-1).access,'read');
  assert.match(r.error,/两次返修/);
});
test('missing review evidence triggers one supplemental test and no speculative edits',async t=>{
  const f=await fixture(t,{outcomes:['unverified','pass']});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'completed',r.error);
  assert.deepEqual(f.counts(),[1,2,2]);
});
test('stale evidence cannot certify a changed workspace',async t=>{
  const f=await fixture(t,{mutate:true});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'failed');assert.match(r.error,/证据/);
  assert.deepEqual(f.counts(),[1,2,2]);
});
test('read-only requests never activate automated QA and missing reviewer cannot enable it',async t=>{
  const f=await fixture(t);
  assert.throws(()=>f.store.saveProjectTeam(f.dir,{roleIds:['developer'],smartQA:true}),/审查员/);
  const r=await f.send('请 @审查员 只读分析，不修改任何文件。');
  assert.equal(r.state,'completed',r.error);
  assert.equal(r.smartQA,undefined);
  assert.equal(r.steps.some(s=>s.qaFor),false);
});
test('repeated unverified review after passed automated checks settles via manager summary',async t=>{
  const f=await fixture(t,{outcomes:['unverified','unverified']});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'completed',r.error);
  assert.equal(r.qaBlocked,undefined);
  assert.deepEqual(f.counts(),[1,2,2]);
  const lastReview=r.steps.findLast(s=>s.kind==='review');
  assert.equal(lastReview.verdict,'unverified');
  assert.equal(lastReview.detail,'自动验收通过，余项待人工确认');
  const summary=r.steps.findLast(s=>s.kind==='summary');
  assert.equal(summary.state,'completed');
  assert.match(summary.goal,/人工确认/);
});
test('reviewer fail is preserved and triggers repair even if tester returned unverified on passed checks',async t=>{
  const f=await fixture(t,{testerOutcomes:['unverified','pass'],outcomes:['fail','pass']});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'completed',r.error);
  assert.deepEqual(f.counts(),[2,2,2]);
  assert.equal(r.qaRepairs,1);
});
test('unverified workbench evidence still blocks permissive reviewers and stops with diagnosis',async t=>{
  const f=await fixture(t,{outcomes:['pass','pass'],qaResult:{state:'unverified',summary:'浏览器验收超时。'}});
  const r=await f.send('请 @开发工程师 修改页面。');
  assert.equal(r.state,'failed');
  assert.match(r.error,/补测后仍缺少有效证据/);
  assert.equal(r.steps.at(-1).qaDiagnosis,true);
  assert.deepEqual(f.counts(),[1,2,2]);
});
test('qaPrompt clarifies passed automated checks vs out-of-scope manual verification',()=>{
  const prompt=QA.qaPrompt({qaFor:'review-1',qaEvidence:{state:'passed',summary:'ok'}});
  assert.match(prompt,/超出自动范围/);
  assert.match(prompt,/人工确认/);
});
