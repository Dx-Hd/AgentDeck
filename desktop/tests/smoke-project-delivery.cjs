'use strict';

const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {setTimeout:delay}=require('node:timers/promises');
const {nativeRestart}=require('./fixtures/extensions-1.4-native.cjs');

const prefix='agentdeck-project-delivery-';
const adapter='delivery-fixture';
const reviewNote='保留第二行数量检查，返回精简提示。';

async function wait(label,check,ms=16000) {
  const deadline=Date.now()+ms;
  while(Date.now()<deadline) {
    const value=await check();
    if(value)return value;
    await delay(40);
  }
  throw new Error('等待超时：'+label);
}

function offlineWriter() {
  const fs=require('node:fs');
  const path=require('node:path');
  const packet=JSON.parse(fs.readFileSync(0,'utf8'));
  const id=process.argv[2],audit=process.argv[3];
  function respond(result) {
    process.stdout.write(JSON.stringify({protocol:packet.protocol,ok:true,result})+'\n');
  }
  if(packet.method==='describe') return respond({id,access:['read','write'],defaultModel:'offline',models:[{id:'offline'}]});
  const {role,access,prompt,outputSchema}=packet.params;
  if(role.id!=='developer' || access!=='write') throw new Error('Unexpected CLI role '+role.id);
  const branch=prompt.includes('甲分支精确改动')?'alpha':prompt.includes('乙分支精确改动')?'beta':'';
  const rework=prompt.includes('用户返工留言');
  fs.appendFileSync(audit,JSON.stringify({role:role.id,access,rework,branch,prompt})+'\n');
  if(branch) fs.writeFileSync(path.resolve(branch+'.txt'),'新版本 '+branch+'\n');
  else {
    if(!rework) fs.writeFileSync(path.resolve('notes.txt'),'单独交付的版本说明\n');
    fs.writeFileSync(path.resolve('search.txt'),(rework?'结果已筛选':'找到符合条件的结果')+'\n本轮核对匹配数量\n');
  }
  const schema=outputSchema?.properties;
  const result='已写入项目文件';
  const text=schema?.protocol?.enum?.[0]==='agentdeck.handoff.v1'?JSON.stringify({protocol:schema.protocol.enum[0],
    stepId:schema.stepId.enum[0],action:'complete',targetRoleId:'',goal:'',reply:result}):result;
  respond({text,access,model:'offline'});
}

const tid=id=>'[data-testid="'+id+'"]';

function controls(dom) {
  const read=(selector,key='textContent')=>dom((selector,key)=>document.querySelector(selector)?.[key],selector,key);
  const click=selector=>wait(selector,()=>dom(selector=>{
    const target=document.querySelector(selector);
    if(!target || target.disabled || !target.getClientRects().length)return false;
    target.click();return true;
  },selector));
  const change=(selector,value,event='input')=>wait(selector,()=>dom((selector,value,event)=>{
    const field=document.querySelector(selector);
    if(!field || field.disabled || field.tagName==='SELECT' && !Array.from(field.options).some(option=>option.value===value))return false;
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field),'value').set.call(field,value);
    field.dispatchEvent(new Event(event,{bubbles:true}));
    return true;
  },selector,value,event));
  return {read,click,change};
}

function git(folder,...args) {
  return execFileSync('git',['-C',folder,...args],{encoding:'utf8',windowsHide:true,timeout:10000}).trim();
}

