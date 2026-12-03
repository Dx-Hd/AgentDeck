import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Icon, projectName, useProviderName, timeText} from './components.jsx';
import {entriesFor, focusedEntry, readUsage, shortCount, stepCaption} from './environment-session.mjs';
import './environment.css';

const message = error => String(error?.message || error || '读取失败').replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '');

function useEnvironment(project, threadId, run, step) {
  const key = JSON.stringify([project, threadId, run?.id, step?.id]);
  const [view, setView] = useState(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true, sequence = 0;
    async function load() {
      const attempt = ++sequence;
      setView(last => ({...(last?.key === key ? last : {}), key, loading:true}));
      try {
        const data = await window.agentDeck.environment({threadId, runId:run?.id, stepId:step?.id});
        if (current && attempt === sequence) setView({key, data});
      } catch (error) {
        if (current && attempt === sequence) setView({key, error:message(error)});
      }
    }
    load();
    window.addEventListener('focus', load);
    return () => { current = false; window.removeEventListener('focus', load); };
  }, [project, key, threadId, run?.id, step?.id, run?.state, step?.state, revision]);
  return [view?.key === key ? view : {loading:true}, () => setRevision(value => value + 1)];
}

function GitRow({git, loading, hasDirectory, directoryState}) {
  let name, suffix = '', detail = '';
  if (directoryState === 'unavailable') name = 'Git 信息不可用';
  else if (!hasDirectory) name = '等待工作目录';
  else if (!git) name = loading ? '正在读取 Git 信息…' : 'Git 信息不可用';
  else if (git.kind === 'none') name = '普通目录';
  else if (git.kind === 'unavailable') name = 'Git 信息不可用';
  else if (git.kind === 'bare') name = 'Git 裸仓库';
  else if (git.kind === 'main' || git.kind === 'linked') {
    name = git.detached ? '分离 HEAD' + (git.head ? ' · ' + git.head.slice(0,8) : '') : git.branch || '分支未报告';
    suffix = git.kind === 'linked' ? '链接工作树' : '主工作树';
    detail = [name, suffix, git.root].filter(Boolean).join(' · ');
  } else name = 'Git 信息不可用';
  return <div className="environment-row" data-testid="environment-git" title={detail || name}>
    <Icon name="branch" size={15}/><span className="environment-value">{name}</span>
    {suffix && <small className="environment-tag">{suffix}</small>}
  </div>;
}

function DirectoryRow({directory, project, draft, parallel, state}) {
  const label = parallel ? '并行隔离副本' : draft ? '试改草稿' : project ? projectName(project) : '尚未选择项目';
  const hint = state === 'unavailable' ? (parallel?'隔离副本不可用':draft ? '草稿目录不可用' : '项目目录不可用') :
    directory || (parallel?'准备隔离副本…':draft ? '准备草稿目录…' : '');
  if (!directory && !project) return <div className="environment-row" data-testid="environment-directory"><Icon name="folder" size={15}/><span>{label}</span></div>;
  return <details className="environment-directory" data-testid="environment-directory">
    <summary className="environment-row" title={directory || project} aria-label={'查看完整路径 · ' + label}>
      <Icon name="folder" size={15}/><span className="environment-value">{label}</span>
      {hint && <small className="environment-path-hint" dir="auto">{hint}</small>}
    </summary>
    <div className="environment-paths">
      {draft && project && <><small>原项目</small><code>{project}</code></>}
      {draft && <small>{parallel?'隔离副本目录':'草稿目录'}</small>}
      <code>{directory || (draft ? hint : project)}</code>
    </div>
  </details>;
}

