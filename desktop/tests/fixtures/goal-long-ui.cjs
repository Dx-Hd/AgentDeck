'use strict';

const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

async function exerciseLongGoal({project,wait,read,click,mouse,setField,dom,snapshot,useProvider}) {
  const root=path.join(path.dirname(project),'timed-shop');
  fs.mkdirSync(root);
  const file=path.join(root,'search.js');
  const before="module.exports = function getSearchView(){return 'slow'};\n";
  const after=before.replace('slow','fast');
  fs.writeFileSync(file,before,{flag:'wx'});
  fs.writeFileSync(path.join(root,'search.test.cjs'),[
    "const test=require('node:test'); const assert=require('node:assert/strict');",
    "test('商品搜索',async()=>{const value=require('./search.js')();",
    "assert.ok(['slow','fast'].includes(value));",
    "await require('node:timers/promises').setTimeout(value==='slow'?650:10);});",
  ].join('\n'),{flag:'wx'});
  const {present,press,field}=goalControls({wait,read,mouse,dom,setField});
  const recipe=(await snapshot()).workflows.find(row=>row.name==='商城搜索空状态修复');
  assert.ok(recipe);
  await click('nav-workflows');
  await present('workflow-item-'+recipe.id);
  await click('workflow-item-'+recipe.id);
  await field('workflow-project',root);
  await press('goal-enabled');
  await press('goal-extended');
  await field('goal-duration','30');
  await field('goal-parallelism','2');
  await field('goal-max-rounds','5');
  await field('goal-max-reworks','3');
  await field('goal-max-actions','10');
  await field('goal-paths','search.js');
  await field('goal-item-0-kind','test');
  await field('goal-item-0-text','核对搜索耗时');
  await field('goal-item-0-scriptId','node:test');
  await press('goal-benchmark');
  await field('goal-improvement','5');
  const preview=await wait('预览本次运行边界',async()=>{
    const value=await read('goal-preview','textContent');
    return value?.includes('性能验收') && value;
  });
  for(const value of ['最长 30 分钟','最多并行 2','5 轮','返工 3 次','10 次动作','每组 3 次','5%','getSearchView'])
    assert.ok(preview.includes(value),value+' '+preview);
  await field('goal-max-actions','401');
  await wait('超预算时禁止启动',async()=>await read('workflow-run','disabled') && !!await read('workflow-error','textContent'));
  await field('goal-max-actions','10');
  await wait('恢复为合法配置',async()=>!(await read('workflow-error','textContent')) && !!await read('goal-preview','textContent'));
  const calls=[];
  useProvider(async input=>{
    assert.equal(input.role.access,'read');
    assert.equal(input.sessionId,undefined);
    assert.notEqual(input.project,root);
    input.beforePrompt(input.role);
    const editing=!!input.schema?.properties?.edits;
    if(!editing) assert.ok(input.schema?.properties?.approved);
    calls.push(editing?'edit':'review');
    assert.equal(fs.readFileSync(file,'utf8'),before);
    assert.equal(fs.readFileSync(path.join(input.project,'search.js'),'utf8'),editing?before:after);
    return {text:JSON.stringify(editing?{summary:'已调整搜索',edits:[{path:'search.js',content:after}]}:
      {approved:true,detail:'已复核本轮前后样本与验收。'})};
  });
  await press('workflow-run');
  const report=await wait('性能目标得到实际回执',async()=>{
    const records=await dom(project=>window.agentDeck.goalOverview({project}),root);
    assert.ok(records.length<=1);
    return records.length && !['queued','running'].includes(records[0].state) && records[0];
  });
  assert.equal(report.state,'passed',report.reason);
  assert.deepEqual(calls,['edit','review']);
  assert.equal(report.remaining,0);
  assert.equal(report.checks.length,8);
  assert.equal(report.checks.filter(row=>row.trusted && row.exitCode===0).length,8);
  assert.equal(report.performance.before.times.length,3);
  assert.ok(report.performance.improvement>=5);
  assert.equal(report.adoptedAt,undefined);
  await present('run-'+report.runId);
  await click('nav-automations');
  const card='goal-report-'+report.runId;
  await present(card);
  const content=await read(card,'innerText');
  for(const value of ['项目测试进程耗时','中位数','P95','基线','复测','分工和依赖','隔离草稿','待处理'])
    assert.ok(content.includes(value),value+' '+content);
  const plan='goal-plan-'+report.runId;
  await dom(id=>document.querySelector('[data-testid="'+id+'"] summary').click(),plan);
  const planText=await read(plan,'innerText');
  for(const value of ['开发工程师','项目经理','SHA-256',report.changes[0].after.slice(0,12)])
    assert.ok(planText.includes(value),value+' '+planText);
  assert.equal(await dom(id=>{
    const el=document.querySelector('[data-testid="'+id+'"]');
    return el.scrollWidth<=el.clientWidth+1;
  },card),true);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  await press('goal-retain-'+report.runId);
  await present('goal-retain-confirm-'+report.runId);
  assert.match(await read(card,'innerText'),/不能再从本轮采纳/);
  assert.ok((await dom(project=>window.agentDeck.goalOverview({project}),root))[0].canAdopt);
  await press('goal-retain-confirm-'+report.runId);
  await wait('保留草稿后仅可查阅',async()=> (await read(card,'innerText'))?.includes('已保留草稿，未采纳'));
  for(const button of ['adopt','retain','resume']) assert.equal(await read('goal-'+button+'-'+report.runId,'tagName'),undefined);
  const [kept]=await dom(project=>window.agentDeck.goalOverview({project}),root);
  assert.equal(kept.state,'passed');
  assert.ok(kept.retainedAt && !kept.adoptedAt && !kept.canAdopt && !kept.canRetain);
  assert.deepEqual(kept.checks,report.checks);
  assert.equal(fs.readFileSync(file,'utf8'),before);
  await click('nav-chat');
  await present('prompt');
  await press('goal-task-diff-'+report.runId);
  await wait('保留后能看隔离差异',async()=> (await read('goal-status-'+report.runId,'innerText'))?.includes('收起草稿差异'));
  assert.equal(fs.readFileSync(file,'utf8'),before);
  assert.deepEqual(calls,['edit','review']);
  console.log('PASS 两次确认后保留草稿并结束，原项目未改，八份回执与草稿差异仍可查阅。');
  console.log('PASS 长期目标启用时长、并行上限、轮次、返工预算，越界配置不可启动。真实进程回执 8/8，任务依赖和变更 SHA 均与原记录一致，未自动采纳。');
}
function goalControls({wait,read,mouse,dom,setField}) {
  const present=name=>wait('等待 '+name,()=>read(name,'tagName'));
  const press=async name=>{await wait('按钮可用 '+name,async()=>await read(name,'disabled')===false);await mouse(name);};
  const field=async(name,value)=>{
    await present(name);
    if(await read(name,'type')==='number') {
      await dom((id,text)=>{
        const field=document.querySelector('[data-testid="'+id+'"]');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,text);
        field.dispatchEvent(new Event('input',{bubbles:true}));
      },name,value);
    } else await setField(name,value);
    await wait('修改 '+name,async()=>await read(name,'value')===value);
  };
  return {present,press,field};
}
module.exports={exerciseLongGoal,goalControls};
