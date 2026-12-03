'use strict';

// Runs in the disposable renderer via DevTools. Observe the existing reader
// calling its real preload bridge; do not request any selected detail here.
function installStreamObserver(config){
  const root=document.getElementById('root');
  const handle=Object.keys(root).find(key=>key.startsWith('__reactContainer$'));
  const host=root[handle]?.stateNode?.current;
  const queue=host?[host]:[];
  let reader;
  while(queue.length && !reader){
    const fiber=queue.pop();
    for(let hook=fiber.memoizedState;hook && !reader;hook=hook.next){
      const item=hook.memoizedState;
      if(item?.api===window.agentDeck && typeof item.read==='function' && typeof item.fetchDetail==='function')reader=item;
    }
    if(fiber.sibling)queue.push(fiber.sibling);
    if(fiber.child)queue.push(fiber.child);
  }
  if(!reader)throw Error('没有找到正式工作台的已挂载历史读取器。');
  const api=reader.api,original=reader.api,observed={...api},rows=[],encoder=new TextEncoder();
  let label='setup';
  const sizes=json=>encoder.encode(json).byteLength;
  for(const method of ['threadDetail','selectedDetail']){
    if(typeof api[method]!=='function')continue;
    observed[method]=(...args)=>{
      const started=performance.now(),phase=label,parameters=args[0] || {};
      const result=api[method](...args);
      result.then(packet=>{
        const received=performance.now(),json=JSON.stringify(packet),patch=packet.patch;
        rows.push({phase,method,threadId:parameters.threadId,hadCursor:parameters.cursor!=null,at:Date.now(),
          bytes:sizes(json),rendererIpcMs:Math.round((received-started)*100)/100,hasArchive:json.includes(config.archiveMarker),
          hasShort:json.includes(config.shortMarker),kind:patch?'patch':'full',revision:packet.revision,baseCursor:patch?.baseCursor,cursor:packet.cursor,
          originalRounds:packet.thread?.runs.length,returnedThread:packet.thread?.id,steps:patch?.steps,contexts:patch?.contexts});
      },error=>rows.push({phase,method,threadId:parameters.threadId,error:String(error)}));
      return result;
    };
  }
  reader.api=observed;
  const off=api.subscribeWorkspace(event=>{
    if(!event.thread)return;
    const json=JSON.stringify(event);
    rows.push({phase:label,method:'workspace',threadId:event.thread.id,at:Date.now(),revision:event.revision,
      bytes:sizes(json),hasArchive:json.includes(config.archiveMarker),hasShort:json.includes(config.shortMarker)});
  });
  function view(){
    const value=reader.read(),thread=value.thread,last=thread?.runs.at(-1),current=last?.steps.at(-1),active=thread?.id;
    const article=current && document.querySelector('[data-testid="reply-'+current.id+'"]');
    const body=document.querySelector('[data-testid="transcript"]');
    return {selected:value.id,id:active,rounds:thread?.runs.length,state:last?.state,runId:last?.id,stepId:current?.id,sessionId:current?.sessionId,
      error:last?.error || current?.error || value.detailError || '',output:current?.output,diff:current?.diff,used:current?.contextUsage?.used,
      shared:active===config.longId?thread.runs.flatMap((r,i)=>i===0 || i===95?r.steps.filter(s=>config.shared.includes(s.id)).map(s=>({id:s.id,used:s.contextUsage?.used,capacity:s.contextUsage?.capacity})):[]):[],
      actualAnswer:article?.querySelector('.rich-text')?.textContent || '',shortDOM:Boolean(body?.textContent.includes(config.shortMarker)),
      longDOM:Boolean(body?.textContent.includes(config.archiveMarker))};
  }
  window.stream20Observer={view,phase:next=>{label=next;},rows:()=>rows,detach:()=>{off();reader.api=original;delete window.stream20Observer;}};
  return {selectedDetailAvailable:typeof api.selectedDetail==='function'};
}
module.exports={installStreamObserver};
