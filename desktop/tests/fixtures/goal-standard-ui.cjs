'use strict';

const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {goalControls}=require('./goal-long-ui.cjs');

const name='标准模式 · 核对标题';
const prompt='@开发工程师 请修改 title.txt 的状态标题，保留其他文件。禁止二次委派。';
const before='待核对\n',after='已核对\n',protectedText='不能更改其他文件';
const testBody=[
  "const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');",
  "test('状态标题及保留项',()=>{",
  "  assert.equal(fs.readFileSync('title.txt','utf8'),'已核对\\n');",
  "  assert.equal(fs.readFileSync('keep.txt','utf8'),'保留\\n');",
  "});",
].join('\n');
const hash=value=>createHash('sha256').update(value).digest('hex');

function original(project,title) {
  const contents={'keep.txt':'保留\n','title.test.cjs':testBody,'title.txt':title};
  assert.deepEqual(fs.readdirSync(project).sort(),Object.keys(contents));
  for(const [file,expected] of Object.entries(contents)) {
    const target=path.join(project,file);
    assert.ok(fs.lstatSync(target).isFile());
    assert.deepEqual(fs.readFileSync(target),Buffer.from(expected),file);
  }
}

// The ordinary conversation creates a real source workflow. Only that first
// call may write a file. Every later call is a read-only proposal or review.
function fixtureProvider(project,profile,calls) {
  return async input=>{
    const {role,schema,signal}=input;
    if(!calls.length) {
      assert.equal(input.project,project);
      assert.deepEqual([role.id,role.access],['developer','write']);
      input.beforePrompt(role);
      fs.writeFileSync(path.join(project,'title.txt'),before,{flag:'wx'});
      calls.push('source');
      return {text:'已写入待核对标题。',files:['title.txt']};
    }
    assert.equal(role.access,'read');
    assert.equal(input.sessionId,undefined);
    assert.equal(path.dirname(path.dirname(fs.realpathSync(input.project))),path.join(profile,'proposal-workspaces'));
    assert.ok(input.prompt.includes(protectedText));
    original(project,before);
    input.beforePrompt(role);
    const editing=!!schema?.properties?.edits;
    assert.equal(role.id,editing?'developer':'manager');
    assert.equal(fs.readFileSync(path.join(input.project,'title.txt'),'utf8'),editing?before:after);
    if(!editing) {
      assert.ok(schema?.properties?.approved);
      assert.match(input.prompt,/"verificationId":/);
      calls.push('review');
      return {text:JSON.stringify({approved:true,detail:'已核对草稿标题与工作台测试回执。'})};
    }
    if(calls.length===1) {
      // The engine has already charged this dispatch. Leave it in flight
      // until the normal pause button interrupts the provider.
      calls.push('paused-write');
      await delay(25000,undefined,{signal});
      assert.fail('未收到窗口暂停指令');
    }
    calls.push('write');
    return {text:JSON.stringify({summary:'已核对标题。',edits:[{path:'title.txt',content:after}]})};
  };
}

function controls({dom,wait,button}) {
  const read=(id,key)=>dom((id,key)=>document.querySelector('[data-testid="'+id+'"]')?.[key],id,key);
  const setField=(id,value)=>dom((id,value)=>{
    const field=document.querySelector('[data-testid="'+id+'"]');
    if(field.disabled || !field.getClientRects().length || field.closest('[inert]')) throw new Error('字段不可用 '+id);
    field.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id,value);
  const {field,present}=goalControls({wait,read,dom,mouse:button,setField});
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  return {read,field,present,snapshot};
}

async function capture({button,wait,read,field,snapshot},project) {
  const {dialog}=require('electron');
  await button('new-thread');
  const pick=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[project]});
    await button('select-project');
    await wait('选择临时标题项目',async()=>await read('select-project','title')===project);
  } finally {dialog.showOpenDialog=pick;}
  await field('prompt',prompt);
  await button('send');
  const source=await wait('普通任务完成后才能保存为流程',async()=>{
    const thread=(await snapshot()).threads.find(row=>row.project===project && row.runs.some(run=>run.prompt===prompt));
    const run=thread?.runs.find(row=>row.prompt===prompt);
    return run?.finishedAt && !thread.projectBusy && run;
  });
  assert.equal(source.state,'completed',source.error);
  original(project,before);
  await button('workflow-capture-'+source.id);
  await wait('保存为流程',()=>read('workflow-save-dialog','open'));
  await field('workflow-name',name);
  await button('workflow-use-conditions');
  await field('workflow-file-template','title.txt');
  await field('workflow-text-template',after.trim());
  await field('workflow-freshness-template','changed');
  await button('workflow-save');
  await wait('本机项目流程',async()=>{
    const error=await read('workflow-save-error','textContent');
    assert.ok(!error,error);
    return await read('workflow-project','value')===project;
  });
  const flow=(await snapshot()).workflows.find(item=>item.source?.runId===source.id);
  assert.equal(flow.name,name);
  assert.deepEqual(flow.steps.map(step=>[step.roleId,step.access]),[['developer','write']]);
  return flow.id;
}

