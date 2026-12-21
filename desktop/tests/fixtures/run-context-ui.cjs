'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');

async function exerciseRunContext({project,useProvider,wait,read,click,mouse,setField,draft,text,snapshot}) {
  const primary='@开发工程师 请只读分析接力样例，禁止二次委派。';
  const next='@审查员 请只读核对排队要求。';
  const immediate='先核对标题';
  const later='后续补充：再核对小标题';
  const question='@开发工程师 直接把文件改成方案 B。';
  const stopTask='@开发工程师 只读评估另一套排期。';
  const trialGoal='请在副本中新建 trial-title.txt 并写入标题。';
  const calls=[],steered=[],release=Promise.withResolvers();
  const cancelled=signal=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  useProvider(async call=>{
    calls.push(call);
    if(call.role.access==='write') {
      assert.notEqual(call.project,project);
      assert.match(call.prompt,/只读讨论.*不构成授权/);
      assert.ok(call.prompt.includes(trialGoal));
      fs.writeFileSync(path.join(call.project,'trial-title.txt'),'方案标题');
      return {text:'独立试改完成'};
    }
    assert.equal(call.project,project);
    if(calls.length===1) {
      call.onUpdate({text:'现有进度',files:['delivery.txt'],confirmedModel:'reported-first'});
      call.onSteerReady(async note=>{steered.push(note);});
      await cancelled(call.signal);
    }
    if(calls.length===2) {
      call.onLifecycle?.({type:'submitted',pid:process.pid});
      call.onUpdate({text:'接续中',files:['second.txt'],confirmedModel:'reported-second'});
      await release.promise;
      return {text:'已接续',confirmedModel:'reported-second'};
    }
    if(call.prompt.includes(stopTask) && !call.prompt.includes('独立提问')) await cancelled(call.signal);
    return {text:'只读答复'};
  });
  const runs=async()=>(await snapshot()).threads.flatMap(thread=>thread.runs);
  const byPrompt=async prompt=>(await runs()).find(run=>run.prompt===prompt);
  const waitButton=name=>wait(name,async()=>await read(name,'disabled')===false);
  async function sendTask(prompt) {
    await click('new-thread');
    await wait('新对话输入可用',()=>read('insert-mention','tagName'));
    await draft(prompt);
    await waitButton('send');
    await mouse('send');
    return wait('开始 '+prompt,async()=>{
      const run=await byPrompt(prompt);
      return run?.state==='running' && run;
    });
  }
  async function message(value,action,target='steps') {
    await draft(value);
    await waitButton(action);
    assert.equal(await read('supplement-recipient','value'),'steps','每次发送后恢复本轮后续步骤');
    if(target!=='steps') {
      await wait('接收对象可选',async()=> (await read('supplement-recipient','textContent'))?.includes(target==='next'?'下一轮':'开发工程师'));
      await setField('supplement-recipient',target);
      await wait('确认接收对象',async()=>await read('supplement-recipient','value')===target);
    }
    await mouse(action);
    await wait('发送后清空输入',async()=>await text()==='');
  }
  const run=await sendTask(primary);
  const step=run.steps[0];
  try {
    await message(immediate,'send-supplement','steer:'+step.id+':'+(step.attempt || 1));
    assert.deepEqual(steered,[immediate]);
    await message(next,'send-supplement','next');
    await message(later,'send-supplement');
    const held='这条要求暂不发送。';
    await wait('可以选择接力前的执行对象',async()=>await read('supplement-recipient','disabled')===false);
    await setField('supplement-recipient','steer:'+step.id+':'+(step.attempt || 1));
    await draft(held);
    await waitButton('transfer-'+step.id);
    await mouse('transfer-'+step.id);
    const preview=await wait('接力前预览',()=>read('transfer-preview','textContent'));
    for(const label of ['project-developer','reported-first','只读','delivery.txt','现有进度','接力目标']) assert.ok(preview.includes(label),label);
    assert.equal(await read('retry-provider','value'),'antigravity');
    await waitButton('confirm-retry-model');
    await mouse('confirm-retry-model');
    const record='transfer-record-'+step.id+'-2';
    await wait('接力有独立记录',async()=>(await read(record,'textContent'))?.includes('reported-second'));
    const detail=await read(record,'textContent');
    assert.match(detail,/reported-first → reported-second/);
    assert.doesNotMatch(detail,/second\.txt/);
    assert.equal(calls[1].role.access,'read');
    assert.equal(calls[1].role.provider,'antigravity');
    await wait('接力后原接收对象失效，不能静默转发',async()=>await read('supplement-recipient','value')==='' &&
      await read('send-supplement','disabled')===true);
    assert.equal(await text(),held);
    await setField('supplement-recipient','steps');
    await draft('');
    for(const note of [immediate,later]) assert.ok(calls[1].prompt.includes(note),note);
    assert.ok(!calls[1].prompt.includes(next));
    const [steer,queued,supplement]=(await byPrompt(primary)).supplements;
    const receipt=item=>read('supplement-status-'+item.id,'textContent');
    await wait('接力后即时补充记录两次接收',async()=>/第 1 次.*第 2 次/.test(await receipt(steer)));
    assert.match(await receipt(queued),/已排到下一轮/);
    assert.match(await receipt(supplement),/第 2 次/);
    assert.doesNotMatch(await receipt(supplement),/第 1 次/);
    await message(question,'ask-aside');
    const aside=await wait('提问生成新对话',()=>byPrompt(question));
    const source='aside-source-'+aside.id;
    await wait('旁问提示项目排队',async()=>(await read(source,'textContent'))?.includes('等待同项目'));
    assert.equal(aside.source.runId,run.id);
    assert.equal(aside.reviewOnly,true);
    assert.equal(calls.length,2);
    assert.equal((await byPrompt(primary)).supplements.length,3);
    await mouse('aside-origin-'+aside.id);
    await wait('定位原轮次',()=>read('run-'+run.id,'tagName'));
  } finally {release.resolve();}
  await wait('独立提问和排队任务都已完成',async()=>(await byPrompt(question))?.state==='completed' && (await byPrompt(next))?.state==='completed');
  assert.equal(calls.length,4);
  assert.equal((await runs()).filter(item=>item.prompt===next).length,1);
  assert.equal(calls.find(call=>call.prompt.includes(question)).role.id,'manager');
  assert.ok(calls.every(call=>call.role.access==='read'));
  assert.ok(calls.filter(call=>call.role.id!=='manager').every(call=>!call.prompt.includes(question)));
  const forkText='对早先那轮给出另一个方案';
  await waitButton('discuss-run-'+run.id);
  await mouse('discuss-run-'+run.id);
  await wait('分叉问题',()=>read('round-question-text','tagName'));
  await setField('round-question-text',forkText);
  await mouse('round-question-submit');
  const fork=await wait('按指定历史轮次分叉',()=>byPrompt(forkText));
  assert.equal(fork.source.runId,run.id);
  assert.equal(fork.source.snapshot.request,primary);
  await waitButton('trial-run-'+fork.id);
  await mouse('trial-run-'+fork.id);
  await wait('试改来源',()=>read('trial-reference','tagName'));
  assert.ok((await read('trial-reference','textContent')).includes(forkText));
  assert.equal(await read('parallel-add','tagName'),undefined);
  assert.equal(await read('parallel-goal-0','value'),'');
  assert.equal(await read('parallel-start','disabled'),true);
  await setField('parallel-goal-0',trialGoal);
  await waitButton('parallel-start');
  await mouse('parallel-start');
  const trial=await wait('一个方案一个副本',async()=>(await runs()).find(item=>item.source?.trialRunId===fork.id && item.finishedAt));
  assert.equal(trial.state,'completed',trial.error);
  assert.equal(trial.parallel.branches.length,1);
  assert.equal(trial.parallel.state,'ready',trial.parallel.error);
  assert.equal(fs.existsSync(path.join(project,'trial-title.txt')),false);
  await wait('界面显示方案基线',async()=>(await read('open-parallel-'+trial.id,'textContent'))?.includes(trial.parallel.baseDigest.slice(0,10)));
  await mouse('trial-origin-'+trial.id);
  await wait('回到讨论',()=>read('aside-source-'+fork.id,'tagName'));
  console.log('PASS 分叉讨论单方案试改：目标需另填，生成独立副本，基线可见且未改原项目。');
  const stopped=await sendTask(stopTask);
  await wait('原执行已启动',()=>calls.some(call=>call.prompt.includes(stopTask)));
  await waitButton('discuss-run-'+stopped.id);
  await mouse('discuss-run-'+stopped.id);
  await wait('先确认停止',async()=>await read('round-question-submit','textContent')==='确认停止原任务');
  await mouse('round-question-submit');
  await wait('停止后再次要求确认',async()=>await read('round-question-submit','textContent')==='发送只读提问');
  assert.equal((await byPrompt(stopTask)).state,'cancelled');
  assert.ok(!(await runs()).some(item=>item.source?.afterStop));
  await mouse('round-question-submit');
  const replan=await wait('只读重排',async()=>(await runs()).find(item=>item.source?.afterStop && item.state==='completed'));
  assert.equal(replan.source.runId,stopped.id);
  assert.equal(replan.steps[0].access,'read');
  console.log('PASS 接力预览、尝试级回执、消息分流、独立提问与原任务定位、历史分叉、确认停止后只读重排。');
}

module.exports={exerciseRunContext};
