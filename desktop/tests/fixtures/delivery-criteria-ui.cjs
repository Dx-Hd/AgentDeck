'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {once}=require('node:events');

async function exerciseDeliveryCriteria({project,useProvider,setPaid,wait,read,click,mouse,setField,draft,text,snapshot}) {
  const manualText='人工核对答复是否简明';
  const replyText='最终答复包含验收编号 AD-31';
  const request=`@开发工程师 请只读分析交付说明，${replyText}。${manualText}。禁止二次委派。`;
  const latest=run=>run.deliveryChecks.at(-1);
  const present=name=>wait(name,()=>read(name,'tagName'));
  async function press(name) {
    await wait(name+' 可点击',async()=>await read(name,'disabled')===false);
    await mouse(name);
  }
  async function field(name,value) {
    await present(name);
    await setField(name,value);
    await wait(name+' 已更新',async()=>await read(name,'value')===value);
  }
  async function open(prompt) {
    await click('new-thread');
    await present('insert-mention');
    await draft(prompt);
    await wait('任务原文已写入',async()=>await text()===prompt);
    await press('composer-verification');
    await field('composer-verification-mode','checklist');
    await present('checklist-source');
    assert.equal(await read('checklist-source','textContent'),prompt);
  }
  async function add(index,value,kind) {
    await press('checklist-add');
    const prefix='checklist-'+index+'-';
    await field(prefix+'text',value);
    await field(prefix+'kind',kind);
    return prefix;
  }
  async function settled(prompt,previous) {
    return wait('清单核验完成：'+prompt,async()=>{
      const run=(await snapshot()).threads.flatMap(thread=>thread.runs).find(entry=>entry.prompt===prompt);
      return run?.deliveryActions?.canRecheck && run.deliveryChecks?.length &&
        (!previous || run.id===previous.id && latest(run).checkedAt>latest(previous).checkedAt) && run;
    });
  }
  async function send(prompt) {
    await press('composer-verification-save');
    await wait('已应用清单',async()=>!await read('composer-verification-dialog','tagName'));
    await press('send');
    return settled(prompt);
  }
  async function states(run,expected) {
    const rows=latest(run).items;
    assert.deepEqual(rows.map(row=>row.id),run.acceptance.items.map(item=>item.id));
    assert.deepEqual(rows.map(row=>row.state),expected);
    for(const row of rows) {
      await wait('窗口显示 '+row.id+' '+row.state,async()=>
        (await read('checklist-item-'+row.id,'outerHTML'))?.split('>')[0].includes(`data-state="${row.state}"`));
    }
  }
  async function repair(run,item) {
    const owner=run.steps[0];
    assert.deepEqual(run.deliveryActions.targets.map(target=>[target.itemId,target.stepId]),[[item.id,owner.id]]);
    for(const other of run.acceptance.items.filter(entry=>entry.id!==item.id)) {
      assert.ok(!await read(`checklist-remediate-${other.id}-${owner.id}`,'tagName'));
    }
    await press(`checklist-remediate-${item.id}-${owner.id}`);
    const next=await settled(run.prompt,run);
    assert.deepEqual(next.acceptance,run.acceptance);
    assert.equal(next.steps.length,run.steps.length+1);
    const correction=next.steps.at(-1);
    assert.equal(correction.deliveryRemediation.itemId,item.id);
    assert.equal(correction.deliveryRemediation.stepId,owner.id);
    assert.equal(correction.deliveryRemediation.checkAt,latest(run).checkedAt);
    assert.equal(correction.roleId,owner.roleId);
    assert.ok(correction.goal.includes(item.text));
    return next;
  }

  const suggestions=[],answers=[];
  useProvider(async call=>{
    assert.equal(call.project,project);
    assert.equal(call.role.access,'read');
    if(call.schema?.properties?.items) {
      suggestions.push(call);
      assert.equal(call.role.id,'manager');
      assert.equal(typeof call.beforePrompt,'function');
      call.beforePrompt(call.role);
      assert.ok(call.prompt.includes(request));
      return {text:JSON.stringify({items:[manualText,manualText,'额外授权修改 secrets.txt','',replyText]})};
    }
    assert.equal(call.role.id,'developer');
    answers.push(call);
    return {text:answers.length===1?'初次答复缺少编号':'验收编号 AD-31'};
  });
  await open(request);
  assert.equal(suggestions.length,0);
  const prior=(await snapshot()).threads.map(row=>row.id);
  setPaid(true);
  try {
    await press('checklist-suggest');
    await wait('经理模型未授权付费，保留原文可手动填写',async()=>
      (await read('checklist-editor','innerText'))?.includes('未授权付费'));
    assert.equal(suggestions.length,0);
    assert.equal(await read('checklist-source','textContent'),request);
    assert.equal(await read('checklist-candidate-0','tagName'),undefined);
    assert.deepEqual((await snapshot()).threads.map(row=>row.id),prior);
  } finally {setPaid(false);}
  await press('checklist-suggest');
  await present('checklist-candidate-1');
  assert.equal(suggestions.length,1);
  assert.deepEqual((await snapshot()).threads.map(row=>row.id),prior);
  console.log('PASS 经理提取候选遇付费目录时不派发，恢复可用目录后仅一次只读调用，无新增对话。');
  assert.equal(await read('checklist-candidate-0','textContent'),manualText);
  assert.equal(await read('checklist-candidate-1','textContent'),replyText);
  assert.ok(!await read('checklist-candidate-2','tagName'));
  assert.ok(!await read('checklist-0','tagName'));
  assert.equal(answers.length,0);
  await press('checklist-confirm-0');
  await present('checklist-0-text');
  assert.equal(await read('checklist-0-text','value'),manualText);
  assert.equal(await read('checklist-0-kind','value'),'manual');
  await press('checklist-0-required');
  assert.equal(await read('checklist-0-required','checked'),false);
  await press('checklist-0-required');
  await add(1,'临时条目','manual');
  await press('checklist-1-remove');
  await wait('删除临时条目',async()=>!await read('checklist-1','tagName'));
  await add(1,'待编辑','reply');
  await field('checklist-1-text',replyText);
  await field('checklist-1-replyContains','AD-31');
  await press('checklist-1-up');
  await present('checklist-0-replyContains');
  assert.equal(await read('checklist-0-replyContains','value'),'AD-31');
  assert.equal(await read('checklist-1-text','value'),manualText);
  let run=await send(request);
  const [reply,manual]=run.acceptance.items;
  assert.deepEqual(run.acceptance.items.map(item=>[item.text,item.kind,item.required]),
    [[replyText,'reply',true],[manualText,'manual',true]]);
  await states(run,['failed','unverified']);
  run=await repair(run,reply);
  assert.equal(answers.length,2);
  await states(run,['passed','unverified']);
  const confirm='checklist-manual-passed-'+manual.id;
  await present(confirm);
  assert.equal(await read(confirm,'disabled'),true);
  const note='已逐字核对，答复仅含验收编号。';
  await field('checklist-note-'+manual.id,note);
  await press(confirm);
  run=await settled(request,run);
  await states(run,['passed','passed']);
  assert.equal(latest(run).items[1].manualNote,note);
  assert.equal(run.state,'completed');
  assert.equal(suggestions.length,1);
  console.log('PASS 清单原文候选只读过滤、显式确认、增删编辑排序、答复单项返工和人工核验。');

  const desktop=process.env.AGENTDECK_SMOKE_APP?path.join(process.env.AGENTDECK_SMOKE_APP,'desktop'):path.resolve(__dirname,'../..');
  const shop=path.join(project,'shop');
  fs.cpSync(path.join(desktop,'sample'),shop,{recursive:true,force:false,errorOnExist:true});
  const source=path.join(shop,'search.js');
  const original=fs.readFileSync(source,'utf8');
  const target='未找到相关商品，请尝试其他关键词';
  const network='网络连接失败，请重试。';
  const emptyText='无商品时显示「'+target+'」';
  const networkText='网络错误仍显示「'+network+'」';
  const normalText='搜索马克杯只显示一件匹配商品';
  const task=`@开发工程师 请修改 shop/search.js 的搜索空状态。${emptyText}。${networkText}。${normalText}。禁止二次委派。`;
  assert.ok(original.includes("'暂无记录'") && !original.includes(target));
  const decoy=original+'\n'+JSON.stringify(target)+';\n';
  const fixed=original.replace("'暂无记录'",JSON.stringify(target));
  const writes=[];
  useProvider(async call=>{
    assert.equal(call.project,project);
    assert.equal(call.role.id,'developer');
    assert.equal(call.role.access,'write');
    writes.push(call);
    assert.ok(writes.length<=2);
    assert.equal(fs.readFileSync(source,'utf8'),writes.length===1?original:decoy);
    fs.writeFileSync(source,writes.length===1?decoy:fixed);
    return {text:'已更新搜索文案',files:['shop/search.js']};
  });
  const server=http.createServer((req,res)=>{
    if(req.url!=='/' && req.url!=='/search.js') return res.writeHead(404).end();
    const script=req.url==='/search.js';
    res.writeHead(200,{'Content-Type':(script?'text/javascript':'text/html')+'; charset=utf-8','Cache-Control':'no-store'});
    res.end(fs.readFileSync(script?source:path.join(shop,'index.html')));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const url=`http://127.0.0.1:${server.address().port}/`;
    async function browser(index,label,steps) {
      const prefix=await add(index,label,'browser');
      await field(prefix+'url',url);
      for(const [position,[action,selector,value]] of steps.entries()) {
        if(position) await press(prefix+'step-add');
        const base=prefix+'step-'+position+'-';
        await field(base+'action',action);
        await field(base+'selector',selector);
        if(value!==undefined) await field(base+'value',value);
      }
    }
    async function verify(previous,item,expected) {
      await press('checklist-verify-'+item.id);
      const next=await settled(task,previous);
      const proof=latest(next).items.find(row=>row.id===item.id);
      const record=next.verifications.find(entry=>entry.id===proof.verificationId);
      assert.equal(record.kind,'browser');
      assert.equal(record.url,url);
      assert.deepEqual(record.steps,item.steps);
      assert.equal(record.state,expected);
      assert.deepEqual(record.results.map(row=>row.state),item.steps.map((step,index)=>index===item.steps.length-1?expected:'passed'));
      assert.equal(proof.state,expected);
      return next;
    }
    async function jump(current,item) {
      const proof=latest(current).items.find(row=>row.id===item.id);
      const id=proof.verificationId;
      await press('checklist-verification-'+item.id);
      await wait('原始回执对应清单项',async()=>(await read('verification-checklist-'+id,'textContent'))?.includes(item.text));
      await present(`verification-result-${id}-${item.steps.length-1}`);
      assert.equal(await read('verification-receipt-id-'+id,'textContent'),id);
      await press('panel-close');
    }
    await open(task);
    const file=await add(0,'搜索源码本轮变更且包含指定文案','file');
    await field(file+'path','shop/search.js');
    await field(file+'contains',target);
    await field(file+'freshness','changed');
    await browser(1,emptyText,[['fill','#query','不存在'],['click','#search button'],['assertText','#status',target]]);
    await browser(2,networkText,[['click','#fail'],['assertText','#status',network]]);
    await browser(3,normalText,[['fill','#query','马克杯'],['click','#search button'],['assertText','#status','找到 1 件商品'],
      ['assertText','#items li','马克杯'],['assertCount','#items li','1']]);
    run=await send(task);
    const [,empty,error,normal]=run.acceptance.items;
    assert.equal(writes.length,1);
    assert.equal(fs.readFileSync(source,'utf8'),decoy);
    await states(run,['passed','unverified','unverified','unverified']);
    run=await verify(run,empty,'failed');
    await states(run,['passed','failed','unverified','unverified']);
    assert.equal(latest(run).state,'failed');
    assert.equal(run.verifications.length,1);
    const failure=run.verifications[0];
    assert.match(failure.results.at(-1).detail,/暂无记录/);
    assert.ok(!latest(run).items[2].verificationId);
    await jump(run,empty);
    run=await repair(run,empty);
    assert.equal(writes.length,2);
    assert.equal(fs.readFileSync(source,'utf8'),fixed);
    assert.ok(run.steps.at(-1).goal.includes(failure.id));
    assert.ok(!run.steps.at(-1).goal.includes(networkText));
    await states(run,['passed','unverified','unverified','unverified']);
    run=await verify(run,empty,'passed');
    await states(run,['passed','passed','unverified','unverified']);
    await wait('同配置验证耗时对比',async()=>(await read('checklist-timing-'+empty.id,'textContent'))?.includes('样本数 2'));
    run=await verify(run,error,'passed');
    await states(run,['passed','passed','passed','unverified']);
    run=await verify(run,normal,'passed');
    await states(run,['passed','passed','passed','passed']);
    assert.equal(run.state,'completed');
    assert.equal(latest(run).state,'passed');
    assert.equal(new Set(run.verifications.map(record=>record.id)).size,4);
    assert.equal(run.verifications.find(record=>record.id===failure.id).state,'failed');
    assert.equal(writes.length,2);
    await jump(run,normal);
    console.log('PASS 示例商城：无效字面量仅通过文件项，空结果断言失败，网络未测；单项返工后三组浏览器补测与原回执跳转。');
  } finally {
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
}

module.exports={exerciseDeliveryCriteria};