async function configure({button,read,wait,field,present}) {
  const preview=()=>wait('目标预览可启动',async()=>{
    const error=await read('workflow-error','textContent');
    assert.ok(!error,error);
    return await read('workflow-run','disabled')===false && await read('goal-preview','textContent');
  });
  const blocked=pattern=>wait('无效预算同时阻止启动和保存为规则',async()=>
    await read('workflow-run','disabled') && await read('workflow-automate','disabled') &&
    pattern.test(await read('workflow-error','textContent')));
  await present('goal-enabled');
  assert.equal(await read('goal-enabled','checked'),false);
  await button('goal-enabled');
  assert.equal(await read('goal-extended','checked'),false);
  await field('goal-paths','title.txt');
  await field('goal-prohibited',protectedText);
  await field('goal-item-0-kind','test');
  await field('goal-item-0-text','标题与保留文件均符合预期');
  await field('goal-item-0-scriptId','node:test');
  const ordinary=await preview();
  assert.match(ordinary,/最多 3 轮/);
  assert.doesNotMatch(ordinary,/最多并行/);
  assert.ok(ordinary.includes(after.trim()),ordinary);
  await button('goal-extended');
  await field('goal-duration','30');
  await field('goal-parallelism','2');
  await field('goal-max-rounds','5');
  await field('goal-max-reworks','2');
  await field('goal-max-actions','401');
  await blocked(/400/);
  await field('goal-max-actions','7');
  await field('goal-max-cost','1');
  await field('goal-currency','CNY');
  await blocked(/计费权限/);
  assert.equal(await read('goal-metered','checked'),false);
  await field('goal-max-cost','');
  const extended=await preview();
  for(const text of ['最长 30 分钟','最多并行 2','5 轮','返工 2 次','7 次动作','title.txt',protectedText,'node:test',after.trim()])
    assert.ok(extended.includes(text),extended);
  assert.doesNotMatch(extended,/费用上限/);
  const deadline=new Date(await read('goal-deadline','value')).getTime();
  assert.ok(deadline>Date.now()+30*60000);
  return deadline;
}

async function createRule({button,read,wait,field,rule},project,workflow,deadline) {
  await button('workflow-automate');
  await wait('新建自动化',()=>read('automation-editor','open'));
  assert.equal(await read('automation-type','value'),'manual');
  assert.equal(await read('automation-project','value'),project);
  assert.equal(await read('automation-workflow','value'),workflow);
  const summary=await read('automation-goal','textContent');
  for(const text of ['最长 30 分钟','最多并行 2','5 轮','返工 2 次','7 次动作','title.txt',protectedText,'node:test'])
    assert.ok(summary.includes(text),summary);
  await field('automation-name',name+'计划');
  await field('automation-type','interval');
  await field('automation-minutes','15');
  await button('automation-save');
  const saved=await wait('定时规则保留用户所选边界',async()=>{
    const error=await read('automation-editor-error','textContent');
    assert.ok(!error,error);
    return !await read('automation-editor','open') && rule();
  });
  assert.equal(saved.workflow.id,workflow);
  assert.equal(saved.name,name+'计划');
  assert.deepEqual(saved.schedule,{type:'interval',minutes:15});
  assert.ok(saved.enabled && saved.nextAt>Date.now() && saved.nextAt<deadline);
  assert.deepEqual(saved.history,[]);
  const {goal}=saved;
  assert.equal(goal.deadline,deadline);
  assert.equal(goal.version,2);
  assert.deepEqual(goal.allowedPaths,['title.txt']);
  assert.deepEqual(goal.prohibited,[protectedText]);
  assert.deepEqual([goal.durationMinutes,goal.parallelism,goal.maxRounds,goal.maxReworks,goal.maxActions],[30,2,5,2,7]);
  assert.deepEqual(goal.acceptance.items.map(item=>[item.kind,item.scriptId,item.required]),[['test','node:test',true]]);
  assert.equal(goal.maxCost,undefined);
  assert.equal(goal.allowMetered,undefined);
  await wait('保存后仍能核对本规则的目标',async()=>await read('automation-goal-'+saved.id,'textContent')===summary);
  return saved;
}