function SessionChoice({entries, entry, stepId, onSelect, plannedRole}) {
  if (entries.length < 2) {
    const caption = entry ? entry.step.roleName : plannedRole ? '计划 · ' + plannedRole.name : '';
    return <span className="environment-selected" title={caption}>{caption}</span>;
  }
  const groups = Map.groupBy(entries, item => item.round);
  return <select className="environment-session" aria-label="选择职位会话" data-testid="environment-session"
    value={entries.some(item=>item.step.id===stepId) ? stepId : ''} onChange={event=>{
      const item = entries.find(choice => choice.step.id === event.target.value);
      onSelect(item?.run.id, item?.step.id);
    }}>
    <option value="">跟随{entry ? ' · ' + entry.step.roleName : '当前步骤'}</option>
    {Array.from(groups, ([round, items]) => <optgroup key={round} label={'第 ' + round + ' 轮'}>
      {items.map(item=><option key={item.step.id} value={item.step.id}>{stepCaption(item)}</option>)}
    </optgroup>)}
  </select>;
}

function ContextSection({threadId, run, step, tools, busy, refresh}) {
  const [action, setAction] = useState(null);
  const pending = useRef(false);
  const session = step?.sessionId;
  const usage = readUsage(step?.contextUsage);
  const compact = step?.compaction;
  const supported = step?.canCompact ?? (step?.provider === 'codex');
  const tool=tools.find(item=>item.id===step?.provider);
  const connected=tool?.available;
  const key = JSON.stringify([threadId, run?.id, step?.id, step?.provider, session]);
  const local = action?.key === key ? action : null;
  const waiting = Boolean(action?.pending);
  const compacting = compact?.state === 'running' || (local?.kind === 'compact' && local.pending);
  const unavailable = tool?.external ? '该适配器协议未提供手动压缩。' : step?.compactSupportKnown ? '此 CLI 未提供手动压缩。' : '读取会话可查询压缩支持。';
  const disabledReason = tool?.external ? unavailable : !session ? '会话启动后可压缩' : !supported ? unavailable : !connected ? '请先在工具连接中检测此 CLI' :
    busy && !compacting ? '当前任务空闲后可压缩' : '';
  const canRead = session && !usage && compact?.state !== 'completed' && !busy && !waiting && connected && !tool?.external;
  async function execute(kind) {
    if (pending.current || !session || busy || !connected || (kind === 'compact' && !supported)) return;
    pending.current = true;
    setAction({key, kind, pending:true});
    try {
      const ids = {threadId, runId:run.id, stepId:step.id, expectedSessionId:session};
      const result = kind === 'read' ? await window.agentDeck.readContext(ids) : await window.agentDeck.compactContext(ids);
      await refresh();
      setAction({key, kind, empty:kind === 'read' && !readUsage(result?.contextUsage)});
    } catch (error) {
      setAction({key, kind, error:message(error)});
    } finally { pending.current = false; }
  }
  let status = '', error = false;
  if (compacting) status = '正在压缩当前会话…';
  else if (local?.pending) status = '正在读取 CLI 会话…';
  else if (local?.error || compact?.state === 'failed' || compact?.state === 'interrupted') {
    status = local?.error ? (local.kind === 'read' ? '读取失败 · ' : '压缩失败 · ') + local.error :
      compact.error ? '压缩' + (compact.state === 'interrupted' ? '中断' : '失败') + ' · ' + compact.error :
      (compact.state === 'interrupted' ? '上次压缩中断，可重新尝试。' : '压缩失败，可重新尝试。');
    error = true;
  } else if (compact?.state === 'completed') {
    status = usage ? '已压缩' + (compact.at ? ' · ' + timeText(compact.at) : '') : '已压缩，等待 CLI 回报新用量。';
  } else if (local?.empty && !usage) status = 'CLI 暂未回报用量。';
  else if (usage && !usage.capacity) status = 'CLI 暂未回报上限。';
  else if (session && !supported && (!busy || step?.compactSupportKnown)) status = unavailable;
  let noData = '暂无用量记录';
  if (!session) {
    if (!step || step.state === 'queued') noData = '会话尚未建立';
    else noData = step.state === 'running' ? '等待 CLI 回报' : '此步骤无会话记录';
  }
  const exact = usage ? usage.used.toLocaleString('zh-CN') + (usage.capacity ? ' / ' + usage.capacity.toLocaleString('zh-CN') : '') + ' tokens' : '';
  return <section className="environment-section environment-context" aria-label="上下文">
    <div className="environment-heading"><h2>上下文</h2>
      <button className="context-compact" type="button" data-testid="context-compact"
        disabled={Boolean(disabledReason) || busy || compacting || waiting} title={disabledReason || '压缩当前 CLI 会话'}
        onClick={()=>execute('compact')}>{compacting ? '压缩中…' : '压缩'}</button>
    </div>
    <div className="context-usage" data-testid="context-usage" title={exact}>
      {usage ? <><strong>{usage.percent ? '已使用 ' + usage.percent : '已使用'}</strong><span>{shortCount(usage.used)}{usage.capacity ? ' / ' + shortCount(usage.capacity) : ' tokens'}</span></> :
        <span>{noData}</span>}
    </div>
    {usage?.capacity ? <progress className="context-meter" aria-label="上下文用量" aria-valuetext={exact}
      max={usage.capacity} value={Math.min(usage.used, usage.capacity)}/> : <div aria-hidden="true" className="context-track"/>}
    <div className="context-feedback">
      <p role={error?'alert':'status'} data-testid="context-status" className={error?'context-error':''}>{status}</p>
      {canRead && <button type="button" className="context-read" data-testid="read-context" onClick={()=>execute('read')}>读取会话</button>}
    </div>
  </section>;
}

