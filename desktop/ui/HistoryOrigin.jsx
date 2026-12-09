import React,{createContext,useContext,useLayoutEffect,useRef} from 'react';
import {receiptId,searchableWriteConflictPaths} from '../core/history-search-content.cjs';
import {attemptDisplayError,summaryRecoveryVisibleErrors} from '../core/summary-recovery-view.cjs';

export const HistoryHitContext=createContext(null);
export {receiptId};
const findRecord=(records,id)=>records?.find((item,index)=>item && receiptId(item,index)===String(id));
function matchInSource(hit,value) {
  if(typeof value!=='string' || typeof hit.snippet!=='string')return -1;
  const {snippet,matchStart,matchEnd,matchOffset}=hit;
  if(!Number.isInteger(matchStart) || matchStart<0 || matchEnd<=matchStart || matchEnd>snippet.length)return -1;
  // An ellipsis may be part of the source, so try the literal excerpt first.
  const left=snippet.startsWith('…') && matchStart>0?[0,1]:[0];
  const right=snippet.endsWith('…') && matchEnd<snippet.length?[0,1]:[0];
  for(const before of left) for(const after of right) {
    const context=snippet.slice(before,snippet.length-after),offset=matchStart-before,start=matchOffset-offset;
    if(start>=0 && value.startsWith(context,start))return matchOffset;
    const location=value.indexOf(context);
    if(location>=0 && value.indexOf(context,location+1)<0)return location+offset;
  }
  return -1;
}
export function hasHistoryOrigin(hit,thread) {
  if(!hit || thread?.id!==hit.threadId)return false;
  const matches=(record,anchor)=>{
    if(!record) return false;
    const path=sourcePath(hit,anchor);
    if((anchor==='step' || anchor==='attempt') && path?.length===2 && path[0]==='summarySessionRecovery') {
      const visible=summaryRecoveryVisibleErrors(record.summarySessionRecovery,record.state,anchor==='attempt'?attemptDisplayError(record):record.error);
      if(!Object.hasOwn(visible,path[1])) return false;
    }
    if((anchor==='step' || anchor==='attempt') && path?.[0]==='unverifiedFileChanges') {
      if(hit.field!=='file' || path.length!==4 || path[2]!=='paths' ||
        !searchableWriteConflictPaths(record,thread.project).some(({recordIndex,pathIndex})=>recordIndex===path[1] && pathIndex===path[3])) return false;
    }
    if(anchor==='verification' && path?.length===1 && path[0]==='stderrExcerpt') {
      if(!(record.kind==='test' && record.workbenchTest && record.state==='failed')) return false;
    }
    return matchInSource(hit,sourceValue(hit,record,anchor))>=0;
  };
  if(hit.scope==='thread')return matches(thread);
  const run=thread.runs?.find(item=>item.id===hit.runId);
  if(!run)return false;
  const step=hit.stepId && run.steps?.find(item=>item.id===hit.stepId);
  if(hit.scope==='run')return matches(run,'run');
  if(hit.scope==='step')return Boolean(step && (hit.attempt==null || hit.attempt===(step.attempt || 1)) && matches(step,'step'));
  if(hit.scope==='attempt')return matches(step?.attemptHistory?.find((item,index)=>(item.attempt || index+1)===hit.attempt),'attempt');
  if(hit.scope==='verification')return matches(findRecord(run.verifications,hit.recordId),'verification');
  if(hit.scope==='delivery')return hit.recordId?matches(findRecord(run.deliveryChecks,hit.recordId),'delivery'):matches(run,'run');
  if(hit.scope==='branch-delivery')return hit.recordId?matches(findRecord(step?.branchChecks,hit.recordId),'branchReceipt'):matches(step,'step');
  const name=hit.valuePath?.at(-1);
  if(hit.scope==='parallel-review')return name==='diff'?Boolean(run.parallel?.review):matches(run.parallel,'parallel');
  if(hit.scope==='parallel-branch') {
    const branch=run.parallel?.review?.branches?.find(item=>item.id===hit.stepId);
    return name==='diff'?Boolean(branch):matches(branch,'branch');
  }
  if(hit.scope==='parallel-check') {
    const check=findRecord(run.parallel?.checks,hit.recordId);
    if(hit.stepId)return matches(check?.deliveries?.find(item=>item.stepId===hit.stepId),'combinedDelivery');
    return name==='log'?Boolean(check):matches(check,'check');
  }
  return false;
}

export function useHistoryHit(scope,runId,stepId,recordId) {
  const hit=useContext(HistoryHitContext);
  if(!hit || hit.scope!==scope || runId && hit.runId!==runId || stepId && hit.stepId!==stepId || recordId!=null && String(hit.recordId)!==String(recordId))return null;
  return hit;
}
const anchors={run:['runs',2],step:['steps',2],attempt:['attemptHistory',2],verification:['verifications',2],
  parallel:['parallel',1],branch:['branches',2],check:['checks',2],delivery:['deliveryChecks',2],branchReceipt:['branchChecks',2],combinedDelivery:['deliveries',2]};
export function sourcePath(hit,anchor) {
  const path=hit?.valuePath;
  if(!Array.isArray(path))return null;
  const root=anchors[anchor],start=root?path.indexOf(root[0]):-1;
  if(root && start<0)return null;
  return path.slice(root?start+root[1]:0);
}
export function sourceValue(hit,record,anchor) {
  const parts=sourcePath(hit,anchor);
  if(!parts)return null;
  let value=record;
  for(const key of parts) {
    if(value==null || !Object.hasOwn(value,key))return null;
    value=value[key];
  }
  return typeof value==='string'?value:Number.isSafeInteger(value)?String(value):null;
}
export function Origin({hit,record,anchor,as:Tag='span'}) {
  const target=useRef(null),mark=useRef(null);
  const value=sourceValue(hit,record,anchor);
  const needle=String(hit.snippet || '').slice(hit.matchStart,hit.matchEnd);
  const length=needle.length;
  const start=matchInSource(hit,value);
  const found=Boolean(length && start>=0 && value!=null);
  useLayoutEffect(()=>{
    const id=requestAnimationFrame(()=>{
      const element=mark.current || target.current;
      if(!element?.isConnected)return;
      for(let parent=element.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
      element.scrollIntoView({block:'center',inline:'nearest'});element.focus({preventScroll:true});
    });
    return ()=>cancelAnimationFrame(id);
  },[hit,found,start]);
  const attrs={'data-thread-id':hit.threadId,'data-run-id':hit.runId,'data-step-id':hit.stepId,'data-record-id':hit.recordId,
    'data-field':hit.field,'data-scope':hit.scope,'data-attempt':hit.attempt};
  return <Tag className="history-origin" data-testid="history-search-target" ref={target} tabIndex={-1} {...attrs}>
    {found?<>{value.slice(0,start)}<mark ref={mark} tabIndex={-1} data-testid="history-search-match" {...attrs}>{value.slice(start,start+length)}</mark>{value.slice(start+length)}</>:
      <span role="status">这段历史原文已更新或移除。</span>}
  </Tag>;
}
