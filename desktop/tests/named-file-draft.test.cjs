'use strict';

const test=process.versions.electron?()=>{}:require('node:test').test;
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const vm=require('node:vm');
const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const desktop=process.versions.electron?path.join(process.env.AGENTDECK_SMOKE_APP,'desktop'):path.join(__dirname,'..');
const core=file=>require(path.join(desktop,'core',file));
const transport=core('rpc.cjs');
const {namedFileRequest}=core('named-file-request.cjs');
const {ProposalWorkspaces}=core('proposal-workspace.cjs');
const {Store}=core('store.cjs');
const {ProjectCommands}=core('project-commands.cjs');
const {ProjectVerification}=core('project-verification.cjs');
const {projectTeamKey}=core('project-team.cjs');
const {namedBrowserReceipts,actionableNamedBrowserReceipts,namedBrowserReviewError,namedBrowserPrompt,
  invalidateNamedBrowserReview,pendingNamedReview}=core('named-browser-receipts.cjs');
const {unresolvedVerifications}=core('verification-results.cjs');

const request='@开发工程师 @审查员 请修改当前示例商城的商品搜索：英文关键词不区分大小写并忽略关键词首尾空格，中文仍可按原来的部分匹配，空关键词显示全部商品。搜索无匹配和模拟网络错误仍保持各自的原有提示与重试信息。请在 search.js 导出供浏览器和 Node 使用的 filterProducts(products, keyword)，并让页面调用该函数；项目中 acceptance.cjs 和 package.json 是独立验收条件，请不要修改。项目测试由工作台执行；审查员保持只读并依据工作台回执核对。';
const laterRequest='@审查员 请只读确认当前项目并保留所有文件。';
const acceptance=`'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {filterProducts,getSearchView}=require('./search.js');
const products=['马克杯','帆布袋','笔记本','COFFEE Mug'];
test('mixed-case English and surrounding whitespace',()=>assert.deepEqual(filterProducts(products,'  cOfFeE  '),['COFFEE Mug']));
test('Chinese partial query and no match',()=>{assert.deepEqual(filterProducts(products,'马克'),['马克杯']);assert.deepEqual(filterProducts(products,'不存在'),[]);});
test('blank query returns all and does not mutate source',()=>{assert.deepEqual(filterProducts(products,'  '),products);assert.deepEqual(products,['马克杯','帆布袋','笔记本','COFFEE Mug']);});
test('simulated error and empty remain distinct',()=>{assert.equal(getSearchView([],true).kind,'error');assert.match(getSearchView([],true).message,/重试/);assert.equal(getSearchView([]).kind,'empty');});
`;
const packageText=JSON.stringify({name:'agentdeck-shop-case-e2e',private:true,scripts:{test:'node --test acceptance.cjs'}},null,2);
const protectedFiles=['acceptance.cjs','package.json'];
const projectFiles=['.npmrc',...protectedFiles,'index.html','search.js'];
const plan={reply:'具名草稿分工',tasks:[
  {key:'dev',role:'developer',goal:'在草稿实现搜索',after:[]},
  {key:'check',role:'reviewer',goal:'只读核对草稿和工作台回执',after:['dev']},
]};

async function shop(t,existingProject,profile) {
  const base=await fs.realpath(profile?path.dirname(profile):process.env.AGENTDECK_NAMED_TEST_ROOT || os.tmpdir());
  const root=await fs.mkdtemp(path.join(base,'agentdeck-named-test-'));
  t.after(async()=>{
    if(profile || !process.env.AGENTDECK_KEEP_NAMED_FIXTURE) await fs.rm(root,{recursive:true,force:true});
  });
  const data=profile || path.join(root,'data'), proposals=new ProposalWorkspaces(data);
  if(existingProject) return {project:await fs.realpath(existingProject),data,root,proposals};
  const project=path.join(root,'shop');
  await fs.mkdir(project);
  const sample=path.join(__dirname,'../sample');
  await fs.copyFile(path.join(sample,'search.js'),path.join(project,'search.js'));
  const page=await fs.readFile(path.join(sample,'index.html'),'utf8');
  await fs.writeFile(path.join(project,'index.html'),page.replace("'帆布袋','笔记本'","'帆布袋','笔记本','COFFEE Mug'"));
  await fs.writeFile(path.join(project,'acceptance.cjs'),acceptance);
  await fs.writeFile(path.join(project,'package.json'),packageText);
  await fs.writeFile(path.join(project,'.npmrc'),'loglevel=silent\n');
  return {project,data,root,proposals};
}

async function snapshot(project,files=projectFiles) {
  return Promise.all(files.map(async file=>{
    const name=path.join(project,file), stat=await fs.stat(name,{bigint:true});
    return {file,identity:stat.dev+'/'+stat.ino,hash:createHash('sha256').update(await fs.readFile(name)).digest('hex')};
  }));
}

async function advanceWindowsCtime(file) {
  const before=await fs.stat(file,{bigint:true});
  const bytes=await fs.readFile(file);
  await fs.chmod(file,0o444);
  await fs.chmod(file,0o666);
  const after=await fs.stat(file,{bigint:true});
  assert.notEqual(after.ctimeNs,before.ctimeNs);
  for(const key of ['dev','ino','mode','mtimeNs']) assert.equal(after[key],before[key],key);
  assert.deepEqual(await fs.readFile(file),bytes);
}