export default function EnvironmentPanel({project, thread, runId, stepId, plannedRole, plannedProfile, tools, busy, onSelect, refresh}) {
  const providerName=useProviderName();
  const entries = useMemo(() => entriesFor(thread), [thread]);
  const entry = focusedEntry(entries, runId, stepId), run = entry?.run, step = entry?.step;
  const [view, reload] = useEnvironment(project, thread?.id, run, step);
  const data = view.data;
  const parallel = data ? data.workspace === 'parallel' : Boolean(run?.parallel);
  const draft = parallel || (data ? data.workspace === 'draft' : Boolean(run?.proposalId));
  const directory = data ? data.directory : !draft ? project : '';
  const provider = step?.provider || plannedProfile?.provider;
  const model = step ? (step.model || 'CLI 默认') : plannedProfile?.model || 'CLI 默认';
  return <aside className="environment-panel" aria-label="环境与上下文" data-testid="environment-panel">
    <section className="environment-section" aria-label="执行环境">
      <div className="environment-heading"><h2>环境</h2>
        <SessionChoice entries={entries} entry={entry} stepId={stepId} onSelect={onSelect} plannedRole={plannedRole}/>
        <button className="environment-reload icon-btn" type="button" title="刷新环境" aria-label="刷新环境" data-testid="environment-refresh" onClick={reload}><Icon name="retry" size={13}/></button>
      </div>
      <div className="environment-facts">
        <div className="environment-row environment-tool" data-testid="environment-tool" title={[providerName(provider), model].join(' · ')}>
          <Icon name="terminal" size={15}/><span className="environment-value">{providerName(provider)}</span>
          {provider && <small className="environment-model">{model}</small>}
        </div>
        <div className="environment-row" title={data?.host || '本机'}><Icon name="screen" size={15}/><span>本机</span></div>
        <DirectoryRow directory={directory} project={data?.project || project} draft={draft} parallel={parallel} state={data?.directoryState}/>
        <GitRow git={data?.git} loading={view.loading} hasDirectory={Boolean(directory)} directoryState={data?.directoryState}/>
      </div>
      {view.error && <p className="environment-error" role="alert">{view.error}</p>}
    </section>
    <ContextSection threadId={thread?.id} run={run} step={step} tools={tools} busy={busy} refresh={refresh}/>
  </aside>;
}