async function runGoal({dom,button,read,wait,rule,report},project,saved,calls) {
  await button('automation-run-'+saved.id);
  const running=await wait('立即运行只触发一个目标，等待已派发首步',async()=>{
    const row=await report();
    if(row && !['queued','running'].includes(row.state)) assert.fail(row.reason || row.state);
    return calls.length===2 && row?.state==='running' && row.actions[0]?.dispatchedAt && row;
  });
  const id=running.runId,card='goal-report-'+id;
  assert.equal(running.origin.kind,'manual');
  assert.equal(running.origin.ruleName,saved.name);
  assert.equal(running.project,project);
  assert.equal(running.endsAt,Math.min(saved.goal.deadline,running.queuedAt+30*60000));
  const {acceptance,...limits}=saved.goal;
  const {acceptance:actual,...applied}=running.config;
  assert.deepEqual(applied,limits);
  assert.deepEqual(actual.items.filter(item=>item.kind==='test'),acceptance.items);
  const file=actual.items.find(item=>item.id==='inherited-file');
  assert.deepEqual([file.path,file.freshness,file.contains,file.required],['title.txt','changed',after.trim(),true]);
  const current=row=>wait('报告已更新 '+row.state,()=>dom((name,version)=>
    document.querySelector('[data-testid="'+name+'"]')?.dataset.version===String(version),card,row.version));
  await current(running);
  await button('goal-pause-'+id);
  const paused=await wait('暂停目标并停用关联定时规则',async()=>{
    const row=await report();
    return row.state==='paused' && !(await rule()).enabled && row;
  });
  assert.ok(paused.canResume,paused.reason);
  assert.equal(paused.remaining,6);
  assert.deepEqual(paused.files,[]);
  assert.deepEqual(paused.interventions.map(row=>row.action),['pause']);
  assert.deepEqual(calls,['source','paused-write']);
  original(project,before);
  await current(paused);
  await wait('不再安排下次运行',async()=>await read('automation-next-'+saved.id,'innerText')==='已暂停');
  await button('goal-resume-'+id);
  const passed=await wait('从原目标恢复，核对真实测试与只读复核',async()=>{
    const error=await read('goal-error','innerText');
    assert.ok(!error,error);
    const row=await report();
    return row.version>paused.version && !['queued','running'].includes(row.state) && row;
  });
  assert.equal(passed.state,'passed',passed.reason);
  assert.equal(passed.runId,id);
  assert.deepEqual(passed.config,running.config);
  assert.equal(passed.endsAt,running.endsAt);
  assert.deepEqual(passed.actions.map(row=>[row.kind,row.state]),[
    ['work','failed'],['work','passed'],['verify','passed'],['review','passed'],
  ]);
  assert.equal(new Set(passed.actions.map(row=>row.id)).size,4);
  assert.equal(passed.remaining,3);
  assert.equal(passed.round,1);
  assert.deepEqual(passed.checks.map(row=>[row.scriptId,row.trusted,row.state,row.exitCode]),[['node:test',true,'passed',0]]);
  assert.deepEqual(passed.items.map(row=>[row.kind,row.required,row.state]),[['test',true,'passed'],['file',true,'passed']]);
  assert.equal(passed.items[0].verificationId,passed.checks[0].id);
  assert.equal(passed.items[1].sha256,hash(after));
  assert.deepEqual(passed.changes,[{path:'title.txt',action:'modified',before:hash(before),after:hash(after)}]);
  assert.deepEqual(passed.files,['title.txt']);
  assert.ok(passed.canAdopt && !passed.adoptedAt);
  await current(passed);
  assert.match(await read(card,'innerText'),/通过 · 待本机采纳/);
  assert.match(await read(card,'innerText'),/剩余 3 \/ 7 次动作/);
  original(project,before);
  return passed;
}

