import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './components.jsx';

export const CLI_INSTALL_GUIDES = {
  codex: {
    id: 'codex',
    name: 'Codex CLI',
    summary: 'OpenAI 官方编程 CLI · 支持读写、模型组与运行中即时补充',
    command: 'npm i -g @openai/codex',
    commandLabel: '复制安装命令',
    hint: '安装后在终端执行 codex login，或在工具卡片点击「打开登录」。',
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

export default function CliOnboardingCard({onOpenTools, onRefreshTools, pending=false}) {
  const items = [CLI_INSTALL_GUIDES.codex, CLI_INSTALL_GUIDES['claude-code'], CLI_INSTALL_GUIDES.antigravity];
  return <section className="cli-onboarding-card" data-testid="cli-onboarding-card" aria-label="连接你的第一个 AI 编程工具">
    <div className="cli-onboarding-head">
      <strong>连接你的第一个 AI 编程工具</strong>
      <p>AgentDeck 直接复用你本机已安装并登录的官方 CLI，无需额外中转付费。任选其一完成安装和登录后即可开始协作。</p>
    </div>
    <div className="cli-onboarding-list">
      {items.map(item => <div key={item.id} className="cli-onboarding-item">
        <div className="cli-onboarding-meta">
          <b>{item.name}</b>
          <code className="cli-onboarding-code">{item.command}</code>
          <small>{item.hint}</small>
        </div>
        <CopyCommandButton command={item.command} label={item.commandLabel} testId={'copy-cli-cmd-' + item.id}/>
      </div>)}
    </div>
    <div className="cli-onboarding-actions">
      {onOpenTools && <button type="button" className="primary small-button" data-testid="onboarding-open-tools" onClick={onOpenTools}>
        <Icon name="plug" size={14}/><span>前往工具连接</span>
      </button>}
      {onRefreshTools && <button type="button" className="subtle small-button" data-testid="onboarding-refresh-tools" disabled={pending} onClick={onRefreshTools}>
        <Icon name="retry" size={14}/><span>重新检测 CLI</span>
      </button>}
    </div>
  </section>;
}
