'use strict';

// Copied as "app-server" and "login" exclusively inside the disposable project.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const readline=require('node:readline');
const {setTimeout:delay}=require('node:timers/promises');

const trial=fs.realpathSync(process.env.AGENTDECK_STREAM_TRIAL);
assert.equal(path.dirname(trial),fs.realpathSync(os.tmpdir()));
assert.match(path.basename(trial),/^agentdeck-stream20-[a-zA-Z0-9]{6}$/);
const project=fs.realpathSync(path.join(trial,'校对项目'));
assert.equal(fs.realpathSync(process.cwd()),project);
const stage=process.env.AGENTDECK_STREAM_STAGE;
assert.ok(['legacy','candidate'].includes(stage));
const folder=path.join(trial,stage);
const plan=JSON.parse(fs.readFileSync(path.join(trial,'场景.json'),'utf8'));
const record=(event,extra={})=>fs.appendFileSync(path.join(folder,'requests.jsonl'),JSON.stringify({event,pid:process.pid,at:Date.now(),...extra})+'\n');
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const notify=(method,params)=>send({method,params});
const itemId='fixture-letter';
const turnId='offline-turn';
async function gate(name){
  const file=path.join(folder,name);
  const deadline=Date.now()+75000;
  while(!fs.existsSync(file) && Date.now()<deadline){
    if(fs.existsSync(path.join(trial,'abort')))throw Error('隔离测试已结束。');
    await delay(30);
  }
  assert.ok(fs.existsSync(file),'等待测试端核验超时 '+name);
}
async function stream(){
  const base={threadId:plan.sessionId,turnId};
  notify('turn/started',{threadId:plan.sessionId,turn:{id:turnId}});
  notify('item/started',{...base,item:{id:itemId,type:'agentMessage',phase:'final_answer',text:''}});
  notify('thread/tokenUsage/updated',{threadId:plan.sessionId,turnId:'earlier-turn',tokenUsage:{last:{totalTokens:3900},modelContextWindow:4096}});
  let text='';
  for(const [i,batch] of plan.batches.entries()){
    await Promise.all([gate('allow-'+(i+1)),delay(300)]);
    if(batch.mode==='replace'){
      text=batch.value;
      notify('item/completed',{...base,item:{id:itemId,type:'agentMessage',phase:'final_answer',text}});
    }else{
      text+=batch.value;
      notify('item/agentMessage/delta',{...base,itemId,delta:batch.value});
    }
    notify('turn/diff/updated',{...base,diff:batch.diff});
    notify('thread/tokenUsage/updated',{...base,tokenUsage:{last:{totalTokens:batch.used},total:{totalTokens:96000},modelContextWindow:4096}});
    record('batch',{index:i+1,mode:batch.mode,used:batch.used});
  }
  await gate('finish');
  notify('turn/completed',{threadId:plan.sessionId,turn:{id:turnId,status:'completed',items:[{id:itemId,type:'agentMessage',text,phase:'final_answer'}]}});
  record('finished',{turnId});
}
async function run(){
  if(path.basename(__filename)==='login'){
    assert.deepEqual(process.argv.slice(2),['status']);console.log('Logged in with an offline test fixture');return;
  }
  if(process.argv.includes('--help')){console.log('Offline Codex fixture supports stdio transport');return;}
  assert.ok(process.argv.includes('stdio://'));
  let turn;
  const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
  for await(const line of lines){
    const packet=JSON.parse(line);
    if(!Object.hasOwn(packet,'id'))continue;
    const {id,method,params={}}=packet;
    if(method==='initialize')send({id,result:{userAgent:'AgentDeck offline verification'}});
    else if(method==='model/list')send({id,result:{data:[{id:plan.model,model:plan.model,displayName:'离线校对模型',isDefault:true,supportedReasoningEfforts:[]}],nextCursor:null}});
    else if(method==='thread/start'||method==='thread/resume'){
      assert.equal(fs.realpathSync(params.cwd),project);
      assert.equal(params.sandbox,'read-only');assert.equal(params.approvalPolicy,'never');
      if(method==='thread/resume'){assert.equal(params.threadId,plan.sessionId);record('resume',{sessionId:params.threadId,cwd:project});}
      send({id,result:{thread:{id:params.ephemeral?'catalog-only':plan.sessionId,cwd:project,status:{type:'idle'}},cwd:project,model:plan.model,reasoningEffort:'',sandbox:{type:'readOnly',networkAccess:false}}});
    }else if(method==='turn/start'){
      assert.equal(params.threadId,plan.sessionId);assert.equal(params.sandboxPolicy.type,'readOnly');
      assert.ok(!params.outputSchema,'本轮须为普通正文');assert.ok(params.input?.[0]?.text.includes(plan.tag));
      assert.ok(!turn);record('turn',{threadId:params.threadId,cwd:project,model:params.model,tag:plan.tag});send({id,result:{turn:{id:turnId}}});
      turn=stream();turn.catch(error=>{console.error(error);process.exitCode=1;lines.close();});
    }else if(method==='thread/unsubscribe')send({id,result:{}});
    else send({id,error:{code:-32601,message:'Unsupported offline action '+method}});
  }
  await turn;
}
run().catch(error=>{console.error(error);process.exitCode=1;});
