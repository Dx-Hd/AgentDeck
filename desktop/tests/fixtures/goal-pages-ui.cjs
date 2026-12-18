'use strict';

const fs=require('node:fs'),path=require('node:path');
const {dialog,app}=require('electron');
const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const {goalControls}=require('./goal-long-ui.cjs');

async function exerciseGoalPages({project,wait,read,click,mouse,setField,dom,snapshot,useProvider,isolatedStore}) {
  const local=path.join(path.dirname(project),'history-shop'),file=path.join(local,'search.js');
  fs.mkdirSync(local);
  const original="module.exports=function getSearchView(){return 'pending'};";
  fs.writeFileSync(file,original,{flag:'wx'});
  const {present,press,field}=goalControls({wait,read,mouse,setField,dom});
  const recipe=(await snapshot()).workflows.find(row=>row.name==='商城搜索空状态修复');
  assert.ok(recipe);
  await click('new-thread');
  await present('select-project');
  const choose=dialog.showOpenDialog;
  try {
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[local]});
    await press('select-project');
    await wait('切换到目标分页项目',async()=>await read('select-project','title')===local);
  } finally {dialog.showOpenDialog=choose;}
  let calls=0;
  useProvider(async input=>{
    assert.notEqual(input.project,local);
    assert.equal(input.role.access,'read');
    assert.ok(input.schema?.properties?.edits);
    input.beforePrompt(input.role);
    calls++;
    return {text:JSON.stringify({summary:'等待人工核对 '+calls,
      edits:[{path:'search.js',content:original.replace('pending','draft-'+calls)}]})};
  });
  const ids=[];
  const threads=new Map();
  for(let i=1;i<=6;i++) {
    const goal={version:2,allowedPaths:['search.js'],prohibited:[],durationMinutes:10,parallelism:1,decompose:false,
      deadline:Date.now()+600000,maxActions:4,maxRounds:2,maxReworks:1,
      acceptance:{version:1,items:[{id:'human',kind:'manual',text:'人工核对第 '+i+' 项草稿',required:true}]}};
    const result=await dom(value=>window.agentDeck.runWorkflow(value),{id:recipe.id,project:local,values:{},goal});
    ids.unshift(result.runId);
    threads.set(result.runId,result.threadId);
    const record=await wait('本地目标等待人工核对 '+i,async()=>{
      const {rows}=await dom(project=>window.agentDeck.goalOverview({project,limit:5,offset:0}),local);
      return rows[0]?.runId===result.runId && !['running','queued'].includes(rows[0].state) && rows[0];
    });
    assert.equal(record.state,'paused',record.reason);
    assert.equal(record.canConfirm,true);
    assert.equal(record.canAdopt,false);
    assert.equal(record.todo.length,1);
    assert.equal(calls,i);
  }
  await click('nav-automations');
  const rows=()=>dom(()=>Array.from(document.querySelectorAll('.goal-report[data-testid]'),row=>row.dataset.testid.slice('goal-report-'.length)));
  const page=label=>wait('持续目标页 '+label,async()=>await read('goal-page','textContent')===label);
  await page('1–5 / 6');
  assert.deepEqual(await rows(),ids.slice(0,5));
  for(const id of ids.slice(0,5)) {
    assert.equal(await read('goal-toggle-'+id,'ariaExpanded'),'false');
    assert.ok((await read('goal-origin-'+id,'innerText')).includes(id.slice(0,8)));
  }
  await press('goal-toggle-'+ids[1]);
  const control='goal-manual-note-'+ids[1]+'-human';
  await present(control);
  assert.equal(await read('goal-resume-'+ids[1],'tagName'),undefined);
  await field(control,'仅在本项目本页临时填写');
  await press('goal-next-page');
  await page('6–6 / 6');
  assert.deepEqual(await rows(),ids.slice(5));
  assert.equal(await read(control,'tagName'),undefined);
  await press('goal-toggle-'+ids[5]);
  const old='goal-manual-note-'+ids[5]+'-human';
  assert.equal(await read(old,'value'),'');
  await press('goal-prev');
  await page('1–5 / 6');
  await field('goal-state','finished');
  await page('0 条');
  assert.deepEqual(await rows(),[]);
  await field('goal-state','pending');
  await page('1–5 / 6');
  await field('goal-period','recent');
  await page('1–5 / 6');
  // Let the sixth row leave the rolling 24-hour filter while the first
  // page is open. Only the isolated fixture's timestamps move.
  const oldest=isolatedStore.threads.get(threads.get(ids[5]));
  const archived=oldest.runs[0],savedTimes={startedAt:archived.startedAt,finishedAt:archived.finishedAt};
  const expiry=Date.now()+4000;
  try {
    archived.finishedAt=expiry-86400000-1;
    archived.startedAt=archived.finishedAt-1000;
    isolatedStore.save(oldest);
    await press('goal-refresh');
    await wait('确认第六条尚在最近 24 小时内',async()=>await read('goal-reports','ariaBusy')==='false' &&
      await read('goal-page','textContent')==='1–5 / 6');
    assert.ok(Date.now()<expiry);
    await page('1–5 / 5');
    assert.ok(Date.now()>=expiry);
    assert.deepEqual(await rows(),ids.slice(0,5));
    assert.equal(await read('goal-next-page','tagName'),undefined);
    assert.equal(calls,6);
  } finally {
    for(const [name,value] of Object.entries(savedTimes)) {
      if(value===undefined) delete archived[name];else archived[name]=value;
    }
    isolatedStore.save(oldest);
  }
  await press('goal-refresh');
  await page('1–5 / 6');
  console.log('PASS 最近 24 小时筛选在实窗自动移除刚过期的第六项，收起分页，当前页不变。');
  await field('goal-period','night');
  await wait('夜间时段清楚标注本机时间',async()=>{
    const text=await read('goal-range','innerText');
    return text?.includes('20:00:00') && text.includes('08:00:00');
  });
  const night=await dom(project=>window.agentDeck.goalOverview({project,period:'night',state:'pending',limit:5}),local);
  assert.deepEqual(await rows(),night.rows.map(row=>row.runId));
  await field('goal-period','date');
  await present('goal-date');
  const date=await read('goal-date','value');
  const current=await dom((project,date)=>window.agentDeck.goalOverview({project,period:'date',date,state:'pending',limit:5}),local,date);
  await wait('按本机日期核对实际记录',async()=>await read('goal-reports','ariaBusy')==='false' &&
    JSON.stringify(await rows())===JSON.stringify(current.rows.map(row=>row.runId)));
  await field('goal-period','all');
  await page('1–5 / 6');
  const selected=isolatedStore.threads.get(threads.get(ids[0]));
  assert.equal(selected.project,local);
  const {goal}=selected.runs[0],rounds=goal.rounds;
  assert.equal(rounds.length,1);
  try {
    delete goal.rounds;
    isolatedStore.save(selected);
    await press('goal-refresh');
    const incomplete='goal-incomplete-'+ids[0];
    await present(incomplete);
    assert.match(await read(incomplete,'innerText'),/记录不完整/);
    assert.equal(await read('goal-toggle-'+ids[0],'tagName'),undefined);
    assert.equal(await read('goal-resume-'+ids[0],'tagName'),undefined);
    assert.equal(await read('goal-adopt-'+ids[0],'tagName'),undefined);
    await press('goal-toggle-'+ids[1]);
    await present(control);
    assert.equal(await read(control,'value'),'');
    assert.ok((await read('goal-report-'+ids[1],'innerText')).includes('人工核对第 5 项草稿'));
  } finally {
    goal.rounds=rounds;
    isolatedStore.save(selected);
  }
  await press('goal-refresh');
  await present('goal-toggle-'+ids[0]);
  assert.deepEqual(await rows(),ids.slice(0,5));
  console.log('PASS 临时库中一条目标缺少轮次历史，单独提示核对，其他目标仍能展开，恢复原件后排序和内容不变。');
  await present(control);
  const key=ids[1]+'-human';
  await field('goal-manual-state-'+key,'passed');
  await field(control,'本机例证已逐项核对');
  await press('goal-confirm-'+key);
  await present('goal-resume-'+ids[1]);
  assert.equal(await read(control,'tagName'),undefined);
  const confirmed=(await dom(project=>window.agentDeck.goalOverview({project}),local)).find(row=>row.runId===ids[1]);
  assert.equal(confirmed.state,'paused');
  assert.equal(confirmed.canResumeNow,true);
  assert.equal(confirmed.canConfirm,false);
  assert.equal(confirmed.canAdopt,false);
  assert.equal(confirmed.interventions.length,1);
  const operation=await read('goal-operation-'+ids[1]+'-'+confirmed.interventions[0].id,'textContent');
  assert.match(operation,/确认 · 人工核对第 5 项草稿 · 通过/);
  assert.doesNotMatch(operation,/本机例证已逐项核对/);
  const summary=await read('goal-round-'+ids[1]+'-1','textContent');
  assert.doesNotMatch(summary,/缺证项/);
  assert.match(summary,/未验证 0 项/);
  assert.equal(calls,6);
  console.log('PASS 人工必需项待核对时无恢复按钮，提交后轮次和操作记录更新，仍暂停且不能直接采纳。');
  let deadlineCalls=0;
  useProvider(async input=>{
    assert.notEqual(input.project,local);
    assert.equal(input.role.access,'read');
    input.beforePrompt(input.role);
    deadlineCalls++;
    return {text:JSON.stringify({summary:'等待补证至本轮截止',
      edits:[{path:'search.js',content:original.replace('pending','draft-deadline')}]})};
  });
  const deadline=Date.now()+5000;
  const paused=await dom(input=>window.agentDeck.runWorkflow(input),{id:recipe.id,project:local,values:{},
    goal:{version:2,allowedPaths:['search.js'],prohibited:[],durationMinutes:10,parallelism:1,decompose:false,
      deadline,maxActions:4,maxRounds:2,maxReworks:1,acceptance:{version:1,items:[
        {id:'visual',kind:'manual',text:'核对本轮草稿',required:true},
      ]}}});
  const pendingReport=()=>dom((project,id)=>window.agentDeck.goalOverview({project,state:'pending',limit:5})
    .then(result=>result.rows.find(row=>row.runId===id)),local,paused.runId);
  const initial=await wait('新草稿在到期前待补证',async()=>{
    const report=await pendingReport();
    return report?.state==='paused' && report.canConfirm && report;
  });
  await press('goal-toggle-'+paused.runId);
  const note='goal-manual-note-'+paused.runId+'-visual';
  await present(note);
  assert.ok(Date.now()<deadline);
  await wait('停留在已展开报告直至截止，补证入口自动关闭',async()=>
    (await read('goal-report-'+paused.runId,'innerText'))?.includes('本轮已截止') &&
      !await read(note,'tagName') && await read('goal-cancel-'+paused.runId,'disabled')===false);
  assert.ok(Date.now()>=deadline);
  assert.equal(await read('goal-resume-'+paused.runId,'tagName'),undefined);
  const expired=await pendingReport();
  assert.equal(expired.canResume,false);
  assert.equal(expired.canConfirm,false);
  assert.equal(expired.version,initial.version);
  assert.deepEqual(expired.items,initial.items);
  assert.equal(deadlineCalls,1);
  console.log('PASS 停留在实窗目标报告，真实截止后自动撤下补证和恢复入口，仍可取消，保留原证据，零追加派发。');
  const cutoff=await dom(input=>window.agentDeck.saveAutomation(input),{project:local,enabled:true,name:'核对截止时间',
    workflow:{id:recipe.id,values:{}},schedule:{type:'manual'},
    goal:{version:2,durationMinutes:10,parallelism:1,decompose:false,allowedPaths:['search.js'],prohibited:[],
      deadline:Date.now()+4000,maxActions:4,maxRounds:2,maxReworks:1,acceptance:{version:1,items:[
        {id:'only',text:'不应触发',kind:'manual',required:true},
      ]}}});
  await press('automation-rule-'+cutoff.id);
  await wait('截止前可按需运行',async()=>await read('automation-next-'+cutoff.id,'innerText')==='按需运行');
  await wait('按真实时钟结束规则',async()=>await read('automation-next-'+cutoff.id,'innerText')==='已到截止时间，不再触发');
  assert.equal(await read('automation-run-'+cutoff.id,'disabled'),true);
  assert.equal(await read('automation-toggle-'+cutoff.id,'disabled'),true);
  assert.equal((await snapshot()).automations.rules.find(rule=>rule.id===cutoff.id).history.length,0);
  console.log('PASS 截止时未运行的规则在实窗中自动停用，不能再直接启动或启用，无新增运行记录。');
  const folder=path.join(path.dirname(local),'rule-directory');
  assert.match(path.basename(path.dirname(folder)),/^agentdeck-composer-order-[a-f\d]{32}$/);
  fs.mkdirSync(folder);
  const replaceFolder=suffix=>{
    assert.equal(fs.realpathSync.native(folder),folder);
    assert.deepEqual(fs.readdirSync(folder),[]);
    assert.equal(fs.existsSync(folder+suffix),false);
    fs.renameSync(folder,folder+suffix);
    fs.mkdirSync(folder);
  };
  const rule=await dom(input=>window.agentDeck.saveAutomation(input),{project:folder,deliveryDirectory:folder,enabled:true,name:'核对同名目录',
    roleId:'developer',schedule:{type:'manual'},text:'请修改 work.txt。'});
  const savedRule=async()=>(await snapshot()).automations.rules.find(item=>item.id===rule.id);
  await press('automation-rule-'+rule.id);
  replaceFolder('-initial');
  await press('automation-run-'+rule.id);
  await present('automation-project-warning');
  const pausedRule=await savedRule();
  assert.equal(pausedRule.enabled,false);
  assert.equal(pausedRule.history.length,1);
  assert.equal(pausedRule.history[0].runId,'');
  assert.equal(pausedRule.history[0].state,'failed');
  assert.equal(await read('automation-run-'+rule.id,'disabled'),true);
  assert.equal(await read('automation-toggle-'+rule.id,'disabled'),true);
  for(const stale of [true,false]) {
    await press('automation-edit-'+rule.id);
    await present('automation-project-confirm');
    await present('automation-delivery-confirm');
    assert.equal(await read('automation-project-confirm','checked'),false);
    assert.equal(await read('automation-save','disabled'),true);
    assert.equal(await read('automation-project','value'),folder);
    await press('automation-project-confirm');
    assert.equal(await read('automation-delivery-confirm','checked'),false);
    assert.equal(await read('automation-save','disabled'),true);
    await press('automation-delivery-confirm');
    if(stale) replaceFolder('-between');
    await press('automation-save');
    if(stale) {
      await present('automation-editor-error');
      assert.match(await read('automation-editor-error','innerText'),/重新核对/);
      assert.match(await read('automation-editor-error','innerText'),/自动化项目路径已变化/);
      assert.equal((await savedRule()).projectReviewRequired,true);
      await press('automation-cancel-edit');
    }
    await wait('关闭目录确认编辑页',async()=>!await read('automation-editor','tagName'));
  }
  await wait('已确认新目录，按需运行可用',async()=>await read('automation-run-'+rule.id,'disabled')===false);
  assert.equal(await read('automation-project-warning','tagName'),undefined);
  assert.deepEqual((await savedRule()).history,pausedRule.history);
  await press('automation-edit-'+rule.id);
  await wait('再次打开核对目录',async()=>await read('automation-project','value')===folder);
  for(const purpose of ['project','delivery']) {
    const checked=await dom(ref=>window.agentDeck.reviewAutomationProject(ref),
      {id:rule.id,editVersion:(await savedRule()).editVersion,purpose});
    assert.equal(checked.needsReview,false);
  }
  assert.equal(await read('automation-delivery-confirm','tagName'),undefined);
  await press('automation-cancel-edit');
  await wait('关闭已核对的编辑页',async()=>!await read('automation-editor','tagName'));
  assert.deepEqual(fs.readdirSync(folder),[]);
  console.log('PASS 项目与保存目录重合时，执行与写出交付记录需分别确认，重开不重复确认。');
  assert.equal(deadlineCalls,1);
  console.log('PASS 同路径项目原位替换会暂停旧自动化，编辑确认后再次换目录仍被拒绝，重新核对保存不派发。');
  const stopped=await dom(input=>window.agentDeck.saveAutomation(input),{project:local,enabled:true,name:'临时规则',
    roleId:'manager',schedule:{type:'manual'},text:'只读查看进度。'});
  await press('automation-rule-'+stopped.id);
  await press('automation-edit-'+stopped.id);
  await field('automation-name','尚未保存的旧稿');
  await dom(id=>window.agentDeck.toggleAutomation({id,enabled:false}),stopped.id);
  await press('automation-save');
  await present('automation-editor-error');
  assert.match(await read('automation-editor-error','innerText'),/规则已变化/);
  assert.equal(await read('automation-name','value'),'尚未保存的旧稿');
  const changed=(await snapshot()).automations.rules.find(rule=>rule.id===stopped.id);
  assert.equal(changed.enabled,false);
  assert.equal(changed.name,'临时规则');
  assert.equal(changed.history.length,0);
  await press('automation-cancel-edit');
  await wait('退出过时的编辑器',async()=>!await read('automation-editor','tagName'));
  console.log('PASS 规则编辑期间已暂停，过期稿件不重新启用、不覆盖设置，保留编辑框原文供核对。');
  const sandbox=path.dirname(local),profile=path.join(sandbox,'profile');
  assert.match(path.basename(sandbox),/^agentdeck-composer-order-[a-f\d]{32}$/);
  assert.equal(fs.realpathSync.native(app.getPath('userData')),profile);
  const filename=path.join(profile,'workspace.sqlite');
  assert.equal(fs.realpathSync.native(filename),filename);
  assert.equal(fs.lstatSync(filename).nlink,1);
  const extra=new DatabaseSync(filename);
  try {
    const current=()=>JSON.parse(extra.prepare("SELECT body FROM settings WHERE key='automations.v1'").get().body);
    const saved=current(),row=saved.find(item=>item.id===stopped.id);
    assert.equal(row.project,local);
    assert.equal(row.enabled,false);
    row.name='保留第二连接设置';
    assert.equal(extra.prepare("UPDATE settings SET body=? WHERE key='automations.v1'").run(JSON.stringify(saved)).changes,1);
    await press('automation-toggle-'+stopped.id);
    await present('automation-conflict');
    assert.match(await read('automation-conflict','innerText'),/规则.*变化/);
    for(const button of ['automation-new',...['edit','toggle','remove','run'].map(task=>'automation-'+task+'-'+stopped.id)])
      assert.equal(await read(button,'disabled'),true,button);
    assert.deepEqual(current(),saved);
    assert.equal(extra.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
  } finally {extra.close();}
  console.log('PASS 另一临时 SQLite 连接改动规则，本窗口拒绝过期的启用请求并明确提示，保留新名称与停用状态。');
  assert.equal(calls,6);
  assert.equal(deadlineCalls,1);
  assert.equal(fs.readFileSync(file,'utf8'),original);
  assert.deepEqual(fs.readdirSync(local),['search.js']);
  await click('nav-chat');
  await present('prompt');
  console.log('PASS 六个同名目标按实际运行号分页，单次显示五个；人工核验草稿不串页，待处理、夜间、日期和空态正确。');
}
module.exports={exerciseGoalPages};
