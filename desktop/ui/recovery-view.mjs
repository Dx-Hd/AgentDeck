export const recoveryCategories={
  delivered:'已交付',recovered:'已自动恢复',attention:'需要处理',running:'执行中',skipped:'已跳过',
};

export const recoveryReasons={network:'网络连接失败',region:'地区受限',login:'登录失效',verification:'账号要求验证',quota:'额度受限',model:'模型不可用',empty:'工具已结束，未返回最终答复','reply-timeout':'原审查等待答复超时，未收到正文。'};
export const recoveryStatuses={reserved:'等待重试',running:'重试中',completed:'已完成',failed:'重试失败',cancelled:'已停止',interrupted:'已中断'};

export function filterOverview(entries,{range='today',project='',category='',now=Date.now()}={}) {
  const day=new Date(now);
  const since=new Date(day.getFullYear(),day.getMonth(),day.getDate()-(range==='week'?6:0)).getTime();
  const until=new Date(day.getFullYear(),day.getMonth(),day.getDate()+1).getTime();
  const dated=entries.filter(entry=>entry.at>=since && entry.at<until);
  const scoped=dated.filter(entry=>!project || sameProject(entry.project,project));
  const counts={all:scoped.length,delivered:0,recovered:0,attention:0,running:0,skipped:0};
  for(const entry of scoped) if(Object.hasOwn(counts,entry.category) && entry.category!=='all') counts[entry.category]++;
  const visible=scoped.filter(entry=>!category || entry.category===category).sort((a,b)=>b.at-a.at);
  return {counts,visible,projects:overviewProjects(dated,project)};
}

const projectKey=value=>String(value || '').replaceAll('/','\\').replace(/\\+$/,'').toLocaleLowerCase();
const sameProject=(a,b)=>projectKey(a)===projectKey(b);
export function overviewProjects(entries,selected='') {
  const options=new Map();
  for(const entry of entries) if(entry.project) options.set(projectKey(entry.project),entry.project);
  if(selected) options.set(projectKey(selected),selected);
  return [...options.values()].sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