async function implement(cwd) {
  const script=path.join(cwd,'search.js'), page=path.join(cwd,'index.html');
  const source=await fs.readFile(script,'utf8'), html=await fs.readFile(page,'utf8');
  const eol=source.includes('\r\n')?'\r\n':'\n';
  const implementation=[
    'function filterProducts(products, keyword) {',
    '  const query = keyword.trim().toLowerCase();',
    '  return products.filter(product => product.toLowerCase().includes(query));',
    '}','',
  ].join(eol);
  await fs.writeFile(script,source.replace('function getSearchView',implementation+eol+'function getSearchView')
    .replace('module.exports = { getSearchView }','module.exports = { filterProducts, getSearchView }'));
  await fs.writeFile(page,html.replace(".value.trim();const items=failed?[]:products.filter(p=>p.includes(keyword))",
    '.value;const items=failed?[]:filterProducts(products,keyword)'));
}

function shopPage(html,script) {
  const query={value:''}, status={textContent:''};
  const items={replaceChildren(...rows){this.values=rows.map(row=>row.textContent);}};
  const actions={};
  const elements={query,status,items,
    search:{addEventListener(_name,submit){actions.submit=()=>submit({preventDefault(){}});}},
    fail:{addEventListener(_name,click){actions.fail=click;}}};
  const context=vm.createContext({document:{getElementById:id=>elements[id],createElement:()=>({})}});
  assert.match(html,/<script src="search.js"><\/script>/u);
  vm.runInContext(script,context);
  vm.runInContext(html.match(/<script>([\s\S]*?)<\/script>/u)[1],context);
  return {query,status,items,actions};
}

async function checkPage(cwd) {
  const {query,status,items,actions}=shopPage(await fs.readFile(path.join(cwd,'index.html'),'utf8'),
    await fs.readFile(path.join(cwd,'search.js'),'utf8'));
  assert.equal(items.values.length,4);
  query.value='  cOfFeE  ';actions.submit();assert.deepEqual(items.values,['COFFEE Mug']);
  query.value='马克';actions.submit();assert.deepEqual(items.values,['马克杯']);
  query.value='不存在';actions.submit();assert.equal(status.textContent,'暂无记录');
  actions.fail();assert.equal(status.textContent,'网络连接失败，请重试。');
}

async function terminal(engine,run) {
  for(let i=0;i<1000;i++) {
    if(!['queued','running'].includes(run.state) && !engine.active.has(run.id)) return;
    await delay(20);
  }
  assert.fail('具名草稿运行超时');
}