async function main() {
  const bundle=fs.realpathSync(process.argv[2]);
  const {Store}=require(path.join(bundle,'desktop/core/store.cjs'));
  const temp=fs.realpathSync(os.tmpdir()),root=fs.mkdtempSync(path.join(temp,prefix));
  const project=path.join(root,'商店'),other=path.join(root,'文档'),profile=path.join(root,'profile');
  const script=path.join(root,'cli.cjs'),audit=path.join(root,'calls.jsonl'),remote=path.join(root,'remote');
  const calls=()=>fs.readFileSync(audit,'utf8').trim().split('\n').map(line=>JSON.parse(line));
  const branchRef='stage-other-step';
  try {
    for(const dir of [project,other,remote])fs.mkdirSync(dir);
    fs.writeFileSync(script,'('+offlineWriter.toString()+')();');
    fs.writeFileSync(path.join(project,'quality.test.cjs'),"require('node:test')('验收开关',()=>require('node:assert/strict').equal(require('node:fs').readFileSync('approval.txt','utf8'),'已批准'));\n");
    fs.writeFileSync(path.join(project,'approval.txt'),'先核对');
    fs.writeFileSync(path.join(project,'operator.txt'),'原工作区\n');
    for(const file of ['alpha','beta'])fs.writeFileSync(path.join(project,file+'.txt'),'原版本 '+file+'\n');
    git(remote,'init','--bare','-q');
    git(project,'init','-q','-b','main');
    git(project,'config','user.name','AgentDeck Fixture');
    git(project,'config','user.email','fixture@example.invalid');
    git(project,'config','core.autocrlf','false');
    git(project,'add','.');git(project,'commit','-qm','baseline');
    git(project,'remote','add','origin',remote);
    fs.writeFileSync(path.join(project,'operator.txt'),'已暂存的人工更新\n');
    git(project,'add','operator.txt');
    fs.appendFileSync(path.join(project,'operator.txt'),'未暂存的人工更新\n');
    const initial=git(project,'rev-parse','HEAD'),index=fs.readFileSync(path.join(project,'.git','index'));
    const store=new Store(path.join(profile,'workspace.sqlite'));
    try {
      store.set('project',project);
      store.set('tools',{codex:path.join(root,'missing-codex.exe'),antigravity:path.join(root,'missing-agy.exe')});
      store.set('cliAdaptersV1',[{schemaVersion:1,protocol:'agentdeck-cli-v1',id:adapter,name:'验收用本地工具',description:'',
        executable:process.execPath,args:[script,adapter,audit],access:['read','write'],revision:'fixture'}]);
      const writer=store.findRole('developer');
      store.updateRole({...writer,provider:adapter});
      const at=Date.now()-1000;
      store.save({id:'other-thread',project:other,title:'另一个项目的中断任务',createdAt:at,updatedAt:at,runs:[{id:'other-run',state:'interrupted',
        prompt:'更新项目说明',createdAt:at,error:'离线步骤中断',roles:[writer],steps:[{id:branchRef,state:'interrupted',roleId:writer.id,
          roleName:writer.name,role:writer,provider:adapter,access:'write',kind:'work',files:[],goal:'继续改文档',error:'离线步骤中断'}]}]});
    } finally {store.close();}

    const env={...process.env,AGENTDECK_SAMPLE_ROOT:path.join(root,'samples')};
    const saved=await nativeRestart({bundle,profile,project,env,wait,check:async dom=>{
      const {read,click,change}=controls(dom);
      const threadState=id=>dom(async id=>(await window.agentDeck.threadDetail({threadId:id})).thread,id);
      await click(tid('new-thread'));
      await click(tid('nav-roles'));
      await click(tid('edit-project-team'));
      await change(tid('project-team-required-test'),'node:test','change');
      await click(tid('project-team-save'));
      await wait('保存项目团队',async()=>!await read(tid('project-team-editor'),'open'));
      await click(tid('nav-chat'));
      await change(tid('prompt'),'@开发工程师 完成列表搜索文案并保存。');
      await click(tid('send'));
      const id=await wait('新的任务对话',()=>dom(async project=>(await window.agentDeck.workspaceState()).threads.find(thread=>thread.project.toLowerCase()===project.toLowerCase())?.id,project));
      const failed=await wait('真实项目测试在结项前失败',async()=>{
        const run=(await threadState(id))?.runs?.[0];
        return run?.state==='failed' && run.verifications?.at(-1)?.state==='failed' && run;
      });
      const failedTest=failed.verifications.at(-1);
      assert.equal(failedTest.exitCode,1);assert.equal(failedTest.required,true);
      await click(tid('nav-board'));
      await click(tid('task-board-status-action'));
      await click(tid('task-board-row-other-run'));
      await wait('跨项目打开中断步骤',async()=> (await read(tid('step-'+branchRef),'ariaExpanded'))==='true');
      await click(tid('nav-board'));
      await click(tid('task-board-row-'+failed.id));
      await wait('打开原任务的失败验证记录',async()=> (await read(tid('verification-details-'+failedTest.id),'ariaExpanded'))==='true');
      fs.writeFileSync(path.join(project,'approval.txt'),'已批准');
      await click(tid('verification-rerun-'+failedTest.id));
      const passed=await wait('复测成功并结项',async()=>{
        const run=(await threadState(id)).runs[0];
        return run.state==='completed' && run.verifications?.at(-1)?.exitCode===0 && run;
      });
      assert.equal(calls().length,1);

      await click(tid('open-git-'+passed.id));
      await click(tid('git-delivery-preview'));
      await wait('Git 预览包含任务文件',()=>dom(()=>[...document.querySelectorAll('.git-delivery-choices label code')].length===2));
      assert.match(await read(tid('git-delivery-evidence')),/通过/);
      await dom(()=>[...document.querySelectorAll('.git-delivery-choices label')].find(label=>label.textContent.includes('notes.txt')).querySelector('input').click());
      await click(tid('git-delivery-preview'));
      await change(tid('git-delivery-message'),'更新搜索文案');
      await click(tid('git-delivery-commit'));
      const commit=await wait('提交回执',()=>read(tid('git-delivery-sha')));
      const receipt=(await threadState(id)).runs[0].gitDelivery;
      assert.equal(receipt.commit,commit);
      assert.deepEqual(receipt.files,['search.txt']);
      assert.equal(git(project,'diff-tree','--no-commit-id','--name-only','-r',commit),'search.txt');
      assert.equal(git(project,'rev-parse','HEAD'),initial);
      assert.deepEqual(fs.readFileSync(path.join(project,'.git','index')),index);
      await click(tid('git-delivery-push'));
      await wait('本地远程收到交付分支',async()=> (await threadState(id)).runs[0].gitDelivery.pushedAt);
      assert.equal(git(remote,'rev-parse','refs/heads/'+receipt.branch),commit);

      await click(tid('panel-tab-diff'));
      await change(tid('diff-file'),'search.txt','change');
      await click(tid('diff-review-open'));
      await change(tid('diff-review-last'),'2');
      await change(tid('diff-review-note'),reviewNote);
      await click(tid('diff-review-send'));
      const reworked=await wait('选行返工回到原职位并通过测试',async()=>{
        const run=(await threadState(id)).runs[1];
        return run?.state==='completed' && run;
      });
      assert.equal(reworked.source.stepId,failed.steps[0].id);
      assert.equal(reworked.source.startLine,1);assert.equal(reworked.source.endLine,2);
      assert.equal(reworked.steps[0].roleId,'developer');
      assert.match(calls()[1].prompt,/本轮核对匹配数量/);
      assert.ok(calls()[1].prompt.includes(reviewNote));
      assert.equal(fs.readFileSync(path.join(project,'search.txt'),'utf8'),'结果已筛选\n本轮核对匹配数量\n');

      const parallel=await dom((id,project)=>window.agentDeck.startParallel({threadId:id,project,title:'并行撤销实测',assignments:[
        {roleId:'developer',goal:'甲分支精确改动'},{roleId:'developer',goal:'乙分支精确改动'},
      ]}),id,project);
      const parallelRun=async()=>(await threadState(id)).runs.find(run=>run.id===parallel.runId);
      await wait('并行分支完成',async()=> (await parallelRun())?.parallel?.state==='ready');
      await click(tid('nav-board'));
      await click(tid('task-board-row-'+parallel.runId));
      await click(tid('parallel-verify'));
      await click(tid('parallel-accept'));
      await click(tid('parallel-confirm-accept'));
      const applied=await wait('采纳改动后原项目通过验证',async()=>{
        const run=await parallelRun(),check=run.parallel.checks.at(-1);
        return run.parallel.state==='applied' && check?.phase==='project' && check.state==='passed' && run;
      });
      assert.deepEqual([...applied.parallel.applied.files].sort(),['alpha.txt','beta.txt']);
      assert.equal(fs.readFileSync(path.join(project,'alpha.txt'),'utf8'),'新版本 alpha\n');
      const later='用户后来重写的乙版本\n';
      fs.writeFileSync(path.join(project,'beta.txt'),later);
      await click(tid('adoption-undo-open'));
      const conflict='.undo-conflict select';
      await wait('撤销检测到后来手改',()=>read(tid('adoption-undo-confirm'),'disabled'));
      await change(conflict,'current','change');
      await wait('反向预览展示将恢复的原版本',async()=> (await read(tid('adoption-undo-dialog')))?.includes('原版本 alpha'));
      await click(tid('adoption-undo-confirm'));
      const undone=await wait('撤销结果持久化',async()=> (await parallelRun()).parallel.applied.undo);
      assert.deepEqual(undone.files,['alpha.txt']);
      assert.deepEqual(undone.preservedFiles,['beta.txt']);
      assert.equal(fs.readFileSync(path.join(project,'alpha.txt'),'utf8'),'原版本 alpha\n');
      assert.equal(fs.readFileSync(path.join(project,'beta.txt'),'utf8'),later);
      return {id,runId:passed.id,commit,parallelId:parallel.runId};
    }});

    await nativeRestart({bundle,profile,project,env,wait,check:async dom=>{
      const persisted=await dom(async id=>(await window.agentDeck.threadDetail({threadId:id})).thread,saved.id);
      assert.equal(persisted.runs.find(run=>run.id===saved.runId).gitDelivery.commit,saved.commit);
      assert.deepEqual(persisted.runs.find(run=>run.id===saved.parallelId).parallel.applied.undo.files,['alpha.txt']);
      assert.equal(calls().length,4);
    }});
    console.log('Windows 发行版实测通过：项目团队、必跑测试、看板精确定位、选定文件提交和本地推送、按行返工、冲突撤销和重启回读。');
  } finally {
    const real=fs.realpathSync(root);
    if(path.dirname(real)===temp && path.basename(real).startsWith(prefix) && path.basename(real).length===prefix.length+6) {
      fs.rmSync(real,{recursive:true,force:true,maxRetries:6,retryDelay:120});
    }
  }
}

main().catch(error=>{console.error(error);process.exitCode=1;});
