import {maxLog,testLogTruncation} from '../core/project-test-log.cjs';

// A null result means the response cannot be applied to this poll's basis.
// Return a new result without mutating previously displayed records.
export function readVerificationPoll(previous,response) {
  if(!response || typeof response!=='object') return null;
  const patch=response.logPatch;
  if(!patch) {
    const {logCursor,...info}=response;
    return {info,cursor:logCursor};
  }
  const cursor=previous?.cursor;
  const {id,base,from,position,head,keep,text,prefix,metadata,stamp}=patch;
  if(!cursor || id!==cursor.id || from!==cursor.position || base!==cursor.stamp ||
      !Number.isSafeInteger(position) || typeof text!=='string' || position-from!==text.length ||
      !Number.isInteger(head) || head<0 || !Number.isInteger(keep) || keep<1 ||
      head+keep+text.length>maxLog || Boolean(metadata)!==Boolean(stamp) ||
      (stamp!==undefined && (typeof stamp!=='string' || !/^(?:[A-Za-z0-9_-]{43}|\*)$/.test(stamp))) ||
      (base==='*' && !metadata)) return null;
  const old=previous.info.records.at(-1);
  const info=metadata || previous.info;
  if(!Array.isArray(info.records) || info.project!==previous.info.project) return null;
  const current=info.records.at(-1);
  if(old?.id!==id || current?.id!==id || current.kind!=='test' || current.state!=='running' ||
      typeof old.log!=='string' || keep>old.log.length) return null;
  if(position<=maxLog) {
    if(head!==0 || prefix!==undefined || keep!==old.log.length) return null;
  } else if(from<=maxLog) {
    if(typeof prefix!=='string' || prefix.length!==head) return null;
  } else if(prefix!==undefined || testLogTruncation(old.log)?.tailStart!==head || keep>old.log.length-head) return null;
  if(position===from && !metadata) return previous;
  const log=(prefix??old.log.slice(0,head))+old.log.slice(-keep)+text;
  if(position>maxLog && testLogTruncation(log)?.tailStart!==head) return null;
  const records=info.records.slice();
  records[records.length-1]={...current,log};
  return {info:{...info,records},cursor:{id,position,stamp:stamp || base}};
}