async function checkNamedDraft(t,{profile,driveWorkbench}={}) {
  const archived=!profile && process.env.AGENTDECK_NAMED_TEST_PROJECT;
  const keep=!profile && process.env.AGENTDECK_KEEP_NAMED_FIXTURE;
  const needsBrowser=!archived && !keep;
  const {project,data,proposals}=await shop(t,archived,profile);
  const before=await snapshot(project);
  assert.equal(await fs.readFile(path.join(project,'acceptance.cjs'),'utf8'),acceptance);
  assert.equal(await fs.readFile(path.join(project,'package.json'),'utf8'),packageText);
  const store=new Store(keep || profile?path.join(data,'workspace.sqlite'):':memory:'), calls=[];
  let expectedBrowser=[], failBeforeLoad=false,reviewVerdict='pass';
  const modelProfile=role=>({provider:'codex',model:role,effort:'low'});
  store.saveProjectTeam(project,{roleIds:['manager','developer','reviewer'],requiredTest:'npm:test',autoReviewTest:'npm:test',
    autoReviewTiming:'before-review',reviewFallback:modelProfile('fallback'),profiles:{
      manager:modelProfile('manager'),developer:modelProfile('developer'),reviewer:modelProfile('reviewer'),
    }});
  store.set('tools',{codex:process.execPath});
  // Emulate the model's RPC responses. Engine, the Codex adapter and the
  // workbench test launcher still exercise their production entry points.
  t.mock.method(transport,'openRpc',({cwd,onNotify})=>{
    const threadId=randomUUID(), turnId=randomUUID();
    let policy,model;
    return {stopped:transport.deferred().promise,notify(){},async close(){},async request(method,params){
      if(method==='thread/resume') assert.fail('不应从原目录或其他岗位接回会话');
      if(method==='thread/start') {
        model=params.model;
        policy=model==='developer'
          ?{type:'workspaceWrite',writableRoots:[cwd],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}
          :{type:'readOnly',networkAccess:false};
        assert.equal(params.cwd,cwd);
        assert.equal(params.approvalPolicy,'never');
        assert.equal(params.sandbox,model==='developer'?'workspace-write':'read-only');
        assert.deepEqual(params.config.sandbox_workspace_write.writable_roots,[cwd]);
        return {thread:{id:threadId,cwd},model,reasoningEffort:'low',sandbox:policy};
      }
      if(method==='command/exec') {
        assert.equal(params.cwd,cwd);
        assert.deepEqual(params.sandboxPolicy,policy);
        return {exitCode:0,stdout:'agentdeck-scoped-runtime\r\n'};
      }
      if(method!=='turn/start') return {};
      const prompt=params.input[0].text;
      assert.equal(params.cwd,cwd);
      assert.equal(params.approvalPolicy,'never');
      assert.deepEqual(params.sandboxPolicy,policy);
      if(cwd===project) {
        assert.ok(prompt.includes(laterRequest));
        assert.equal(policy.type,'readOnly');
        onNotify('turn/completed',{threadId,turn:{id:turnId,status:'completed',
          items:[{type:'agentMessage',id:turnId,text:'已只读确认项目。',phase:'final_answer'}]}});
        return {turn:{id:turnId}};
      }
      assert.notEqual(cwd,project);
      assert.ok(cwd.startsWith(path.join(data,'proposal-workspaces')+path.sep));
      assert.ok(prompt.includes(request));
      const role=['reviewer','fallback'].includes(model)?'reviewer':model;
      calls.push({role,model,access:policy.type==='workspaceWrite'?'write':'read',project:cwd,policy});
      let text='草稿待采纳';
      if(params.outputSchema?.properties.tasks) text=JSON.stringify(plan);
      else if(role==='developer') {
        for(const file of ['.npmrc',...protectedFiles]) await advanceWindowsCtime(path.join(cwd,file));
        await implement(cwd);
        text='草稿已修改';
      } else if(role==='reviewer') {
        assert.match(prompt,/工作台审查前测试.*通过.*退出码 0/u);
        if(model==='reviewer' && !expectedBrowser.length) throw new transport.LocalReplyTimeout('simulated primary timeout');
        // Simulate metadata updated by the host during a read-only turn.
        await advanceWindowsCtime(path.join(cwd,'acceptance.cjs'));
        await checkPage(cwd);
        if(needsBrowser && !expectedBrowser.length) text=JSON.stringify({verdict:'unverified',summary:'缺少浏览器回执',checks:[]});
        else {
          if(expectedBrowser.length) {
            assert.match(prompt,/同一草稿版本的独立副本运行或尝试运行 Chromium 验证/u);
            const browserPrompt=prompt.split('按派发顺序排列。').at(-1);
            const delivered=browserPrompt.split('\n').filter(line=>/^[a-f0-9-]{36} /u.test(line));
            assert.deepEqual(delivered.map(line=>line.split(' ')[0]),expectedBrowser.map(({record})=>record.id));
            for(const [index,{record,latest}] of expectedBrowser.entries()) {
              const prefix=`${record.id} ${latest?'最新':'历史'} ${record.state} `;
              assert.ok(delivered[index].startsWith(prefix));
              assert.deepEqual(JSON.parse(delivered[index].slice(prefix.length)),{page:'index.html',steps:record.steps,
                results:record.results || [],error:record.error || '',
                ...(record.correctsBrowserId?{correctsBrowserId:record.correctsBrowserId}:{}),
                ...(record.rerunsBrowserId?{rerunsBrowserId:record.rerunsBrowserId}:{})});
            }
          }
          text=JSON.stringify({verdict:reviewVerdict,summary:'核对了草稿与验收回执',checks:['已定位两个授权文件']});
        }
      }
      onNotify('turn/completed',{threadId,turn:{id:turnId,status:'completed',
        items:[{type:'agentMessage',id:turnId,text,phase:'final_answer'}]}});
      return {turn:{id:turnId}};
    }};
  });
  const {Engine}=core('engine.cjs');
  const adapters=core('providers.cjs').createProviders(store);
  adapters.listModels=async options=>{
    assert.equal(options.provider,'codex');
    assert.equal(options.project,calls[0].project);
    return {models:[{id:'fallback',efforts:['low']}]};
  };
  const engine=new Engine(store,adapters,()=>{},proposals);
  const chromium=process.versions.electron && new (core('local-browser.cjs').LocalBrowser)(require('electron').BrowserWindow);
  const browser={close(){chromium?.close?.();},async run({url,steps},signal){
    if(failBeforeLoad) throw new Error('模拟窗口加载前失败');
    const page=await fetch(url).then(res=>res.text());
    assert.match(page,/filterProducts\(products,keyword\)/u);
    const sibling=new URL('search.js',url);
    const script=await fetch(sibling).then(res=>res.text());
    assert.match(script,/function filterProducts/u);
    assert.equal((await fetch(new URL('.npmrc',url))).status,404);
    if(chromium) return chromium.run({url,steps},signal);
    const {query,status,actions}=shopPage(page,script);
    for(const step of steps) {
      if(step.action==='fill') {assert.equal(step.selector,'#query');query.value=step.value;}
      else if(step.action==='click') {
        if(step.selector==='#search button') actions.submit();
        else {assert.equal(step.selector,'#fail');actions.fail();}
      } else {assert.equal(step.selector,'#status');assert.ok(status.textContent.includes(step.value),status.textContent);}
    }
    return {state:'passed',url,results:steps.map(step=>({...step,state:'passed'}))};
  }};
  const verification=new ProjectVerification({engine,commands:new ProjectCommands(),browser,dataDir:data});
  engine.preReviewValidation=(...args)=>verification.runPreReviewTest(...args);
  engine.hasActiveProjectVerification=folder=>verification.projectJobs(projectTeamKey(folder)).length>0;
  let closed=false;
  const close=async()=>{
    if(closed) return;
    await verification.close();await engine.stop();store.close();closed=true;
  };
  t.after(close);
  await engine.setProject(project);
  const ids=await engine.send({text:request,developThenReview:true});
  const {run,thread}=engine.resolve(ids);
  await terminal(engine,run);
  const review=run.steps.find(step=>step.kind==='review'), receipt=run.verifications[0];
  const retryReview=async()=>{
    engine.retry({...ids,stepId:review.id,expectedAttempt:review.attempt});
    await terminal(engine,run);
  };
  if(needsBrowser) {
    assert.equal(run.state,'failed',run.error);
    assert.equal(review.verdict,'unverified');
    if(driveWorkbench) {
      const summary=run.steps.find(step=>step.kind==='summary');
      assert.equal(summary.state,'queued');
      assert.equal(run.namedDraft.reviewStepId,undefined);
      const development=structuredClone(run.steps.find(step=>step.access==='write'));
      const binding=structuredClone({directory:run.namedDraft.directory,allowed:run.namedDraft.allowed,protected:run.namedDraft.protected});
      const verify=steps=>verification.run({...ids,kind:'browser',page:'index.html',steps});
      const first=await verify([{action:'assertText',selector:'#stauts',value:'找到 4 件商品'}]);
      const other=await verify([{action:'assertCount',selector:'#query',value:2}]);
      assert.equal(first.state,'failed');
      assert.equal(first.results[0]?.selector,'#stauts');
      assert.equal(other.state,'failed');
      assert.equal(other.results[0]?.actualCount,1);
      const laterIds=await engine.send({threadId:thread.id,text:laterRequest});
      const later=engine.resolve(laterIds).run;
      await terminal(engine,later);
      assert.equal(later.state,'completed',later.error);
      assert.ok(later.steps.every(step=>step.access==='read'));
      await close();
      await driveWorkbench({ids,review,later,development,binding,summary,first,other,
        expectReview:receipts=>{expectedBrowser=receipts;}});
      assert.deepEqual(await snapshot(project,protectedFiles),before.filter(row=>protectedFiles.includes(row.file)));
      return;
    }
    const empty={...ids,kind:'browser',steps:[{action:'fill',selector:' #query ',value:'不存在'},
      {action:'click',selector:'#search button'},{action:'assertText',selector:'#status',value:'暂无记录'}]};
    const network={...ids,kind:'browser',page:'index.html',steps:[{action:'click',selector:'#fail'},
      {action:'assertText',selector:'#status',value:'网络连接失败，请重试。'}]};
    assert.throws(()=>verification.run({...empty,url:'http://127.0.0.1:1234'}),/请选择草稿内的网页/u);
    failBeforeLoad=true;
    const browserJob=verification.run(empty);
    assert.throws(()=>engine.retry({...ids,stepId:review.id,expectedAttempt:review.attempt}),/草稿正在验证/u);
    const failure=await browserJob;
    failBeforeLoad=false;
    assert.equal(failure.state,'failed');
    assert.equal(failure.page,'index.html');
    assert.match(failure.error,/模拟窗口加载前失败/u);
    const networkPass=await verification.run(network);
    assert.equal(networkPass.state,'passed',networkPass.error);
    expectedBrowser=[{record:failure,latest:true},{record:networkPass,latest:true}];
    await retryReview();
    assert.equal(run.state,'failed');
    assert.ok(review.error.includes(failure.id),review.error);
    assert.notEqual(run.namedDraft.state,'ready');

    const emptyPass=await verification.run({...empty,page:'index.html',steps:empty.steps.map(step=>({...step,selector:step.selector.trim()}))});
    assert.equal(emptyPass.state,'passed',emptyPass.error);
    assert.equal(emptyPass.draftVersion,receipt.draftVersion);
    assert.notEqual(emptyPass.testDirectory,run.namedDraft.directory);
    expectedBrowser=[{record:failure,latest:false},{record:networkPass,latest:true},{record:emptyPass,latest:true}];
    await retryReview();
    assert.equal(run.namedDraft.state,'ready',run.error);
    assert.deepEqual(review.namedBrowserReview,{version:receipt.draftVersion,ids:[failure.id,networkPass.id,emptyPass.id]});

    const later={id:randomUUID(),prompt:'后续已完成的对话',state:'completed',createdAt:Date.now(),finishedAt:Date.now(),steps:[]};
    thread.runs.push(later);
    engine.save(thread);
    const development=run.steps.find(step=>step.access==='write');
    const developmentBefore=structuredClone(development);
    const networkRetry=await verification.run(network);
    assert.equal(networkRetry.state,'passed',networkRetry.error);
    assert.equal(run.namedDraft.state,'draft');
    await assert.rejects(engine.acceptNamedDraft({...ids,version:receipt.draftVersion}),/缺少当前草稿版本/u);
    expectedBrowser=[{record:failure,latest:false},{record:networkPass,latest:false},{record:emptyPass,latest:true},{record:networkRetry,latest:true}];
    reviewVerdict='fail';
    await retryReview();
    assert.equal(review.state,'failed');
    assert.equal(review.verdict,'fail');
    assert.deepEqual(run.steps.filter(step=>step.access==='write'),[developmentBefore]);
    reviewVerdict='pass';
    await retryReview();
    assert.equal(run.namedDraft.state,'ready',run.error);
    assert.deepEqual(review.namedBrowserReview.ids,[failure.id,networkPass.id,emptyPass.id,networkRetry.id]);

    await fs.appendFile(path.join(run.namedDraft.directory,'index.html'),'\n<!-- revised draft -->\n');
    const revisedNetwork=await verification.run(network);
    assert.equal(revisedNetwork.state,'passed',revisedNetwork.error);
    assert.notEqual(revisedNetwork.draftVersion,receipt.draftVersion);
    expectedBrowser=[{record:revisedNetwork,latest:true}];
    await retryReview();
    assert.deepEqual(review.namedBrowserReview,{version:revisedNetwork.draftVersion,ids:[revisedNetwork.id]});
    assert.deepEqual(run.steps.filter(step=>step.access==='write'),[developmentBefore]);
    const typo={...empty,steps:empty.steps.map((step,index)=>index===2?{...step,selector:'#stauts'}:step)};
    const firstTypo=await verification.run(typo);
    const repeatedTypo=await verification.run({...ids,kind:'browser',browserRerunId:firstTypo.id});
    assert.equal(repeatedTypo.state,'failed');
    const correct={...empty,correctBrowserId:repeatedTypo.id};
    engine.setProjectBusy(thread,true);
    try {
      assert.equal(engine.threadDetail(thread.id).projectBusy,true);
      const catalog=await verification.info(project,ids);
      assert.deepEqual(catalog.browserCorrections,[repeatedTypo.id]);
      assert.ok(catalog.browserReruns.includes(repeatedTypo.id));
      await assert.rejects(verification.run(correct),/当前具名草稿无法接续浏览器计划/u);
    } finally {engine.setProjectBusy(thread,false);}
    assert.equal(engine.threadDetail(thread.id).projectBusy,false);
    await assert.rejects(verification.run({...correct,correctBrowserId:firstTypo.id}),/最新的失败回执/u);
    await assert.rejects(verification.run({...correct,runId:later.id}),/当前具名草稿/u);
    await assert.rejects(verification.run({...correct,correctBrowserId:randomUUID()}),/找不到本轮/u);
    const storedFailure=structuredClone(repeatedTypo);
    const independent=await verification.run(empty);
    assert.equal(independent.state,'passed',independent.error);
    assert.deepEqual(actionableNamedBrowserReceipts(run,revisedNetwork.draftVersion)
      .filter(record=>record.state!=='passed').map(record=>record.id),[repeatedTypo.id]);
    const failedCorrection=await verification.run({...correct,steps:typo.steps,state:'passed',draftVersion:'forged',results:[]});
    assert.equal(failedCorrection.state,'failed');
    assert.equal(failedCorrection.draftVersion,revisedNetwork.draftVersion);
    assert.equal(failedCorrection.correctsBrowserId,repeatedTypo.id);
    const updated={...correct,correctBrowserId:failedCorrection.id};
    const attempts=await Promise.allSettled([verification.run(updated),verification.run(updated)]);
    const successful=attempts.filter(attempt=>attempt.status==='fulfilled');
    assert.equal(successful.length,1);
    const corrected=successful[0].value;
    assert.equal(corrected.state,'passed',corrected.error);
    assert.equal(corrected.correctsBrowserId,failedCorrection.id);
    assert.equal(corrected.draftVersion,revisedNetwork.draftVersion);
    assert.deepEqual(repeatedTypo,storedFailure);
    const receiptsBeforeRerun=run.verifications.length;
    for(const old of [firstTypo,repeatedTypo,failedCorrection,networkRetry]) {
      await assert.rejects(verification.run({...ids,kind:'browser',browserRerunId:old.id}),/该计划最新的回执/u);
    }
    assert.equal(run.verifications.length,receiptsBeforeRerun);
    const reranCorrection=await verification.run({...ids,kind:'browser',browserRerunId:corrected.id,
      page:'untrusted.html',steps:typo.steps});
    assert.equal(reranCorrection.state,'passed',reranCorrection.error);
    assert.equal(reranCorrection.rerunsBrowserId,corrected.id);
    assert.deepEqual(reranCorrection.steps,corrected.steps);
    expectedBrowser=[
      {record:revisedNetwork,latest:true},{record:firstTypo,latest:false},{record:repeatedTypo,latest:false},
      {record:independent,latest:true},{record:failedCorrection,latest:false},{record:corrected,latest:false},
      {record:reranCorrection,latest:true},
    ];
    assert.deepEqual(namedBrowserReceipts(run,revisedNetwork.draftVersion),expectedBrowser);
    await assert.rejects(engine.acceptNamedDraft({...ids,version:revisedNetwork.draftVersion}),/缺少当前草稿版本/u);
    await retryReview();
    assert.equal(run.namedDraft.state,'ready',run.error);
    assert.deepEqual(run.steps.filter(step=>step.access==='write'),[developmentBefore]);
    assert.deepEqual(unresolvedVerifications(run.verifications,run),[]);

    const newFailure=await verification.run(typo);
    const draftFile=path.join(run.namedDraft.directory,'index.html');
    await fs.appendFile(draftFile,'\n<!-- concurrent version -->\n');
    const count=run.verifications.length;
    await assert.rejects(verification.run({...correct,correctBrowserId:newFailure.id}),/当前草稿版本/u);
    assert.equal(run.verifications.length,count);
    const currentFailure=await verification.run(typo);
    assert.equal(currentFailure.state,'failed');
    assert.notEqual(currentFailure.draftVersion,newFailure.draftVersion);
    const fix=await verification.run({...correct,correctBrowserId:currentFailure.id});
    assert.equal(fix.state,'passed',fix.error);
    expectedBrowser=[{record:currentFailure,latest:false},{record:fix,latest:true}];
    await retryReview();
    assert.equal(run.namedDraft.state,'ready',run.error);
  }
  assert.equal(run.state,'completed',run.error+' '+JSON.stringify(run.verifications));
  assert.equal(run.namedDraft.state,'ready');
  assert.deepEqual(new Set(run.namedDraft.files),new Set(['search.js','index.html']));
  assert.match(run.namedDraft.diff,/filterProducts\(products, keyword\)/u);
  const reviewReceipt=run.verifications.find(record=>record.id===review.preReviewVerificationId);
  assert.equal(review.verdict,'pass');
  assert.equal(review.access,'read');
  assert.equal(reviewReceipt.draftVersion,run.namedDraft.version);
  assert.equal(receipt.state,'passed');
  assert.equal(receipt.exitCode,0);
  assert.equal(receipt.workbenchTest,true);
  if(!needsBrowser) assert.equal(receipt.draftVersion,run.namedDraft.version);
  assert.match(receipt.log,/\bpass 4\b/u);
  assert.equal(receipt.project,receipt.testDirectory);
  assert.notEqual(receipt.testDirectory,run.namedDraft.directory);
  const after=await snapshot(project);
  assert.deepEqual(after,before);
  assert.deepEqual(await fs.readdir(project),[...projectFiles].sort());
  assert.deepEqual((await snapshot(run.namedDraft.directory,protectedFiles)).map(row=>row.identity),
    run.namedDraft.protected.map(row=>row.draftIdentity));
  assert.deepEqual(receipt.protectedInputs.map(({file,hash})=>({file,hash})),
    before.filter(row=>protectedFiles.includes(row.file)).map(({file,hash})=>({file,hash})));
  const reviewers=calls.filter(call=>call.role==='reviewer');
  assert.deepEqual(reviewers.slice(0,2).map(({model,access})=>[model,access]),[['reviewer','read'],['fallback','read']]);
  assert.ok(reviewers.every(call=>call.access==='read'));
  assert.ok(calls.every(call=>call.project===run.namedDraft.directory));
  assert.ok(run.steps.every(step=>step.executionScope.runtimeStarted===true));
  assert.deepEqual(review.attemptHistory[0].executionScope,review.executionScope);
  if(keep) t.diagnostic(JSON.stringify({ids,project,sourceBefore:before,sourceAfter:after,
    draft:run.namedDraft,receipt,review:{id:review.id,access:review.access,verdict:review.verdict,
      executionScope:review.executionScope,attempts:review.attemptHistory},calls}));
  if(archived || keep) return;
  await assert.rejects(engine.acceptNamedDraft({...ids,version:'stale'}),/缺少当前草稿版本/u);
  await advanceWindowsCtime(path.join(run.namedDraft.directory,'package.json'));
  assert.deepEqual(await engine.acceptNamedDraft({...ids,version:run.namedDraft.version}),['search.js','index.html']);
  assert.equal(run.namedDraft.state,'adopted');
  if(needsBrowser) await assert.rejects(verification.run({...ids,kind:'browser',
    correctBrowserId:run.verifications.find(record=>record.correctsBrowserId).correctsBrowserId,
    steps:[{action:'click',selector:'#fail'}]}),/当前具名草稿/u);
  assert.match(await fs.readFile(path.join(project,'search.js'),'utf8'),/function filterProducts/u);
  assert.deepEqual(await snapshot(project,protectedFiles),before.filter(row=>protectedFiles.includes(row.file)));
}

