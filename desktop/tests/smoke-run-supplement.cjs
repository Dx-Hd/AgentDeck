'use strict';

// Run with Node and the packaged resources/app directory. The CLI stays local.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');

async function wait(label,check,ms=18000) {
  const end=Date.now()+ms;
  do {
    const value=await check();
    if(value) return value;
    await delay(40);
  } while(Date.now()<end);
  throw new Error('等待超时：'+label);
}

async function offlineCli() {
  const fs=require('node:fs');
  const path=require('node:path');
  const {setTimeout:delay}=require('node:timers/promises');
  const packet=JSON.parse(fs.readFileSync(0,'utf8'));
  const folder=process.argv[2],model='supplement-local';
  function reply(result) {
    process.stdout.write(JSON.stringify({protocol:packet.protocol,ok:true,result})+'\n');
  }
  if(packet.method==='describe') {
    return reply({id:'supplement-demo',access:['read','write'],defaultModel:model,models:[{id:model}]});
  }
  const {role,access,prompt,outputSchema}=packet.params;
  const fields=outputSchema?.properties;
  let kind=role.id;
  if(fields?.tasks) kind='plan';
  else if(prompt.includes('将排队的新要求直接完成。')) kind='queued-next';
  else if(prompt.includes('请等待排队原任务。')) kind='queued-base';
  else if(prompt.includes('请完成单步验收。')) kind='solo';
  fs.appendFileSync(path.join(folder,'calls.jsonl'),JSON.stringify({kind,prompt,access})+'\n');
  if(['plan','developer','solo','queued-base'].includes(kind)) {
    const gate=path.join(folder,kind+'.release'),end=Date.now()+24000;
    while(!fs.existsSync(gate) && Date.now()<end) await delay(25);
    if(!fs.existsSync(gate)) throw new Error('fixture gate timed out: '+kind);
  }
  let answer='已完成子任务。';
  if(kind==='plan') answer=JSON.stringify({reply:'先改后核对',tasks:[
    {key:'edit',role:'developer',goal:'完成交付',after:[]},
    {key:'review',role:'reviewer',goal:'复核交付',after:['edit']},
  ]});
  else if(fields?.verdict) answer=JSON.stringify({verdict:'pass',summary:'验收通过',checks:['已核对']});
  else if(fields?.protocol?.enum?.[0]==='agentdeck.handoff.v1') {
    answer=JSON.stringify({protocol:fields.protocol.enum[0],stepId:fields.stepId.enum[0],action:'complete',targetRoleId:'',goal:'',reply:answer});
  }
  reply({text:answer,access,model});
}

function controls(dom) {
  const read=(id,property='innerText')=>dom((id,property)=>document.querySelector(`[data-testid="${id}"]`)?.[property],id,property);
  const click=(id,child)=>wait(id,()=>dom((id,child)=>{
    const root=document.querySelector(`[data-testid="${id}"]`);
    const button=child?root?.querySelector(child):root;
    if(!button || button.disabled || !button.getClientRects().length) return false;
    button.click();
    return true;
  },id,child));
  const type=(id,value)=>dom((id,value)=>{
    const field=document.querySelector(`[data-testid="${id}"]`);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  },id,value);
  const pressEnter=(id,isComposing=false,ctrlKey=false)=>dom((id,isComposing,ctrlKey)=>{
    document.querySelector(`[data-testid="${id}"]`).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true,isComposing,ctrlKey}));
  },id,isComposing,ctrlKey);
  const choose=async key=>{
    await wait('补充对象可选',async()=>await read('supplement-recipient','disabled')===false);
    await dom(value=>{
      const field=document.querySelector('[data-testid="supplement-recipient"]');
      field.value=value;
      field.dispatchEvent(new Event('change',{bubbles:true}));
    },key);
    await wait('已选择补充对象',async()=>await read('supplement-recipient','value')===key);
  };
  return {read,click,type,pressEnter,choose};
}

