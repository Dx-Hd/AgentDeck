'use strict';

const {assertTestDisplay}=require('./fixtures/windows-ui-display.cjs');
const displayLabel=process.env.AGENTDECK_UI_TEST_PRIMARY==='1'?'主屏':'右侧副屏';

const {app,BrowserWindow,screen}=require('electron');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {exerciseRunContext}=require('./fixtures/run-context-ui.cjs');
const profile=app.commandLine.getSwitchValue('user-data-dir'),root=path.dirname(profile || '.');
const relayPhase=app.commandLine.getSwitchValue('relay-source');
const reopenRelay=['restore','offer-again','confirm-refusal'].includes(relayPhase);
const database=path.join(profile,'workspace.sqlite');
if(path.dirname(root)!==path.resolve(os.tmpdir()) || !/^agentdeck-composer-order-[a-f\d]{32}$/.test(path.basename(root)) ||
    !['','offer','restore','offer-again','confirm-refusal'].includes(relayPhase) || path.basename(profile)!==(relayPhase?'relay-profile':'profile') ||
    relayPhase && process.env.AGENTDECK_DATA_DIR!==profile || fs.existsSync(database)!==reopenRelay ||
    [root,profile,database].some(file=>fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())) {
  console.error('Composer 分工回归需要新的隔离测试目录。');app.exit(1);return;
}

const desktop=path.join(process.env.AGENTDECK_SMOKE_APP || path.join(__dirname,'../..'),'desktop');
const project=path.join(fs.realpathSync(root),relayPhase?'relay-source':'project');
const delivery=path.join(project,'delivery.txt');
const {Store}=require(path.join(desktop,'core/store.cjs'));
const {EVIDENCE_BLOCK_START,EVIDENCE_BLOCK_END}=require(path.join(desktop,'core/evidence-block.cjs'));
const team={roleIds:['manager','developer','reviewer'],profiles:{
  developer:{provider:'codex',model:'project-developer'},
  reviewer:{provider:'antigravity',model:'project-reviewer'},
},reviewFallback:{provider:'codex',model:'project-fallback'}};
if(!relayPhase) fs.mkdirSync(project);
if(!reopenRelay) {
  fs.mkdirSync(profile,{recursive:true});
  const seed=new Store(database);
  try {
    seed.set('project',project);
    seed.setRoleEnabled('reviewer',false);
  } finally {seed.close();}
}

let reviewConnected=true, useFallback=false;
let preReviewMarker='', activeReviewRoleId='reviewer';
const plans=[], calls=[], reviewPrompts=[];
let contextProvider,paidCatalog=false;
const providers=require(path.join(desktop,'core/providers.cjs'));
const createProviders=providers.createProviders;
let offline,isolatedStore;
function offlineProvider(store) {
  isolatedStore=store;
  offline=createProviders(store,{probeBuiltins:async()=>[]});
  return offline;
}
providers.createProviders=store=>({...offlineProvider(store),
  findBinary:id=>id==='ui-offline-cost'?offline.findBinary(id):path.join(root,id+'.exe'),
  readCodexRateLimits:async()=>({status:'unknown'}),
  async probeTools() {
    return [
      {id:'codex',available:true,path:path.join(root,'codex.exe'),access:['read','write']},
      {id:'antigravity',available:reviewConnected,path:path.join(root,'antigravity.exe'),access:['read']},
      ...await offline.probeTools(),
    ];
  },
  async listModels({provider}) {
    if(provider==='ui-offline-cost') return offline.listModels({provider});
    const models=provider==='codex'?['project-developer','project-fallback','round-developer']:['project-reviewer'];
    return {defaultModel:models[0],models:models.map(id=>paidCatalog?{id,paid:true}:{id})};
  },
  async runStep(input) {
    const {role,schema,project:cwd,prompt}=input;
    if(contextProvider) return contextProvider(input);
    assert.equal(cwd,project);
    if(schema?.properties.tasks) {
      plans.push(prompt);
      // Intentionally return the reviewer first, without any dependency.
      return {text:JSON.stringify({reply:'已分工',tasks:[
        {key:'check',role:activeReviewRoleId,goal:'审查交付',after:[]},
        {key:'edit',role:'developer',goal:'处理交付',after:[]},
      ]})};
    }
    if(role.id==='manager') return {text:'已汇总'};
    calls.push([role.id,role.access,role.model,Boolean(schema?.properties.verdict)]);
    if(role.access==='write') fs.writeFileSync(delivery,'开发已写入\n');
    else assert.match(prompt,/本次只读，不修改文件/);
    if(schema?.properties.verdict) {
      assert.equal(fs.readFileSync(delivery,'utf8'),'开发已写入\n');
      if(preReviewMarker) {
        assert.ok(prompt.includes(preReviewMarker),'审查调用须带有已结束的工作台测试输出');
        reviewPrompts.push({model:role.model,prompt});
      }
      if(useFallback && role.model==='project-reviewer') return {text:''};
      return {text:JSON.stringify({verdict:'pass',summary:'已核对交付',checks:[]})};
    }
    return {text:'已完成'};
  },
});
process.env.AGENTDECK_RELAY_TRIAL='1';
require(path.join(desktop,'main.cjs'));

async function wait(label,read) {
  const end=Date.now()+12000;
  while(Date.now()<end) {const value=await read();if(value)return value;await delay(30);}
  throw new Error('等待超时：'+label);
}