module.exports={checkNamedDraft};
test('原始 218 商城请求经 Engine.send 写入隔离草稿并使用真实工作台测试回执',{skip:process.platform!=='win32'},checkNamedDraft);

test('具名浏览器回执按派发顺序归组，兼容旧单条审查并保留可查询的回执 ID',()=>{
  const steps=[{action:'fill',selector:'#query',value:' test '},{action:'assertCount',selector:'li',value:0}];
  const base={kind:'browser',namedDraft:'draft',draftVersion:'v1',page:'index.html',state:'passed',finishedAt:10,steps};
  const record=(id,overrides)=>({...base,id,...overrides});
  const run={id:'draft',verifications:[record('first',{state:'failed',finishedAt:20}),
    record('page',{page:'other.html'}),record('order',{steps:steps.toReversed()}),
    record('action',{steps:[{action:'assertText',selector:'#query',value:' test '},steps[1]]}),
    record('selector',{steps:[{...steps[0],selector:'#other'},steps[1]]}),
    record('input',{steps:[{...steps[0],value:'test'},steps[1]]}),
    record('expected',{steps:[steps[0],{...steps[1],value:1}]}),
    record('retry',{steps:[steps[0],{...steps[1],selector:' li ',value:'0'}]}),
    record('running',{state:'running',finishedAt:undefined}),record('revision',{draftVersion:'v2'}),
    record('foreign',{namedDraft:'another'})]};
  const receipts=namedBrowserReceipts(run,'v1');
  assert.deepEqual(receipts.map(({record,latest})=>[record.id,latest]),[
    ['first',false],['page',true],['order',true],['action',true],['selector',true],['input',true],['expected',true],['retry',true],
  ]);
  assert.deepEqual(namedBrowserReceipts(run,'v2').map(({record})=>record.id),['revision']);
  const legacy={namedBrowserVerificationId:'revision'};
  assert.equal(namedBrowserReviewError(namedBrowserReceipts(run,'v2'),legacy,'v2'),'');
  assert.match(namedBrowserReviewError(receipts,legacy,'v1'),/重新进行只读审查/u);
  const reviewed={namedBrowserReview:{version:'v1',ids:receipts.map(({record})=>record.id)}};
  assert.equal(namedBrowserReviewError(receipts,reviewed,'v1'),'');
  assert.match(namedBrowserReviewError([...receipts,{record:record('new'),latest:true}],reviewed,'v1'),/重新进行只读审查/u);

  const verbose=receipts.map(({record,latest})=>({latest,record:{...record,error:'x'.repeat(3000)}}));
  const prompt=namedBrowserPrompt(verbose);
  assert.ok(prompt.length<=16000);
  assert.match(prompt,/详情省略/u);
  for(const {record} of receipts) assert.ok(prompt.includes('\n'+record.id+' '));
});