async function main() {
  const bundle=fs.realpathSync(process.argv[2]);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const temp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,'agentdeck-supplement-'));
  const project=path.join(root,'验收项目'),profile=path.join(root,'profile');
  const script=path.join(root,'offline-cli.cjs'),log=path.join(root,'calls.jsonl');
  const first='请先复查商品搜索结果，再整理修改顺序。';
  const second='顺便核对空结果文案与网络错误状态。';
  const unsent='请记录后续要做的体积对照。';
  const calls=()=>fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().split('\n').filter(Boolean).map(line=>JSON.parse(line)):[];
  const release=kind=>fs.writeFileSync(path.join(root,kind+'.release'),'');
  try {
    fs.mkdirSync(project);
    fs.writeFileSync(script,'('+offlineCli.toString()+')().catch(error=>{console.error(error);process.exitCode=1;});');
    const store=new Store(path.join(profile,'workspace.sqlite'));
    try {
      store.set('project',project);
      store.set('tools',{codex:path.join(root,'absent-codex.exe'),antigravity:path.join(root,'absent-agy.exe')});
      store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:'supplement-demo',name:'本地验收工具',description:'',
        executable:process.execPath,args:[script,root],access:['read','write'],revision:'local-fixture'}]);
      for(const id of ['manager','developer','reviewer']) store.updateRole({...store.findRole(id),provider:'supplement-demo'});
    } finally {store.close();}

    const env={...process.env,AGENTDECK_SAMPLE_ROOT:path.join(root,'samples')};
    const recorded=await nativeRestart({bundle,profile,project,wait,env,check:async dom=>{
      const {read,click,type,pressEnter,choose}=controls(dom);
      await type('prompt','@开发工程师 完成交付，再请 @审查员 核对。');
      await click('send');
      await wait('实际 CLI 收到原任务',()=>calls().some(call=>call.kind==='plan'));
      const threadId=await wait('原对话',()=>dom(async()=> (await window.agentDeck.workspaceState()).threads[0]?.id));
      const runAt=index=>dom(async (threadId,index)=>(await window.agentDeck.threadDetail({threadId})).thread.runs[index],threadId,index);
      const noteAt=async (runIndex,noteIndex)=>wait('补充要求入库',async()=> (await runAt(runIndex))?.supplements?.[noteIndex]);
      const status=note=>read('supplement-status-'+note.id);
      await wait('补充和停止按钮同时出现',async()=> (await read('send-supplement')) && (await read('stop','disabled'))===false);
      assert.equal(await read('supplement-recipient','value'),'steps');
      assert.match(await read('send-supplement','textContent'),/Enter/);
      await type('prompt',first);
      await click('send-supplement');
      const added=await noteAt(0,0);
      await wait('补充等待下一步',async()=> (await status(added))==='等待下一步接收');
      assert.equal(await read('prompt','value'),'');
      assert.ok(!calls()[0].prompt.includes(first));

      release('plan');
      await wait('开发步骤收到补充并显示回执',async()=>{
        return calls().some(call=>call.kind==='developer' && call.prompt.includes(first)) && (await status(added))?.includes('开发工程师 · 第 2 步');
      });
      await click('supplement-status-'+added.id,'button');
      const developer=(await runAt(0)).steps.find(step=>step.roleId==='developer');
      assert.ok((await wait('执行详情显示补充',()=>read('step-supplements-'+developer.id,'textContent'))).includes(first));

      await type('prompt',second);
      await pressEnter('prompt',true);
      assert.equal(await read('prompt','value'),second);
      await pressEnter('prompt');
      const next=await noteAt(0,1);
      await wait('新补充等待审查步骤',async()=> (await status(next))==='等待下一步接收');
      release('developer');
      await wait('工作台完成原轮',async()=> (await runAt(0))?.state==='completed');
      await wait('界面显示审查接收回执',async()=> (await status(next))?.includes('审查员 · 第 3 步'));
      assert.ok(!calls().find(call=>call.kind==='developer').prompt.includes(second));
      const reviewer=calls().find(call=>call.kind==='reviewer');
      assert.ok(reviewer.prompt.includes(first) && reviewer.prompt.includes(second));
      assert.equal(reviewer.access,'read');

      await type('prompt','@审查员 请完成单步验收。');
      await click('send');
      await wait('实际 CLI 收到单步任务',()=>calls().some(call=>call.kind==='solo'));
      await type('prompt',unsent);
      await click('send-supplement');
      const remaining=await noteAt(1,0);
      release('solo');
      await wait('单步结束仍保留未转达原文',async()=> (await status(remaining))?.includes('本轮未转达'));
      await click('supplement-status-'+remaining.id,'button');
      assert.equal(await read('prompt','value'),unsent);
      assert.equal(calls().length,5);

      await type('prompt','@审查员 请等待排队原任务。');
      await click('send');
      await wait('真实 CLI 正在执行当前轮',()=>calls().some(call=>call.kind==='queued-base'));
      await dom(()=>window.agentDeck.setSendShortcut('ctrl+enter'));
      await wait('主按钮显示当前发送键',async()=> (await read('send-supplement','textContent'))?.includes('Ctrl+Enter'));
      await type('prompt','待编辑的排队原文');
      await choose('next');
      await pressEnter('prompt');
      assert.equal(await read('prompt','value'),'待编辑的排队原文');
      await pressEnter('prompt',false,true);
      const queued=await noteAt(2,0);
      assert.equal(queued.mode,'next');
      await wait('恢复默认接收对象',async()=>await read('supplement-recipient','value')==='steps');
      await dom(()=>window.agentDeck.setSendShortcut('enter'));
      await click('supplement-'+queued.id,'.supplement-actions button:first-child');
      await type('edit-supplement-'+queued.id,'@审查员 将排队的新要求直接完成。');
      await click('supplement-'+queued.id,'button[type=submit]');
      await wait('修改后的要求已保存',async()=> (await noteAt(2,0)).text.includes('新要求'));
      await type('prompt','撤回后的内容不得发送');
      await choose('next');
      await click('send-supplement');
      const withdrawn=await noteAt(2,1);
      assert.equal(withdrawn.mode,'next');
      await click('supplement-'+withdrawn.id,'.supplement-actions button:last-child');
      await wait('撤回已记录',async()=> (await status(withdrawn))==='已撤回');
      release('queued-base');
      await wait('完成当前轮后自动发送下一轮',async()=> (await runAt(3))?.state==='completed');
      assert.deepEqual((await runAt(3)).source.supplementIds,[queued.id]);
      assert.ok(calls().find(call=>call.kind==='queued-next').prompt.includes('将排队的新要求直接完成。'));
      assert.ok(calls().every(call=>!call.prompt.includes('撤回后的内容不得发送')));
      await wait('界面显示转到下一轮',async()=> (await status(queued))?.includes('已转到下一轮'));
      return {threadId,stepId:developer.id,id:added.id};
    }});

    await nativeRestart({bundle,profile,project,wait,env,check:async dom=>{
      const {read,click,type}=controls(dom);
      await click('nav-search');
      await type('history-search-input',first);
      await click('history-search-result-0');
      await wait('重启后搜索定位到补充原文',async()=> (await read('history-search-match'))===first);
      const location=await dom(()=>document.querySelector('[data-testid="history-search-match"]').closest('.supplement-message').dataset.testid);
      assert.equal(location,'supplement-'+recorded.id);
      const record=await dom(async id=>(await window.agentDeck.threadDetail({threadId:id})).thread.runs[0],recorded.threadId);
      assert.equal(record.steps.find(step=>step.id===recorded.stepId).supplementSubmissions[0].count,1);
      assert.equal(calls().length,7);
    }});
    console.log('Windows 实测通过：补充与停止、后续步骤回执、撤回与编辑排队要求、自动下一轮、重启后搜索定位。');
  } finally {
    const real=fs.realpathSync(root);
    if(path.dirname(real)===temp && /^agentdeck-supplement-[a-z0-9]{6}$/i.test(path.basename(real))) {
      fs.rmSync(real,{recursive:true,force:true,maxRetries:6,retryDelay:120});
    }
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
