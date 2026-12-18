'use strict';

const assert=require('node:assert/strict');
const {once}=require('node:events');

async function exerciseProjectExperience({project,useProvider,wait,read,click,mouse,setField,draft,text,snapshot,dom,win}) {
  const topic='商城搜索验收';
  const original='逐项核对空结果文案。';
  const concurrent='另一个窗口已核对正常搜索。';
  const revised='项目验收需区分空结果与网络错误。';
  const specific='开发先核对无匹配分支，修改前须另获授权。';
  const bodies=[original,concurrent,revised,specific];
  const info=(source={})=>dom(input=>window.agentDeck.experienceInfo(input),{project,...source});
  const change=input=>dom(request=>window.agentDeck.changeExperience(request),{project,...input});
  const reference=({id,version,scope})=>({id,version,scope});
  const present=name=>wait(name,()=>read(name,'tagName'));
  const absent=name=>wait(name+' 已关闭',async()=>!await read(name,'tagName'));
  const ready=name=>wait(name+' 可点击',async()=>await read(name,'disabled')===false);
  async function press(name) {
    await ready(name);
    await mouse(name);
  }
  async function field(name,value) {
    await ready(name);
    await setField(name,value);
    await wait(name+' 已更新',async()=>await read(name,'value')===value);
  }
  async function manage(roleId) {
    await click('nav-roles');
    if(roleId) await press('experience-role-'+roleId);
    else {
      await press('edit-project-team');
      await press('experience-manage');
    }
    await present('experience-dialog');
    await ready('experience-enabled');
  }
  async function close() {
    if(await read('experience-dialog','tagName')) {
      await press('experience-close');
      await absent('experience-dialog');
    }
    if(await read('project-team-editor','open')) {
      await press('project-team-cancel');
      await absent('project-team-editor');
    }
    if(await read('edit-project-team','tagName')) await click('nav-chat');
    await present('prompt');
  }

  const calls=[];
  const failure='模拟只读核对未完成';
  let failNext=false,gate;
  useProvider(async call=>{
    call.beforePrompt?.(call.role);
    calls.push(call);
    if(gate) await gate.promise;
    if(failNext) {
      failNext=false;
      call.onUpdate({sessionId:'experience-failed-session'});
      throw new Error(failure);
    }
    return {text:'仅核对商城搜索说明，未修改文件。'};
  });
  async function settled(prompt,item,{failed=false,attempt=1}={}) {
    const {threadId,run}=await wait('经验派发完成 '+prompt+' 第 '+attempt+' 次',async()=>{
      const thread=(await snapshot()).threads.find(entry=>entry.runs.some(round=>round.prompt===prompt));
      const run=thread?.runs.find(round=>round.prompt===prompt);
      return run?.finishedAt && !thread.projectBusy && run.steps[0]?.attempt===attempt && {threadId:thread.id,run};
    });
    assert.equal(calls.length,1,prompt);
    const call=calls.shift();
    assert.equal(call.project,project);
    assert.equal(run.state,failed?'failed':'completed',run.error);
    if(failed) assert.ok(run.steps[0].error.includes(failure),run.steps[0].error);
    assert.equal(run.reviewOnly,true);
    assert.equal(run.noDelegation,true);
    assert.deepEqual(run.steps.map(step=>[step.roleId,step.access]),[['developer','read']]);
    assert.deepEqual([call.role.id,call.role.access],['developer','read']);
    assert.ok(call.prompt.includes(prompt));
    assert.match(call.prompt,/本次只读，不修改文件/);
    assert.deepEqual(run.steps[0].experienceRefs ?? [],item?[reference(item)]:[]);
    for(const body of bodies) {
      assert.equal(call.prompt.includes(body),body===item?.body,prompt+' · '+body);
      assert.ok(!JSON.stringify(run).includes(body),'历史不保存经验正文 '+body);
    }
    await present('experience-save-'+run.id);
    if(!item && attempt===1) assert.equal(await read('experience-refs-'+run.id,'tagName'),undefined);
    return {threadId,run,call};
  }
  async function send(label,item,{fresh=false,failed=false}={}) {
    if(fresh) await click('new-thread');
    await present('insert-mention');
    const prompt='@开发工程师 请只读核对'+label+'，遵循项目权限，禁止二次委派。';
    await draft(prompt);
    await wait('经验任务原文',async()=>await text()===prompt);
    failNext=failed;
    await press('send');
    return settled(prompt,item,{failed});
  }
  async function history(run,item,historical=false) {
    const name='experience-refs-'+run.id;
    await present(name);
    if(!await read(name,'open')) await dom(testId=>document.querySelector('[data-testid="'+testId+'"] summary').click(),name);
    const label=historical?'仅保留历史标识':'查看来源';
    const content=await wait('本轮引用 '+item.id+' '+label,async()=>{
      const value=await read(name,'innerText');
      return value?.includes(label) && value;
    });
    assert.ok(content.includes(item.id+' · v'+item.version),content);
    assert.ok(content.includes(item.scope==='role'?'职位经验':'项目经验'),content);
    assert.equal(content.includes(topic),!historical);
    assert.equal(content.includes('查看来源'),!historical);
    for(const body of bodies) assert.ok(!content.includes(body));
  }

  const initial=await send('商城搜索说明',undefined,{fresh:true,failed:true});
  const origin={threadId:initial.threadId,runId:initial.run.id};
  const first=await info(origin);
  assert.equal(first.enabled,true);
  assert.deepEqual(first.items,[]);
  assert.deepEqual(first.source.roleIds,['developer']);
  assert.ok(first.source.title && first.source.revision);
  assert.ok(first.roles.some(role=>role.id==='developer' && role.enabled));
  async function create(body) {
    await press('experience-save-'+origin.runId);
    await ready('experience-topic');
    const dialog=await read('experience-dialog','innerText');
    assert.ok(dialog.includes(first.source.title),dialog);
    assert.match(dialog,/参与职位.*开发工程师/);
    assert.equal(await read('experience-body','value'),'');
    assert.deepEqual(await dom(()=>Array.from(document.querySelector('[data-testid="experience-role"]').options,
      option=>option.value)),['','developer']);
    await field('experience-topic',topic);
    await field('experience-body',body);
  }
  async function preview(body,scope='整个项目') {
    assert.equal(await read('experience-confirm','tagName'),undefined);
    await press('experience-preview');
    await ready('experience-confirm');
    const content=await read('experience-dialog','innerText');
    for(const value of [topic,body,scope]) assert.ok(content.includes(value),content);
  }
  async function confirm(repeat=false) {
    if(repeat) {
      await dom(()=>{
        const button=document.querySelector('[data-testid="experience-confirm"]');
        button.click();
        button.click();
      });
    } else await press('experience-confirm');
    await ready('experience-enabled');
    assert.equal(await read('experience-error','tagName'),undefined);
    return (await info()).items;
  }
  async function errorMessage(pattern) {
    const message=await wait('经验错误 '+pattern,()=>read('experience-error','textContent'));
    assert.match(message,pattern);
    assert.equal(await read('experience-confirm','tagName'),undefined);
  }

  await create(original);
  await preview(original);
  gate=Promise.withResolvers();
  try {
    await dom(input=>window.agentDeck.retry(input),{...origin,stepId:initial.run.steps[0].id,expectedAttempt:1});
    await wait('来源轮次正在重试',()=>calls.length===1);
    await assert.rejects(info(origin),/来源/);
  } finally {
    gate.resolve();
    gate=null;
  }
  const retried=await settled(initial.run.prompt,undefined,{attempt:2});
  assert.equal(retried.run.id,origin.runId);
  const {source}=await info(origin);
  assert.notEqual(source.revision,first.source.revision);
  await press('experience-confirm');
  await errorMessage(/来源.*(?:变更|更新|失效)/);
  await press('experience-cancel');
  await absent('experience-dialog');
  assert.deepEqual((await info()).items,[]);

  await create(original);
  await preview(original);
  assert.deepEqual((await info()).items,[]);
  await press('experience-cancel');
  await absent('experience-dialog');
  assert.deepEqual((await info()).items,[]);
  await create(original);
  await preview(original);
  const saved=await confirm(true);
  assert.equal(saved.length,1);
  const [entry]=saved;
  assert.deepEqual([entry.threadId,entry.runId,entry.sourceAvailable,entry.topic,entry.body,entry.roleId,entry.scope,entry.version],
    [origin.threadId,origin.runId,true,topic,original,'','project',1]);
  await close();
  console.log('PASS 经验来源重试中不可用，重试后拒绝旧预览，取消不保存，连续确认仅创建一条。');

  await manage();
  const edit='experience-edit-'+entry.id;
  await press(edit);
  await ready('experience-body');
  assert.equal(await read('experience-topic','disabled'),true);
  assert.equal(await read('experience-role','disabled'),true);
  await field('experience-body',revised);
  await preview(revised);
  const other=await change({action:'confirm',...origin,sourceRevision:source.revision,confirmed:true,
    topic,body:concurrent,roleId:'',id:entry.id,expectedVersion:entry.version});
  assert.equal(other.source,undefined);
  assert.equal(other.items[0].version,2);
  await press('experience-confirm');
  await errorMessage(/变更|更新|版本/);
  assert.deepEqual((await info()).items,other.items);
  await press('experience-cancel');
  await press(edit);
  await ready('experience-body');
  assert.equal(await read('experience-body','value'),concurrent);
  await field('experience-body',revised);
  await preview(revised);
  const [common]=await confirm(true);
  assert.deepEqual([common.id,common.version,common.body],[entry.id,3,revised]);
  await close();

  await create(specific);
  assert.ok((await read('experience-conflict','textContent')).includes(revised));
  await press('experience-preview');
  await errorMessage(/同主题/);
  assert.deepEqual((await info()).items,[common]);
  await field('experience-role','developer');
  assert.match(await read('experience-conflict','textContent'),/职位经验优先/);
  await preview(specific,'开发工程师');
  const items=await confirm();
  assert.equal(items.length,2);
  const role=items.find(item=>item.roleId==='developer');
  assert.deepEqual([role.scope,role.version,role.body,role.sourceAvailable],['role',1,specific,true]);
  await close();
  console.log('PASS 项目团队修改时拦截过期版本，同范围冲突禁止保存，跨范围提示职位优先。');

  const next=await send('下一轮开发验收要点',role);
  assert.equal(next.threadId,origin.threadId);
  await history(next.run,role);
  const failed=await send('另一轮搜索结果',role,{fresh:true,failed:true});
  assert.notEqual(failed.threadId,origin.threadId);
  await history(failed.run,role);
  await dom(runId=>document.querySelector('[data-testid="experience-refs-'+runId+'"] button').click(),failed.run.id);
  await present('run-'+origin.runId);
  await absent('run-'+failed.run.id);
  await click('thread-'+failed.threadId);
  await present('retry-'+failed.run.steps[0].id);

  await manage('developer');
  assert.equal(await read(edit,'tagName'),undefined);
  assert.match(await read('experience-conflict','textContent'),/职位经验优先/);
  await press('experience-retire-'+role.id);
  await absent('experience-retire-'+role.id);
  const retired=(await info()).items.find(item=>item.id===role.id);
  assert.equal(retired.version,role.version+1);
  assert.ok(retired.retiredAt);
  await close();
  await press('retry-'+failed.run.steps[0].id);
  const retry=await settled(failed.run.prompt,undefined,{attempt:2});
  assert.equal(retry.run.id,failed.run.id);
  assert.equal(retry.call.sessionId,undefined);
  const [previous]=retry.run.steps[0].attemptHistory;
  assert.equal(previous.sessionId,'experience-failed-session');
  assert.deepEqual(previous.experienceRefs,[reference(role)]);
  await history(retry.run,role,true);
  const fallback=await send('停用职位经验后的项目要求',common);
  assert.equal(fallback.threadId,failed.threadId);
  await history(fallback.run,common);
  console.log('PASS 本轮仅引用同主题职位经验，可跳回来源；停用后重试不沿用旧会话，新轮回退到项目经验，执行器始终只读。');

  async function toggle(enabled) {
    assert.equal(await read('experience-enabled','checked'),!enabled);
    await press('experience-enabled');
    await wait('经验引用开关 '+enabled,async()=>await read('experience-enabled','checked')===enabled &&
      await read('experience-enabled','disabled')===false);
    assert.equal((await info()).enabled,enabled);
  }
  await manage();
  await toggle(false);
  await assert.rejects(change({action:'toggle',enabled:true,expectedEnabled:true}),/开关.*更新/);
  await close();
  const disabled=await send('关闭引用后的搜索说明');
  assert.equal(disabled.threadId,failed.threadId);
  await manage();
  assert.equal(await read('experience-enabled','checked'),false);
  const remove='experience-delete-'+common.id;
  await press(remove);
  await ready('experience-delete-confirm');
  assert.ok((await read('experience-dialog','innerText')).includes(revised));
  await press('experience-cancel');
  await ready(remove);
  assert.ok((await info()).items.some(item=>item.id===common.id));
  await press(remove);
  await press('experience-delete-confirm');
  await ready('experience-enabled');
  assert.equal(await read(remove,'tagName'),undefined);
  assert.deepEqual((await info()).items,[retired]);
  await close();
  await history(fallback.run,common,true);

  const loaded=once(win.webContents,'did-finish-load');
  win.webContents.reload();
  await loaded;
  await present('run-'+disabled.run.id);
  await history(retry.run,role,true);
  await history(fallback.run,common,true);
  const restored=(await snapshot()).threads.find(thread=>thread.id===failed.threadId);
  const firstAttempt=restored.runs.find(run=>run.id===retry.run.id).steps[0].attemptHistory[0];
  assert.deepEqual(firstAttempt.experienceRefs,[reference(role)]);
  assert.deepEqual(restored.runs.find(run=>run.id===fallback.run.id).steps[0].experienceRefs,[reference(common)]);
  for(const body of bodies) assert.ok(!JSON.stringify(restored).includes(body));
  await manage();
  assert.equal(await read(remove,'tagName'),undefined);
  assert.equal(await read('experience-retire-'+role.id,'tagName'),undefined);
  assert.deepEqual((await info()).items,[retired]);
  await toggle(true);
  await close();
  await send('删除后重新开启引用的搜索说明');
  console.log('PASS 关闭引用、新轮不注入、取消删除与确认删除；重载后原版本标识保留，重新开启不恢复停用或已删除正文。');

  const latest=(await snapshot()).threads.find(thread=>thread.id===failed.threadId).runs.at(-1);
  const suggestion=await info({threadId:failed.threadId,runId:latest.id,details:true});
  assert.equal(suggestion.candidates[0].kind,'read-task');
  const taskText='本次商城搜索核对须列明空数据情形。';
  const sharedText='核对商城搜索时分别验证空结果和请求失败。';
  bodies.push(taskText,sharedText);
  await press('experience-save-'+latest.id);
  await present('experience-candidates');
  await mouse('experience-candidates');
  await press('experience-candidate-'+suggestion.candidates[0].id);
  assert.equal(await read('experience-body','value'),suggestion.candidates[0].body);
  assert.equal(await read('experience-related-only','checked'),true);
  assert.deepEqual((await info()).items,[retired]);
  await field('experience-topic',topic);
  await field('experience-body',taskText);
  await press('experience-task-only');
  await preview(taskText,'本任务');
  const task=(await confirm()).find(item=>item.scope==='task');
  assert.equal(task.threadId,failed.threadId);
  await close();
  const local=await send('商城搜索任务细节',task);
  assert.equal(local.threadId,task.threadId);
  await manage();
  assert.match(await read('experience-usage-'+task.id,'textContent'),/本项目引用 1 次/);
  await press('experience-promote-global-'+task.id);
  await ready('experience-body');
  assert.equal(await read('experience-body','value'),'');
  await field('experience-topic',topic);
  await field('experience-body',sharedText);
  await press('experience-preview');
  await ready('experience-global-consent');
  assert.equal(await read('experience-confirm','disabled'),true);
  assert.ok(!(await info()).items.some(item=>item.scope==='global'));
  await press('experience-global-consent');
  const shared=(await confirm()).find(item=>item.scope==='global');
  assert.equal(shared.body,sharedText);
  assert.equal(shared.threadId,undefined);
  assert.equal(await read('experience-source-'+shared.id,'tagName'),undefined);
  await close();
  const fresh=await send('商城搜索通用规则',shared,{fresh:true});
  assert.notEqual(fresh.threadId,task.threadId);
  await manage();
  await mouse('experience-scope-options');
  await press('experience-scope-global');
  await wait('仅关闭此项目的通用经验引用',async()=>!(await info({details:true})).scopeEnabled.global);
  await press('experience-scope-global');
  await wait('恢复此项目的通用经验引用',async()=>(await info({details:true})).scopeEnabled.global);
  const updatedTask='核对本次商城搜索的空列表、请求失败和无权限情况。';
  const renewedBody='验收商城搜索时分别检查空列表、服务不可用和权限不足。';
  bodies.push(updatedTask,renewedBody);
  await press('experience-edit-'+task.id);
  await field('experience-body',updatedTask);
  await preview(updatedTask,'本任务');
  const changed=(await confirm()).find(item=>item.id===task.id);
  assert.equal(changed.version,task.version+1);
  await close();
  await send('商城搜索旧通用建议失效后核对',undefined,{fresh:true});
  await manage();
  assert.match(await read('experience-promote-global-'+task.id,'innerText'),/重新核对通用版/);
  await press('experience-promote-global-'+task.id);
  await present('experience-global-previous');
  assert.ok((await read('experience-global-previous','textContent')).includes(sharedText));
  assert.equal(await read('experience-topic','disabled'),true);
  assert.equal(await read('experience-body','value'),sharedText);
  await field('experience-body',renewedBody);
  await press('experience-preview');
  await ready('experience-global-consent');
  assert.equal(await read('experience-global-consent','checked'),false);
  assert.equal(await read('experience-global-reactivate','tagName'),undefined);
  assert.equal(await read('experience-confirm','disabled'),true);
  await press('experience-global-consent');
  const renewed=(await confirm()).find(item=>item.scope==='global');
  assert.equal(renewed.id,shared.id);
  assert.equal(renewed.version,shared.version+1);
  assert.equal(renewed.body,renewedBody);
  assert.equal(renewed.threadId,undefined);
  await present('experience-global-history-'+task.id);
  await close();
  await send('商城搜索重新核对后引用',renewed,{fresh:true});
  await manage();
  console.log('PASS 本地来源改版后通用版暂停引用，重新核对只预填上次公开内容，单独确认后保留原 ID，新任务只见新版本。');
  await press('experience-retire-'+renewed.id);
  await absent('experience-retire-'+renewed.id);
  const withdrawn=(await info()).items.find(item=>item.id===renewed.id);
  assert.ok(withdrawn.retiredAt);
  assert.equal(withdrawn.version,renewed.version+1);
  await press('experience-edit-'+renewed.id);
  await ready('experience-body');
  assert.equal(await read('experience-body','value'),renewedBody);
  await press('experience-preview');
  await ready('experience-global-reactivate');
  assert.equal(await read('experience-global-consent','checked'),false);
  assert.equal(await read('experience-global-reactivate','checked'),false);
  await press('experience-global-consent');
  assert.equal(await read('experience-confirm','disabled'),true);
  assert.deepEqual((await info()).items.find(item=>item.id===renewed.id),withdrawn);
  await press('experience-global-reactivate');
  const restoredGlobal=(await confirm()).find(item=>item.id===renewed.id);
  assert.equal(restoredGlobal.version,withdrawn.version+1);
  assert.equal(restoredGlobal.retiredAt,null);
  assert.equal(restoredGlobal.body,renewedBody);
  console.log('PASS 直接编辑停用的通用经验，跨项目引用与重新启用分别确认，单独勾选引用权限不会写入。');

  await press('experience-edit-'+restoredGlobal.id);
  await ready('experience-expires');
  const deadline=new Date(Date.now()+5*60000);
  deadline.setSeconds(0,0);
  const localExpiry=new Date(deadline.getTime()-deadline.getTimezoneOffset()*60000).toISOString().slice(0,16);
  // datetime-local does not support the text helper's setSelectionRange.
  await dom(value=>{
    const field=document.querySelector('[data-testid="experience-expires"]');
    field.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,value);
    field.dispatchEvent(new Event('input',{bubbles:true}));
  },localExpiry);
  assert.equal(await read('experience-expires','value'),localExpiry);
  await press('experience-preview');
  await ready('experience-global-consent');
  assert.equal(await read('experience-global-reactivate','tagName'),undefined);
  await press('experience-global-consent');
  const timed=(await confirm()).find(item=>item.id===restoredGlobal.id);
  assert.equal(timed.version,restoredGlobal.version+1);
  assert.equal(timed.expiresAt,deadline.getTime());
  assert.ok(!timed.expired && timed.expiresAt>Date.now());
  await close();
  await send('商城搜索有效期内引用通用经验',timed,{fresh:true});

  // Only advance the isolated Electron main process for one real IPC read.
  const realNow=Date.now;
  let observed;
  try {
    Date.now=()=>timed.expiresAt;
    observed=(await info()).items.find(item=>item.id===timed.id);
  } finally {Date.now=realNow;}
  assert.deepEqual(observed,{...timed,expired:true});
  assert.ok(Date.now()<timed.expiresAt);
  await send('商城搜索回拨后核对过期通用经验',undefined,{fresh:true});
  await manage();
  assert.match(await read('experience-item-'+timed.id,'innerText'),/已过期/);
  await press('experience-edit-'+timed.id);
  await ready('experience-expires');
  assert.equal(await read('experience-expires','value'),localExpiry);
  await press('experience-preview');
  await ready('experience-global-reactivate');
  assert.equal(await read('experience-global-consent','checked'),false);
  assert.equal(await read('experience-global-reactivate','checked'),false);
  await press('experience-global-consent');
  assert.equal(await read('experience-confirm','disabled'),true);
  assert.ok(Date.now()<timed.expiresAt);
  await assert.rejects(change({action:'editGlobal',scope:'global',id:timed.id,expectedVersion:timed.version,
    topic:timed.topic,body:timed.body,expiresAt:timed.expiresAt,confirmed:true,globalConfirmed:true}),/重新启用/);
  assert.deepEqual((await info()).items.find(item=>item.id===timed.id),observed);
  await press('experience-global-reactivate');
  const revived=(await confirm()).find(item=>item.id===timed.id);
  assert.equal(revived.version,timed.version+1);
  assert.equal(revived.expiresAt,timed.expiresAt);
  assert.equal(revived.body,renewedBody);
  assert.ok(!revived.expired && revived.retiredAt===null);
  assert.match(await read('experience-item-'+revived.id,'innerText'),/已启用/);
  await close();
  await send('商城搜索显式重新启用后引用通用经验',revived,{fresh:true});
  await manage();
  console.log('PASS 通用经验 v'+timed.version+' 到期后回拨仍显示过期、无引用，界面与主进程均要求单独确认，恢复后仅引用 v'+revived.version+'。');
  await press('experience-delete-'+task.id);
  await press('experience-delete-confirm');
  await ready('experience-enabled');
  assert.deepEqual((await info()).items,[retired]);
  await close();
  console.log('PASS 历史建议经编辑确认后限本任务引用，通用提升需单独确认，新任务仅见通用版本，范围切换与删除联动有效。');
}

module.exports={exerciseProjectExperience};