test('首次只读审查未通过时，只接续原审查和依赖它的排队只读汇总',()=>{
  const develop={id:'dev',kind:'work',access:'write',state:'completed'};
  const review={id:'check',kind:'review',access:'read',state:'failed'};
  const summary={id:'summary',kind:'summary',roleId:'manager',access:'read',state:'queued',dependsOn:[develop.id,review.id]};
  const run={state:'failed',namedDraft:{state:'draft'},steps:[develop,review,summary]};
  assert.equal(invalidateNamedBrowserReview(run,'新回执',true),true);
  assert.deepEqual(run.namedDraft,{state:'draft',reviewStepId:review.id,browserReviewPending:true,error:'新回执'});
  assert.deepEqual(run.steps,[develop,review,summary]);
  assert.equal(pendingNamedReview(run,review),true);
  assert.equal(pendingNamedReview(run,summary),false);
  for(const step of [{...summary,state:'running'},{...summary,access:'write'},
    {...summary,kind:'work'},{...summary,dependsOn:[develop.id]},{...summary,dependsOn:[review.id,'missing']},
    {...develop,state:'queued'},{...develop,state:'interrupted'}]) {
    const blocked={state:'failed',namedDraft:{state:'draft'},steps:[develop,review,step]};
    assert.equal(invalidateNamedBrowserReview(blocked,'新回执',true),false);
    assert.equal(pendingNamedReview({...run,steps:blocked.steps},review),false);
  }
});

