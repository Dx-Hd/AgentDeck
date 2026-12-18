'use strict';

const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {goalControls}=require('./goal-long-ui.cjs');

// Fictitious prices. Use the production CLI protocol with a local Node program
// that writes a trace of reservation ids only, never a prompt, credential or file body.
function adapter() {
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
  const {protocol,method,params}=JSON.parse(fs.readFileSync(0,'utf8'));
  let result;
  if(method==='describe') result={id:'ui-offline-cost',defaultModel:'mock-bounded',access:['read','write'],
    models:[{id:'mock-bounded',paid:true}],costControl:{version:1,enforcement:'hard',currency:'USD',maxPerRequest:0.2}};
  else {
    assert.equal(method,'run');
    assert.equal(params.access,'read');
    const {chargeLimit,role}=params;
    assert.equal(chargeLimit.maximum,0.2);
    assert.equal(chargeLimit.currency,'USD');
    assert.equal(params.model,'mock-bounded');
    fs.appendFileSync(path.join(__dirname,'ui-bounds.jsonl'),JSON.stringify({role:role.id,id:chargeLimit.id})+'\n');
    const edit=Boolean(params.outputSchema?.properties?.edits);
    const answer=edit?{summary:'调整完成',edits:[{path:'search.js',content:"module.exports = function getSearchView(){return 'checked'};\n"}]}:
      {approved:true,detail:'已检查草稿与验收依据'};
    result={access:'read',text:JSON.stringify(answer),model:params.model,chargeId:chargeLimit.id,
      confirmedCost:{amount:edit?0.1:0.2,currency:'USD'}};
  }
  console.log(JSON.stringify({protocol,ok:true,result}));
}

