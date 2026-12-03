'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const modulePromise=import('../ui/workspace-history.mjs');
const sidebar=import('../ui/sidebar-history.mjs');
const later=()=>new Promise(resolve=>setImmediate(resolve));
function delayed() {let resolve,reject;const promise=new Promise((finish,fail)=>{resolve=finish;reject=fail;});return {promise,resolve,reject};}
const row=(id,project='P',title=id)=>({id,project,title,createdAt:1,updatedAt:1,runCount:1,active:false,firstRun:{id:id+'-run',state:'completed',createdAt:1}});
const detail=(id,text,project='P')=>({...row(id,project),runs:[{id:id+'-run',steps:[{output:text}]}]});
const empty={threads:[],roles:[],project:''};

async function harness() {
  const {WorkspaceHistory}=await modulePromise;
  const states=[],reads=[];let event;
  const session=new WorkspaceHistory({subscribeWorkspace:fn=>{event=fn;return ()=>{};},
    workspaceState:()=>{const next=delayed();states.push(next);return next.promise;},
    threadDetail:({threadId})=>{const request=delayed();reads.push({id:threadId,...request});return request.promise;}},empty);
  const stop=session.start(error=>{throw error;});
  return {session,states,reads,event,stop};
}

test('older workspace replies merge independent globals, added rows and tombstones without reviving removed conversations',async()=>{
  const {session,states,event,stop}=await harness();
  event({revision:7,thread:row('new','B','最新标题'),globals:{tools:['new CLI']}});
  event({revision:6,removedThreadId:'gone'});
  event({revision:5,thread:row('gone')});
  event({revision:4,globals:{roles:['writer']}});
  assert.equal(session.read().loaded,false);
  states[0].resolve({...empty,revision:3,threads:[row('old'),row('gone'),row('new','B','旧标题')],roles:['old'],tools:[]});
  await later();
  assert.deepEqual(session.read().workspace.threads.map(x=>[x.id,x.title]),[['old','old'],['new','最新标题']]);
  assert.deepEqual(session.read().workspace.roles,['writer']);assert.deepEqual(session.read().workspace.tools,['new CLI']);
  const first=session.refresh(false),second=session.refresh(false);
  states[2].resolve({...empty,revision:9,threads:[row('after')]});await second;
  states[1].resolve({...empty,revision:8,threads:[row('older')]});await first;
  assert.deepEqual(session.read().workspace.threads.map(x=>x.id),['after']);stop();
});

test('rapid selection, deletion and new draft discard late detail replies',async()=>{
  const {session,reads,states,event,stop}=await harness();
  states[0].resolve({...empty,revision:1,threads:[row('A'),row('B')]});await later();
  session.select('A');session.select('B');
  assert.equal(session.read().thread,null);
  reads[1].resolve({revision:2,thread:detail('B','正确正文')});await later();
  reads[0].resolve({revision:1,thread:detail('A','旧正文')});await later();
  assert.equal(session.read().thread.runs[0].steps[0].output,'正确正文');
  event({revision:3,thread:row('B')});event({revision:4,removedThreadId:'B'});
  reads[2].resolve({revision:3,thread:detail('B','迟到的旧结果')});await later();
  assert.equal(session.read().missing,true);assert.equal(session.read().thread,null);
  session.select('A');session.select('');reads[3].resolve({revision:4,thread:detail('A','离开后返回')});await later();
  assert.equal(session.read().id,'');assert.equal(session.read().thread,null);stop();
});

test('only the active thread, peer project eligibility, and actual permissions trigger a detail fetch; simultaneous stream events merge',async()=>{
  const {session,reads,states,event,stop}=await harness();
  states[0].resolve({...empty,revision:2,roles:[{id:'r',access:'read'}],threads:[row('A','C:/Demo'),row('B','Q')]});await later();
  session.select('A');reads[0].resolve({revision:2,thread:detail('A','first','C:/Demo')});await later();
  event({revision:3,thread:row('B','Q')});event({revision:4,globals:{roles:[{id:'r',access:'read'}],tools:[]}});
  event({revision:5,thread:row('B','Q'),refreshProject:'Q'});assert.equal(reads.length,1);
  event({revision:6,thread:row('neighbor','C:/Demo'),refreshProject:'c:\\demo\\'});
  event({revision:7,thread:row('A','C:/Demo')});event({revision:8,thread:row('A','C:/Demo')});
  assert.deepEqual(reads.map(r=>r.id),['A','A']);
  reads[1].resolve({revision:6,thread:detail('A','stale','C:/Demo')});await later();
  assert.equal(session.read().thread.runs[0].steps[0].output,'first');
  assert.deepEqual(reads.map(r=>r.id),['A','A','A']);
  reads[2].resolve({revision:8,thread:detail('A','latest','C:/Demo')});await later();
  event({revision:9,globals:{roles:[{id:'r',access:'write'}]}});
  assert.equal(reads[3].id,'A');reads[3].resolve({revision:9,thread:detail('A','updated permissions')});await later();
  assert.equal(session.read().thread.runs[0].steps[0].output,'updated permissions');stop();
});