test('具名范围保留原文位置，并拒绝全局只读、开发只读、范围不明和保护别名冲突',async t=>{
  const classification=namedFileRequest(request);
  assert.equal(classification.eligible,true);
  for(const ref of [...classification.allowed,...classification.protected]) assert.equal(request.slice(ref.start,ref.end),ref.path);
  for(const extra of ['本轮不修改任何项目文件。','开发工程师只能查看。','请把所有文件移走。']) {
    assert.equal(namedFileRequest(request+extra).eligible,false,extra);
  }
  const {proposals,project}=await shop(t);
  await assert.rejects(proposals.createNamed('same',project,namedFileRequest(request.replace('在 search.js 导出',
    '在 ACCEPTANCE.CJS 导出')),'npm:test'),/保护范围冲突/u);
  await assert.rejects(proposals.createNamed('wrong',project,namedFileRequest(request.replace('在 search.js 导出',
    '在 vendor/search.js 导出')),'npm:test'),/无法确认具名文件/u);
});

test('受保护副本误改、删除、改名和硬链接均拒绝送测，原文件身份和哈希一致',async t=>{
  const {proposals,project}=await shop(t), before=await snapshot(project);
  const edit=[
    dir=>fs.writeFile(path.join(dir,'acceptance.cjs'),'changed'),
    dir=>fs.unlink(path.join(dir,'acceptance.cjs')),
    dir=>fs.rename(path.join(dir,'acceptance.cjs'),path.join(dir,'renamed.cjs')),
    dir=>fs.link(path.join(dir,'acceptance.cjs'),path.join(dir,'alias.cjs')),
    async dir=>{
      const file=path.join(dir,'acceptance.cjs');
      const {atime,mtime}=await fs.stat(file);
      await fs.utimes(file,atime,new Date(mtime.getTime()+10000));
    },
    async dir=>{
      const file=path.join(dir,'acceptance.cjs');
      await fs.rename(file,path.join(dir,'displaced.cjs'));
      await fs.copyFile(path.join(dir,'displaced.cjs'),file);
      await fs.unlink(path.join(dir,'displaced.cjs'));
    },
  ];
  for(const mutate of edit) {
    const id=randomUUID(), draft=await proposals.createNamed(id,project,namedFileRequest(request),'npm:test');
    await implement(draft.directory);
    await mutate(draft.directory);
    await assert.rejects(proposals.namedTestCopy(id,project),/变化|硬链接/u);
  }
  assert.deepEqual(await snapshot(project),before);
});

