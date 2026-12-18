'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {dialog}=require('electron');

async function exerciseGoal({desktop,project,useProvider,wait,read,click,mouse,setField,draft,text,snapshot,dom}) {
  const shop=path.join(path.dirname(project),'goal-shop');
  fs.cpSync(path.join(desktop,'sample'),shop,{recursive:true,force:false,errorOnExist:true});
  const source=path.join(shop,'search.js');
  const original=fs.readFileSync(source,'utf8');
  const baseline=original.replace('暂无记录','暂时没有匹配的商品');
  const target='未找到相关商品，请尝试其他关键词';
  const fixed=original.replace('暂无记录',target);
  const broken=fixed.replace('网络连接失败，请重试。','网络连接失败。');
  assert.notEqual(baseline,original);
  assert.notEqual(broken,fixed);
  const name='商城搜索空状态修复';
  const prompt='@开发工程师 请修改商城搜索空状态提示，确保网络错误时仍提示重试。禁止二次委派。';
  const prohibited='禁止修改商城首页';
  const fileText='无匹配商品时提示更换关键词';
  const testText='搜索空状态、网络失败和匹配数量测试通过';
  const present=control=>wait(control,()=>read(control,'tagName'));
  const ready=control=>wait(control+' 可操作',async()=>await read(control,'disabled')===false);
  async function press(control) {
    await ready(control);
    await mouse(control);
  }
  async function field(control,value) {
    await ready(control);
    await setField(control,value);
    await wait(control+' 已更新',async()=>await read(control,'value')===value);
  }
  function checkShop(expected) {
    assert.equal(fs.readFileSync(source,'utf8'),expected);
    for(const file of ['index.html','search.test.cjs']) {
      assert.deepEqual(fs.readFileSync(path.join(shop,file)),fs.readFileSync(path.join(desktop,'sample',file)));
    }
  }
  const overview=()=>dom(project=>window.agentDeck.goalOverview({project}),shop);

  await click('new-thread');
  await present('select-project');
  const openDialog=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[shop]});
    await press('select-project');
    await wait('切换到隔离商城',async()=>await read('select-project','title')===shop);
  } finally {
    dialog.showOpenDialog=openDialog;
  }
  useProvider(async call=>{
    call.beforePrompt?.(call.role);
    assert.equal(call.project,shop);
    assert.deepEqual([call.role.id,call.role.access],['developer','write']);
    checkShop(original);
    fs.writeFileSync(source,baseline);
    return {text:'已调整搜索空状态提示。',files:['search.js']};
  });
  await draft(prompt);
  await wait('商城普通写入请求',async()=>await text()===prompt);
  await press('send');
  const completed=await wait('商城普通写入完成',async()=>{
    const thread=(await snapshot()).threads.find(entry=>entry.project===shop && entry.runs.some(run=>run.prompt===prompt));
    const run=thread?.runs.find(entry=>entry.prompt===prompt);
    return run?.finishedAt && !thread.projectBusy && run;
  });
  assert.equal(completed.state,'completed',completed.error);
  assert.deepEqual(completed.steps.map(step=>[step.roleId,step.access]),[['developer','write']]);
  checkShop(baseline);
  await press('workflow-capture-'+completed.id);
  await wait('保存为流程',()=>read('workflow-save-dialog','open'));
  await field('workflow-name',name);
  await press('workflow-use-conditions');
  await field('workflow-file-template','search.js');
  await field('workflow-text-template','getSearchView');
  await field('workflow-freshness-template','changed');
  await press('workflow-save');
  await wait('流程使用隔离商城',async()=>await read('workflow-project','value')===shop);
  await ready('goal-enabled');
  assert.equal(await read('goal-enabled','checked'),false);
  await press('goal-enabled');
  await field('goal-paths','search.js');
  await field('goal-prohibited',prohibited);
  await field('goal-item-0-text',fileText);
  await field('goal-item-0-path','search.js');
  await field('goal-item-0-contains',target);
  await press('goal-add');
  await field('goal-item-1-kind','test');
  await field('goal-item-1-text',testText);
  await field('goal-item-1-scriptId','node:test');
  const preview=await wait('目标验收预览',async()=>{
    const error=await read('workflow-error','innerText');
    assert.ok(!error,error);
    return read('goal-preview','textContent');
  });
  for(const detail of ['search.js',prohibited,target,testText,'node:test']) assert.ok(preview.includes(detail),preview);
  assert.deepEqual(await overview(),[]);

  let edits=0,reviews=0;
  useProvider(async call=>{
    call.beforePrompt?.(call.role);
    checkShop(baseline);
    assert.equal(call.role.access,'read');
    assert.notEqual(call.project,shop);
    assert.ok(call.prompt.includes(prohibited));
    const current=fs.readFileSync(path.join(call.project,'search.js'),'utf8');
    if(call.schema?.properties?.edits) {
      assert.equal(call.role.id,'developer');
      assert.equal(current,edits===0?baseline:broken);
      edits++;
      assert.ok(edits<=2,'只允许一次返工');
      const content=edits===1?broken:fixed;
      return {text:JSON.stringify({summary:edits===1?'已更新搜索提示。':'已恢复网络失败的重试提示。',edits:[{path:'search.js',content}]})};
    }
    assert.ok(call.schema?.properties?.approved,'仅允许目标修改和只读复核');
    assert.equal(call.role.id,'manager');
    reviews++;
    assert.equal(current,reviews===1?broken:fixed);
    return {text:JSON.stringify({approved:true,detail:'已只读核对商城搜索的交付回执。'})};
  });
  await press('workflow-run');
  const report=await wait('商城目标返工结束',async()=>{
    const error=await read('workflow-error','innerText');
    assert.ok(!error,error);
    const records=await overview();
    assert.ok(records.length<=1,'单次运行只创建一个目标');
    const current=records[0];
    return current && !['queued','running'].includes(current.state) && current;
  });
  assert.equal(report.state,'passed',report.reason);
  assert.equal(report.name,name);
  assert.equal(report.project,shop);
  assert.equal(report.round,2);
  assert.deepEqual(report.rounds.map(round=>[round.number,round.state]),[[1,'failed'],[2,'passed']]);
  assert.equal(edits,2);
  assert.equal(reviews,2);
  assert.deepEqual(report.config.allowedPaths,['search.js']);
  assert.ok(report.config.prohibited.includes(prohibited));
  assert.equal(report.config.maxReworks,1);
  assert.equal(report.actions.length,edits+reviews+2);
  assert.equal(report.remaining,report.config.maxActions-report.actions.length);
  assert.deepEqual(report.files,['search.js']);
  assert.ok(report.canAdopt && !report.adoptedAt);
  const testItem=report.items.find(item=>item.kind==='test' && item.text===testText);
  assert.ok(testItem);
  assert.ok(report.items.some(item=>item.kind==='file' && item.text===fileText));
  assert.ok(report.config.acceptance.items.some(item=>item.kind==='file' && item.path==='search.js' &&
    item.contains==='getSearchView' && item.freshness==='changed' && item.required));
  assert.equal(report.items.length,3);
  assert.ok(report.items.every(item=>item.required && item.state==='passed'),JSON.stringify(report.items));
  const thread=(await snapshot()).threads.find(entry=>entry.id===report.threadId);
  const run=thread.runs.find(entry=>entry.id===report.runId);
  assert.deepEqual(run.verifications.map(record=>[record.scriptId,record.workbenchTest,record.state,record.exitCode]),[
    ['node:test',true,'failed',1],['node:test',true,'passed',0],
  ]);
  const first=run.deliveryChecks[0].items;
  assert.deepEqual(first.filter(item=>item.state!=='passed').map(item=>[item.id,item.state]),[[testItem.id,'failed']]);
  checkShop(baseline);

  await present('run-'+report.runId);
  await click('nav-automations');
  const card='goal-report-'+report.runId;
  await present(card);
  const markdown=path.join(path.dirname(shop),'goal-report.md');
  const originalDialog=dialog.showSaveDialog;
  dialog.showSaveDialog=async()=>({canceled:false,filePath:markdown});
  try {
    await press('goal-save-'+report.runId);
    await wait('持续目标 Markdown 落盘',()=>fs.existsSync(markdown) && fs.readFileSync(markdown,'utf8').includes('下一步'));
    const body=fs.readFileSync(markdown,'utf8');
    for(const value of ['持续目标报告','search.js',fileText,testText,'第 1 轮','第 2 轮','隔离草稿','退出码 0']) assert.ok(body.includes(value),body);
  } finally {dialog.showSaveDialog=originalDialog;}
  const body=await read(card,'innerText');
  for(const detail of [name,fileText,testText,'search.js','隔离草稿']) assert.ok(body.includes(detail),body);
  await dom(control=>document.querySelector('[data-testid="'+control+'"] details summary').click(),card);
  const history=await read(card,'innerText');
  for(const detail of ['第 1 轮 · 失败','第 2 轮 · 通过','返工','只读复核']) assert.ok(history.includes(detail),history);
  const adopt='goal-adopt-'+report.runId;
  await press(adopt);
  const confirm='goal-adopt-confirm-'+report.runId;
  await ready(confirm);
  checkShop(baseline);
  await press(confirm);
  const adopted=await wait('本机明确采纳商城草稿',async()=>{
    const error=await read('goal-error','innerText');
    assert.ok(!error,error);
    const current=(await overview()).find(entry=>entry.runId===report.runId);
    return current?.adoptedAt && current;
  });
  assert.ok(adopted.version>report.version);
  assert.equal(adopted.canAdopt,false);
  await wait('报告已采纳且无法重复采纳',async()=>
    (await read(card,'innerText'))?.includes('已采纳') && !await read(adopt,'tagName'));
  checkShop(fixed);
  console.log('PASS 普通写入保存流程，商城目标继承验收，隔离草稿真实 Node 测试失败后返工一次通过，只读复核并由本机确认采纳。');
}

module.exports={exerciseGoal};
