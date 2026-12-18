'use strict';

const assert=require('node:assert/strict');
const {once}=require('node:events');

const primary={provider:'codex',model:'team-primary',effort:''};
const reader={provider:'codex',model:'team-reader',effort:''};
const paid={provider:'antigravity',model:'team-paid',effort:''};
const backup={provider:'codex',model:'team-backup',effort:'high'};
const alternate={provider:'codex',model:'team-alternate',effort:'low'};
const globalDefault={provider:'codex',model:'team-default',effort:''};
const candidates=[reader,paid,backup,alternate];

function createModelGroupProvider(project) {
  const calls=[],exhausted=new Set();
  const catalogs={
    codex:[{id:globalDefault.model},{id:primary.model},{id:reader.model,access:['read']},
      {id:backup.model,efforts:['low','high']},{id:alternate.model,efforts:['low','high']}],
    antigravity:[{id:paid.model,paid:true}],
  };
  return {
    project,calls,exhausted,
    async listModels({provider,project:directory}) {
      assert.equal(directory,project);
      const models=catalogs[provider].map(model=>exhausted.has(model.id)?{...model,quotaExhausted:true}:{...model});
      return {defaultModel:models[0].id,models};
    },
    async runStep(call) {
      const {id,provider,model,effort,access}=call.role;
      calls.push({project:call.project,id,provider,model,effort,access});
      call.beforePrompt?.({model,effort});
      return {text:'已完成模型组隔离演练。',confirmedModel:model};
    },
  };
}