test('原项目和独立送测副本的 ctime 变化仍会阻止采纳',{skip:process.platform!=='win32'},async t=>{
  const {proposals,project}=await shop(t);
  const id=randomUUID(), draft=await proposals.createNamed(id,project,namedFileRequest(request),'npm:test');
  await implement(draft.directory);
  const tested=await proposals.namedTestCopy(id,project);
  const receipt={draftVersion:tested.version,testDirectory:tested.cwd,testVersion:tested.testVersion,testIdentity:tested.testIdentity};
  await advanceWindowsCtime(path.join(tested.cwd,'acceptance.cjs'));
  await assert.rejects(proposals.acceptNamed(id,project,tested.version,receipt),/送测副本.*变化/u);
  await advanceWindowsCtime(path.join(project,'acceptance.cjs'));
  await assert.rejects(proposals.namedTestCopy(id,project),/变化：acceptance\.cjs/u);
});

test('送测副本改动或采纳期间外部保存会阻止写回',{skip:process.platform!=='win32'},async t=>{
  const {proposals,project}=await shop(t), before=await snapshot(project,protectedFiles);
  const id=randomUUID(), draft=await proposals.createNamed(id,project,namedFileRequest(request),'npm:test');
  await implement(draft.directory);
  const tested=await proposals.namedTestCopy(id,project);
  const receipt=copy=>({draftVersion:copy.version,testDirectory:copy.cwd,testVersion:copy.testVersion,testIdentity:copy.testIdentity});
  await fs.writeFile(path.join(tested.cwd,'package.json'),'{}');
  await assert.rejects(proposals.acceptNamed(id,project,tested.version,receipt(tested)),/送测副本.*变化/u);
  const intact=await proposals.namedTestCopy(id,project);
  const transact=proposals.transact.bind(proposals);
  t.mock.method(proposals,'transact',(loc,m,tx,options)=>transact(loc,m,tx,{
    ...options,beforeInstall:async()=>{
      await options.beforeInstall();
      await fs.writeFile(path.join(project,'search.js'),'外部编辑器保存');
    },
  }));
  await assert.rejects(proposals.acceptNamed(id,project,intact.version,receipt(intact)),/采纳冲突/u);
  assert.equal(await fs.readFile(path.join(project,'search.js'),'utf8'),'外部编辑器保存');
  assert.match(await fs.readFile(path.join(draft.directory,'search.js'),'utf8'),/function filterProducts/u);
  assert.deepEqual(await snapshot(project,protectedFiles),before);
});

