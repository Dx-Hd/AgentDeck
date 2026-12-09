import {overviewRanges,overviewTimeBounds} from '../core/overview-time.cjs';
import {storageRead,storageWrite} from './preferences.mjs';
import {replyTimeoutReason} from '../core/summary-recovery-view.cjs';

export const recoveryCategories={
  delivered:'已交付',recovered:'已自动恢复',attention:'需要处理',running:'执行中',skipped:'已跳过',
};
export const automationStates={dispatching:'正在派活',queued:'等待执行',running:'执行中',completed:'已完成',failed:'失败',cancelled:'已停止',interrupted:'已中断',skipped:'已跳过'};

export function automationStateLabel({state,waitingForProject}) {
  if(state==='queued' && waitingForProject===true) return '已派出，等待同项目执行结束';
  return automationStates[state] || state;
}

export const recoveryReasons={network:'网络连接失败',region:'地区受限',login:'登录失效',verification:'账号要求验证',quota:'额度受限',model:'模型不可用',empty:'工具已结束，未返回最终答复','reply-timeout':replyTimeoutReason};
export const recoveryStatuses={reserved:'等待重试',running:'重试中',completed:'已完成',failed:'重试失败',cancelled:'已停止',interrupted:'已中断'};

const overviewPreferenceKey='agentdeck:automation-overview-filters';

function readOverviewPreferences() {
  try {
    const saved=JSON.parse(storageRead(overviewPreferenceKey));
    if(saved && typeof saved==='object' && !Array.isArray(saved)) return saved;
  } catch {}
  return {};
}

export function readAutomationArea() {
  return readOverviewPreferences().area==='overview'?'overview':'rules';
}

export function writeAutomationArea(area) {
  storageWrite(overviewPreferenceKey,JSON.stringify({...readOverviewPreferences(),area}));
}

export function readOverviewFilters(attentionOnly=false) {
  if(attentionOnly) return {range:'week',project:'',category:'attention'};
  const {range,project,category}=readOverviewPreferences();
  return {
    range:overviewRanges.includes(range)?range:'today',
    project:typeof project==='string' && project.length<=4096?project:'',
    category:typeof category==='string' && Object.hasOwn(recoveryCategories,category)?category:'all',
  };
}

export function writeOverviewFilters({range,project,category}) {
  const {area}=readOverviewPreferences();
  storageWrite(overviewPreferenceKey,JSON.stringify({range,project,category,area}));
}

export function filterOverview(entries,{range='today',project='',category='',now=Date.now()}={}) {
  const {since,through}=overviewTimeBounds(range,now);
  const dated=entries.filter(entry=>entry.at>=since && entry.at<=through);
  const scoped=dated.filter(entry=>!project || sameProject(entry.project,project));
  const counts={all:scoped.length,delivered:0,recovered:0,attention:0,running:0,skipped:0};
  for(const entry of scoped) if(Object.hasOwn(counts,entry.category) && entry.category!=='all') counts[entry.category]++;
  const visible=scoped.filter(entry=>!category || entry.category===category).sort((a,b)=>b.at-a.at);
  return {counts,visible,projects:overviewProjects(dated,project)};
}

const projectKey=value=>String(value || '').replaceAll('/','\\').replace(/\\+$/,'').toLowerCase();
const sameProject=(a,b)=>projectKey(a)===projectKey(b);
export function overviewProjects(entries,selected='') {
  const options=new Map();
  for(const entry of entries) if(entry.project) options.set(projectKey(entry.project),entry.project);
  if(selected) options.set(projectKey(selected),selected);
  return [...options.values()].sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