async function exerciseMeteredGoal({project,offline,isolatedStore,useProvider,wait,read,click,mouse,setField,snapshot,dom}) {
  const folder=path.dirname(project),shop=path.join(folder,'metered-shop');
  const script=path.join(folder,'ui-bounded.cjs'),log=path.join(folder,'ui-bounds.jsonl');
  const file=path.join(shop,'search.js'),before="module.exports = function getSearchView(){return 'pending'};\n";
  fs.mkdirSync(shop);
  fs.writeFileSync(file,before,{flag:'wx'});
  fs.writeFileSync(script,'('+adapter.toString()+')();',{flag:'wx'});
  const executable=process.env.AGENTDECK_SMOKE_NODE;
  assert.equal(path.basename(executable).toLowerCase(),'node.exe');
  const tool=await offline.installProvider({schemaVersion:1,protocol:'agentdeck-cli-v1',id:'ui-offline-cost',
    name:'本机模拟计量',executable,args:[script],access:['read','write']});
  const choice={provider:tool,model:'mock-bounded'};
  await dom(()=>window.agentDeck.refreshTools());
  await dom((project,profile)=>window.agentDeck.saveProjectTeam({project,team:{roleIds:['manager','developer'],
    profiles:{manager:profile,developer:profile}}}),shop,choice);
  const {present,press,field}=goalControls({wait,read,mouse,dom,setField});
  const recipe=(await snapshot()).workflows.find(row=>row.name==='商城搜索空状态修复');
  assert.ok(recipe);
  await click('nav-workflows');
  await present('workflow-item-'+recipe.id);
  await click('workflow-item-'+recipe.id);
  await field('workflow-project',shop);
  await press('goal-enabled');
  await press('goal-extended');
  await field('goal-paths','search.js');
  await field('goal-item-0-text','核验本机计量草稿');
  await field('goal-item-0-path','search.js');
  await field('goal-item-0-contains','checked');
  await field('goal-max-cost','0.4');
  await field('goal-currency','USD');
  const blocked=label=>wait(label,async()=>await read('workflow-run','disabled') &&
    await read('workflow-automate','disabled') && await read('workflow-error','textContent'));
  await blocked('没有计费许可禁止运行和创建规则');
  await press('goal-metered');
  const preview=()=>wait('等待金额上限和授权范围',async()=>{
    const error=await read('workflow-error','textContent');
    const text=await read('goal-preview','textContent');
    return text?.includes('mock-bounded')?text:error?.includes('适配器') && error;
  });
  const first=await preview();
  for(const label of ['费用上限 0.4 USD','每次最多 0.2 USD','项目经理','开发工程师','只能用于一次'])
    assert.ok(first.includes(label),label+' '+first);
  const requestLimit='goal-max-request-cost';
  for(const [value,reason] of [['0.200000001',/8 位小数/],['0.40000001',/不得超过总额/]]) {
    await field(requestLimit,value);
    assert.equal(await read('goal-metered','checked'),false);
    assert.match(await blocked('单次费用上限拒绝超精度或超总额'),reason);
  }
  for(const value of ['0','0.0000035','0.19999999']) {
    await field(requestLimit,value);
    assert.equal(await read('goal-metered','checked'),false);
    await press('goal-metered');
    assert.match(await blocked('单次上限低于已登记适配器硬上限'),/单次费用上限/);
    assert.equal(fs.existsSync(log),false);
  }
  await field(requestLimit,'0.20000001');
  assert.equal(await read('goal-metered','checked'),false);
  await press('goal-metered');
  assert.match(await preview(),/单次费用上限 0\.20000001 USD/);
  await field('workflow-project',project);
  assert.equal(await read('goal-metered','checked'),false,'更换项目不得沿用上一个项目的计费勾选');
  await blocked('换项目后原计费预览与权限一并失效');
  await field('workflow-project',shop);
  await blocked('切回原目录仍须重新确认计费');
  await press('goal-metered');
  assert.match(await preview(),/每次最多 0\.2 USD/);
  for(const [id,value,restore] of [['goal-paths','search.js\nother.js','search.js'],
    ['goal-item-0-text','另一条改动要求','核验本机计量草稿'],['goal-max-actions','15','20']]) {
    await field(id,value);
    assert.equal(await read('goal-metered','checked'),false,id+' 变化必须重新授权');
    await blocked('修改目标后清除计费授权 '+id);
    await field(id,restore);
    assert.equal(await read('goal-metered','checked'),false);
    await press('goal-metered');
    assert.match(await preview(),/每次最多 0\.2 USD/);
  }
  await press('goal-extended');
  await press('goal-extended');
  assert.equal(await read('goal-metered','checked'),false);
  await blocked('重开长期模式须重新授权');
  await press('goal-metered');
  assert.match(await preview(),/每次最多 0\.2 USD/);
  assert.equal(fs.existsSync(log),false);
  await field(requestLimit,'');
  await field('goal-max-cost','0.1');
  assert.equal(await read('goal-metered','checked'),false);
  await blocked('修改金额即撤销先前确认');
  await press('goal-metered');
  assert.match(await blocked('预留不足，不能启动'),/硬上限|计量/);
  await field('goal-max-cost','0.4');
  await field(requestLimit,'0.20000001');
  assert.equal(await read('goal-metered','checked'),false);
  await press('goal-metered');
  assert.match(await preview(),/每次最多 0\.2 USD/);
  assert.equal(fs.existsSync(log),false);
  useProvider(input=>{
    assert.equal(input.role.provider,tool);
    assert.notEqual(input.project,shop);
    assert.equal(input.role.access,'read');
    return offline.runStep(input);
  });
  await press('workflow-run');
  const report=await wait('等待本机计量结算',async()=>{
    const rows=await dom(project=>window.agentDeck.goalOverview({project}),shop);
    assert.ok(rows.length<=1);
    return rows.length && !['queued','running'].includes(rows[0].state) && rows[0];
  });
  assert.equal(report.state,'passed',report.reason);
  assert.equal(report.spent,0.4);
  assert.equal(report.config.maxRequestCost,0.20000001);
  assert.deepEqual(report.reportedCosts,[{currency:'USD',amount:0.3}]);
  assert.equal(report.adoptedAt,undefined);
  const inherited=report.config.acceptance.items.find(item=>item.required && item.contains==='getSearchView');
  assert.ok(inherited && report.items.some(item=>item.id===inherited.id && item.state==='passed'));
  const trace=fs.readFileSync(log,'utf8').trim().split('\n').map(row=>JSON.parse(row));
  assert.deepEqual(trace.map(item=>item.role),['developer','manager']);
  assert.deepEqual(trace.map(item=>item.id),report.actions.filter(item=>item.costBound!=null).map(item=>item.id));
  assert.equal(new Set(trace.map(item=>item.id)).size,2);
  await present('run-'+report.runId);
  await click('nav-automations');
  const card='goal-report-'+report.runId;
  await present(card);
  const content=await read(card,'innerText');
  assert.match(content,/已预扣 0\.4 \/ 0\.4/);
  assert.match(content,/单次费用上限 0\.20000001 USD/);
  assert.match(content,/已报告费用 0\.3 USD/);
  assert.doesNotMatch(content,/0000000/);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  await click('nav-board');
  await field('task-board-project',shop.toLowerCase());
  await press('board-view-efficiency');
  const verifyPrice=async(view,disputed)=>{
    const text=await wait(view+' 核对本机模拟计量目标',async()=>{
      const text=await read('board-'+view,'innerText');
      return text?.includes('metered-shop') && (disputed?text.includes('1 轮目标记录待核对'):text.includes('0.3 USD')) && text;
    });
    if(disputed) {
      assert.match(text,/无可确认金额/);
      assert.doesNotMatch(text,/0\.3 USD/);
    } else assert.doesNotMatch(text,/目标记录待核对/);
  };
  await verifyPrice('efficiency',false);
  const thread=isolatedStore.threads.get(report.threadId);
  assert.equal(thread.project,shop);
  const {goal}=thread.runs.find(item=>item.id===report.runId);
  const reserved=goal.spent;
  assert.equal(reserved,0.4);
  // Change only the isolated aggregate. All original charge receipts remain.
  try {
    goal.spent=0;
    isolatedStore.save(thread);
    await press('board-insights-refresh');
    await verifyPrice('efficiency',true);
    await press('board-view-projects');
    await verifyPrice('projects',true);
  } finally {
    goal.spent=reserved;
    isolatedStore.save(thread);
  }
  await press('board-insights-refresh');
  await verifyPrice('projects',false);
  const ruleCount=(await snapshot()).automations.rules.length;
  await click('nav-workflows');
  await present('workflow-item-'+recipe.id);
  await click('workflow-item-'+recipe.id);
  await field('workflow-project',shop);
  await press('goal-enabled');
  await press('goal-extended');
  await field('goal-paths','search.js');
  await field('goal-item-0-text','核对一次性规则的授权范围');
  await field('goal-item-0-path','search.js');
  await field('goal-item-0-contains','checked');
  await field('goal-max-cost','0.4');
  await field(requestLimit,'0.20000001');
  await field('goal-currency','USD');
  await press('goal-metered');
  assert.match(await preview(),/每次最多 0\.2 USD/);
  await press('workflow-automate');
  await present('automation-cost-scope');
  assert.match(await read('automation-goal','textContent'),/单次费用上限 0\.20000001 USD/);
  assert.equal(await read('automation-project','value'),shop);
  assert.equal(await read('automation-workflow','value'),recipe.id);
  for(const field of ['automation-project','automation-choose-project','automation-workflow'])
    assert.equal(await read(field,'disabled'),true,field+' 不能沿用原授权改绑');
  assert.equal(await read('automation-type','disabled'),false);
  await press('automation-cancel-edit');
  await wait('取消计费规则不创建自动化',async()=>!await read('automation-editor','open'));
  assert.equal((await snapshot()).automations.rules.length,ruleCount);
  console.log('PASS 更换项目、路径、条件、动作或重开长期目标清除计费授权，单次规则仅使用已核对范围，取消不保存。');
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,2);
  console.log('PASS 效能和项目总览只采用逐笔核对通过的费用，临时库预留不符时两处均显示待核对，原回执未变。');
  // A standalone, newly authorized goal can afford the first call but
  // cannot reserve the manager's maximum. Never submit the second request.
  await click('nav-workflows');
  await present('workflow-item-'+recipe.id);
  await click('workflow-item-'+recipe.id);
  await field('workflow-project',shop);
  await press('goal-enabled');
  await press('goal-extended');
  await field('goal-paths','search.js');
  await field('goal-item-0-text','只够首轮的计量草稿');
  await field('goal-item-0-path','search.js');
  await field('goal-item-0-contains','checked');
  await press('goal-add');
  await field('goal-item-1-kind','manual');
  await field('goal-item-1-text','确认本机核对说明');
  await field('goal-max-cost','0.2');
  await field('goal-currency','USD');
  assert.equal(await read('goal-metered','checked'),false);
  await press('goal-metered');
  assert.match(await preview(),/费用上限 0\.2 USD/);
  await press('workflow-run');
  const paused=await wait('预扣完全部金额，仍可按原项目人工核验',async()=>{
    const rows=await dom(project=>window.agentDeck.goalOverview({project}),shop);
    return rows.length===2 && rows[0].state==='paused' && rows[0];
  });
  assert.ok(paused.reviewBudgetBlocked && paused.canConfirm && !paused.canResumeNow);
  assert.deepEqual(paused.reportedCosts,[{currency:'USD',amount:0.1}]);
  assert.equal(paused.spent,0.2);
  await present('run-'+paused.runId);
  await click('nav-automations');
  await press('goal-toggle-'+paused.runId);
  const suffix=paused.runId+'-'+paused.items.find(item=>item.kind==='manual').id;
  await field('goal-manual-state-'+suffix,'passed');
  await field('goal-manual-note-'+suffix,'仅确认本机样例展示，未做最终复核');
  await press('goal-confirm-'+suffix);
  await wait('手动核对成功，仍不能越过预算门槛',async()=>!await read('goal-confirm-'+suffix,'tagName') &&
    (await read('goal-report-'+paused.runId,'innerText'))?.includes('剩余费用预算不足以预扣本轮只读复核'));
  assert.equal(await read('goal-resume-'+paused.runId,'tagName'),undefined);
  assert.equal(await read('goal-adopt-'+paused.runId,'tagName'),undefined);
  const updated=(await dom(project=>window.agentDeck.goalOverview({project}),shop))[0];
  assert.equal(updated.runId,paused.runId);
  assert.equal(updated.remaining,paused.remaining);
  assert.deepEqual(updated.actions,paused.actions);
  assert.equal(updated.interventions.length,1);
  assert.equal(updated.interventions[0].action,'confirm');
  assert.equal(updated.canResume,false);
  assert.equal(updated.canConfirm,false);
  assert.equal(updated.spent,paused.spent);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').map(row=>JSON.parse(row).role),['developer','manager','developer']);
  console.log('PASS 仅够首次预扣时可人工补证，不显示恢复或采纳入口，复核无额外动作、预扣或调用。');
  await click('nav-chat');
  await present('prompt');
  console.log('PASS 计费授权改价清空、预留不足拒绝、两次独立计量回执、预扣 0.4 与实报 0.3 USD 一致。仅本地合成金额，未采纳。');
}
module.exports={exerciseMeteredGoal};