test('Windows 原文件保持读共享，拒绝通过独立别名写入和删除',{skip:process.platform!=='win32'},async t=>{
  const {holdNamedFiles}=require('../core/named-file-guard.cjs');
  const {project}=await shop(t);
  const original=path.join(project,'acceptance.cjs'), alias=path.join(project,'alias.cjs');
  await fs.link(original,alias);
  const before=await snapshot(project,protectedFiles);
  const held=await holdNamedFiles([original]);
  try {
    await assert.rejects(fs.writeFile(alias,'should be rejected'),{code:'EBUSY'});
    await assert.rejects(fs.unlink(original),error=>['EBUSY','EPERM','EACCES'].includes(error.code));
    assert.deepEqual(await snapshot(project,protectedFiles),before);
  } finally {await held.close();}
});

test('采纳时目标被外部新文件占用不会覆盖现有内容',{skip:process.platform!=='win32'},async t=>{
  const {proposals,project}=await shop(t), before=await snapshot(project,protectedFiles);
  const id=randomUUID(), draft=await proposals.createNamed(id,project,namedFileRequest(request),'npm:test');
  await implement(draft.directory);
  const testCopy=await proposals.namedTestCopy(id,project);
  const target=path.join(project,'search.js'), link=fs.link;
  t.mock.method(fs,'link',async(from,to)=>{
    if(to===target && from.endsWith('.new')) await fs.writeFile(to,'外部编辑器创建的文件',{flag:'wx'});
    return link(from,to);
  });
  await assert.rejects(proposals.acceptNamed(id,project,testCopy.version,{draftVersion:testCopy.version,
    testDirectory:testCopy.cwd,testVersion:testCopy.testVersion,testIdentity:testCopy.testIdentity}),/同时发生的外部改动/u);
  assert.equal(await fs.readFile(target,'utf8'),'外部编辑器创建的文件');
  assert.match(await fs.readFile(path.join(draft.directory,'search.js'),'utf8'),/function filterProducts/u);
  assert.deepEqual(await snapshot(project,protectedFiles),before);
});
