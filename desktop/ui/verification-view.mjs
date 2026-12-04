import {receiptId} from '../core/history-search-content.cjs';
import {legacyNpmScriptId,parseExpectedCount} from '../core/verification-results.cjs';

export {parseExpectedCount};
const actions=new Set(['fill','click','assertText','assertCount']);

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
  if(!Array.isArray(fields) || fields.length<1 || fields.length>24) return null;
  const steps=[];
  for(const item of fields) {
    if(!item || !actions.has(item.action) || typeof item.selector!=='string' || !item.selector.trim() ||
      item.selector.length>512 || /[\x00-\x1f]/.test(item.selector)) return null;
    const selector=item.selector.trim();
    if(item.action==='click') {steps.push({action:item.action,selector}); continue;}
    if(item.action==='assertCount') {
      const count=parseExpectedCount(item.value);
      if(count===null) return null;
      steps.push({action:item.action,selector,value:count});
      continue;
    }
    if(typeof item.value!=='string' || item.value.length>2000 || (item.action==='assertText' && !item.value.trim())) return null;
    steps.push({action:item.action,selector,value:item.value});
  }
  return steps;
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