test('legacy bridge still accepts complete snapshots and keeps a later broadcast when an older read returns',async()=>{
  const {WorkspaceHistory}=await modulePromise;let emit;
  const first=delayed(),session=new WorkspaceHistory({subscribe:fn=>{emit=fn;return ()=>{};},snapshot:()=>first.promise},empty);
  const stop=session.start(error=>{throw error;});session.select('A');
  emit({...empty,threads:[detail('A','broadcast')]});first.resolve({...empty,threads:[detail('A','old request')]});await later();
  assert.equal(session.read().thread.runs[0].steps[0].output,'broadcast');stop();
});

test('summary-only automatic first runs group correctly; the selected older conversation remains in a limited project list',async()=>{
  const {historyBlocks,pageHistory,filterHistory}=await sidebar;
  const automation=(id,at)=>({...row(id),firstRun:{id:id+'-run',createdAt:at,state:'completed',source:{kind:'automation',id:'night',name:'夜间检查'}}});
  const normal=Array.from({length:74},(_,index)=>row('ordinary-'+index));
  const all=historyBlocks([...normal,automation('after',2),automation('before',1)]);
  const first=pageHistory(all,40,'before');assert.equal(first.length,41);assert.equal(first.at(-1).ruleId,'night');
  assert.deepEqual(first.at(-1).items.map(r=>r.thread.id),['after','before']);
  assert.equal(filterHistory(all,'P','ordinary-69',x=>x)[0].items[0].thread.id,'ordinary-69');
});

