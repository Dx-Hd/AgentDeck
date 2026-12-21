import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './components.jsx';
import ModelIcon from './studio/ModelIcon.jsx';
import {onboardingStep,onboardingTools} from './cli-onboarding.mjs';

export const CLI_INSTALL_GUIDES = {
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    summary: 'OpenAI 官方编程 CLI · 支持读写、模型组与运行中即时补充',
    command: 'npm i -g @openai/codex',
    commandLabel: '复制安装命令',
    hint: '安装后在终端执行 codex login，或重新检测后点击「打开登录」。',
  },
  antigravity: {
    id: 'antigravity',
    name: 'Antigravity CLI',
    summary: 'Google 官方编程 CLI · 支持多账号管理与项目读写',
    command: 'agy login',
    commandLabel: '复制登录命令',
    hint: '安装 Antigravity 后在终端执行 agy login，或点击「选择 CLI 文件」指定 agy.exe。',
  },
  'claude-code': {
    id: 'claude-code',
    name: 'Claude Code',
    summary: 'Anthropic 官方编程 CLI · 支持原生安装器与 npm 全局安装自动识别',
    command: 'npm i -g @anthropic-ai/claude-code',
    commandLabel: '复制安装命令',
    hint: '安装并登录后点击「重新检测 CLI」或「自动检测并接入」，兼容原生 claude.exe 与 npm 全局安装。',
  },
};

export function CopyCommandButton({command, label='复制命令', testId}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  async function copy() {
    if (!command) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(command);
      else if (window.agentDeck?.copyDelivery) await window.agentDeck.copyDelivery(command);
      else return;
    } catch {
      try {
        if (!window.agentDeck?.copyDelivery) return;
        await window.agentDeck.copyDelivery(command);
      } catch {
        return;
      }
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  }
  return <button type="button" className="subtle small-button cli-copy-cmd" data-testid={testId} onClick={copy}>
    <Icon name={copied ? 'check' : 'terminal'} size={13}/>
    <span>{copied ? '已复制' : label}</span>
  </button>;
}

export default function CliOnboardingCard({tools, onOpenTools, onRefreshTools, onLoginTool, pending=false}) {
  const [selected,setSelected]=useState('');
  const {id,state,detail,canLogin}=onboardingStep(tools,selected);
  const guide=CLI_INSTALL_GUIDES[id];
  const checking=state==='detecting';
  const login=state==='login' && Boolean(onLoginTool);
  if(state==='ready') return null;
  return <section className="cli-onboarding-card" data-testid="cli-onboarding-card" data-state={state} aria-label="连接你的第一个 AI 编程工具">
    <div className="cli-onboarding-head">
      <strong role="status">{checking?'正在检测本机的 AI 编程工具…':'连接一个 AI 编程工具即可开始'}</strong>
    </div>
    {!checking && <>
      <div className="cli-onboarding-list" role="group" aria-label="选择要连接的工具">
        {onboardingTools.map(key=><button type="button" key={key} data-testid={'onboarding-select-'+key}
          aria-pressed={id===key} onClick={()=>setSelected(key)}>
          <ModelIcon provider={key} size={15}/>{CLI_INSTALL_GUIDES[key].name}
        </button>)}
      </div>
      <div className="cli-onboarding-item" aria-live="polite">
        {state==='missing'?<>
          <div className="cli-onboarding-meta">
            <b>{id==='antigravity'?'安装 Antigravity 后，在终端执行登录命令':'未检测到 '+guide.name+'，在终端执行安装命令'}</b>
            <code className="cli-onboarding-code">{guide.command}</code>
            <small>{id==='antigravity'?'请确保终端能找到 agy，或在工具设置中选择 agy.exe。':guide.hint}</small>
          </div>
          <CopyCommandButton key={id} command={guide.command} label={guide.commandLabel} testId={'copy-cli-cmd-'+id}/>
        </>:<div className="cli-onboarding-meta">
          <b>{guide.name}{login?' 待登录，完成官方登录后重新检测':' 已检测到，请检查连接设置'}</b>
          {detail && <small>{detail}</small>}
        </div>}
      </div>
    </>}
    <div className="cli-onboarding-actions">
      {canLogin && onLoginTool && <button type="button" className={(login?'primary':'subtle')+' small-button'}
        data-testid="onboarding-login" disabled={pending} onClick={()=>onLoginTool(id)}>
        <Icon name="open" size={14}/>打开登录
      </button>}
      {onRefreshTools && <button type="button" className={(state==='missing'?'primary':'subtle')+' small-button'}
        data-testid="onboarding-refresh-tools" disabled={pending} onClick={onRefreshTools}>
        <Icon name="retry" size={14}/><span>{pending?'正在检测…':'重新检测 CLI'}</span>
      </button>}
      {onOpenTools && <button type="button" className={(state==='configure'?'primary':'subtle')+' small-button'} data-testid="onboarding-open-tools" onClick={onOpenTools}>
        <Icon name="plug" size={14}/><span>工具连接设置</span>
      </button>}
    </div>
  </section>;
}
