'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Engine}=require('../core/engine.cjs');
const {Store}=require('../core/store.cjs');
const {ProposalWorkspaces}=require('../core/proposal-workspace.cjs');
const {antigravityFailure}=require('../core/antigravity-provider.cjs');
const {providerFailure}=require('../core/provider-errors.cjs');

test('retrying a visual review refreshes rendered evidence and carries user observations without rerunning the writer',async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-visual-review-'));
  const project=path.join(base,'project'),profile=path.join(base,'profile');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project,'index.html'),'<button id="search">搜索</button>');
  const store=new Store(path.join(profile,'workspace.sqlite'));
  let writes=0,observations=0,reviews=0;
  const note='我点了搜索商品，结果显示找到 1 件商品。';
  const adapter={runStep:async call=>{
    if(call.role.id==='reviewer') {
      reviews++;
      assert.ok(call.prompt.includes('"columnGap":"16px"'));
      if(reviews>1) {
        assert.ok(call.prompt.includes(note));
        assert.ok(call.prompt.includes('"sequence":'+reviews));
        assert.equal(call.role.access,'read');
        assert.equal(call.role.provider,'antigravity');
        assert.equal(call.role.model,'visual-review');
        if(reviews===2) {
          assert.equal(call.sessionId,undefined);
          throw new Error('新工具中途断开');
        }
      }
      return {text:JSON.stringify({verdict:reviews===1?'unverified':'pass',summary:reviews===1?'待用户试用交互':'源码、渲染和试用已核对',checks:['按钮文字和间距已检查']}),sessionId:'reviewer-session'};
    }
    if(call.role.access==='read') return {text:'已完成试改并通过审查。'};
    writes++;
    await fs.writeFile(path.join(call.project,'index.html'),'<button id="search" style="margin-left:16px">搜索商品</button>');
    const schema=call.schema.properties;
    return {text:JSON.stringify({protocol:schema.protocol.enum[0],stepId:schema.stepId.enum[0],action:'review',targetRoleId:'reviewer',goal:'检查按钮的渲染和交互',reply:'草稿完成，请核验。'}),sessionId:'writer-session'};
  }};
  const engine=new Engine(store,adapter,()=>{},new ProposalWorkspaces(profile),async (cwd,target)=>{
    assert.notEqual(cwd,project);assert.equal(target.selector,'#search');
    return {sequence:++observations,source:'live-preview',unique:true,parent:{columnGap:'16px'}};
  });
  await engine.setProject(project);
  t.after(async()=>{await engine.stop();store.close();await fs.rm(base,{recursive:true,force:true});});
  async function settle(run){
    const deadline=Date.now()+6000;
    while(['running','queued'].includes(run.state)||engine.active.has(run.id)){
      assert.ok(Date.now()<deadline);await delay(10);
    }
  }
  const ids=await engine.visualSubmit({roleId:'developer',target:{file:'index.html',selector:'#search',tag:'button',text:'搜索'},instruction:'调整按钮，改好请同事验收'});
  const {thread,run}=engine.resolve(ids);
  await settle(run);
  const review=run.steps.find(step=>step.kind==='review');
  assert.equal(run.state,'failed');assert.equal(thread.visualEdits[0].state,'failed');
  engine.retry({...ids,stepId:review.id,previewNote:note,modelOverride:{provider:'antigravity',model:'visual-review'}});
  await settle(run);
  assert.equal(run.state,'failed');
  assert.equal(review.error,'新工具中途断开');
  engine.retry({...ids,stepId:review.id});
  await settle(run);
  assert.equal(run.state,'completed');assert.equal(thread.visualEdits[0].state,'ready');
  assert.deepEqual([writes,observations,reviews],[1,3,3]);
  assert.equal(review.previewNote,note);assert.equal(review.visualEvidence.sequence,3);
  assert.deepEqual(review.attemptHistory.map(record=>record.provider),['codex','antigravity']);
  assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),'<button id="search">搜索</button>');
  await engine.visualDiff(ids);
  await engine.visualAccept(ids);
  const undo=await engine.adoptionUndoPreview(ids);
  assert.deepEqual(undo.files,['index.html']);
  assert.match(undo.diff,/搜索商品/u);
  await engine.adoptionUndoApply({...ids,reviewKey:undo.reviewKey});
  assert.ok(thread.visualEdits[0].undo.at);
  assert.equal(await fs.readFile(path.join(project,'index.html'),'utf8'),'<button id="search">搜索</button>');
});


