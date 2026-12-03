'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../core/store.cjs'),{Engine}=require('../core/engine.cjs');
const {WorkspaceFeed}=require('../core/workspace-feed.cjs'),{HistorySearch}=require('../core/history-search.cjs');

async function until(read,label) {
  for(let i=0;i<400;i++) {if(read())return;await delay(12);}
  throw new Error('等待超时：'+label);
}

test('provider updates travel through the current selection API and renderer with the same result as a full detail, including the original shared session',async t=>{
  const {WorkspaceHistory}=await import('../ui/workspace-history.mjs');
  const temp=await fs.realpath(os.tmpdir()),root=await fs.mkdtemp(path.join(temp,'ad-stream-'));
  const database=path.join(root,'profile','workspace.sqlite'),project=path.join(root,'project');
  await fs.mkdir(project);
  const store=new Store(database),search=new HistorySearch({database}),arrived=Promise.withResolvers(),finish=Promise.withResolvers();
  const events=new Set(),replies=[];
  let calls=0,legacyReads=0,feed,engine,off;
  t.after(async()=>{
    off?.();finish.resolve({text:'完成'});await engine?.stop();await search.close();store.close();
    const actual=await fs.realpath(root);assert.equal(path.dirname(actual),temp);assert.equal(actual,root);assert.match(path.basename(actual),/^ad-stream-[A-Za-z0-9]{6}$/);
    await fs.rm(actual,{recursive:true,force:true,maxRetries:5,retryDelay:80});
  });
  engine=new Engine(store,{runStep:async options=>{calls++;arrived.resolve(options);return finish.promise;}},(...args)=>{
    if(feed) {const frame=feed.change(...args);for(const listener of events)listener(structuredClone(frame));}
  });
  feed=new WorkspaceFeed({engine,globals:()=>engine.globals(),automations:()=>({rules:[]})});
  await engine.setProject(project);
  const role=store.findRole('reviewer'),session='one-local-session';
  const before={id:'past-run',state:'completed',prompt:'请核对原件。',roles:[role],createdAt:12,steps:[{
    id:'past-step',role,roleId:role.id,roleName:role.name,provider:role.provider,access:'read',kind:'work',
    attempt:1,sessionId:session,model:'',state:'completed',output:'前一次交付的完整原件'+'甲'.repeat(12000),diff:'',files:[],dependsOn:[]
  }]};
  store.save({id:'selected',project,title:'联合记录',createdAt:10,updatedAt:20,runs:[before]});
  const api={workspaceState:async()=>structuredClone(feed.state()),
    threadDetail:async ref=>{legacyReads++;return structuredClone(feed.detail(ref));},
    selectedDetail:async ref=>{const message=structuredClone(feed.selectedDetail(ref));replies.push(message);return message;},
    subscribeWorkspace:fn=>{events.add(fn);return ()=>events.delete(fn);}};
  const history=new WorkspaceHistory(api,{threads:[],roles:[],tools:[]});
  off=history.start(err=>{throw err;});
  await until(()=>history.read().loaded,'工作区列表');history.select('selected');
  await until(()=>history.read().thread?.id==='selected','选中原记录');
  const {threadId,runId}=await engine.send({threadId:'selected',text:'@审查员 请独立完成，禁止委派。核对联合记录。'});
  const cli=await arrived.promise;
  const rendered=()=>history.read().thread;
  const newest=()=>rendered()?.runs.find(r=>r.id===runId)?.steps[0];
  await until(()=>newest()?.state==='running','新步骤可见');
  cli.onUpdate({sessionId:session,text:'码头🚢',diff:'第一行\n',contextUsage:{used:21,capacity:500},canCompact:true});
  await until(()=>newest()?.output==='码头🚢','第一批更新');
  assert.deepEqual(rendered().runs[0].steps[0].contextUsage,{used:21,capacity:500});
  cli.onUpdate({text:'码头🚢已收到',diff:'第一行\n第二行\n',files:['交接.txt']});
  await until(()=>newest()?.output==='码头🚢已收到','追加字符');
  const appended=replies.filter(r=>r.patch).at(-1);
  assert.equal(appended.patch.steps[0].append.output.text,'已收到');
  assert.equal(appended.patch.steps[0].append.output.from,'码头🚢'.length);
  assert.ok(!JSON.stringify(appended).includes('前一次交付的完整原件'));
  cli.onUpdate({text:'修订后的原文',diff:'修订的差异',contextUsage:{used:32,capacity:500}});
  await until(()=>newest()?.output==='修订后的原文','CLI 更正先前文字');
  const json=value=>JSON.parse(JSON.stringify(value));
  assert.deepEqual(json(rendered()),json(engine.threadDetail(threadId)));
  const indexed=await search.query({query:'修订后的原文',kind:'reply',project});
  assert.equal(indexed.total,1);assert.equal(indexed.results[0].runId,runId);
  finish.resolve({text:'最终签收',sessionId:session,contextUsage:{used:34,capacity:500}});
  await until(()=>newest()?.output==='最终签收' && !engine.active.size,'正式完成回执');
  assert.deepEqual(json(rendered()),json(engine.threadDetail(threadId)));
  assert.ok(replies.at(-1).thread);assert.equal(legacyReads,0);assert.equal(calls,1);
});