async function verify() {
  await app.whenReady();
  const win=await wait('工作台窗口',()=>BrowserWindow.getAllWindows().find(item=>
    item.webContents.getURL().endsWith('/compiled/index.html')));
  const web=win.webContents;
  web.setBackgroundThrottling(false);
  web.debugger.attach('1.3');
  const cdp=(method,params)=>web.debugger.sendCommand(method,params);
  await cdp('Emulation.setFocusEmulationEnabled',{enabled:true});
  const dom=(fn,...args)=>web.executeJavaScript('('+fn.toString()+')(...'+JSON.stringify(args)+')',true);
  const id=name=>'[data-testid="'+name+'"]';
  const read=(name,property)=>dom((selector,key)=>document.querySelector(selector)?.[key],id(name),property);
  const click=name=>dom(selector=>document.querySelector(selector).click(),id(name));
  async function mouse(name) {
    const point=await dom(selector=>{
      const node=document.querySelector(selector);
      node.scrollIntoView({block:'nearest'});
      const box=node.getBoundingClientRect();
      const x=Math.round(box.x+box.width/2),y=Math.round(box.y+box.height/2);
      return {x,y,hit:node.contains(document.elementFromPoint(x,y))};
    },id(name));
    assert.ok(point.hit,name+' 应能由鼠标点中');
    const {x,y}=point;
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
    for(const type of ['mousePressed','mouseReleased']) {
      await cdp('Input.dispatchMouseEvent',{type,x,y,button:'left',clickCount:1});
    }
  }
  async function key(key,windowsVirtualKeyCode) {
    for(const type of ['rawKeyDown','keyUp']) await cdp('Input.dispatchKeyEvent',{type,key,windowsVirtualKeyCode});
  }
  const setField=(name,value,caret=value.length)=>dom((selector,value,caret)=>{
    const field=document.querySelector(selector);
    field.focus();
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    if(field.setSelectionRange) field.setSelectionRange(caret,caret);
    field.dispatchEvent(new Event(field.tagName==='SELECT'?'change':'input',{bubbles:true}));
  },id(name),value,caret);
  const draft=(value,caret)=>setField('prompt',value,caret);
  const text=()=>read('prompt','value');
  const picker=()=>read('mention-picker','tagName');
  const combo='mention-develop-then-review';
  const order='分工顺序：开发完成后再审查。';
  const named='@开发工程师 @审查员 ';
  const task='请修复示例入口。\n审查阶段仅查看/只读。';
  const namedFiles=named+'请在 delivery.txt 更新交付内容。acceptance.cjs 是独立验收条件，请不要修改。';
  const preview='dispatch-permission-preview';
  const previewScope=()=>dom(selector=>document.querySelector(selector)?.dataset.scope,id(preview));
  const expectScope=(scope,label)=>wait(label,async()=>await previewScope()===scope);
  const snapshot=()=>dom(()=>window.agentDeck.snapshot());
  const waitPicker=()=>wait('职位选择器',picker);
  const waitCombo=()=>wait('开发后审查快捷项',()=>read(combo,'tagName'));
  const assertFocus=()=>dom(()=>document.activeElement?.id).then(value=>assert.equal(value,'task-prompt'));
  const saveTeam=value=>dom((project,team)=>window.agentDeck.saveProjectTeam({project,team}),project,value);
  await wait('草稿载入',()=>read('prompt','tagName'));
  const relayOptions={root:fs.realpathSync(root),script:__filename,wait,read,mouse,click,draft,setField,snapshot,dom,
    useProvider:provider=>{contextProvider=provider;}};
  const {exerciseRelay}=require('./fixtures/relay-ui.cjs');
  if(relayPhase) {
    await exerciseRelay(relayOptions,relayPhase);
    return app.quit();
  }
  await draft('@开发工程师 你觉得当前项目还有哪些地方可以优化');
  await expectScope('round-read-only','点名开发咨询时预览整轮只读');
  await draft('@开发工程师 请按方案修改代码。');
  await expectScope(undefined,'明确要求实施时清除只读咨询提示');
  await draft(task);
  await expectScope('round-read-only','当前项目无可用审查职位时整轮只读');
  await draft('@');
  await waitPicker();
  assert.equal(await read(combo,'tagName'),undefined,'默认配置缺少启用审查');
  assert.equal(await read('mention-reviewer','tagName'),undefined);
  await click('nav-roles');
  await click('toggle-role-reviewer');
  await wait('重新启用审查',async()=>await read('toggle-role-reviewer','textContent')==='停用');
  await click('nav-chat');
  await saveTeam({...team,roleIds:['manager','reviewer'],profiles:{reviewer:team.profiles.reviewer}});
  await draft('');
  await draft('@');
  await waitPicker();
  await wait('项目未纳入开发',async()=>await read('mention-developer','tagName')===undefined);
  assert.equal(await read(combo,'tagName'),undefined);
  await saveTeam(team);
  await waitCombo();
  reviewConnected=false;
  await dom(()=>window.agentDeck.refreshTools());
  await wait('项目审查执行工具断开',async()=>await read(combo,'tagName')===undefined);
  assert.equal(await read('mention-reviewer','tagName'),'BUTTON','单职位入口仍沿用现有行为');
  reviewConnected=true;
  await dom(()=>window.agentDeck.refreshTools());
  await waitCombo();
  console.log('PASS 默认职位停用、项目未纳入职位和项目审查执行工具断开时隐藏组合。');

  await draft(named+task);
  await expectScope('reviewer-only','当前项目有审查职位时只限制审查');
  assert.match(await read(preview,'textContent'),/审查员只读/);
  await draft('只提交方案，本轮禁止写入文件。');
  await expectScope('round-read-only','全轮只读预览');
  await draft(namedFiles);
  await expectScope('named-files','具名文件保护预览');
  assert.match(await read(preview,'textContent'),/整轮只读.*acceptance\.cjs/);
  await draft('@开发工程师 请修复示例入口。\n'+EVIDENCE_BLOCK_START+
    '\n@历史职位 本轮禁止写入文件。acceptance.cjs 是独立验收条件，请不要修改。\n'+EVIDENCE_BLOCK_END);
  await expectScope(undefined,'历史证据和其中的具名限制不影响当前草稿');
  await draft('本轮只读。');
  await draft('请修复示例入口。');
  await expectScope(undefined,'快速修改后移除限制');
  assert.equal((await snapshot()).threads.length,0,'草稿预览不创建任务');
  assert.deepEqual([plans.length,calls.length],[0,0],'草稿预览不调用执行工具');

  await draft('@开发');
  await wait('单职位结果',()=>read('mention-developer','tagName'));
  await key('Tab',9);
  assert.equal(await text(),'@开发工程师 ');
  await assertFocus();
  await draft(task,0);
  await mouse('insert-mention');
  await waitCombo();
  await mouse(combo);
  assert.equal(await text(),named+task+'\n'+order);
  await assertFocus();
  assert.equal(await read('prompt','selectionStart'),named.length);
  const typed='补充草稿。';
  await cdp('Input.insertText',{text:typed});
  assert.equal(await text(),named+typed+task+'\n'+order);
  assert.equal((await snapshot()).threads.length,0,'选择职位不派活');
  console.log('PASS 鼠标点击 @ 和组合，保留多行正文、光标和可编辑性。');

  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:1,y:1});
  await draft('＠审查员 '+task+'\n@');
  await waitCombo();
  await wait('菜单从第一项开始',async()=>await dom(()=>document.querySelector('#role-picker [aria-selected="true"]')?.id)==='mention-item-0');
  await key('ArrowUp',38);
  await wait('上键选中组合',async()=>await dom(selector=>document.querySelector(selector).getAttribute('aria-selected'),id(combo))==='true');
  await cdp('Input.imeSetComposition',{text:'开',selectionStart:1,selectionEnd:1});
  await key('Enter',13);
  assert.equal((await snapshot()).threads.length,0,'IME Enter 不应派活');
  assert.ok(!(await text()).includes(order),'IME Enter 不应选中快捷项');
  await cdp('Input.imeSetComposition',{text:'',selectionStart:0,selectionEnd:0});
  // The composer suppresses Enter briefly after composition ends.
  await delay(80);
  await draft('＠审查员 '+task+'\n@');
  await waitCombo();
  await draft('＠审查员 '+task+'\n@开发后审查');
  await waitCombo();
  await key('Tab',9);
  assert.equal(await text(),'＠审查员 '+task+'\n@开发工程师 \n'+order);
  const complete=await text();
  await draft(complete+'\n@开发后');
  await waitCombo();
  await key('Enter',13);
  assert.equal((await text()).trimEnd(),complete);
  await assertFocus();
  assert.equal(plans.length,0);
  console.log('PASS 上键、Tab、Enter、IME 与部分或全部已点名去重。');

  // Set a temporary model and an acceptance condition before selecting the shortcut.
  await draft(task,0);
  await click('composer-model');
  await wait('本轮模型设置',()=>read('round-role','tagName'));
  await setField('round-role','developer');
  await wait('项目开发模型',async()=>await read('round-model','value')==='project-developer');
  await setField('round-model','round-developer');
  await click('composer-verification');
  await wait('验收条件',()=>read('composer-verification-reply','tagName'));
  await setField('composer-verification-reply','已汇总');
  await click('composer-verification-save');
  await draft(task,0);
  await mouse('insert-mention');
  await waitCombo();
  await mouse(combo);
  assert.match(await read('composer-model','textContent'),/round-developer/);
  assert.equal(await read('composer-verification','textContent'),'已设验收');
  const orderedText=await text();
  async function sendAndWait(label) {
    const previous=new Set((await snapshot()).threads.flatMap(thread=>thread.runs.map(run=>run.id)));
    await mouse('send');
    return wait(label,async()=>{
      const runs=(await snapshot()).threads.flatMap(thread=>thread.runs);
      return runs.find(run=>!previous.has(run.id) && !['queued','running'].includes(run.state));
    });
  }
  useFallback=true;
  const ordered=await sendAndWait('快捷项派活完成');
  assert.equal(ordered.state,'completed',ordered.error);
  assert.equal(ordered.prompt,orderedText);
  assert.equal(ordered.reviewOnly,false);
  assert.equal(ordered.acceptance.replyContains,'已汇总');
  assert.deepEqual(ordered.steps.map(step=>[step.roleId,step.kind,step.access]),[
    ['manager','plan','read'],['developer','work','write'],['reviewer','review','read'],['manager','summary','read'],
  ]);
  assert.ok(ordered.steps[2].dependsOn.includes(ordered.steps[1].id));
  assert.match(plans[0],/用户选择了「开发后审查」/);
  assert.deepEqual(calls.splice(0),[
    ['developer','write','round-developer',false],
    ['reviewer','read','project-reviewer',true],
    ['reviewer','read','project-fallback',true],
  ]);
  console.log('PASS 实际发送先开发再审查，保留临时开发模型、验收条件、项目审查及备用模型。');

  useFallback=false;
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft(orderedText);
  const manual=await sendAndWait('手工输入相同文字派活完成');
  assert.equal(manual.state,'completed',manual.error);
  assert.equal(manual.prompt,ordered.prompt);
  assert.equal(manual.reviewOnly,ordered.reviewOnly);
  assert.doesNotMatch(plans[1],/用户选择了「开发后审查」/);
  const manualReview=manual.steps.find(step=>step.roleId==='reviewer');
  const manualDeveloper=manual.steps.find(step=>step.roleId==='developer');
  assert.equal(manualReview.kind,'work');
  assert.ok(!manualReview.dependsOn.includes(manualDeveloper.id));
  assert.ok(calls.some(call=>call[0]==='developer' && call[2]==='project-developer'));

  await click('new-thread');
  const readOnly='先提交方案，本轮禁止写入文件。';
  await draft('@'+readOnly,1);
  await waitCombo();
  await key('ArrowUp',38);
  await key('Enter',13);
  const analysis=await sendAndWait('只读快捷项派活完成');
  assert.equal(analysis.state,'completed',analysis.error);
  assert.equal(analysis.reviewOnly,true);
  assert.equal(analysis.steps[1].access,'read');
  assert.equal(analysis.steps[2].access,'read');
  assert.ok(analysis.steps[2].dependsOn.includes(analysis.steps[1].id));
  console.log('PASS 相同原文保留既有权限判定和手工点名行为；整轮只读仍按快捷项顺序执行。');

  useFallback=true;
  const script=path.join(project,'review.test.cjs'),ledger=path.join(project,'test-count.txt');
  for(const exitCode of [0,1]) {
    preReviewMarker='WINDOWS-PRE-REVIEW-'+exitCode;
    fs.writeFileSync(script,`
      const fs=require('node:fs'),assert=require('node:assert/strict');
      require('node:test')('实际写入已完成',()=>{
        assert.equal(fs.readFileSync('delivery.txt','utf8'),'开发已写入\\n');
        fs.appendFileSync('test-count.txt','${exitCode}\\n');
        console.log('${preReviewMarker}');
        assert.equal(${exitCode},0);
      });
    `);
    if(exitCode===0) {
      await saveTeam({...team,requiredTest:'node:test',profiles:{...team.profiles,reviewer:{provider:'codex',model:'project-fallback'}}});
      await draft(namedFiles);
      await wait('具名文件保护可在隔离草稿中执行',async()=>{
        const shown=await read(preview,'textContent');
        return shown?.includes('保护文件 acceptance.cjs') && shown.includes('草稿授权文件 delivery.txt');
      });
    }
    await saveTeam({...team,autoReviewTest:'node:test',autoReviewTiming:'before-review',
      ...(exitCode===0?{requiredTest:'node:test'}:{})});
    await click('new-thread');
    await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
    await draft(task,0);
    await mouse('insert-mention');
    await waitCombo();
    await mouse(combo);
    const result=await sendAndWait('有真实审查前测试回执的任务结束');
    assert.equal(result.state,'completed',result.error);
    const owner=(await snapshot()).threads.find(thread=>thread.runs.some(run=>run.id===result.id));
    const {records}=await dom(ref=>window.agentDeck.verificationInfo(ref),{threadId:owner.id,runId:result.id});
    assert.equal(records.length,1);
    const [receipt]=records;
    assert.deepEqual([receipt.state,receipt.exitCode,receipt.workbenchTest,Boolean(receipt.required)],
      [exitCode===0?'passed':'failed',exitCode,true,exitCode===0]);
    assert.ok(receipt.preReview && !receipt.reviewContinuation);
    assert.ok(receipt.log.includes(preReviewMarker));
    const reviews=reviewPrompts.splice(0);
    assert.deepEqual(reviews.map(item=>item.model),['project-reviewer','project-fallback']);
    for(const item of reviews) {
      assert.ok(item.prompt.includes('退出码 '+exitCode+' · 回执 '+receipt.id));
      assert.doesNotMatch(item.prompt,/触发继续原审查的验证回执/);
    }
    const step=result.steps.find(item=>item.kind==='review');
    assert.equal(step.preReviewVerificationId,receipt.id);
    console.log(`PASS 审查前真实进程 ${preReviewMarker} 状态 ${receipt.state} 退出码 ${exitCode} 回执 ${receipt.id}，首审和备用审查均收到。`);
  }
  assert.equal(fs.readFileSync(ledger,'utf8'),'0\n1\n');
  console.log('PASS 两轮各执行一次，通过轮的同脚本必跑测试复用原回执。');

  // 1. 团队只含开发 + 自定义「审查员」（无内置 reviewer）：自动匹配并补入自定义审查员，实际发送先开发后结构化审查
  useFallback=false;
  preReviewMarker='CUSTOM-PRE-REVIEW';
  fs.writeFileSync(script,`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    require('node:test')('自定义审查前真实测试',()=>{
      assert.equal(fs.readFileSync('delivery.txt','utf8'),'开发已写入\\n');
      console.log('${preReviewMarker}');
    });
  `);
  const builtInRev=(await snapshot()).roles.find(r=>r.id==='reviewer');
  await dom(role=>window.agentDeck.saveRole({...role,name:'质量复核'}),builtInRev);
  const customReviewer=await dom(()=>window.agentDeck.createRole({
    name:'审查员',provider:'codex',model:'project-developer',access:'read',prompt:'按标准审查',
  }));
  await saveTeam({
    roleIds:['manager','developer',customReviewer.id],
    profiles:{developer:team.profiles.developer,[customReviewer.id]:{provider:'codex',model:'project-developer'}},
    autoReviewTest:'node:test',autoReviewTiming:'before-review',
  });
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft(task,0);
  await mouse('insert-mention');
  await waitCombo();
  assert.equal(await read(combo,'disabled'),false);
  assert.match(await read(combo,'textContent'),/开发工程师 → 审查员/);
  await mouse(combo);
  assert.equal(await text(),'@开发工程师 @审查员 '+task+'\n'+order);
  activeReviewRoleId=customReviewer.id;
  const customRun=await sendAndWait('仅自定义审查员团队派活完成');
  assert.equal(customRun.state,'completed',customRun.error);
  assert.equal(customRun.developThenReview,true);
  const customDevStep=customRun.steps.find(step=>step.roleId==='developer');
  const customRevStep=customRun.steps.find(step=>step.roleId===customReviewer.id);
  assert.equal(customRevStep.kind,'review');
  assert.equal(customRevStep.access,'read');
  assert.ok(customRevStep.dependsOn.includes(customDevStep.id));
  assert.ok(customRevStep.preReviewVerificationId);
  assert.ok(reviewPrompts.some(item=>item.prompt.includes(preReviewMarker)));
  reviewPrompts.splice(0);
  console.log('PASS 团队只含开发+自定义审查员时快捷项可选并自动补入，实际按开发后结构化只读审查执行。');

  // 2. 团队同时含改名内置 reviewer（质量复核）+ 自定义「审查员」：未点名默认内置，已点名 @审查员 时不额外加入质量复核
  await saveTeam({
    roleIds:['manager','developer','reviewer',customReviewer.id],
    profiles:{...team.profiles,[customReviewer.id]:{provider:'codex',model:'project-developer'}},
    autoReviewTest:'node:test',autoReviewTiming:'before-review',
  });
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft('@开发后审查');
  await waitCombo();
  assert.match(await read(combo,'textContent'),/开发工程师 → 质量复核/);
  await draft('`@审查员` 仅在代码片段中\n@开发后审查');
  await waitCombo();
  assert.match(await read(combo,'textContent'),/开发工程师 → 质量复核/,'代码片段内 @ 不应误识别为已点名');
  await draft('@审查员 '+task+'\n@开发后审查');
  await waitCombo();
  assert.match(await read(combo,'textContent'),/开发工程师 → 审查员/);
  assert.doesNotMatch(await read(combo,'textContent'),/质量复核/);
  await mouse(combo);
  assert.doesNotMatch(await text(),/质量复核/);
  assert.ok((await text()).includes('@开发工程师 '));
  const mixedRun=await sendAndWait('同时含改名内置与已点名自定义审查员派活完成');
  assert.equal(mixedRun.state,'completed',mixedRun.error);
  assert.equal(mixedRun.steps.some(step=>step.roleId==='reviewer'),false,'未选择的改名内置 reviewer 不得参与');
  assert.equal(mixedRun.steps.find(step=>step.roleId===customReviewer.id).kind,'review');
  reviewPrompts.splice(0);
  console.log('PASS 同时含改名内置与自定义审查员时优先已点名职位，绝不额外加入未选择的内置审查职位。');

  // 3. 无可用内置 reviewer 且存在多个可用自定义审查职位时，未点名设为不可选并提示先点名；点名或仅剩一个可用时恢复可选
  const secondReviewer=await dom(()=>window.agentDeck.createRole({
    name:'验收员',provider:'antigravity',model:'project-reviewer',access:'read',prompt:'按标准验收',
  }));
  await saveTeam({
    roleIds:['manager','developer',customReviewer.id,secondReviewer.id],
    profiles:{
      developer:team.profiles.developer,
      [customReviewer.id]:{provider:'codex',model:'project-developer'},
      [secondReviewer.id]:{provider:'antigravity',model:'project-reviewer'},
    },
  });
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft('@开发后审查');
  await waitCombo();
  assert.equal(await read(combo,'disabled'),true);
  assert.match(await read(combo,'textContent'),/请先 @ 点名审查职位/);
  await key('Enter',13);
  assert.equal(await text(),'@开发后审查','禁用项按 Enter 不应插入文本');
  await draft('@验收员 @开发后审查');
  await waitCombo();
  assert.equal(await read(combo,'disabled'),false);
  assert.match(await read(combo,'textContent'),/开发工程师 → 验收员/);

  // 第二个审查职位工具不可用时，若未点名且仅剩一个可用自定义审查员，自动恢复可选；若明确点名不可用审查职位，禁用且不改选其他可用审查员
  reviewConnected=false;
  await dom(()=>window.agentDeck.refreshTools());
  await draft('@开发后审查');
  await wait('仅剩一个可用自定义审查员恢复可选',async()=>await read(combo,'disabled')===false);
  assert.match(await read(combo,'textContent'),/开发工程师 → 审查员/);

  // 内置质量复核（改为 codex 可用）在团队中可用，但用户已明确点名工具不可用的 @验收员 时不得静默改选质量复核
  await saveTeam({
    roleIds:['manager','developer','reviewer',secondReviewer.id],
    profiles:{
      developer:team.profiles.developer,
      reviewer:{provider:'codex',model:'project-developer'},
      [secondReviewer.id]:{provider:'antigravity',model:'project-reviewer'},
    },
  });
  await draft('@验收员 @开发后审查');
  await waitCombo();
  assert.equal(await read(combo,'disabled'),true);
  assert.match(await read(combo,'textContent'),/所选审查职位不可用/);
  await key('Enter',13);
  assert.equal(await text(),'@验收员 @开发后审查','点名不可用审查职位按 Enter 不应改选内置审查或插入文本');
  console.log('PASS 无内置多自定义审查职位歧义与已点名不可用审查职位均安全禁用提示，不擅自改选其他审查员。');

  // 4. 目标文案中的 @开发后审查 与 @审查员 不参与草稿上下文、模型选择与实际派活，且文案外点名仍正常参与
  reviewConnected=true;
  await dom(()=>window.agentDeck.refreshTools());
  await dom(role=>window.agentDeck.saveRole({...role,name:'自定义审查'}),customReviewer);
  await dom(role=>window.agentDeck.saveRole({...role,name:'审查员'}),builtInRev);
  await saveTeam({
    roleIds:['manager','developer','reviewer'],
    profiles:{
      developer:team.profiles.developer,
      reviewer:{provider:'codex',model:'project-developer'},
    },
  });
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));

  const literalUnknown='@开发工程师 请将界面提示文案改为“@开发后审查”。';
  await draft(literalUnknown);
  assert.match(await read('composer-model','textContent'),/开发工程师.*project-developer/);
  const runLiteralUnknown=await sendAndWait('目标文案含 @开发后审查 派活完成');
  assert.equal(runLiteralUnknown.state,'completed',runLiteralUnknown.error);
  assert.equal(runLiteralUnknown.prompt,literalUnknown);
  assert.deepEqual(runLiteralUnknown.mentions,['developer']);
  assert.deepEqual(runLiteralUnknown.steps.map(step=>step.roleId),['developer']);

  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  const literalSameName='@开发工程师 请将界面提示文案改为“@审查员”。';
  await draft(literalSameName);
  assert.match(await read('composer-model','textContent'),/开发工程师.*project-developer/);
  const runLiteralSame=await sendAndWait('目标文案含 @审查员 派活完成');
  assert.equal(runLiteralSame.state,'completed',runLiteralSame.error);
  assert.equal(runLiteralSame.prompt,literalSameName);
  assert.deepEqual(runLiteralSame.mentions,['developer']);
  assert.deepEqual(runLiteralSame.steps.map(step=>step.roleId),['developer']);

  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft(literalSameName+'\n@开发后审查');
  await waitCombo();
  assert.match(await read(combo,'textContent'),/开发工程师 → 审查员/,'目标文案中的同名 @审查员 不应被视为已点名');
  console.log('PASS 目标文案中的 @ 标记在窗口草稿上下文、模型选择、快捷项与实际派活中均不误识别。');

  // 5. 「开发后审查」快捷项与含「只读提示」的明确改文案请求衔接：逆序规划下仍先开发(write)、真实测试、后审查(read)
  preReviewMarker='UI-COPY-ORDER-PRE-REVIEW';
  fs.writeFileSync(script,`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    require('node:test')('界面文案修改后真实测试',()=>{
      assert.equal(fs.readFileSync('delivery.txt','utf8'),'开发已写入\\n');
      console.log('${preReviewMarker}');
    });
  `);
  await saveTeam({
    roleIds:['manager','developer','reviewer'],
    profiles:{
      developer:team.profiles.developer,
      reviewer:{provider:'codex',model:'project-developer'},
    },
    autoReviewTest:'node:test',autoReviewTiming:'before-review',
  });
  activeReviewRoleId='reviewer';
  calls.splice(0);
  reviewPrompts.splice(0);
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  const uiCopyTask='@开发工程师 请将界面提示文案改为“只读提示”。';
  await draft(uiCopyTask+'\n@开发后审查');
  await waitCombo();
  await mouse(combo);
  const expectedOrderPrompt=uiCopyTask+'\n@审查员 \n'+order;
  assert.equal(await text(),expectedOrderPrompt);
  const uiCopyOrderRun=await sendAndWait('开发后审查衔接只读提示改文案派活完成');
  assert.equal(uiCopyOrderRun.state,'completed',uiCopyOrderRun.error);
  assert.equal(uiCopyOrderRun.prompt,expectedOrderPrompt);
  assert.equal(uiCopyOrderRun.developThenReview,true);
  assert.equal(uiCopyOrderRun.reviewOnly,false);
  const uiDevStep=uiCopyOrderRun.steps.find(step=>step.roleId==='developer');
  const uiRevStep=uiCopyOrderRun.steps.find(step=>step.roleId==='reviewer');
  assert.equal(uiDevStep.access,'write');
  assert.equal(uiRevStep.kind,'review');
  assert.equal(uiRevStep.access,'read');
  assert.ok(uiRevStep.dependsOn.includes(uiDevStep.id));
  assert.ok(uiRevStep.preReviewVerificationId);
  assert.equal(calls[0][0],'developer');
  assert.equal(calls[0][1],'write');
  assert.equal(calls[1][0],'reviewer');
  assert.equal(calls[1][1],'read');
  assert.ok(reviewPrompts.some(item=>item.prompt.includes(preReviewMarker)));
  console.log('PASS 窗口操作开发后审查快捷项与“只读提示”改文案衔接，先开发 write、后工作台测试并由审查员 read 核对。');

  // 6. 指定屏幕验证：无点名目标文案含协作限制措辞（“不要委派”）不误触发单人项目经理 read，正常规划与开发派发
  preReviewMarker='';
  calls.splice(0);
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  const delegationCopyTask='请修改项目，文案改为“不要委派”。';
  await draft(delegationCopyTask);
  const delegationCopyRun=await sendAndWait('无点名含不要委派文案派活完成');
  assert.equal(delegationCopyRun.state,'completed',delegationCopyRun.error);
  assert.equal(delegationCopyRun.prompt,delegationCopyTask);
  assert.equal(delegationCopyRun.noDelegation,false);
  assert.equal(delegationCopyRun.reviewOnly,false);
  assert.deepEqual(delegationCopyRun.steps.map(step=>[step.roleId,step.kind,step.access]),[
    ['manager','plan','read'],
    ['reviewer','work','read'],
    ['developer','work','write'],
    ['manager','summary','read'],
  ]);
  const plannedReviewer=delegationCopyRun.steps.find(step=>step.roleId==='reviewer');
  assert.ok(plannedReviewer.preReviewVerificationId);
  assert.deepEqual(calls.map(call=>[call[0],call[1]]),[['developer','write'],['reviewer','read']]);
  if(process.env.AGENTDECK_UI_TEST_PRIMARY==='1') {
    const display=screen.getDisplayMatching(win.getBounds());
    assert.equal(display.id,Number(process.env.AGENTDECK_UI_TEST_DISPLAY_ID));
    assertTestDisplay(display,screen.getPrimaryDisplay(),{fullRight:false});
  }
  await wait(displayLabel+'呈现开发与审查步骤',async()=>await dom(()=>{
    const text=document.body.innerText || '';
    return text.includes('开发工程师') && text.includes('审查员');
  }));
  console.log('PASS '+displayLabel+'无点名含“不要委派”目标文案正常规划并派发开发(write)与审查(read)。');

  // 7. 「快速开发后审查」快捷项：未配置审查前测试文案、真实按钮、状态显示与恢复普通入口、编辑移除授权清除、新路径无经理 plan、原路径仍有 plan、审查只读且收到测试回执
  const quickCombo='mention-quick-develop-review';
  await saveTeam({
    roleIds:['manager','developer','reviewer'],
    profiles:{
      developer:team.profiles.developer,
      reviewer:{provider:'codex',model:'project-developer'},
    },
  });
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  const quickTask='请快速修复示例入口。';
  await draft(quickTask,0);
  await mouse('insert-mention');
  await wait('快速开发后审查快捷项',()=>read(quickCombo,'tagName'));
  await mouse(quickCombo);
  await wait('未配置测试时显示无审查前测试提示',()=>read('quick-develop-review-active','tagName'));
  const noTestBadge=await read('quick-develop-review-active','textContent');
  assert.match(noTestBadge,/未配置审查前测试/);
  assert.doesNotMatch(noTestBadge,/工作台测试/);
  await mouse('quick-develop-review-reset');
  await wait('恢复普通入口后清除快速状态',async()=>await read('quick-develop-review-active','tagName')===undefined);

  preReviewMarker='QUICK-UI-PRE-REVIEW';
  fs.writeFileSync(script,`
    const fs=require('node:fs'),assert=require('node:assert/strict');
    require('node:test')('快速开发后审查真实测试',()=>{
      assert.equal(fs.readFileSync('delivery.txt','utf8'),'开发已写入\\n');
      console.log('${preReviewMarker}');
    });
  `);
  await saveTeam({
    roleIds:['manager','developer','reviewer'],
    profiles:{
      developer:team.profiles.developer,
      reviewer:{provider:'codex',model:'project-developer'},
    },
    autoReviewTest:'node:test',autoReviewTiming:'before-review',requiredTest:'node:test',
  });
  calls.splice(0);
  reviewPrompts.splice(0);
  await draft(quickTask,0);
  await mouse('insert-mention');
  await wait('再次打开快速开发后审查快捷项',()=>read(quickCombo,'tagName'));
  await mouse(quickCombo);
  await wait('再次显示已选快速派活提示条',()=>read('quick-develop-review-active','tagName'));
  assert.match(await read('quick-develop-review-active','textContent'),/工作台测试/);
  const selectedQuickText=await text();
  await draft(selectedQuickText+' 本轮只读。');
  await wait('编辑加入只读限制后清除快速状态',async()=>await read('quick-develop-review-active','tagName')===undefined);

  await draft(quickTask,0);
  await mouse('insert-mention');
  await wait('重新选中快速开发后审查快捷项',()=>read(quickCombo,'tagName'));
  await mouse(quickCombo);
  await wait('快速状态再次生效',()=>read('quick-develop-review-active','tagName'));
  const quickPrompt=await text();
  const plansBeforeQuick=plans.length;
  const quickRun=await sendAndWait('快速开发后审查派活完成');
  assert.equal(quickRun.state,'completed',quickRun.error);
  assert.equal(quickRun.prompt,quickPrompt);
  assert.equal(quickRun.quickDevelopReview,true);
  assert.equal(plans.length,plansBeforeQuick,'快速开发后审查不应调用经理 plan');
  assert.deepEqual(quickRun.steps.map(step=>[step.roleId,step.kind,step.access]),[
    ['developer','work','write'],
    ['reviewer','review','read'],
    ['manager','summary','read'],
  ]);
  assert.ok(quickRun.steps[1].dependsOn.includes(quickRun.steps[0].id));
  assert.ok(quickRun.steps[1].preReviewVerificationId);
  assert.ok(reviewPrompts.some(item=>item.prompt.includes(preReviewMarker)));

  // 复制相同文字到新任务输入但不点击快捷项，不应误触快速派活，仍应走经理 plan
  await click('new-thread');
  await wait('新轮次输入可用',()=>read('insert-mention','tagName'));
  await draft(quickPrompt);
  assert.equal(await read('quick-develop-review-active','tagName'),undefined);
  const pastedRun=await sendAndWait('复制相同文字派活完成');
  assert.equal(pastedRun.state,'completed',pastedRun.error);
  assert.equal(plans.length,plansBeforeQuick+1,'复制相同文字仍应走经理 plan');
  assert.equal(pastedRun.steps[0].kind,'plan');
  console.log('PASS 快速开发后审查按钮、状态恢复、编辑清除、免规划执行、工作台测试绑定及防误触回归通过。');

  // 8. 「沿用上轮分工」入口：仅最近一轮快速派活可沿用、打开旧对话不自动启用、保留已有输入、改名/停用/文本权限/已有其他职位提示
  assert.equal(await read('reuse-quick-develop-review-bar','tagName'),undefined,'最近一轮为普通派活时不应显示沿用入口');
  const quickThread=(await snapshot()).threads.find(thread=>thread.runs.some(run=>run.id===quickRun.id));
  assert.ok(quickThread,'快速派活记录属于已保存的对话');
  await wait('快速派活对话可选择',()=>read('thread-'+quickThread.id,'tagName'));
  await click('thread-'+quickThread.id);
  await wait('切换到最近一轮快速派活对话后显示沿用入口',()=>read('reuse-quick-develop-review-bar','tagName'));
  assert.equal(await read('quick-develop-review-active','tagName'),undefined,'打开旧对话不应自动启用快速派活');

  await draft('请继续补充边界测试。');
  await mouse('reuse-quick-develop-review');
  await wait('点击沿用上轮分工后开启快速开发后审查',()=>read('quick-develop-review-active','tagName'));
  assert.equal(await text(),'@开发工程师 @审查员 请继续补充边界测试。');
  await mouse('quick-develop-review-reset');
  await wait('恢复普通入口后重新显示沿用入口',()=>read('reuse-quick-develop-review-bar','tagName'));

  await draft('@项目经理 请先看一下');
  await wait('草稿点名其他职位时禁用沿用按钮',async()=>await read('reuse-quick-develop-review','disabled')===true);
  assert.match(await read('reuse-quick-develop-review-bar','textContent'),/项目经理/);

  const currentSnapshot=await snapshot();
  const originalReviewer=currentSnapshot.roles.find(role=>role.id==='reviewer');
  await dom(role=>window.agentDeck.saveRole(role),{...originalReviewer,name:'质量门禁'});
  await draft('');
  await wait('职位改名后沿用入口映射新职位名',async()=>
    await read('reuse-quick-develop-review','disabled')===false &&
    (await read('reuse-quick-develop-review-bar','textContent')).includes('质量门禁'));
  await mouse('reuse-quick-develop-review');
  await wait('沿用改名后的职位并开启快速开发后审查',()=>read('quick-develop-review-active','tagName'));
  assert.equal(await text(),'@开发工程师 @质量门禁 ');

  await draft('@开发工程师 @质量门禁 本轮只读。');
  await wait('草稿加入只读约束后清除快速状态并禁用沿用',async()=>
    await read('quick-develop-review-active','tagName')===undefined &&
    await read('reuse-quick-develop-review','disabled')===true);

  await dom(()=>window.agentDeck.setRoleEnabled('reviewer',false));
  await draft('');
  await wait('上轮职位停用后禁用沿用并提示停用',async()=>
    await read('reuse-quick-develop-review','disabled')===true &&
    (await read('reuse-quick-develop-review-bar','textContent')).includes('停用'));

  await dom(role=>window.agentDeck.saveRole({...role,enabled:true}),originalReviewer);
  await dom(()=>window.agentDeck.setRoleEnabled('reviewer',true));
  await wait('恢复职位后沿用入口恢复可用',async()=>await read('reuse-quick-develop-review','disabled')===false);
  console.log('PASS 沿用上轮分工入口、保留输入、角色改名、停用、文本权限及草稿点名限制回归通过。');

  // The local test process supplies a deterministic fixture, not a second UI suite run.
  const manifest=path.join(project,'package.json'),logScript=path.join(project,'summary-fixture.cjs');
  const {passingLog}=require('./fixtures/local-summary-log.cjs');
  fs.writeFileSync(manifest,JSON.stringify({scripts:{'test:review':'node summary-fixture.cjs'}}),{flag:'wx'});
  fs.writeFileSync(logScript,'console.log('+JSON.stringify(passingLog())+')',{flag:'wx'});
  await saveTeam({roleIds:team.roleIds,autoReviewTiming:'before-review',autoReviewTest:'npm:test:review'});
  preReviewMarker='Node 统计 总数 10';
  await click('new-thread');
  await wait('本地汇总输入区',()=>read('insert-mention','tagName'));
  await draft(quickTask,0);
  await mouse('insert-mention');
  await wait('本地汇总快捷项',()=>read(quickCombo,'tagName'));
  await mouse(quickCombo);
  await wait('本轮可选择本地汇总',()=>read('quick-local-summary','tagName'));
  assert.equal(await read('quick-local-summary','checked'),true);
  await mouse('quick-local-summary');
  await wait('已取消勾选本地汇总',async()=>await read('quick-local-summary','checked')===false);
  await mouse('quick-local-summary');
  await wait('已重新勾选本地汇总',()=>read('quick-local-summary','checked'));
  const localRun=await sendAndWait('本地汇总完成');
  assert.equal(localRun.state,'completed',localRun.error);
  assert.equal(localRun.localSummaryRequested,true,'快速派发未传递本轮本地汇总偏好');
  assert.equal(localRun.steps.at(-1).localSummary,true,'符合条件的模拟组合测试应使用工作台本地汇总');
  assert.ok(localRun.steps.at(-1).output.includes(localRun.steps[1].preReviewVerificationId));
  await wait('显示本地交付来源',async()=>(await read('run-'+localRun.id,'textContent'))?.includes('工作台本地汇总'));
  console.log('PASS 快速入口本地汇总默认开启且可手动取消，选中后独立审查及本轮测试回执完整保留（模拟组合测试日志）。');
  preReviewMarker='';
  fs.unlinkSync(manifest);
  fs.unlinkSync(logScript);
  await saveTeam(team);
  await exerciseRunContext({project,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,draft,text,snapshot});
  const {exerciseDeliveryCriteria}=require('./fixtures/delivery-criteria-ui.cjs');
  await exerciseDeliveryCriteria({project,useProvider:provider=>{contextProvider=provider;},setPaid:value=>{paidCatalog=value;},wait,read,click,mouse,setField,draft,text,snapshot});
  const {exerciseProjectExperience}=require('./fixtures/project-experience-ui.cjs');
  await exerciseProjectExperience({project,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,draft,text,snapshot,dom,win});
  const {exerciseGoal}=require('./fixtures/goal-ui.cjs');
  await exerciseGoal({desktop,project,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,draft,text,snapshot,dom});
  const {exerciseDevice}=require('./fixtures/device-ui.cjs');
  await exerciseDevice({project,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,draft,setField,snapshot,dom,win});
  const {exerciseLongGoal}=require('./fixtures/goal-long-ui.cjs');
  await exerciseLongGoal({project,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,snapshot,dom});
  const {exerciseMeteredGoal}=require('./fixtures/goal-metered-ui.cjs');
  await exerciseMeteredGoal({project,offline,isolatedStore,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,snapshot,dom});
  const {exerciseGoalPages}=require('./fixtures/goal-pages-ui.cjs');
  await exerciseGoalPages({project,isolatedStore,useProvider:provider=>{contextProvider=provider;},wait,read,click,mouse,setField,snapshot,dom});
  await exerciseRelay(relayOptions);
  app.quit();
}

verify().catch(error=>{console.error(error);app.exit(1);});