test('an ACP warning received as an end_turn is a provider error, including when reopening a pending visual edit',async t=>{
  const warning='\n⚠ FAILED_PRECONDITION (code 400): User location is not supported for the API use.\n';
  assert.match(antigravityFailure(warning),/400.*地区资格/);
  assert.match(antigravityFailure('\n⚠ Verification Required\n'),/要求完成账号验证/);
  assert.equal(antigravityFailure('请在界面显示这段文案：\n⚠ Verification Required'),'');
  assert.equal(antigravityFailure('已处理。下面是页面要显示的错误示例：\n'+warning),'');
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-acp-warning-'));
  const store=new Store(path.join(base,'workspace.sqlite'));
  t.after(async()=>{store.close();await fs.rm(base,{recursive:true,force:true});});
  const edit={id:'draft',runId:'run',state:'ready'};
  const run={id:'run',state:'completed',steps:[{provider:'antigravity',state:'completed',output:warning}]};
  const thread={id:'example',project:base,runs:[run],visualEdits:[edit]};store.save(thread);
  const engine=new Engine(store,{});await engine.recoverVisual();
  assert.equal(run.state,'failed');assert.equal(run.steps[0].rawOutput,warning);
  assert.equal(edit.state,'failed');assert.equal(run.needsVisualRevision,true);
  await assert.rejects(engine.visualAccept({threadId:thread.id,proposalId:edit.id}),/有改动/);
});

test('a standalone ACP individual quota warning is classified without misclassifying quoted examples',async t=>{
  const warning='⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 52m28s.';
  const failure=antigravityFailure(`\n${warning}\n`);
  assert.match(failure,/个人额度已达上限.*52m28s/);
  assert.equal(providerFailure(failure).kind,'quota');
  assert.match(antigravityFailure(warning.replace('⚠','⚠\uFE0F').replace('52m28s.','1h 2m 3s')),/1h2m3s/);
  assert.match(antigravityFailure(warning.replace('⚠','⚠\uFE0E').replace('52m28s.','45s')),/45s/);
  assert.equal(antigravityFailure(`请显示这段文案：\n${warning}`),'');
  assert.equal(antigravityFailure(`${warning}\n以上为示例。`),'');
  assert.equal(antigravityFailure(warning.replace('52m28s','soon')),'');
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-acp-individual-quota-'));
  const store=new Store(path.join(base,'workspace.sqlite'));
  t.after(async()=>{store.close();await fs.rm(base,{recursive:true,force:true});});
  const edit={id:'draft',runId:'run',state:'ready'};
  const run={id:'run',state:'completed',steps:[{provider:'antigravity',state:'completed',output:warning}]};
  const thread={id:'example',project:base,runs:[run],visualEdits:[edit]};store.save(thread);
  const engine=new Engine(store,{});await engine.recoverVisual();
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].state,'failed');
  assert.equal(run.steps[0].rawOutput,warning);
  assert.equal(edit.state,'failed');
});