async function adopt({dom,button,read,wait,report,rule},project,passed,calls) {
  const id=passed.runId,first='goal-adopt-'+id,second='goal-adopt-confirm-'+id;
  assert.equal(await read(second,'tagName'),undefined);
  await button(first);
  await wait('明确显示本机采纳路径与文件',async()=>await read(second,'disabled')===false);
  const confirmation=await dom(name=>{
    const box=document.querySelector('[data-testid="'+name+'"]').closest('[role="group"]');
    return {prompt:box.querySelector('p').textContent,files:[...box.querySelectorAll('li')].map(item=>item.textContent)};
  },second);
  assert.ok(confirmation.prompt.includes('「'+project+'」'),confirmation.prompt);
  assert.deepEqual(confirmation.files,['title.txt']);
  assert.equal((await report()).version,passed.version);
  original(project,before);
  await button(second);
  const adopted=await wait('本机明确采纳后不可重复写回',async()=>{
    const error=await read('goal-error','innerText');
    assert.ok(!error,error);
    const row=await report();
    return row.adoptedAt && (await read('goal-report-'+id,'innerText'))?.includes('已采纳') && row;
  });
  assert.ok(adopted.version>passed.version && !adopted.canAdopt);
  assert.equal(await read(first,'tagName'),undefined);
  assert.equal(await read(second,'tagName'),undefined);
  assert.deepEqual(adopted.interventions.map(row=>row.action),['pause','resume','adopt']);
  assert.deepEqual(adopted.checks,passed.checks);
  assert.deepEqual(calls,['source','paused-write','write','review']);
  const final=await rule();
  assert.equal(final.enabled,false);
  assert.equal(final.nextAt,null);
  assert.deepEqual(final.history.map(row=>[row.trigger,row.runId,row.state]),[['manual',id,'completed']]);
  original(project,after);
}

async function exerciseStandardGoal({root,dom,button,wait,useProvider}) {
  const {app}=require('electron');
  const home=fs.realpathSync(root),profile=fs.realpathSync(app.getPath('userData'));
  assert.equal(path.dirname(home),fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(home),/^agentdeck-dispatch-access-[a-f\d]{32}$/);
  assert.equal(profile,path.join(home,'profile'));
  const project=path.join(home,'goal-standard'),calls=[];
  const ui={dom,button,wait,...controls({dom,button,wait})};
  const features=(await ui.snapshot()).features;
  assert.equal(features.longGoals,true);
  assert.equal(features.handoff,false);
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project,'keep.txt'),'保留\n',{flag:'wx'});
  fs.writeFileSync(path.join(project,'title.test.cjs'),testBody,{flag:'wx'});
  ui.rule=async()=>{
    const rules=(await ui.snapshot()).automations.rules.filter(row=>row.project===project);
    assert.ok(rules.length<=1,'同一次表单不应保存多条规则');
    return rules[0];
  };
  ui.report=async()=>{
    const rows=await dom(project=>window.agentDeck.goalOverview({project}),project);
    assert.ok(rows.length<=1,'一次手动运行只允许有一个目标');
    return rows[0];
  };
  useProvider(fixtureProvider(project,profile,calls));
  try {
    const flow=await capture(ui,project);
    const deadline=await configure(ui);
    const saved=await createRule(ui,project,flow,deadline);
    assert.equal(await ui.report(),undefined);
    assert.deepEqual(calls,['source']);
    const passed=await runGoal(ui,project,saved,calls);
    await adopt(ui,project,passed,calls);
    await button('nav-chat');
    console.log('PASS 标准模式通过表单创建长期目标规则，仅手动运行一次，暂停与恢复保留预算，真实 Node 测试和模拟只读复核通过，两次确认仅采纳临时 title.txt，规则已暂停。');
  } finally {
    try {
      const saved=await ui.rule();
      if(saved?.enabled) {
        await button('automation-toggle-'+saved.id);
        await wait('退出前停用临时规则',async()=>!(await ui.rule()).enabled);
      }
    } finally {useProvider(null);}
  }
}

module.exports={exerciseStandardGoal};