async function exerciseModelGroups({provider,projectKey,dom,read,choose,wait,saveTeam,savedTeams,win,replaceProject}) {
  const before=savedTeams();
  const {project,calls,exhausted}=provider;
  const group=(field,index)=>'model-group-'+field+'-developer'+(index===undefined?'':'-'+index);
  const expected={enabled:true,allowCrossProvider:false,allowPaid:false,maxRetries:2,candidates};
  const present=name=>wait(name,()=>read(name,'tagName'));
  async function press(name) {
    await wait(name+' 可点击',async()=>await read(name,'disabled')===false);
    await choose(name);
  }
  async function select(name,value) {
    await wait(name+' 可选 '+value,()=>dom((testId,option)=>{
      const field=document.querySelector('[data-testid="'+testId+'"]');
      return field && !field.disabled && Array.from(field.options).some(item=>item.value===option && !item.disabled);
    },name,value));
    await dom((testId,option)=>{
      const field=document.querySelector('[data-testid="'+testId+'"]');
      field.value=option;
      field.dispatchEvent(new Event('change',{bubbles:true}));
    },name,value);
    await wait(name+' 已选择 '+value,async()=>await read(name,'value')===value);
  }
  async function openEditor(saved) {
    await press('project-models-button');
    const summary=await wait('开发职位模型组摘要',()=>read('project-models-group-developer','textContent'));
    assert.ok(summary.includes(saved?.enabled?'已启用':'已关闭'),summary);
    if(saved) {
      assert.ok(summary.includes('最多重试 '+saved.maxRetries+' 次'),summary);
      assert.ok(summary.includes('跨来源'+(saved.allowCrossProvider?'已授权':'未授权')),summary);
      assert.ok(summary.includes('付费或费用不明的外部工具'+(saved.allowPaid?'已授权':'未授权')),summary);
      let position=-1;
      for(const item of saved.candidates) {
        const index=summary.indexOf(item.model);
        assert.ok(index>position,summary);
        position=index;
      }
    }
    await press('project-models-edit-team');
    await present(group('enabled'));
    assert.equal(await read(group('enabled'),'checked'),Boolean(saved?.enabled));
    if(!saved) return;
    if(!saved.enabled) await press(group('edit'));
    await present(group('retries'));
    assert.equal(await read(group('retries'),'value'),String(saved.maxRetries));
    assert.equal(await read(group('cross'),'checked'),saved.allowCrossProvider);
    assert.equal(await read(group('paid'),'checked'),saved.allowPaid);
    for(const [index,item] of saved.candidates.entries()) {
      for(const field of ['provider','model','effort']) {
        if(item[field]) await wait('重开候选 '+index+' '+field,async()=>await read(group(field,index),'value')===item[field]);
      }
    }
  }
  async function save() {
    await wait('模型组允许保存',async()=>await read('project-team-save','disabled')===false);
    await saveTeam();
    const teams=savedTeams();
    assert.deepEqual(teams[projectKey].profiles.developer,primary);
    assert.deepEqual(teams[projectKey].modelGroups,{developer:expected});
    delete teams[projectKey];
    assert.deepEqual(teams,before);
  }
  async function policy(field,key) {
    await openEditor(expected);
    await press(group(field));
    expected[key]=!expected[key];
    await wait('模型组开关 '+field,async()=>await read(group(field),'checked')===expected[key]);
    await save();
  }
  async function invalid(pattern) {
    assert.match(await wait('候选校验提示',()=>read(group('error'),'textContent')),pattern);
    assert.equal(await read('project-team-save','disabled'),true);
    assert.deepEqual(savedTeams(),before);
  }
  async function add(index,item) {
    await press(group('add'));
    await present(group('provider',index));
    if(index===0) await invalid(/明确的模型/);
    if(item.provider!==primary.provider) await select(group('provider',index),item.provider);
    await select(group('model',index),item.model);
    if(item.effort) await select(group('effort',index),item.effort);
  }

  await press('select-project');
  await wait('模型组临时项目',async()=>await read('select-project','title')===project);
  await openEditor();
  await press('project-team-profile-developer');
  await select('project-team-model-developer',primary.model);
  await press(group('enabled'));
  await invalid(/至少.*1.*候选/);
  assert.equal(await read(group('cross'),'checked'),false);
  assert.equal(await read(group('paid'),'checked'),false);
  await select(group('retries'),'2');
  await add(0,reader);
  await add(1,reader);
  await invalid(/重复/);
  await press(group('remove',1));
  await add(1,paid);
  await add(2,alternate);
  await add(3,backup);
  assert.equal(await read(group('add'),'disabled'),true);
  assert.equal(await read(group('up',0),'disabled'),true);
  assert.equal(await read(group('down',3),'disabled'),true);
  await press(group('up',3));
  await wait('重排保留模型和强度',async()=>await read(group('model',2),'value')===backup.model &&
    await read(group('effort',2),'value')===backup.effort && await read(group('effort',3),'value')===alternate.effort);
  await save();
  const loaded=once(win.webContents,'did-finish-load');
  win.webContents.reload();
  await loaded;
  await wait('重载模型组项目',async()=>await read('select-project','title')===project);
  await openEditor(expected);
  await press('project-team-cancel');
  await wait('关闭模型组编辑',async()=>!await read('project-team-editor','open'));
  console.log('PASS 模型组默认关闭，空组、未指定模型和重复候选不可保存，四项上限、重排、强度及授权在重载后保留。');

  async function send(label,selected,skipped=[],{access='write',override}={}) {
    await press('new-thread');
    await wait('新任务输入框',async()=>await read('prompt','value')==='');
    const prompt='@开发工程师 '+(access==='read'?'请只读核对':'请修改')+'商城搜索文案（'+label+'）。禁止二次委派。';
    await dom(value=>{
      const input=document.querySelector('[data-testid="prompt"]');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,value);
      input.dispatchEvent(new Event('input',{bubbles:true}));
    },prompt);
    await wait('开发职位沿用项目模型',async()=>(await read('composer-model','title'))?.includes(primary.model));
    if(override) {
      await press('composer-model');
      await select('round-model',override.model);
      if(override.effort) await select('round-effort',override.effort);
      await press('composer-model');
    }
    await press('send');
    const run=await wait('模型选择完成 '+label,()=>dom(async text=>{
      const {threads}=await window.agentDeck.snapshot();
      const thread=threads.find(entry=>entry.runs.some(round=>round.prompt===text));
      const run=thread?.runs.find(round=>round.prompt===text);
      return run?.finishedAt && !thread.projectBusy && run;
    },prompt));
    assert.equal(run.state,selected?'completed':'failed',label+' '+run.error);
    assert.equal(run.steps.length,1,label);
    const [step]=run.steps;
    assert.deepEqual([step.roleId,step.access,step.attempt],['developer',access,1],label);
    const actual=calls.splice(0);
    if(selected) {
      const {provider,model,effort}=selected;
      assert.deepEqual(actual,[{project,id:'developer',provider,model,effort,access}],label);
      assert.deepEqual([step.provider,step.model,step.effort],[provider,model,effort],label);
    } else assert.deepEqual(actual,[],label+' 不得调用执行器');
    const name='model-decision-'+step.id;
    await present('run-'+run.id);
    if(!expected.enabled) {
      assert.equal(step.modelDecision,undefined);
      assert.equal(await read(name,'tagName'),undefined);
      return;
    }
    const decision=step.modelDecision;
    assert.ok(decision,label);
    assert.deepEqual(decision.selected,selected,label);
    assert.equal(decision.remaining,expected.maxRetries,label);
    assert.deepEqual(decision.skipped.map(({model,origin,reason})=>[model,origin,reason]),skipped,label);
    await present(name);
    await dom(testId=>document.querySelector('[data-testid="'+testId+'"] summary').click(),name);
    const detail=await wait('展开模型决策 '+label,async()=>{
      const content=await read(name,'innerText');
      return content?.includes(selected?'已派发':'未派发') && content;
    });
    assert.ok(detail.includes(selected?.model ?? '无可用候选'),detail);
    assert.ok(detail.includes('剩余自动重试 '+decision.remaining+' 次'),detail);
    if(expected.strategy) {
      assert.equal(decision.strategy,expected.strategy);
      assert.equal(decision.reservePercent,expected.codexReservePercent);
      assert.match(detail,/速度优先/);
      assert.match(detail,/样本不足/);
      assert.ok(detail.includes(decision.reason),detail);
      assert.ok(detail.includes(decision.recommendation.reason),detail);
    }
    for(const item of decision.skipped) {
      assert.ok(item.detail && detail.includes(item.model) && detail.includes(item.detail),detail);
    }
  }

  const localChoice={...backup,origin:'candidate'};
  const quota=[primary.model,'project','quota'];
  const access=[reader.model,'candidate','access'];
  const cross=[paid.model,'candidate','provider'];
  await send('本轮优先',{...alternate,origin:'round'},[],{override:alternate});
  await send('项目优先',{...primary,origin:'project'});
  exhausted.add(primary.model);
  await send('只读任务保留权限',{...reader,origin:'candidate'},[quota],{access:'read'});
  await send('首选耗尽按重排顺序接续',localChoice,[quota,access,cross]);
  await send('本轮选择与候选去重',localChoice,[[reader.model,'round','access'],quota,cross],{override:reader});
  await policy('cross','allowCrossProvider');
  await send('仅授权跨来源',localChoice,[quota,access,[paid.model,'candidate','paid']]);
  await policy('paid','allowPaid');
  await send('两项授权均开启',{...paid,origin:'candidate'},[quota,access]);
  await policy('cross','allowCrossProvider');
  await send('仅授权付费',localChoice,[quota,access,cross]);
  console.log('PASS 本轮和项目优先级、去重、额度与读写筛选、跨来源和付费独立授权，决策明细与模拟执行器一致。');

  exhausted.add(backup.model);
  exhausted.add(alternate.model);
  const blocked=[quota,access,cross,[backup.model,'candidate','quota'],[alternate.model,'candidate','quota']];
  await send('回到全局默认',{...globalDefault,origin:'global'},blocked);
  exhausted.add(globalDefault.model);
  await send('全部不可用',null,[...blocked,[globalDefault.model,'global','quota']]);
  await policy('enabled','enabled');
  await openEditor(expected);
  await press('project-team-cancel');
  await wait('关闭停用后的模型组编辑',async()=>!await read('project-team-editor','open'));
  await send('关闭模型组恢复项目设置',primary);
  console.log('PASS 备选用尽后检查全局默认，全不可用时零派发，关闭模型组保留配置并恢复原项目模型。');

  exhausted.clear();
  await openEditor(expected);
  assert.equal(await read(group('strategy'),'value'),'fixed');
  assert.equal(await read(group('failover'),'checked'),true);
  assert.equal(await read(group('independent'),'checked'),false);
  assert.equal(await read(group('reserve'),'value'),'');
  await press(group('enabled'));
  for(const strategy of ['economy','quality','balanced','speed']) await select(group('strategy'),strategy);
  await press(group('failover'));
  await press(group('independent'));
  await dom(name=>{
    const field=document.querySelector('[data-testid="'+name+'"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,'25');
    field.dispatchEvent(new Event('input',{bubbles:true}));
  },group('reserve'));
  await wait('保留线与关闭自动容灾',async()=>await read(group('reserve'),'value')==='25' && await read(group('retries'),'disabled'));
  Object.assign(expected,{enabled:true,strategy:'speed',autoFailover:false,independentReview:true,codexReservePercent:25});
  await save();
  await openEditor(expected);
  assert.equal(await read(group('strategy'),'value'),'speed');
  assert.equal(await read(group('reserve'),'value'),'25');
  assert.equal(await read(group('failover'),'checked'),false);
  assert.equal(await read(group('independent'),'checked'),true);
  await press(group('failover'));
  expected.autoFailover=true;
  await save();
  await press('project-models-button');
  const summary=await wait('策略回看',()=>read('project-models-group-developer','textContent'));
  assert.match(summary,/速度优先.*自动容灾已开启.*独立审查.*Codex 保留 25%/);
  await select('model-preview-type-developer','只读任务');
  await press('model-preview-check-developer');
  const preview=await wait('按类型预览策略',()=>read('model-preview-result-developer','innerText'));
  assert.ok(preview.includes(primary.model),preview);
  assert.match(preview,/样本不足/);
  assert.deepEqual(calls,[],'预览不能发送模型任务');
  await press('project-models-close');
  await send('策略与样本不足预览一致',{...primary,origin:'project'},[cross],{access:'read'});
  console.log('PASS 调度策略、独立审查、容灾与额度保存后重开，预览无模型调用，样本不足说明与实际派发记录一致。');

  const prior=savedTeams()[projectKey],count=calls.length;
  const scope=await dom(project=>window.agentDeck.projectTeamVerification(project).then(info=>info.modelScope),project);
  assert.equal(scope.needsReview,false);
  replaceProject();
  await assert.rejects(dom((project,team,scope)=>window.agentDeck.saveProjectTeam({project,team,
    modelReview:{...scope,confirmed:true}}),project,prior,scope),/目录或模型组已变化/);
  await assert.rejects(dom(()=>window.agentDeck.send({text:'@开发工程师 请修改新目录中的文件。'})),/目录.*重新核对/);
  await press('project-models-button');
  const status=await wait('同路径新项目未授权',()=>read('project-models-group-developer','textContent'));
  assert.match(status,/待重新授权/);
  assert.doesNotMatch(status,/已授权/);
  assert.equal(await read('model-preview-check-developer','tagName'),undefined);
  await press('project-models-edit-team');
  const confirm='project-model-directory-confirm';
  await present(confirm);
  assert.equal(await read(confirm,'checked'),false);
  assert.equal(await read('project-team-save','disabled'),true);
  assert.deepEqual(savedTeams()[projectKey],prior);
  await press(confirm);
  await wait('核对后可保存',async()=>await read('project-team-save','disabled')===false);
  await press(group('paid'));
  expected.allowPaid=!expected.allowPaid;
  assert.equal(await read(confirm,'checked'),false);
  assert.equal(await read('project-team-save','disabled'),true);
  await press(confirm);
  await save();
  assert.equal(calls.length,count);
  await openEditor(expected);
  await wait('重开核对当前项目',async()=>await read('project-team-save','disabled')===false);
  assert.equal(await read(confirm,'tagName'),undefined);
  await press('project-team-cancel');
  await send('新目录独立核对后重新派发',{...primary,origin:'project'},[cross],{access:'read'});
  console.log('PASS 项目目录原位更换后旧确认失效，核对页没有预授权，修改付费权限需要重新确认，保存前零派发。');
}

module.exports={createModelGroupProvider,exerciseModelGroups};
