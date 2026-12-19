import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Icon} from './components.jsx';
import Appearance from './Appearance.jsx';
import {GLOBAL_AGENT_DRAFT_STORAGE_KEY,storageRead,storageRemove,storageWrite} from './preferences.mjs';
import './settings-center.css';

const NAV_GROUPS=[
  {
    id:'preferences',
    label:'偏好设置',
    items:[
      {id:'appearance',icon:'tune',label:'外观',keywords:'主题 浅色 深色 跟随系统 强调色 字号 点阵 波浪 字体'},
      {id:'general',icon:'settings',label:'常规',keywords:'发送 快捷键 enter ctrl 关闭 托盘 退出 开机 启动 休眠'},
      {id:'shortcuts',icon:'terminal',label:'快捷键',keywords:'keyboard shortcut 搜索 新建 设置 返回 发送'},
    ],
  },
  {
    id:'agent',
    label:'智能体',
    items:[
      {id:'agent',icon:'file',label:'全局指令',keywords:'agent.md md 指令 提示词 规则 全局 自由对话 团队'},
      {id:'memory',icon:'stack',label:'记忆与经验',keywords:'记忆 经验 全局 sqlite 长期记忆 知识'},
      {id:'roles',icon:'roles',label:'职位与模型',keywords:'职位 角色 经理 开发 审查 设计 权限'},
      {id:'tools',icon:'plug',label:'工具与额度',keywords:'codex antigravity claude cli 额度 账号 登录 google'},
    ],
  },
  {
    id:'system',
    label:'系统与数据',
    items:[
      {id:'data',icon:'folder',label:'数据与目录',keywords:'路径 存储 sqlite appdata 目录 版本 备份'},
    ],
  },
];

const errText=error=>String(error?.message||error).replace(/^.*?Error: /,'');

function Switch({checked,onChange,disabled,label,testId}) {
  return <button type="button" role="switch" aria-checked={Boolean(checked)} aria-label={label}
    data-testid={testId} disabled={disabled}
    className={'sc-switch'+(checked?' on':'')} onClick={()=>onChange(!checked)}>
    <span className="sc-switch-thumb"/>
  </button>;
}

function Segmented({value,options,onChange,disabled,label,testId}) {
  return <div className="sc-segmented" role="radiogroup" aria-label={label} data-testid={testId}>
    {options.map(opt=><button key={opt.value} type="button" role="radio" aria-checked={value===opt.value}
      disabled={disabled} className={value===opt.value?'active':''}
      data-testid={testId?testId+'-'+opt.value:undefined}
      onClick={()=>{if(value!==opt.value) onChange(opt.value);}}>
      {opt.label}
    </button>)}
  </div>;
}

