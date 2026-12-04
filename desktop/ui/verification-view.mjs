import {receiptId} from '../core/history-search-content.cjs';
import {legacyNpmScriptId} from '../core/verification-results.cjs';

const actions=new Set(['fill','click','assertText']);

export function failedTestSelection(records,id,project,catalog) {
  if(!id || !catalog || catalog.project!==project) return;
  const record=records.find((item,index)=>item && receiptId(item,index)===id);
  if(record?.kind!=='test' || record.state!=='failed') return;
  const scriptId=record.scriptId || legacyNpmScriptId(record.command);
  return catalog.tests.find(item=>item.id===scriptId)?.id;
}
export function localVerificationUrl(input) {
  const text=String(input || '').trim();
  if(!text) return '';
  const qualified=/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?=[:/?#]|$)/i.test(text)?'http://'+text:text;
  try {
    const url=new URL(qualified);
    const loopback=url.hostname==='localhost' || url.hostname==='[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
    if(['http:','https:'].includes(url.protocol) && loopback && !url.username && !url.password) return url.href;
  } catch {}
  return '';
}

export function verificationSteps(fields) {
  if(fields.length<1 || fields.length>24 || fields.some(item=>!actions.has(item.action) || !item.selector.trim() || item.selector.length>512 ||
    (item.action==='assertText' && !item.value.trim()) || (item.action!=='click' && item.value.length>2000))) return null;
  return fields.map(({action,selector,value})=>({action,selector:selector.trim(),...(action==='click'?{}:{value})}));
}

export function mergeVerifications(...groups) {
  const records=new Map();
  for(const group of groups) for(const item of group || []) {
    if(!item?.id) continue;
    const old=records.get(item.id);
    if(old && old.state!=='running' && item.state==='running') continue;
    records.set(item.id,{...old,...item});
  }
  return [...records.values()].sort((a,b)=>(a.startedAt || 0)-(b.startedAt || 0));
}

export function verificationDuration(ms) {
  if(!Number.isFinite(ms) || ms<0) return '';
  if(ms<1000) return Math.round(ms)+' 毫秒';
  if(ms<60000) return (ms/1000).toFixed(1)+' 秒';
  return Math.floor(ms/60000)+' 分 '+Math.floor((ms%60000)/1000)+' 秒';
}
