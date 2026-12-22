# AgentDeck Windows

**Windows 上的多 AI 编程团队工作台**：把你本机已登录的 Codex、Antigravity、Claude Code 等官方 CLI 组成「开发 + 独立审查 + 自动验证」的协作团队，改动先进隔离草稿或通过测试验证后再交付，自带订阅、零额外中转加价。

---

## 核心能力

- **运行体验与反馈**：在工作台启动或连接本地网页项目，使用嵌入页面或独立窗口查看当前效果，带着页面位置把反馈写回原任务草稿。
- **可选的智能验收**：在项目团队中启用后，由独立测试工程师先核对项目测试，再交审查员复核。需要可用的 Codex，网页实测还需要本机 Chrome，启用后会增加模型调用。
- **自带订阅，跨工具协作**：直接调用本机官方 CLI 登录态，支持多账号额度看板、模型组策略与额度不足自动接力。
- **多职位分工与独立互审**：内置项目经理、交互设计师、开发工程师、审查员等职位，支持 `@职位` 点名、「开发后审查」、工作台自动跑测试后再交由另一模型独立只读复核。
- **隔离草稿与工作区安全**：支持并行试改多套互斥方案、网页选区局部试改、具名文件保护与 Diff 核对后原子写回，采纳后仍可一键对照撤销。
- **自由对话转开发**。讨论成熟后，点击「转为开发任务」，核对完整项目路径、任务目标、权限与验收条件，再确认派发。未发送的追问留在原对话，只有点「用作任务目标」才会带入。
- **统一指令与技能体系**：支持跨 CLI 统一注入全局 `AGENT.md`、项目根目录 `AGENTS.md`、四层团队经验与标准 `SKILL.md` 技能规范（多源只读复用、职位绑定、输入框选择器与 `/skill` 触发）；会话统一支持归档、6 秒撤销、二次确认彻底删除与 `Ctrl+K` 全文搜索。
- **简洁分层首屏**：全新安装默认聚焦核心协作流程，「多设备与跨机交接」「跨夜持续目标与防休眠」收纳在「设置 → 常规 → 高级 / 实验室功能」，老用户升级自动保留原开关状态。

---

## 3 步快速开始

### 1. 安装并登录至少一个 AI 编程 CLI

AgentDeck 不内置第三方付费中转网关，安装并登录以下任意工具即可开始（只装其中一家也能直接运行团队协作与官方示例）：

| 工具 | 常见安装 / 获取方式 | 登录验证 |
| --- | --- | --- |
| **Codex CLI**（OpenAI） | `npm i -g @openai/codex`（或安装 Windows 官方应用） | `codex login` |
| **Antigravity CLI**（Google） | 安装官方客户端并确认 `agy` 在系统 `PATH` 中 | `agy login` |
| **Claude Code**（Anthropic） | 官方原生安装器或 `npm i -g @anthropic-ai/claude-code` | 启动自动识别，支持「一键连接」与内置 `auth login` |

### 2. 启动工作台并确认工具就绪

- **便携版用户**：从 GitHub Releases 下载 `AgentDeck-Windows-<version>-portable.zip` 及同目录 `.sha256` 校验文件，校验后解压运行 `AgentDeck.exe`：
  ```powershell
  Get-FileHash .\AgentDeck-Windows-<version>-portable.zip -Algorithm SHA256
  Get-Content .\AgentDeck-Windows-<version>-portable.zip.sha256
  ```
- **源码运行**：安装 **Node.js 24.5+** 后在仓库根目录执行 `npm ci` 与 `npm start`。
- 观察右上角工具状态徽章；若显示未就绪，可在首页引导卡或左侧「工具连接」一键打开登录、重新检测或指定 CLI 路径。

### 3. 5 分钟跑通第一轮任务

- **单模型快聊**：切换到顶部「自由对话」，可直接纯文本问答，也可关联本地项目文件夹进行只读分析或修改文件并预览 Git Diff。
- 在「团队协作」首屏点「试用示例」，核对输入框里的分工、权限和测试安排后发送。也可点「打开自己的项目」，选择只读分析、开发后审查或自动分工。原有的 `@开发工程师` 和 `@快速开发后审查` 仍可用。
- 项目团队配置了审查前运行 `npm run test:review` 时，可在「快速开发后审查」勾选「优先本地汇总」。勾选仅对本轮生效。开发、组合测试和独立审查通过且回执完整时，工作台直接列出测试统计、回执编号、已记录文件和两份原文，省去一次经理模型调用。未勾选、指定经理要求、带有验收条件或补充、返工、证据不足等情况仍按原流程处理。

---

## 本地开发与构建

在 Windows 上使用 **Node.js 24.5 或更高版本**，在仓库根目录运行：

```powershell
npm ci
npm run check
npm start
npm test
npm run package:win
```

常用脚本说明：

- `npm run dev:ui`：开发模式生成 sourcemap 并监听重建界面资源。
- `npm run check`：执行清单校验、核心与脚本语法检查、主进程与界面打包演练及 CSS 令牌回归检查。
- `npm test`：并行运行全部 Node 单元测试（`desktop/tests/*.test.cjs` 与 `desktop/sample/search.test.cjs`）。
- `npm run test:windows-ui` / `npm run test:review`：运行真实 Electron 窗口回归套件 / 全量组合回归。
- `npm run package:win`：构建 Windows 便携版，默认输出到 `release/Windows`。
- `npm run clean:artifacts -- --dry-run`：预览可回收的本地历史测试证据与旧调试产物。

<details>
<summary>多显示器与不抢焦点 Windows UI 回归参数（维护者参考）</summary>

在 AgentDeck 内打开本项目的一轮任务，可在右侧「验证」或项目团队审查前测试中选择 `test:review`（依次运行 `npm test` 与 `npm run test:windows-ui`）或 `test:windows-ui`。

多屏测试时，可将 `AGENTDECK_UI_TEST_DISPLAY_ID` 设为目标 Electron 显示器 ID，并将 `AGENTDECK_UI_TEST_PRESERVE_FOCUS` 设为 `1`，使测试窗口位于该屏且不抢占前台焦点。不激活模式下默认分两组并行运行；可另设 `AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES=2`（三组并行）或 `3`（四组并行）；如需验证原生系统焦点，可设 `AGENTDECK_UI_TEST_NATIVE_FOCUS=1`（保持串行）。
</details>

---

## 深入文档

- [Windows 完整使用与开发说明](desktop/README.md)
- [接入其他 CLI 与自定义适配器协议](desktop/CLI-ADAPTERS.md)
- [版本记录](desktop/CHANGELOG.md)
- [发布前核对与回退清单](desktop/RELEASE-CHECKLIST.md)
- [分阶段开发计划与验收标准](desktop/DEVELOPMENT-PLAN.md) · [历史阶段进度记录](desktop/DEVELOPMENT-PROGRESS.md)
- [双机交接](desktop/RELAY-FIELD.md) · [手机现场](desktop/MOBILE-FIELD.md) · [GitHub 事件](desktop/PUBLIC-EVENT-TEST.md) · [跨夜运行](desktop/OVERNIGHT-TEST.md)
- [核心性能](desktop/PERFORMANCE.md) · [Windows 实窗性能](desktop/PERFORMANCE-ELECTRON.md)