function GlobalAgentSection({api,onOpenDataDir,draft=null,onDraftChange}) {
  const [data,setData]=useState(null);
  const [content,setContent]=useState(()=>draft ?? '');
  const [applyToTeam,setApplyToTeam]=useState(true);
  const [applyToFreeChat,setApplyToFreeChat]=useState(true);
  const [readProjectAgentsMd,setReadProjectAgentsMd]=useState(true);
  const [saving,setSaving]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const draftRef=useRef(draft);
  draftRef.current=draft;

  useEffect(()=>{
    let live=true;
    if(!api?.globalAgentRead) return;
    api.globalAgentRead().then(res=>{
      if(!live) return;
      setData(res);
      if(draftRef.current!==null && draftRef.current!==undefined) setContent(draftRef.current);
      else setContent(res.content||'');
      setApplyToTeam(Boolean(res.applyToTeam));
      setApplyToFreeChat(Boolean(res.applyToFreeChat));
      setReadProjectAgentsMd(res.readProjectAgentsMd!==false);
    }).catch(e=>{if(live) setError(errText(e));});
    return ()=>{live=false;};
  },[api]);

  async function savePrefs(patch) {
    if(!api?.globalAgentSave || saving) return;
    setSaving(true);setError('');setStatus('');
    try {
      const next=await api.globalAgentSave(patch);
      setData(next);
      setApplyToTeam(Boolean(next.applyToTeam));
      setApplyToFreeChat(Boolean(next.applyToFreeChat));
      setReadProjectAgentsMd(next.readProjectAgentsMd!==false);
      setStatus('设置已保存');
    } catch(e) {
      if(data) {
        setApplyToTeam(Boolean(data.applyToTeam));
        setApplyToFreeChat(Boolean(data.applyToFreeChat));
        setReadProjectAgentsMd(data.readProjectAgentsMd!==false);
      }
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveContent() {
    if(!api?.globalAgentSave || saving) return;
    setSaving(true);setError('');setStatus('');
    try {
      const next=await api.globalAgentSave({
        content,
        applyToTeam,
        applyToFreeChat,
        readProjectAgentsMd,
      });
      setData(next);
      setContent(next.content||'');
      setApplyToTeam(Boolean(next.applyToTeam));
      setApplyToFreeChat(Boolean(next.applyToFreeChat));
      setReadProjectAgentsMd(next.readProjectAgentsMd!==false);
      onDraftChange?.(null);
      setStatus('已保存到 AGENT.md');
    } catch(e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  const dirty=data && content!==(data.content||'');
  return <section className="sc-section" data-testid="settings-agent-section">
    <header className="sc-header">
      <h2>全局指令（AGENT.md）</h2>
      <p>跨 Codex、Antigravity 和 Claude Code 统一注入工作台规则，不再受单个 CLI 隔离设置影响。</p>
    </header>
    <div className="sc-card">
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>文件位置</strong>
          <small className="sc-mono">{data?.path||'读取中…'}{data && !data.exists?'（保存后自动创建）':''}</small>
        </div>
        {onOpenDataDir && <button type="button" className="subtle small-button" onClick={onOpenDataDir}>
          <Icon name="folder" size={14}/>打开所在目录
        </button>}
      </div>
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>应用于团队协作</strong>
          <small>在项目经理与各执行职位的提示词中附带 AGENT.md 内容（不越过当轮只读与安全边界）。</small>
        </div>
        <Switch label="应用于团队协作" testId="global-agent-team" checked={applyToTeam}
          disabled={!data||saving} onChange={v=>{setApplyToTeam(v);savePrefs({applyToTeam:v});}}/>
      </div>
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>应用于自由对话</strong>
          <small>在自由对话每一轮回复前附带 AGENT.md 内容。</small>
        </div>
        <Switch label="应用于自由对话" testId="global-agent-free" checked={applyToFreeChat}
          disabled={!data||saving} onChange={v=>{setApplyToFreeChat(v);savePrefs({applyToFreeChat:v});}}/>
      </div>
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>自动读取项目根目录 AGENTS.md</strong>
          <small>在团队协作和关联项目的自由对话中，自动读取项目根目录的 AGENTS.md（或 AGENT.md），让三大 CLI 遵循同一套项目规范。</small>
        </div>
        <Switch label="自动读取项目根目录 AGENTS.md" testId="global-agent-project" checked={readProjectAgentsMd}
          disabled={!data||saving} onChange={v=>{setReadProjectAgentsMd(v);savePrefs({readProjectAgentsMd:v});}}/>
      </div>
    </div>
    <div className="sc-card sc-editor-card">
      <div className="sc-editor-head">
        <strong>Markdown 指令内容</strong>
        <small>{content.length} / 24000</small>
      </div>
      <textarea className="sc-textarea" data-testid="global-agent-editor"
        placeholder="例如：&#10;- 默认使用简体中文回答&#10;- 修改代码前先确认影响范围，优先采用最小改动&#10;- 回复先给结论，再给关键文件和验证结果"
        value={content} maxLength={24000} disabled={!data||saving}
        onChange={e=>{
          const next=e.target.value;
          setContent(next);
          setStatus('');
          onDraftChange?.(data && next===(data.content||'')?null:next);
        }}/>
      <div className="sc-editor-foot">
        {error?<span className="sc-error" role="alert">{error}</span>:
          status?<span className="sc-status" role="status">{status}</span>:
          <span className="sc-muted">{dirty?'有未保存的修改':'提示词单次注入上限为 12000 字。'}</span>}
        <button type="button" className="primary small-button" data-testid="global-agent-save"
          disabled={!data||saving} onClick={()=>saveContent()}>{saving?'保存中…':'保存'}</button>
      </div>
    </div>
  </section>;
}

function GlobalMemorySection({api,userDataDir,databasePath,onOpenDataDir}) {
  const [items,setItems]=useState([]);
  const [useInFreeChat,setUseInFreeChat]=useState(true);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [editing,setEditing]=useState(null);
  const [error,setError]=useState('');
  const [notice,setNotice]=useState('');

  useEffect(()=>{
    let live=true;
    Promise.all([
      api?.globalExperienceList?api.globalExperienceList():Promise.resolve([]),
      api?.globalAgentRead?api.globalAgentRead():Promise.resolve(null),
    ]).then(([list,agent])=>{
      if(!live) return;
      setItems(Array.isArray(list)?list:[]);
      if(agent && typeof agent.freeChatUseGlobalExperience==='boolean')
        setUseInFreeChat(agent.freeChatUseGlobalExperience);
    }).catch(e=>{if(live) setError(errText(e));}).finally(()=>{if(live) setLoading(false);});
    return ()=>{live=false;};
  },[api]);

  async function toggleFreeChat(next) {
    if(!api?.globalAgentSave || saving) return;
    setSaving(true);setError('');setNotice('');
    try {
      const updated=await api.globalAgentSave({freeChatUseGlobalExperience:next});
      setUseInFreeChat(Boolean(updated.freeChatUseGlobalExperience));
      setNotice(next?'已开启自由对话引用全局经验':'已关闭自由对话引用全局经验');
    } catch(e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  async function saveItem(e) {
    e.preventDefault();
    if(!api?.globalExperienceSave || saving || !editing) return;
    setSaving(true);setError('');setNotice('');
    try {
      const list=await api.globalExperienceSave({id:editing.id||undefined,topic:editing.topic,body:editing.body});
      setItems(Array.isArray(list)?list:[]);
      setEditing(null);
      setNotice('全局经验已保存');
    } catch(e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  async function removeItem(id) {
    if(!api?.globalExperienceRemove || saving) return;
    setSaving(true);setError('');setNotice('');
    try {
      const list=await api.globalExperienceRemove(id);
      setItems(Array.isArray(list)?list:[]);
      setNotice('已删除该条全局经验');
    } catch(e) {
      setError(errText(e));
    } finally {
      setSaving(false);
    }
  }

  return <section className="sc-section" data-testid="settings-memory-section">
    <header className="sc-header">
      <h2>记忆与经验</h2>
      <p>查看工作台长期记忆（四层团队经验）的存储位置，并直接管理跨项目通用的全局经验。</p>
    </header>
    <div className="sc-card">
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>长期记忆存储位置</strong>
          <small className="sc-mono">{databasePath || (userDataDir?userDataDir+'\\workspace.sqlite':'%APPDATA%\\AgentDeck\\workspace.sqlite')}</small>
        </div>
        {onOpenDataDir && <button type="button" className="subtle small-button" onClick={onOpenDataDir}>
          <Icon name="folder" size={14}/>打开数据目录
        </button>}
      </div>
      <div className="sc-row">
        <div className="sc-row-text">
          <strong>自由对话引用全局经验</strong>
          <small>开启后，自由对话会自动携带当前有效的全局通用经验（最多 8 条）作为参考。</small>
        </div>
        <Switch label="自由对话引用全局经验" testId="memory-free-chat-toggle" checked={useInFreeChat}
          disabled={saving} onChange={toggleFreeChat}/>
      </div>
    </div>
    <div className="sc-subhead">
      <h3>全局通用经验 <small>{items.length}</small></h3>
      <button type="button" className="subtle small-button" data-testid="global-exp-add"
        disabled={saving||Boolean(editing)} onClick={()=>{setEditing({id:'',topic:'',body:''});setError('');}}>
        <Icon name="plus" size={14}/>新增全局经验
      </button>
    </div>
    {error && <div className="sc-banner-error" role="alert">{error}</div>}
    {notice && <div className="sc-banner-ok" role="status">{notice}</div>}
    {editing && <form className="sc-card sc-exp-form" onSubmit={saveItem}>
      <label className="sc-field">
        <span>主题 <small>{editing.topic.length} / 60</small></span>
        <input required maxLength={60} data-testid="global-exp-topic" placeholder="例如：默认回答格式"
          value={editing.topic} onChange={e=>setEditing({...editing,topic:e.target.value})}/>
      </label>
      <label className="sc-field">
        <span>内容（单行通用建议，勿含项目路径、账号或凭据） <small>{editing.body.length} / 400</small></span>
        <input required maxLength={400} data-testid="global-exp-body" placeholder="例如：回答代码问题时先给出核心原因，再列出修改建议和验证命令。"
          value={editing.body} onChange={e=>setEditing({...editing,body:e.target.value})}/>
      </label>
      <div className="sc-exp-form-actions">
        <button type="button" className="subtle small-button" onClick={()=>setEditing(null)}>取消</button>
        <button type="submit" className="primary small-button" data-testid="global-exp-save" disabled={saving}>{saving?'保存中…':'保存经验'}</button>
      </div>
    </form>}
    <div className="sc-card">
      {loading?<div className="sc-empty">正在读取全局经验…</div>:
        !items.length?<div className="sc-empty">暂无全局通用经验。点击右上角「新增全局经验」或从项目交付中提升。</div>:
        items.map(item=><div className="sc-row sc-exp-row" key={item.id}>
          <div className="sc-row-text">
            <div className="sc-exp-title">
              <strong>{item.topic}</strong>
              <span className={'sc-tag'+(item.manual?'':' promoted')}>{item.manual?'手动':'项目提升'}</span>
              <small>v{item.version}</small>
            </div>
            <p className="sc-exp-body">{item.body}</p>
          </div>
          <div className="sc-exp-actions">
            {item.manual && <button type="button" className="subtle small-button" disabled={saving||Boolean(editing)}
              onClick={()=>setEditing({id:item.id,topic:item.topic,body:item.body})}>编辑</button>}
            <button type="button" className="subtle small-button sc-danger-text" disabled={saving}
              onClick={()=>removeItem(item.id)}>删除</button>
          </div>
        </div>)}
    </div>
  </section>;
}

export default function SettingsCenter({
  api,
  appearance,
  onAppearanceChange,
  closeBehavior='tray',
  onCloseBehavior,
  savingClose,
  sendShortcut='enter',
  onSendShortcut,
  savingShortcut,
  waves=true,
  onWavesChange,
  startupPreference,
  onStartupChange,
  nightPower,
  version,
  userDataDir,
  databasePath,
  executablePath,
  projects=[],
  onOpenProject,
  onAddProject,
  rolesView,
  toolsView,
  onOpenDataDir,
  archivedTeamCount=0,
  archivedFreeCount=0,
  onOpenArchivedTeam,
  onOpenArchivedFree,
  onClearArchived,
  initialSection='appearance',
}) {
  const [section,setSection]=useState(initialSection);
  const [query,setQuery]=useState('');
  const [agentDraft,setAgentDraft]=useState(()=>storageRead(GLOBAL_AGENT_DRAFT_STORAGE_KEY));
  useEffect(()=>{
    const timer=setTimeout(()=>{
      if(agentDraft===null) storageRemove(GLOBAL_AGENT_DRAFT_STORAGE_KEY);
      else storageWrite(GLOBAL_AGENT_DRAFT_STORAGE_KEY,agentDraft);
    },300);
    return ()=>clearTimeout(timer);
  },[agentDraft]);
  const q=query.trim().toLowerCase();

  const filteredGroups=useMemo(()=>{
    if(!q) return NAV_GROUPS;
    return NAV_GROUPS.map(group=>({
      ...group,
      items:group.items.filter(item=>(item.label+' '+item.keywords).toLowerCase().includes(q)),
    })).filter(group=>group.items.length>0);
  },[q]);

  const filteredProjects=useMemo(()=>{
    const list=projects.filter(g=>g.path);
    if(!q) return list;
    return list.filter(g=>(g.name+' '+g.path).toLowerCase().includes(q));
  },[projects,q]);

  return <div className="sc-layout">
    <aside className="sc-nav" aria-label="设置分类">
      <div className="sc-search">
        <Icon name="search" size={14}/>
        <input type="search" value={query} placeholder="搜索设置" aria-label="搜索设置"
          data-testid="settings-search" onChange={e=>setQuery(e.target.value)}/>
      </div>
      <div className="sc-nav-scroll">
        {filteredGroups.map(group=><div className="sc-nav-group" key={group.id}>
          <div className="sc-nav-label">{group.label}</div>
          {group.items.map(item=><button key={item.id} type="button"
            className={'sc-nav-item'+(section===item.id?' active':'')}
            aria-current={section===item.id?'page':undefined}
            data-testid={'settings-nav-'+item.id}
            onClick={()=>setSection(item.id)}>
            <Icon name={item.icon} size={16}/><span>{item.label}</span>
            {item.id==='agent' && agentDraft!==null && <span className="sc-unsaved-dot" title="有未保存的修改" aria-label="有未保存的修改"/>}
          </button>)}
        </div>)}
        {(filteredProjects.length>0 || !q) && <div className="sc-nav-group">
          <div className="sc-nav-label">项目</div>
          {filteredProjects.map(g=><button key={g.key} type="button" className="sc-nav-item"
            title={g.path} onClick={()=>onOpenProject?.(g)}>
            <Icon name="folder" size={15}/><span>{g.name}</span>
          </button>)}
          {!q && onAddProject && <button type="button" className="sc-nav-item sc-nav-add" onClick={onAddProject}>
            <Icon name="plus" size={15}/><span>添加项目</span>
          </button>}
        </div>}
        {q && !filteredGroups.length && !filteredProjects.length && <div className="sc-nav-empty">没有匹配的设置项</div>}
      </div>
    </aside>
    <div className="sc-content">
      {section==='appearance' && <div className="sc-appearance-wrap">
        <Appearance appearance={appearance} onChange={onAppearanceChange}/>
        <div className="sc-appearance-extra">
          <div className="sc-card">
            <div className="sc-row">
              <div className="sc-row-text">
                <strong>点阵波浪背景</strong>
                <small>在团队新对话和自由对话首页展示动态点阵波浪，进入对话后转为柔和静态背景。</small>
              </div>
              <Switch label="点阵波浪背景" testId="settings-waves-toggle" checked={waves} onChange={onWavesChange}/>
            </div>
          </div>
        </div>
      </div>}

      {section==='general' && <section className="sc-section" data-testid="settings-general-section">
        <header className="sc-header">
          <h2>常规</h2>
          <p>配置输入框快捷键、窗口关闭行为与工作台运行选项。</p>
        </header>
        <div className="sc-subhead"><h3>输入框</h3></div>
        <div className="sc-card">
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>发送消息</strong>
              <small>选择在团队协作和自由对话输入框中发送消息的按键。</small>
            </div>
            <Segmented value={sendShortcut} label="发送消息快捷键" testId="send-shortcut"
              disabled={savingShortcut||!onSendShortcut} onChange={onSendShortcut}
              options={[{value:'enter',label:'Enter'},{value:'ctrl+enter',label:'Ctrl+Enter'}]}/>
          </div>
        </div>
        <div className="sc-subhead"><h3>应用程序</h3></div>
        <div className="sc-card">
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>关闭窗口时</strong>
              <small>{closeBehavior==='tray'?'点击托盘雪花图标恢复窗口，右键托盘可退出。':'空闲时直接退出，有任务运行时仍隐藏到托盘。'}</small>
            </div>
            <Segmented value={closeBehavior} label="关闭窗口行为" testId="general-close-behavior"
              disabled={savingClose||!onCloseBehavior} onChange={onCloseBehavior}
              options={[{value:'tray',label:'隐藏到托盘'},{value:'quit',label:'退出程序'}]}/>
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>开机自动启动</strong>
              <small>{startupPreference?.supported?'随 Windows 登录自动启动工作台。':'仅在正式打包的 Windows 安装/便携位置可用。'}</small>
            </div>
            <Switch label="开机自动启动" checked={Boolean(startupPreference?.enabled)}
              disabled={!startupPreference?.supported||!onStartupChange}
              onChange={enabled=>onStartupChange?.(enabled)}/>
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>夜间防休眠</strong>
              <small>{nightPower?.active?'当前已开启接电保持运行。':'可在「自动化」页为长期目标临时开启接电保持运行。'}</small>
            </div>
            <span className={'sc-tag'+(nightPower?.active?'':' muted')}>{nightPower?.active?'运行中':'按需开启'}</span>
          </div>
        </div>
      </section>}

      {section==='shortcuts' && <section className="sc-section" data-testid="settings-shortcuts-section">
        <header className="sc-header">
          <h2>快捷键</h2>
          <p>工作台常用键盘操作一览。</p>
        </header>
        <div className="sc-card">
          {[
            ['发送消息',sendShortcut==='ctrl+enter'?'Ctrl + Enter':'Enter'],
            ['换行',sendShortcut==='ctrl+enter'?'Enter':'Shift + Enter'],
            ['新建对话','Ctrl + N'],
            ['搜索历史','Ctrl + K'],
            ['侧栏搜索','/'],
            ['打开设置','Ctrl + ,'],
            ['返回 / 关闭弹层','Esc'],
          ].map(([label,keys])=><div className="sc-row" key={label}>
            <div className="sc-row-text"><strong>{label}</strong></div>
            <kbd className="sc-kbd">{keys}</kbd>
          </div>)}
        </div>
      </section>}

      {section==='agent' && <GlobalAgentSection api={api} onOpenDataDir={onOpenDataDir} draft={agentDraft} onDraftChange={setAgentDraft}/>}
      {section==='memory' && <GlobalMemorySection api={api} userDataDir={userDataDir} databasePath={databasePath} onOpenDataDir={onOpenDataDir}/>}
      {section==='roles' && <div className="sc-embedded">{rolesView}</div>}
      {section==='tools' && <div className="sc-embedded">{toolsView}</div>}

      {section==='data' && <section className="sc-section" data-testid="settings-data-section">
        <header className="sc-header">
          <h2>数据与目录</h2>
          <p>所有对话、经验、设置和跨账号隔离目录均保存在本机，可随时备份或打开查看。</p>
        </header>
        <div className="sc-card">
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>工作台版本</strong>
              <small>AgentDeck {version||'—'} · Windows</small>
            </div>
            {onOpenDataDir && <button type="button" className="subtle small-button" data-testid="open-data-dir" onClick={onOpenDataDir}>
              <Icon name="folder" size={14}/>打开数据目录
            </button>}
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>数据目录</strong>
              <small className="sc-mono">{userDataDir||'—'}</small>
            </div>
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>数据库文件（含团队任务、自由对话、四层经验）</strong>
              <small className="sc-mono">{databasePath || (userDataDir?userDataDir+'\\workspace.sqlite':'—')}</small>
            </div>
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>全局指令文件</strong>
              <small className="sc-mono">{userDataDir?userDataDir+'\\AGENT.md':'—'}</small>
            </div>
          </div>
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>程序路径</strong>
              <small className="sc-mono">{executablePath||'—'}</small>
            </div>
          </div>
        </div>
        <div className="sc-subhead"><h3>已归档对话</h3></div>
        <div className="sc-card" data-testid="settings-archived-card">
          <div className="sc-row">
            <div className="sc-row-text">
              <strong>归档统计</strong>
              <small>团队协作 {archivedTeamCount} 条 · 自由对话 {archivedFreeCount} 条（归档保留完整内容，可在历史搜索中查找）。</small>
            </div>
            <div className="sc-exp-actions">
              {onOpenArchivedTeam && <button type="button" className="subtle small-button" data-testid="settings-open-archived-team" onClick={onOpenArchivedTeam}>查看团队归档</button>}
              {onOpenArchivedFree && <button type="button" className="subtle small-button" data-testid="settings-open-archived-free" onClick={onOpenArchivedFree}>查看自由归档</button>}
              {onClearArchived && (archivedTeamCount+archivedFreeCount>0) && <button type="button" className="subtle small-button sc-danger-text" data-testid="settings-clear-archived" onClick={onClearArchived}>清空已归档</button>}
            </div>
          </div>
        </div>
      </section>}
    </div>
  </div>;
}