test('a standalone ACP third-party quota warning is classified as quota without misclassifying quoted text, and blocks draft recovery',async t=>{
  const quotaWarning='⚠ Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 63h25m8s.';
  const quotaFailure=antigravityFailure(`\n${quotaWarning}\n`);
  assert.match(quotaFailure,/第三方模型额度已达上限/);
  assert.match(quotaFailure,/Gemini/);
  assert.match(quotaFailure,/63h25m8s/);
  assert.equal(providerFailure(quotaFailure).kind,'quota');

  const shortWarning='⚠\uFE0F Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 12m30s.';
  const shortFailure=antigravityFailure(shortWarning);
  assert.match(shortFailure,/12m30s/);
  assert.equal(providerFailure(shortFailure).kind,'quota');

  const textSelectorWarning='⚠\uFE0E Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 45s';
  assert.match(antigravityFailure(textSelectorWarning),/45s/);

  assert.equal(antigravityFailure(`请在界面显示这段文案：\n${quotaWarning}`),'');
  assert.equal(antigravityFailure(`已处理。下面是页面要显示的错误示例：\n${quotaWarning}`),'');
  assert.equal(antigravityFailure(`${quotaWarning}\n以上是服务端返回的提示示例。`),'');

  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-acp-quota-'));
  const store=new Store(path.join(base,'workspace.sqlite'));
  t.after(async()=>{store.close();await fs.rm(base,{recursive:true,force:true});});
  const edit={id:'draft',runId:'run',state:'ready'};
  const run={id:'run',state:'completed',steps:[{provider:'antigravity',state:'completed',output:quotaWarning}]};
  const thread={id:'example',project:base,runs:[run],visualEdits:[edit]};store.save(thread);
  const engine=new Engine(store,{});await engine.recoverVisual();
  assert.equal(run.state,'failed');
  assert.equal(run.steps[0].state,'failed');
  assert.equal(run.steps[0].rawOutput,quotaWarning);
  assert.equal(edit.state,'failed');
  assert.equal(run.needsVisualRevision,true);
  await assert.rejects(engine.visualAccept({threadId:thread.id,proposalId:edit.id}),/有改动/);
});

