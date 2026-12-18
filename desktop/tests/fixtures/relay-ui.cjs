'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFile,execFileSync}=require('node:child_process');
const {promisify}=require('node:util');
const {dialog}=require('electron');

function projects(source,target) {
  fs.mkdirSync(source);
  const env=Object.fromEntries(Object.entries(process.env).filter(([name])=>!/^GIT_/i.test(name)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_ALLOW_PROTOCOL:''});
  const git=(args,input)=>execFileSync('git',['-C',source,...args],{env,input,windowsHide:true,encoding:'utf8'}).trim();
  git(['init','--quiet','--template=']);
  const tree=git(['hash-object','-w','-t','tree','--stdin'],'');
  const author='Fixture <test@example.invalid> 1700000000 +0000\n';
  const head=git(['hash-object','-w','-t','commit','--stdin'],'tree '+tree+'\nauthor '+author+'committer '+author+'\nUI\n');
  fs.writeFileSync(path.join(source,'.git','HEAD'),head+'\n');
  fs.cpSync(source,target,{recursive:true});
  return head;
}

async function exerciseRelay({root,script,wait,read,mouse,click,draft,setField,snapshot,dom,useProvider},phase) {
  const source=path.join(root,'relay-source'),target=path.join(root,'relay-target');
  const project=phase?source:target,documentPath=path.join(project,'work.txt');
  const offer=path.join(root,'offer.adrelay'),receipt=path.join(root,'return.adrelay'),proof=path.join(root,'proof.txt');
  const again=path.join(root,'again.adrelay'),refusal=path.join(root,'refusal.adrelay'),againProof=path.join(root,'again-proof.txt');
  const unsent='来源端保留的第三版';
  const task='@开发工程师 请修改工作区文件，写入第一版。禁止二次委派。';
  const instruction='请按第一版继续修改文件，写入第二版。';
  const body=()=>read('device-dialog','innerText');
  const status=()=>dom(folder=>window.agentDeck.relayStatus({project:folder}),project);
  const until=(label,check)=>wait(label,async()=>{
    const error=await read('relay-error','innerText');
    assert.ok(!error,error);
    return check();
  });
  async function press(name) {
    await until(name,()=>dom(key=>document.querySelector('[data-testid="'+key+'"]')?.matches(':enabled'),name));
    await mouse(name);
  }
  async function open() {
    assert.equal((await snapshot()).project,project);
    for(const name of ['project-models-button','device-open','relay-open']) await press(name);
    await until('交接面板',async()=>await read('relay-refresh','disabled')===false);
    assert.ok((await body()).includes(project));
  }
  async function choose(control,file,{exists=false}={}) {
    const folder=file===target,decline=control.startsWith('relay-decline-export-');
    const save=control.startsWith('relay-export-') || decline;
    assert.ok(folder || [offer,receipt,again,refusal].includes(file));
    assert.equal(path.dirname(file),root);
    if(save && !exists) assert.ok(!fs.existsSync(file));
    else assert.equal(fs.realpathSync(file),file);
    const method=save?'showSaveDialog':'showOpenDialog',original=dialog[method];
    let selected=false;
    try {
      dialog[method]=async (owner,options)=>{
        assert.ok(!selected);
        if(!folder) assert.deepEqual(options.filters[0].extensions,['adrelay']);
        if(!save) assert.deepEqual(options.properties,[folder?'openDirectory':'openFile']);
        if(save) {
          const purpose=decline?'拒收回执':file===receipt?'交还包':'移交包';
          const id=control.slice((decline?'relay-decline-export-':'relay-export-').length);
          assert.equal(options.defaultPath,'AgentDeck-'+purpose+'-'+id+'.adrelay');
          assert.ok(options.title.includes(purpose));
        }
        selected=true;
        return save?{canceled:false,filePath:file}:{canceled:false,filePaths:[file]};
      };
      await press(control);
      await (exists?wait:until)('隔离文件选择 '+control,()=>selected);
    } finally {dialog[method]=original;}
  }
  async function savePacket(file) {
    const {transfer}=await status();
    await choose('relay-export-'+transfer.id,file);
    await until('加密包保存',async()=>(await body()).includes('已保存加密包'));
    const packet=fs.readFileSync(file,'utf8');
    assert.equal(JSON.parse(packet).header.format,'AgentDeck/1');
    assert.ok(![task,project,'工作区第一版','工作区第二版',unsent].some(value=>packet.includes(value)));
  }
  async function review() {
    await until('交接清单',()=>read('relay-confirm','tagName'));
    const text=await body();
    for(const value of [task,'work.txt','原端已完成第一版']) assert.ok(text.includes(value),text);
    return text;
  }
  async function frozen(expected) {
    await until(expected,async()=>await read('relay-phase','innerText')===expected);
    await assert.rejects(dom(()=>window.agentDeck.send({text:'@开发工程师 请修改文件。'})),/交接期间本项目只读/);
  }
  let calls=0;
  const finishWriting=Promise.withResolvers();
  useProvider(async call=>{
    call.beforePrompt?.(call.role);
    assert.equal(++calls,1);
    assert.equal(call.project,project);
    assert.equal(call.role.access,'write');
    assert.equal(call.role.id,'developer');
    assert.ok(call.prompt.includes(phase?task:instruction));
    if(!phase) assert.ok(!call.sessionId && call.prompt.includes('原端已完成第一版'));
    fs.writeFileSync(documentPath,phase?'工作区第一版':'工作区第二版');
    if(phase==='offer') await finishWriting.promise;
    return {text:phase?'原端已完成第一版':'对端已完成第二版'};
  });
  if(phase==='offer') {
    await draft(task);
    await press('send');
    await wait('本机开始写入',()=>calls===1 && fs.existsSync(documentPath));
    await open();
    const active=(await status()).tasks.find(item=>item.canPause);
    assert.ok(active);
    await setField('relay-run',active.runId);
    await until('在途原任务可暂停',async()=>await read('relay-pause','disabled')===false);
    await setField('relay-target',process.env.AGENTDECK_RELAY_TEST_CODE);
    assert.equal(await read('relay-preview','disabled'),true);
    finishWriting.resolve();
    const run=await wait('原端模拟开发完成',async()=>{
      const thread=(await snapshot()).threads.find(item=>item.runs[0]?.prompt===task);
      return thread?.runs[0]?.finishedAt && !thread.projectBusy && thread.runs[0];
    });
    assert.equal(run.state,'completed',run.error);
    assert.equal(run.id,active.runId);
    await until('原任务自然结束，面板自动更新',async()=>await read('relay-preview','disabled')===false);
    assert.equal(await read('relay-pause','tagName'),undefined);
    for(const action of ['relay-refresh','relay-back','relay-close','relay-cancel']) {
      await press('relay-preview');
      assert.match(await review(),/新增 · work\.txt/);
      await press(action);
      if(action==='relay-back') await press('relay-open');
      if(action==='relay-close') {
        await until('预览关闭',async()=>!await read('device-dialog','tagName'));
        await open();
      }
      await press('relay-check-project');
      await until('离开预览后仍可检查原项目',()=>read('relay-check-result','tagName'));
      assert.ok(!(await status()).transfer);
      assert.equal(calls,1);
      assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第一版');
      await setField('relay-run',run.id);
      await setField('relay-target',process.env.AGENTDECK_RELAY_TEST_CODE);
    }
    console.log('PASS 原任务自然结束后可预览，刷新、返回、关闭和取消都释放原预览，未冻结或重复写入。');
    await press('relay-preview');
    assert.match(await review(),/新增 · work\.txt/);
    assert.ok(!(await status()).transfer);
    await press('relay-confirm');
    await frozen('来源已冻结');
    const fingerprint=await read('relay-fingerprint','innerText');
    assert.match(fingerprint,/^[A-F0-9]{16}$/);
    fs.writeFileSync(proof,fingerprint,{flag:'wx'});
    await savePacket(offer);
    assert.equal(calls,1);
    return;
  }
  if(phase==='restore') {
    await open();
    await frozen('来源已冻结');
    assert.equal(await read('relay-fingerprint','innerText'),fs.readFileSync(proof,'utf8'));
    await choose('relay-import',receipt);
    assert.match(await review(),/对端已完成第二版/);
    assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第一版');
    await press('relay-confirm');
    await until('来源执行权恢复',async()=>(await body()).includes('已恢复本机执行权'));
    assert.ok(!(await status()).transfer);
    assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第二版');
    assert.equal(calls,0);
    return;
  }
  if(phase==='offer-again') {
    await open();
    const previous=await status();
    assert.ok(!previous.transfer);
    assert.equal(previous.history[0].phase,'restored');
    assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第二版');
    fs.writeFileSync(documentPath,unsent);
    await setField('relay-run',previous.history[0].runId);
    await setField('relay-target',process.env.AGENTDECK_RELAY_TEST_CODE);
    await press('relay-preview');
    await review();
    await press('relay-confirm');
    await frozen('来源已冻结');
    const repeated=(await status()).transfer;
    assert.notEqual(repeated.id,previous.history[0].id);
    assert.equal(repeated.task.runId,previous.history[0].runId);
    const fingerprint=await read('relay-fingerprint','innerText');
    assert.notEqual(fingerprint,fs.readFileSync(proof,'utf8'));
    fs.writeFileSync(againProof,fingerprint,{flag:'wx'});
    await savePacket(again);
    assert.equal(calls,0);
    return;
  }
  if(phase==='confirm-refusal') {
    await open();
    await frozen('来源已冻结');
    const current=(await status()).transfer;
    assert.equal(await read('relay-fingerprint','innerText'),fs.readFileSync(againProof,'utf8'));
    await choose('relay-import',receipt);
    await wait('错轮次的旧交还包不可用于恢复',async()=>/已变化/.test(await read('relay-error','innerText')));
    assert.equal((await status()).transfer.id,current.id);
    await click('relay-refresh');
    await wait('旧包错误可刷新',async()=>!await read('relay-error','innerText') && !await read('relay-refresh','disabled'));
    await frozen('来源已冻结');
    await choose('relay-import',refusal);
    await until('选中本轮拒收回执',()=>read('relay-confirm','tagName'));
    assert.match(await body(),/对端已拒收，不改动本机文件/);
    assert.equal((await status()).transfer.phase,'outbound');
    await press('relay-confirm');
    await until('本轮拒收回执解除冻结',async()=>!(await status()).transfer && (await body()).includes('已解除冻结'));
    assert.equal((await status()).history[0].phase,'rejected');
    assert.equal((await status()).history[0].id,current.id);
    assert.equal(fs.readFileSync(documentPath,'utf8'),unsent);
    assert.equal(calls,0);
    return;
  }
  const base=projects(source,target);
  await click('new-thread');
  await choose('select-project',target);
  await wait('接收项目',async()=>await read('select-project','title')===target);
  await open();
  const code=await read('relay-code','value');
  assert.ok(code);
  const profile=path.join(root,'relay-profile');
  async function station(step) {
    const env={...process.env,AGENTDECK_DATA_DIR:profile,AGENTDECK_SAMPLE_ROOT:path.join(root,'relay-samples'),
      AGENTDECK_RELAY_TEST_CODE:code};
    const result=await promisify(execFile)(process.execPath,[script,'--user-data-dir='+profile,'--relay-source='+step],
      {windowsHide:true,env,timeout:25000});
    console.log(result.stdout.trim());
  }
  await station('offer');
  await choose('relay-import',offer);
  assert.ok((await review()).includes(base));
  assert.equal(await read('relay-confirm','disabled'),true);
  assert.ok(!fs.existsSync(documentPath));
  await setField('relay-proof',fs.readFileSync(proof,'utf8'));
  await press('relay-confirm');
  await until('接管成功',async()=>await read('relay-phase','innerText')==='本机已接管');
  assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第一版');
  assert.equal(calls,0);
  await setField('relay-instruction',instruction);
  await press('relay-continue');
  await until('本机续做完成',async()=>(await status()).transfer?.continuation?.state==='completed');
  assert.equal(calls,1);
  assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第二版');
  await press('relay-return');
  await review();
  await press('relay-confirm');
  await frozen('已交还，本机只读');
  await savePacket(receipt);
  await station('restore');
  assert.equal(fs.readFileSync(path.join(source,'work.txt'),'utf8'),'工作区第二版');
  await frozen('已交还，本机只读');
  assert.equal(calls,1);
  console.log('PASS 双隔离 Electron 项目完成加密交接、指纹确认、一次本机模拟续做、交还与来源重启冻结校验，原端恢复后对端仍只读。');
  const originalReceipt=fs.readFileSync(receipt),prior=(await status()).transfer.id;
  await station('offer-again');
  await choose('relay-import',again);
  assert.match(await review(),/即将写入本机 · 1 项[\s\S]*修改 · work\.txt/);
  assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第二版');
  await setField('relay-proof',fs.readFileSync(againProof,'utf8'));
  await press('relay-decline');
  const entry=await until('同一原轮次再次移交后明确拒收',async()=>(await status()).declineReceipt);
  const card='relay-decline-receipt-'+entry.id;
  await until('本次拒收回执独立展示',()=>read(card,'tagName'));
  assert.equal(entry.delivery,'unconfirmed');
  assert.notEqual(prior,entry.id);
  assert.ok((await read(card,'innerText')).includes(entry.id.slice(0,8)));
  assert.equal(await read('relay-export-'+prior,'innerText'),'保存交还包');
  assert.equal(await read('relay-export-'+entry.id,'innerText'),'保存拒收回执');
  const save='relay-decline-export-'+entry.id;
  await choose(save,receipt,{exists:true});
  await wait('同名保存不覆盖旧包',async()=>/已存在.*未覆盖/.test(await read('relay-error','innerText')));
  assert.deepEqual(fs.readFileSync(receipt),originalReceipt);
  await click('relay-refresh');
  await wait('可重新保存同一份拒收回执',async()=>!await read('relay-error','innerText') && await read(card,'tagName'));
  await choose(save,refusal);
  await until('拒收回执保存完成',async()=>fs.existsSync(refusal) && (await body()).includes('已保存加密包'));
  assert.equal(JSON.parse(fs.readFileSync(refusal,'utf8')).header.format,'AgentDeck/1');
  assert.notDeepEqual(fs.readFileSync(refusal),originalReceipt);
  await station('confirm-refusal');
  assert.equal(fs.readFileSync(path.join(source,'work.txt'),'utf8'),unsent);
  await frozen('已交还，本机只读');
  assert.equal((await status()).transfer.id,prior);
  assert.equal(fs.readFileSync(documentPath,'utf8'),'工作区第二版');
  assert.equal(calls,1);
  console.log('PASS 同一任务再次移交拒收，默认名称按用途区分，旧包拒绝覆盖和恢复，保存本次拒收回执后原机确认恢复。');
}

module.exports={exerciseRelay};