const streamModule=import('../ui/stream-detail.mjs');
const shared=()=>({id:'author',provider:'codex',sessionId:'same',attempt:2,output:'甲🧭',diff:'',files:[],canCompact:true});
const stepRef={runId:'active',stepId:'author',attempt:2};
function streamThread(id='A') {
  return {...row(id),runs:[{id:'prior',steps:[{...shared(),id:'old',state:'completed'}]},
    {id:'active',steps:[{...shared(),state:'running'},{...shared(),id:'sibling',provider:'other'}]},
    {id:'visual',proposalId:'proposal',steps:[shared()]}]};
}
const patch=(baseCursor,cursor,steps,contexts=[])=>({revision:4,cursor,patch:{threadId:'A',updatedAt:4,baseCursor,steps,contexts}});
async function incrementalHarness() {
  const {WorkspaceHistory}=await modulePromise;let emit;
  const calls=[],rest=[],session=new WorkspaceHistory({workspaceState:async()=>({...empty,revision:1,threads:[row('A'),row('B')]}),
    subscribeWorkspace:fn=>{emit=fn;return ()=>{};},selectedDetail:input=>{const d=delayed();calls.push({input,...d});return d.promise;},
    threadDetail:input=>{const d=delayed();rest.push({input,...d});return d.promise;}},empty);
  const stop=session.start(err=>{throw err;});await later();session.select('A');
  return {session,calls,rest,emit,stop};
}
test('UTF16 appends, replacements and context updates preserve unrelated object identities',async()=>{
  const {applyDetailPatch}=await streamModule,original=streamThread();
  const delta=patch('first','second',[{...stepRef,append:{output:{from:3,text:'乙'},diff:{from:0,text:'+新'}},set:{model:'updated',files:['交付.md']}}],
    [{proposalId:'',provider:'codex',sessionId:'same',set:{contextUsage:{used:8}},unset:['canCompact']},
      {proposalId:'',provider:'codex',sessionId:'another',set:{canCompact:true}}]);
  const next=applyDetailPatch(original,'first',delta);
  assert.equal(next.runs[1].steps[0].output,'甲🧭乙');assert.equal(next.runs[1].steps[0].diff,'+新');assert.deepEqual(next.runs[1].steps[0].files,['交付.md']);
  for(const s of [next.runs[0].steps[0],next.runs[1].steps[0]]){assert.deepEqual(s.contextUsage,{used:8});assert.equal('canCompact' in s,false);}
  assert.equal(next.runs[2],original.runs[2]);assert.equal(next.runs[1].steps[1],original.runs[1].steps[1]);assert.equal(original.runs[1].steps[0].output,'甲🧭');
  const corrected=applyDetailPatch(next,'second',patch('second','third',[{...stepRef,set:{output:'改写',diff:''},unset:['model']}]));
  assert.equal(corrected.runs[1].steps[0].output,'改写');assert.equal('model' in corrected.runs[1].steps[0],false);
  for(const invalid of [{...stepRef,append:{diff:{from:9,text:'+越界'}}},{...stepRef,attempt:1},{...stepRef,stepId:'gone'},
    {...stepRef,set:{output:'bad'},append:{output:{from:3,text:'bad'}}},{...stepRef,set:{state:'completed'}},{...stepRef,unset:['canCompact','canCompact']}]) {
    assert.equal(applyDetailPatch(original,'first',patch('first','second',[{...stepRef,set:{output:'未提交'}},invalid])),null);
    assert.equal(original.runs[1].steps[0].output,'甲🧭');
  }
  assert.equal(applyDetailPatch(original,'other',delta),null);
  assert.equal(applyDetailPatch(original,'first',patch('first','second',[{...stepRef,set:{diff:'未提交'}}],[{proposalId:'',provider:'codex',sessionId:'same',set:{files:[]}}])),null);
  assert.equal(original.runs[1].steps[0].diff,'');
});
test('a missing step, mismatched cursor, or bad append asks for a full record without publishing partial work',async()=>{
  const {session,calls,rest,emit,stop}=await incrementalHarness();
  assert.deepEqual(calls[0].input,{threadId:'A'});calls[0].resolve({revision:1,cursor:'start',thread:streamThread()});await later();
  let revision=1,cursor='start';
  for(const kind of ['step','cursor','tail']) {
    const stable=session.read().thread,index=calls.length;emit({revision:++revision,thread:row('A')});assert.deepEqual(calls[index].input,{threadId:'A',cursor});
    const change=kind==='step'?{...stepRef,stepId:'missing'}:{...stepRef,append:{output:{from:kind==='tail'?99:3,text:'未完成'}}};
    calls[index].resolve({...patch(kind==='cursor'?'wrong':cursor,'unused',[{...stepRef,set:{model:'别推到界面'}},change]),revision});await later();
    assert.deepEqual(calls[index+1].input,{threadId:'A'});assert.equal(session.read().thread,stable);
    cursor+='!';calls[index+1].resolve({revision,cursor,thread:streamThread()});await later();assert.equal(session.read().detailError,'');
  }
  assert.equal(rest.length,0);stop();
});
test('lagging streaming responses catch up on their own cursor and a fresh permission read overtakes an in-flight delta',async()=>{
  const {session,calls,emit,stop}=await incrementalHarness();
  calls[0].resolve({revision:1,cursor:'one',thread:streamThread()});await later();
  emit({revision:2,thread:row('A')});emit({revision:3,thread:row('A')});
  calls[1].resolve({...patch('one','two',[{...stepRef,append:{output:{from:3,text:'乙'}}}]),revision:2});await later();
  assert.deepEqual(calls[2].input,{threadId:'A',cursor:'two'});assert.equal(session.read().thread.runs[1].steps[0].output,'甲🧭');
  calls[2].resolve({...patch('two','three',[{...stepRef,append:{output:{from:4,text:'丙'}}}]),revision:3});await later();
  assert.equal(session.read().thread.runs[1].steps[0].output,'甲🧭乙丙');
  emit({revision:4,thread:row('A')});emit({revision:5,globals:{roles:[{id:'r',access:'write'}]}});
  calls[3].resolve({...patch('three','outdated',[{...stepRef,set:{output:'过期的权限视图'}}]),revision:5});await later();
  assert.equal(session.read().thread.runs[1].steps[0].output,'甲🧭乙丙');assert.deepEqual(calls[4].input,{threadId:'A'});
  calls[4].resolve({revision:5,cursor:'new',thread:streamThread()});await later();
  emit({revision:6,thread:row('A')});session.select('B');session.select('A');
  assert.deepEqual(calls[6].input,{threadId:'B'});assert.deepEqual(calls[7].input,{threadId:'A'});
  calls[7].resolve({revision:6,cursor:'back',thread:streamThread()});calls[5].resolve({...patch('new','late',[{...stepRef,set:{output:'上一次打开的内容'}}]),revision:6});
  calls[6].resolve({revision:6,cursor:'B',thread:streamThread('B')});await later();assert.equal(session.read().thread.runs[1].steps[0].output,'甲🧭');stop();
});
test('a newer preload paired to an older main process uses the original complete detail method',async()=>{
  const {session,calls,rest,emit,stop}=await incrementalHarness();
  calls[0].reject(new Error("Error invoking remote method 'deck:selectedDetail': No handler registered for 'deck:selectedDetail'"));await later();
  assert.deepEqual(rest[0].input,{threadId:'A'});rest[0].resolve({revision:1,thread:streamThread()});await later();
  emit({revision:2,thread:row('A')});assert.deepEqual(rest[1].input,{threadId:'A'});rest[1].resolve({revision:2,thread:streamThread()});
  await later();assert.equal(calls.length,1);assert.equal(session.read().detailError,'');stop();
});

test('an error from a superseded delta leaves the requested complete refresh pending',async()=>{
  const {session,calls,emit,stop}=await incrementalHarness();
  calls[0].resolve({revision:1,cursor:'start',thread:streamThread()});await later();
  emit({revision:2,thread:row('A')});emit({revision:3,globals:{roles:[{id:'r',access:'read'}]}});
  calls[1].reject(new Error('这个旧响应已失效'));await later();
  assert.deepEqual(calls[2].input,{threadId:'A'});assert.equal(session.read().detailError,'');
  const updated=streamThread();updated.runs[1].steps[0].output='新权限下读取的正文';
  calls[2].resolve({revision:3,cursor:'fresh',thread:updated});await later();
  assert.equal(session.read().thread.runs[1].steps[0].output,'新权限下读取的正文');stop();
});