test('isolated preview jobs preserve real project content, revision scope, sessions and human decisions across restarts',async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-visual-integration-'));
  const project=path.join(base,'project'),profile=path.join(base,'profile');
  await fs.mkdir(project);
  const index=path.join(project,'index.html');
  await fs.writeFile(index,'<h1 id="headline">Before</h1>');
  const calls=[];
  const adapter={runStep:async call=>{
    calls.push(call);
    if(call.project!==project) {
      assert.equal(call.prompt.includes('"selector":"#headline"'),true);
      if(call.role.access==='write') await fs.writeFile(path.join(call.project,'index.html'),'<h1 id="headline">Draft '+calls.length+'</h1>');
    }
    return {text:'这一步已完成。',sessionId:'session-'+calls.length};
  }};
  let store,engine;
  async function open(){
    store=new Store(path.join(profile,'workspace.sqlite'));
    engine=new Engine(store,adapter,()=>{},new ProposalWorkspaces(profile));
    await engine.recoverVisual();
  }
  async function finish(ids){
    const {thread,run}=engine.resolve(ids);
    const limit=Date.now()+10000;
    while(['queued','running'].includes(run.state)||engine.active.has(run.id)){
      assert.ok(Date.now()<limit,'test run exceeded its deadline');
      await delay(15);
    }
    assert.equal(run.state,'completed',run.error);
    return thread.visualEdits?.find(e=>e.id===ids.proposalId);
  }
  const target={file:'index.html',selector:'#headline',tag:'h1',text:'Before @不存在的职位'};
  const request={target,roleId:'developer',instruction:'把这里改成中文'};
  await open();await engine.setProject(project);
  t.after(async()=>{await engine.stop();store.close();await fs.rm(base,{recursive:true,force:true});});
  const regular=await engine.send({text:'@开发工程师 介绍这个页面'});await finish(regular);
  const first=await engine.visualSubmit({...request,threadId:regular.threadId});
  let edit=await finish(first);
  assert.equal(edit.state,'ready');assert.deepEqual(edit.files,['index.html']);
  assert.equal(calls[1].sessionId,undefined);assert.notEqual(calls[1].project,project);
  assert.equal(await fs.readFile(index,'utf8'),'<h1 id="headline">Before</h1>');
  assert.equal(await fs.readFile(path.join(await engine.visualProject(first.threadId,first.proposalId),'index.html'),'utf8'),'<h1 id="headline">Draft 2</h1>');
  const other=await engine.visualSubmit({...request,threadId:first.threadId});
  await finish(other);assert.notEqual(calls[2].project,calls[1].project);assert.equal(calls[2].sessionId,undefined);
  await engine.stop();store.close();await open();
  const returned=await engine.visualSubmit({threadId:first.threadId,proposalId:first.proposalId,roleId:'designer',target:{},instruction:'再放大两个字号'});
  edit=await finish(returned);assert.equal(edit.revision,2);assert.equal(calls[3].project,calls[1].project);
  assert.equal(calls[3].sessionId,'session-2');assert.equal(calls[3].role.id,'developer');
  assert.ok(calls[3].prompt.includes('把这里改成中文'));assert.equal(edit.target.selector,'#headline');
  assert.equal(await fs.readFile(index,'utf8'),'<h1 id="headline">Before</h1>');
  const initialChanges=await engine.visualDiff(returned);assert.ok(initialChanges.diff.includes('Draft 4'));
  await fs.writeFile(path.join(calls[3].project,'index.html'),'<h1 id="headline">Draft 4 updated</h1>');
  await assert.rejects(engine.visualAccept(returned),{code:'STALE_REVIEW'});
  await assert.rejects(engine.visualAccept(returned),/查看差异/);
  const finalChanges=await engine.visualDiff(returned);assert.ok(finalChanges.diff.includes('Draft 4 updated'));
  const releases=await Promise.all([engine.visualAccept(returned),engine.visualAccept(returned)]);
  assert.deepEqual(releases,[['index.html'],['index.html']]);assert.equal(edit.state,'accepted');
  assert.deepEqual(await engine.visualDiff(returned),finalChanges);
  const result=await fs.readFile(index,'utf8');assert.equal(result,'<h1 id="headline">Draft 4 updated</h1>');
  await assert.rejects(engine.visualAccept(other),/index\.html|冲突/);
  const second=store.threads.get(other.threadId).visualEdits.find(e=>e.id===other.proposalId);
  assert.equal(second.state,'ready');assert.ok(second.error);
  engine.visualDiscard(other);assert.equal(second.state,'discarded');assert.equal(await fs.readFile(index,'utf8'),result);
  await assert.rejects(engine.visualSubmit({...request,threadId:first.threadId,proposalId:other.proposalId}),/退回/);
  assert.equal(await engine.visualAccept(first).then(f=>f[0]),'index.html');
  await finish(await engine.send({threadId:first.threadId,text:'@开发工程师 汇报页面工作'}));
  assert.equal(calls.at(-1).sessionId,'session-1');
});

test('visual input rejects detached page data, a read-only owner and a stale project',async t=>{
  const base=await fs.mkdtemp(path.join(os.tmpdir(),'agentdeck-visual-input-'));
  const store=new Store(path.join(base,'state','workspace.sqlite'));
  const engine=new Engine(store,{},()=>{},new ProposalWorkspaces(path.join(base,'state')));
  await engine.setProject(base);
  t.after(async()=>{await engine.stop();store.close();await fs.rm(base,{recursive:true,force:true});});
  const valid={target:{file:'index.html',selector:'#x',tag:'button',text:'x'},roleId:'developer',instruction:'改这里'};
  await assert.rejects(engine.visualSubmit({...valid,target:{...valid.target,file:'../outside.html'}}),/路径/);
  await assert.rejects(engine.visualSubmit({...valid,roleId:'designer'}),/可修改/);
  await assert.rejects(engine.visualSubmit({...valid,project:path.join(base,'elsewhere')}),/项目已更换/);
  assert.equal(store.threads.size,0);
});

