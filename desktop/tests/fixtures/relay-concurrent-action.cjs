'use strict';

// This worker runs a second ordinary workbench action in the temporary
// recipient, just before the first window opens its SQLite write transaction.
const fs=require('node:fs');
const path=require('node:path'),os=require('node:os');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {Store}=require('../../core/store.cjs');
const {Engine}=require('../../core/engine.cjs');
const {TaskRelay}=require('../../core/task-relay.cjs');
const {RelayTransfer}=require('../../core/relay-transfer.cjs');
const {RelayWorkbench}=require('../../core/relay-workbench.cjs');

async function run() {
  const [root,action,id]=process.argv.slice(2);
  assert.ok(['continue','return'].includes(action));
  assert.match(path.basename(root),/^ad-handoff-[\w-]{6}$/);
  assert.equal(path.dirname(root),fs.realpathSync.native(os.tmpdir()));
  const project=path.join(root,'target'),file=path.join(root,'target.sqlite');
  for(const place of [root,project,file]) assert.equal(fs.realpathSync.native(place),place);
  const stat=fs.lstatSync(file);
  assert.ok(stat.isFile() && stat.nlink===1);
  const store=new Store(file);
  let calls=0;
  const engine=new Engine(store,{runStep:async input=>{
    assert.equal(input.project,project);
    input.beforePrompt(input.role);
    calls++;
    return {text:'第二个工作台已处理'};
  }});
  engine.tools=[{id:'codex',available:true,path:'fixture-only',access:['read','write']}];
  const relay=new TaskRelay(engine);
  const transport=new RelayTransfer(relay,{network:()=>assert.fail('此项不联网')});
  const ui=new RelayWorkbench(relay,transport,{trial:true});
  const act=(operation,input={})=>ui.control({project,operation,...input});
  try {
    const {transfer}=ui.status({project});
    assert.equal(transfer.id,id);
    assert.equal(transfer.phase,'active');
    assert.equal(transfer.continuation,null);
    if(action==='continue') {
      const state=await act('continue',{id,version:transfer.role.version,text:'请继续修改 work.txt，完成后仅回复结果。'});
      const ref=state.transfer.continuation;
      const {run}=engine.resolve(ref);
      const end=Date.now()+6000;
      while(engine.active.has(run.id) || ['queued','running'].includes(run.state)) {
        assert.ok(Date.now()<end);
        await delay(10);
      }
      assert.equal(run.state,'completed',run.error);
      assert.equal(calls,1);
      assert.equal(store.readArchivedThread(ref.threadId).runs[0].id,run.id);
      return {calls,runId:run.id};
    }
    const {preview}=await act('prepareReturn',{id});
    const state=await act('confirm',{token:preview.token,proof:preview.fingerprint});
    assert.equal(state.transfer.phase,'returned');
    assert.equal(calls,0);
    return {calls};
  } finally {
    await ui.close();await engine.stop();store.close();
  }
}

run().then(result=>console.log(JSON.stringify(result))).catch(error=>{console.error(error);process.exitCode=1;});
