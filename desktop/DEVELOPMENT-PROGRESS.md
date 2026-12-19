# AgentDeck Windows 持续开发记录

当前按[阶段 14–17 发布计划](DEVELOPMENT-PLAN.md#阶段-1417--正式发布)推进。时间采用北京时间。恢复工作时，先读本页，核对实际工作树、未提交差异、测试输出和源码指纹。历史回执、模拟执行、真实窗口、实体设备和正式发布分别记录。

## 当前工作

### 2026 年 12 月 18 日 12:50 · 发布后本地增强版，反重力双账号

本地包 `Windows-2.5.236-accounts-verify`，未更新公开版。证据目录 `.agentdeck-overview-test/agy-native/`。

- 真实账号前次验收见 `dual-1149/verified-parallel.json` 和 `dual-1149/verified-switch.json`。两个职位分别使用不同账号并行收到正确回执，运行中切换和跨账号续接均被阻止。隔离工作台可从 A 切至 B 再返回 A。
- 本轮在右侧副屏 2515218738 使用隔离数据库和模拟账号，见 `restart.log` 和 `auto-resume.log`。重启保留默认账号和职位绑定。B 受限时不显示 A 的百分比。模拟 B 恢复后分别通过手动刷新、模拟超过五分钟后触发可见性事件，均显示四个额度窗口，验证提示消失。切回 A 并解除绑定成功。两轮均无窗口焦点事件。
- 日常库只读核对，账号配置与本地切包前备份一致，两个账号、默认 local、无固定职位绑定、六个会话。保留登录。B 的真实额度仍待验，前次官方 CLI 返回 403，见 `dual-1149/quota-support.txt`。待正常刷新取得 B 的有效额度后，再比对官方输出与副屏隔离工作台的账号、额度和重置时间，复核双向切换。模拟结果不能作为放行依据。

### 2026 年 12 月 18 日 · 第十七阶段完成

[GitHub 正式版 v2.5.236](https://github.com/Dx-Hd/AgentDeck/releases/tag/v2.5.236) 已于北京时间 08:46 发布并核实为 Latest。main 与附注标签均指向提交 b9b176b6467d3f400d77e7af465e23ad7826f353。发布分支 50193447252 和主线 50194422311 的 Windows CI 均通过。

仅上传 AgentDeck-Windows-2.5.236.zip 和对应的 .sha256。匿名回下载两份附件与导出物一致，ZIP 的 SHA-256 为 862f6e07e4f9e42717e52ef90278a50a4692fee512b817ff606ec8131d876b63。282 份文件逐一匹配。下载版在右侧副屏 2515218738 可见启动，焦点事件 0，正常退出，数据库完整。中文路径解压、页面、标准功能开关及外观检查通过，未创建会话。包内版本记录保留候选字样，发布页已说明。回执见导出目录 RC-2.5.236-71adc16f1524/release-verification.json 和本地 .agentdeck-overview-test/rc236-1655/publish/。

### 2026 年 12 月 18 日 07:21 · 第十六阶段通过，进入第十七阶段

本轮证据根目录 `.agentdeck-overview-test/rc236-1655/`。五项 --check 全通过，overnight-summary.json 中 allVerified、sourceIntact、zipIntact 均为 true。原始日志及回执归档 overnight-20261218.zip，SHA-256 `1eb305bf860e6aa5934a8cf1000ea88e45b352aee921ef0b131290763c9b3f1e`。三项实窗使用右侧副屏 2515218738 和标准入口，两项无窗使用隔离测试配置，模型调用均为模拟。

- 持续目标经过 50,208,182 ms，模拟调用 7 次，测试先失败再通过，保留人工确认，未采纳。
- 00:15、06:35 定时恢复验证两次，首次进程按设计退出 73，恢复后未重复派发中断项。
- 工作台 00:02 执行，00:12 截止，07:05:01 重开读回，模拟调用 4 次，草稿未采纳。
- 驻留 71/71 次，工作集峰值 397,128 KiB，句柄计数保持 2。接电 73 次中间采样、80/80 条记录，07:20 自动解除，数据库完整，无调用和项目变动。显示探针曾报告 ShaderCache 读取错误，三份屏幕定位及实窗回执齐全。
- 远端 main 6f4b5d2，版本 2.5.235。本地与远端未见 v2.5.236 标签。将 candidate.patch 在隔离索引从该主线重放，379 项变更、无删除，604 个文件与受测候选逐字节一致，git diff --cached --check 通过。树对象 `031247fb837b67f6cd3728331ba1cab795b445c3`，尚未创建提交。源码指纹 71adc16f1524 和导出 ZIP 摘要未变。
- 导出目录内 overnight-verification.json 与 RELEASE-NOTES-2.5.236.md 为验收摘要和发布文案。候选包内版本记录仍标明候选未发布。未改包。正式提交、推送、打标签及公开发布待授权，远端 CI、附件回下载和启动待实际发布流程验证。

## 12 月 17 日工作记录

2026-12-17 17:07，2.5.236 源码候选已完成标准功能与本机回归。见[发布清单](RELEASE-CHECKLIST.md)。本机证据目录为 `.agentdeck-overview-test/rc236-1655/`，下文以此为根。不要在候选中修改、重建或安装依赖，跨夜复核依赖启动时的同一份文件。

### 阶段 14–16 · 本机候选 71adc16f1524

- 14 标准授权。修改 `desktop/main.cts` 和 `core/workbench-features.cjs`，打包入口固定标准开关。源码隔离运行显式列出试验功能。补充功能、手机、便携版启动与副屏保护用例。专项 312 项、显示器 14 项通过。实窗覆盖公开 PR 显式订阅、项目变更后拒绝旧授权、模拟 iPhone 断线恢复和撤权清屏。账号自动同步、Android 增强、多手机独立授权保持关闭。打包入口待实际 EXE 验证。
- 15 升级与可靠性。`tests/upgrade-release.cjs` 对 2.5.235 主线隔离库升级后另存新库，旧程序只打开升级前备份的副本。17 项通过，含数据库完整性、旧授权拦截、恢复的只读权限、原始答复和交付凭据、无新增并行写入。见 candidate-upgrade.log。未演练整机还原。
- 15 性能。`tests/bench-store-runtime.cjs` 首次对照因两个版本号不同导致摘要不等。修订后分别绑定 package.json 版本，保留原始摘要和字节数，仅从跨版内容比较剔除顶层版本号，同版继续逐字节核对。500 条历史各 5 次迁移与重开，首个数据响应中位 144.45 → 14.72 ms，进程 RSS 中位 141.4 → 61.9 MiB，保存及关闭合计 303.27 → 83.60 ms。最后一次保存中位 25.56 → 53.88 ms，候选最慢 513.49 ms。分段复测候选 44.6–53.9 ms，其中提交 31.2–38.5 ms。首次峰值原因未证实，保留原样本。详见 runtime.json、phases.json。96 轮流式更新 10 次两版均传输 8,018 字节。对比 adq16-side1 的中断恢复五组均通过，见 recovery.json。
- 15 长对话实窗。17:09，副屏 2515218738，96 轮，5 组交替运行并重开，conversation.json 为 measured。早期基线缺 thread_stream_v1 表，见 prepare.err，改用 adq16-side1（A）与候选（B），均为 2.5.236。首屏中位 1113.6 → 1164.1 ms，切换中位 121.75 → 136.60 ms，输入中位 29.5 → 29.4 ms，输入 P95 为 71.3 → 69.8 ms。完成后总工作集中位 752236 → 732996 KiB。首屏和切换偏慢，未据单轮对照判定因果。
- 16 主线整合。远端 main 为 6f4b5d2b4764416eabbadca5f87696ff15742713。独立索引重放 candidate.patch 与 candidate/ 的 604 份公开文件清单相符，379 项差异，无主线文件删除。排除本机计划、日志和设备记录，另写公开核对清单。CI、图标和 Windows 进程管理 EXE 及源码与主线相同。依赖版本、许可来源与文档链接见 audit.py 和 manifest.json。npm ci 成功，rcedit 5.0.2 有停维提示。未变更锁定版本。
- 16 本机回归。npm run build、npm run test:review 均退出 0，Node 2261/2261，Windows UI 18/18，外观专项 1/1。主屏 520668454，右侧副屏 2515218738，启用不激活模式。review.log 的 58 条显示记录均在副屏范围内。前后源码指纹 `71adc16f15244e902e400199a0fb1fa2a05b408b56b927cd2a8c136f8b0d1588`，见 before.txt、after.txt、review.log、appearance.log。
- 16 跨夜。17:03 启动持续目标和定时恢复两组。仅本机一次性后台进程计划 19:00、19:01、19:02 分别启动工作台、驻留、接电测试，窗口启动前复核右侧副屏。各脚本结束后由 night.cjs 执行 --check。检查 night.ndjson、night-*.log 及各 .check 原文。电脑或进程退出不会自动重启。仅启动或等待不算通过。
- 16 实体设备。候选复查旧单机 iPhone 回执为 historical，双机旧回执 sourceMatches=false。见 iphone-previous.log、relay-previous.log。需同版重新实测，未开启现场监听。17 阶段仍待完整验收和独立授权。

### 12 月 17 日 17:18 · 第 16 阶段本地实包

用户已授权本地打包。本轮输出在 `D:\Codex\exports\AgentDeck\RC-2.5.236-71adc16f1524`，证据在本轮根目录的 portable/，包括 smoke.json、visible.json、upgrade.log 和 same-version-upgrade.log。原 Windows-2.5.236 是 12 月 15 日的不同构建，保持原状。未替换快捷方式或日常数据，未提交、推送或发布。

- 候选 604 份源码清单复核通过，打包前后回归指纹相同。npm run package:win 使用新目录，EXE 文件及产品版本均为 2.5.236。Electron 45.5.0，随附许可、说明、图标和进程管理程序核对通过。
- ZIP 159,689,199 字节，SHA-256 `862f6e07e4f9e42717e52ef90278a50a4692fee512b817ff606ec8131d876b63`。实包脚本在中文临时目录解压，282 个文件逐一核对通过。以独立配置后台启动，强制传入试验环境变量仍保持标准能力，六个功能页、外观、并行输入区及正常退出通过。导出副本再逐文件比对 ZIP 通过。
- 五次可见启动运行原始 EXE，启动前通过本机调试接口加载测试窗口隔离夹具，只控制副屏和焦点。候选首启、候选重开、2.5.235 建库、候选升级、旧版从升级前副本恢复均位于 2515218738，焦点事件 0，退出码 0，库完整，没有创建对话。两种 CLI 可用，本轮未派发模型任务。观察到外观随重开保留，回退后读取原设置。
- 合成业务数据另用打包目录的核心模块验证。主线 2.5.235 升级回退 17 项通过，12 月 15 日本机 2.5.236 升级回退 16 项通过。后者已具备目录授权，没有触发旧授权补审分支。仅覆盖当前 Windows 电脑的隔离环境。
- 已核对双机传送清单 145 份输入。Tailscale 本机在运行，对端一台 Windows 在线，iOS 离线。未发起配对或传输，须持机人参与。跨夜两组运行中、三组待启动，未签收。

### 12 月 17 日 18:12 · 候选真机复验

- iPhone Safari 标准配置。首轮 0ce9de19 未观察到有效超时，已撤权并关闭，保留 incomplete。第二轮 2a7cae1a 经候选 --check-iphone 退出 0，10 项通过，sourceStatus=current，iphoneProtocol=passed。读取暂缓后 11,766 ms 断开，恢复读取 200，撤权后旧请求 401，重复提交 0。用户确认恢复读取和撤权。原始 physical=unverified，未独立核实手机画面或实断网。记录见 iphone1808/check.json，原件在 candidate/.agentdeck-overview-test/progress8/mobile-field/。正文摘要 7f272047306a1916064884b3c88d1cf39861b1954e8c591219e17d9d4e8e8ae1。
- 双机控制页已在右侧副屏开启，见 relay1812/panel.log。等待接收机操作，两端回执须另用候选 check-project 核对。

### 12 月 17 日 18:16 · 2.5.236 候选双机通过

双端 18:13–18:14 经 Tailscale 完成接管交还及拒收两轮，接收端取回 145 份输入。候选执行 `node desktop/scripts/verify-relay-field.cjs check-project <source.json> <target.json>` 退出 0。复算结果与 result.json 一致。批次 905A37F284E071F2，标准配置，sourceMatches=true，projectProtocol=passed，4 份交接包，来源 9 次和接收 6 次写锁检查，各核对项目授权 3 次、重开核心 2 次。接收端断开通道后模拟续做 1 次，重开后重送交还包时未重派。第二次拒收后来源核验回执并恢复写入。采用模拟模型，未重启系统或断开物理网络。

- 双端签名原件与结果已按 SHA-256 复核，归档在本轮证据根目录 relay-905A37F284E071F2/。校验输出为 relay1812/check-project.log。仅在右侧副屏显示本机控制页，操作者输入期间有焦点记录。未观测对方物理屏幕位置。
- 标准候选 604 文件清单和导出 ZIP 摘要复核一致，远端 main 仍为 6f4b5d2，未查到 v2.5.236 标签。导出目录新增 field-verification.json。release-notes-draft.md 保留为本机草稿。
- 当前两组无窗跨夜运行，三组副屏任务计划在 19:00–19:02 启动。night.cjs 各项结束后复核，summarize-night.cjs 每分钟汇总至 overnight-summary.json。仅五项均验证且候选源码和 ZIP 保持一致才会写入 allVerified=true。2026-12-18 07:35 后未完成的组标为超时。汇总进程不提交、不发布，机器重启后不会自动恢复。

### 先前的费用核对

2026-12-17 16:39，用户确认 OpenAI 支出金额与预期约 0.46 USD 一致，本轮对账结束。两轮授权均已使用，不得重发。源码 928ea507da39 已通过 2,260 项 Node、18 套 Windows 窗口和 16 项升级验证。真实逐笔封顶适配器待验，物理断电暂停，正式项目未提交、推送、打包或发布。

## 接手时的基线与原始计划

| 工作包 | 接手时的文件和证据 | 接手时待办，执行结果见下文 |
| --- | --- | --- |
| 接手 | 分支 `agentdeck/reviewer-fallback-and-results`，HEAD `df8d48fdc5b95ce850f24184e42bd94e3e75b070`。已有 120 个修改、129 个未跟踪项目文件，另有编译缓存。读取并索引 416 个项目文件，6,296,853 字节。396 份 JS、TS、JSX、TSX 和 CSS 文件通过 esbuild 语法解析，结合模块分工检查调用链及原有测试。 | 工作树基线清单在 `.agentdeck-overview-test/progress8/before.json`，只用于本机对照。不要基于 HEAD 覆盖协作者现状。 |
| 原始回执 | `node desktop/scripts/test-windows-ui.mjs --fingerprint` 输出 `9dbb95178c476d773993ffb6c9186090e89c629e541d1784dde6b0dbd0c877b4`。复核阶段 7 批次 `06055690de`、`11c6ee65458e`、`7b2d4276e41a`、`mxmql2mh` 的原始 JSON SHA-256，与计划所列一致。 | 这些证据只对应旧隔离场景。Windows 主屏在左，副屏起点为 (2560,7)。新窗口用例由脚本复核显示器 ID 并采用不激活模式。 |
| 规划 | 更新 `desktop/DEVELOPMENT-PLAN.md`，新增本页。每包列明功能、接口、依赖、验收和回退。 | 每个重要工作包完成后更新本页。 |
| 8.1–8.4 | 主进程、`TaskRelay`、`RelayLock`、传输和 UI 计划复用原加密包与冻结流程。发现跨项目报告输出、未完成文件事务、暂停后未核验清单等缺口。 | 接入定向直传、落库去重、暂停、目标路径保护和故障恢复。保留手动回退。 |
| 9.1–9.3 | 原账号试验中“仅回复”误判可定位至共享权限判断。另发现无额度配置下暂停竞态。性能基线使用当前未提交快照。 | 修复并核对窗口预览、实际派发和恢复次数，测量前后实际数据。 |

## 工作包记录

下面的本机日志路径相对于 `.agentdeck-overview-test/progress8/`。开发并行时，窗口使用从当前工作树逐文件复制且指纹一致的冻结快照，运行前后再比对指纹。所有窗口使用实机副屏 3263914300 和不激活模式，未测试切换系统前台焦点。

| 工作包 | 实施和证据 | 结果及限制 |
| --- | --- | --- |
| 8.1–8.3 | `main.cts`、`ui/src.jsx`、`DeviceControl.jsx`、`TaskRelay.jsx`、`RelayConnection.jsx`、`device-control.css`，`core/relay-workbench.cjs`、`relay-context.cjs`、`task-relay.cjs`、`engine.cjs`。新增定向直传入口，模型停止后才能预览。传递来源步骤、补充、验收摘要及裁剪提示，按本机指令收紧权限。 | `npm run build` 通过。日常入口可查看协作，新增迁移沿用隔离限制。直传 UI、暂停与中断需专项。 |
| 8.2 | `core/relay-transfer.cjs`、`relay-transfer-wire.cjs`、`tests/relay-transfer.test.cjs`。定向授权、双向密文、持久收件、丢回执重发。 | 子 Agent 回报 11/11。修复接管后未清收件的崩溃窗口和大包校验栈溢出。真实 TCP 回环、模拟设备身份，非实体双机。 |
| 8.4 | `core/relay-files*.cjs`、`relay-lock.cjs`、`proposal-workspace.cjs`、`parallel-{jobs,workspaces}.cjs`、`manifest-intake.cjs`、`delivery-record.cjs`、`automation-overview-summary.cjs`。增加暂存区漂移、采纳事务和实际输出位置检查。 | `node --test` 覆盖 task-relay、relay-files、automation-delivery-record、delivery-record、automation-overview-summary 五套，54/54，退出 0，见 `first.log`。 |
| 9.1–9.2 | `core/permission-policy.cjs`、`automations.cjs`、`codex-provider.cjs`、`engine.cjs`、`run-context.cjs`、`run-recovery.cjs`、`tests/*-reliability.test.cjs`、`smoke-dispatch-access-ui.cjs`。补齐暂停、授权、目录复查、权限拒绝和草稿上下文。 | 子 Agent 在修复前复现仅回复误判、10 个调度反例和权限拒绝错误，修复后 12 个文件 257/257，模拟模型。 |
| 8、9 实窗 | `node desktop/scripts/test-windows-ui.mjs --suite smoke-dispatch-access-ui.cjs` 首次在输入区未就绪时脚本异常，第二次具名禁改的“禁止二次委派”期望错误。等待实际输入框并增加具名保护断言。原始记录 `adq8-ui1.log`、`adq8-ui2.log`。 | 重新冻结指纹 `560472cc7e6d1b117db2120ddee1cab8fa4971e74b4b68ac4cba5e0b89af3ad1`。派发专项 1/1，核对真实预览及文件写入。相同命令指定 `smoke-composer-order-ui.cjs` 1/1，含手动双隔离窗口交接、重启拒写和交还。均退出 0，见 `adq8-ui3.log`、`adq8-ui3-relay.log`。 |

### 12:21–12:45 的开发与验收

| 工作包 | 实施和证据 | 结果及限制 |
| --- | --- | --- |
| 8.3–8.4 | 新增 `core/relay-authorization.cjs`、`relay-journal.cjs`、`tests/relay-workbench.test.cjs` 和 `tests/fixtures/relay-interruption.cjs`。确认前与发送时分别核验权限，SQLite 记录暂存文件身份。实际测试子进程在移走原文件、建立链接、清理前退出，再重开库，查 `PRAGMA integrity_check`。 | `node --test desktop/tests/relay-workbench.test.cjs desktop/tests/task-relay.test.cjs desktop/tests/relay-files.test.cjs desktop/tests/relay-transfer.test.cjs` 34/34，见 `handoff1.log`。再补暂停收尾阻止续轮、停止中断待确认、断开/拒收回退，前两文件 14/14，见 `handoff2.log`。非物理断电。 |
| 8.2 窗口 | 新增 `tests/fixtures/relay-transfer-ui.cjs`，从派发套件启动两个额外的隔离 Electron 窗口。首次未进入 Electron 主模块，改用明确启动参数。第二次发现 Electron 会在脚本加载前建目录，把空目录前置断言移到启动前，启动后检查真实路径及数据库、WAL 和 SHM 不存在。 | `adq8-ui4.log`、`adq8-ui5.log` 失败。修正后 `adq8-ui6.log` 定向 1/1，指纹 `78f7df75a881950a2ecaaf5c72cb9a6eb376d5290dae54ce3758aa245b620b51`。双方各一次模拟工具，真实窗口通过回环 TCP 完成配对、暂停、接收、指纹核对、续做及交还，未手动传文件。 |
| 8 完整回归 | `npm run test:review`，指纹 `07c6d243e13f46580f52cd599b884ad8067e06ba565617258d4d03c81d05cab7`。并行时窗口启动 3 套失败、2 套中断。设置 `AGENTDECK_REVIEW_SERIAL_PHASES=1` 后，剩余两套本机 CLI 交付超时。 | `adq8-all1.log`、`adq8-serial1.log` 分别为 Node 1157/1157、窗口 13/18 和 16/18，均退出 1。冻结目录通过联接复用 Electron，`core/cli-bridge.cjs` 改为比较双方规范路径。仅替换此文件，指纹 `8e442e02cb720e2c8d62e83835b950bb03098cc1b784ad488c4347fde10fc94c`，手动和自动交付记录窗口定向各 1/1，`adq8-cli-*.log`。完整串行复验见 `adq8-serial2.log`，启动时未判通过。 |
| 8 审查 | 另一位 Agent 复查后加固 `relay-lock` 对改名目录身份的检查、`relay-files` 的目录身份绑定、`relay-context` 凭据过滤及 `relay-authorization` 的实际 CLI 身份。 | 新增防改名和敏感信息反例后重验。未完成的准备目录存在无法证明归属的文件时保留并停写。 |
| 9.3 | 六模块实际测量见 [性能记录](PERFORMANCE.md)，投影优化后单次全量保存仍慢。新增 `core/thread-storage.cjs`、`tests/thread-storage.test.cjs`，在 Store、Engine、启动恢复、历史搜索和投影中加入版本化摘要、流式落库与恢复。 | 旧库、竞争与重开。首轮 `storage1.log` 66/67，发现搜索读接口不兼容，恢复 `.get()` 后存储和索引 20/20。需测新旧启动和流式耗时，验证实窗。 |
| 10 | `core/model-{routing,limits,strategy*}.cjs`、`run-recovery`、`step-retry`、`engine`、`store`、`efficiency`，`main.cts` 和 preload，`ui/ModelGroups.jsx`、`ProjectModelsDialog.jsx`、`StepModelDecision.jsx`、`Conversation.jsx`、`project-team.css`。新增 `model-strategy.test.cjs`、扩展模型组窗口夹具。 | 子 Agent 定向 295/295。项目团队实窗 1/1，指纹 `85361703fd422e1b216ffa859f6d06cf377fd1135f1f83108e0799195b6c415c`，`adq10-ui1.log`。后续改动还需组合回归。历史至少 3 个可比样本，均衡至少两个维度。 |
| 11、13.3 | `core/experience-*`、`project-experience`、`planning` 与管理页，`core/device-*`、设备面板和浏览器、对应 Node 反例及实窗夹具。阶段 13.3 主进程支持按会话管理，异步操作落地前再查权限。 | 子 Agent 设备定向 61/61。新增跨项目通用经验和移动权限处于隔离验收，等待窗口与真机。 |

### 12:45–13:00 的回归、独立审查和修复

| 工作包 | 实施和证据 | 结果及限制 |
| --- | --- | --- |
| 8 组合回归 | 原失败版本仅改 CLI 比对路径的冻结快照 `8e442e02cb720e2c8d62e83835b950bb03098cc1b784ad488c4347fde10fc94c`，`adq8-serial2.log`。 | `AGENTDECK_REVIEW_SERIAL_PHASES=1 npm run test:review`，Node 1157/1157、Windows 18/18，退出 0。之后的新改动另核验。 |
| 8.4、9.2 | `relay-files-git`、`relay-workbench.test`、`power-lifecycle.cjs`、`power-lifecycle.test.cjs`，项目改名、工具替换、撤权、锁屏和休眠的两种通知顺序，UTF-8、UTF-16LE 凭据拒收。 | `handoff3.log` 56/57，发现转义 JSON 原文件有遗漏。补充转义引号后原失败项 1/1。电源事件注入，非系统真的休眠。 |
| 9.1、9.2 | 独立审查复现审批前写入、排队后撤权仍派发、旧自动化预留伪造以及长对话迟到覆盖。更新 `engine`、`store`、`automations`、`thread-storage`、`Conversation.jsx`，新增 `dispatch-recheck.test`，扩展 `thread-storage.test`。包括事务版本比较、计时器失败安全中断，读回并发版本后阻止旧任务重派。 | `guard1.log` 435/436，原普通对话中途开始的同事接力有快照约定。保留已发给上游的同事候选，项目移除和写权限撤销仍须拒绝。排队、工具连接中撤权和第二个 SQLite 连接改写、删除、退出等 `guard2.log` 21/21。含原接力和交接、恢复的 `guard3.log` 174/174。 |
| 9.3 | 新 `tests/bench-store-runtime.cjs`，冻结源码 `8fb3070b362dce36cc252ee5389d285cca9fef368e38093dec152b1b4cf89f43`，原始 `perf/runtime-final.json`。5 对交替新进程，首屏字节与完整长对话摘要一致，SQLite 检查均通过。 | 500 条对话重复打开至首屏 JSON 中位数 147.864 → 15.251 ms，RSS 158,793,728 → 73,768,960 字节。50 次 96 轮增量落库 23.969 → 0.570 ms。最终完整保存 28.191 → 50.868 ms，首次迁移单次首屏 168.935 → 203.240 ms，继续调查。均为 Node 进程。 |
| 9、10 提供方 | 子 Agent 收紧 `permission-policy` 的禁改、翻译、审批和暂缓分句，`run-recovery` 核对普通自动化预留。另一位修复 `codex-provider` 中默认隐藏模型付费、重复目录、部分正文与过期 turnId，Engine 阻止不明结果重派。 | 权限专项 4/4，旧恢复新增反例初版 2/7、修复后 7/7，显式恢复组合 15/15。Codex 本机 RPC 夹具 81/81，旧会话专项 57/57。均未调用真实付费模型。 |
| 11、13.3 | `adq9-stor1-ui.log`，冻结 `16a4b3157809638b208d0f131faafd1b111e9255a27913327da44c2f92178dab`，`smoke-composer-order-ui.cjs` 1/1。 | 真实窗口覆盖历史建议、任务记忆、确认提升到通用、删除和重载，移动 320/390/780 视口、续权、离线清屏和原授权重读，回环设备与本机确认。没有实体手机。 |
| 12.3a | `goal-workspace`、`project-commands`、`project-test-{script,local,observer}`、`planning`、`tests/{goal-project-types,project-test-types}.test.cjs`。 | 子 Agent 本机 Python 3.13.15 和 Go 1.27.4 可信项目，5/5 及 55/55。包含真实失败、零用例和全跳过、保护文件偏移及隔离副本。未创建系统级网络沙箱。 |
| 13.1、13.2 | `event-inbox`、`event-policy`、`git-delivery`、`github-checks`、`team-activity`、`BoardInsights`、`TaskBoard`、`main.cts`、`preload.cjs`、`ui/src.jsx`、看板夹具。暂停、锁屏、移除项目和退出撤销请求。 | `adq13-ui1.log` 静默入箱不刷新，空全局更新改成明确清空提醒。`adq13-ui2.log`，`30057bc2e3a5fa77c488b5a96a837ff1e31e2160c00a657ceebc7cfda1ffc5b0`，交付记录窗口 1/1，项目概览、过滤、自动入箱、暂停、关闭均通过。模拟 GitHub。 |

### 13:00–13:30 的组合回归、性能与长期目标

| 工作包 | 实施和证据 | 结果及限制 |
| --- | --- | --- |
| 9 完整回归 | `adq9-all1.log` 初版 1272/1276，窗口未执行。补齐旧版普通对话仅保留步骤授权的兼容，修正权限变化提示，收紧推荐证据归属，保留 `model-strategy.test.cjs` 原断言。中间测试 `guard4.log` 75/77 的不一致已修正。 | `adq9-all2.log` Node 1286/1286、实窗 16/18，退出 1。恢复测试以旧记录对象覆盖新版，发生正确的竞争拒绝。改为在当前对象模拟更新/恢复，并逐轮比对落库数据。经验夹具替换执行器后仍继承提交信号标识，改为标识实际执行函数。 |
| 9 修复复验 | `adq9-all3-recovery.log` 定向仍在另一处复现旧记录覆盖，补完全部旧记录恢复路径。经验窗口 `adq9-all3-composer.log` 1/1，恢复窗口 `adq9-all4-recovery.log` 1/1。 | 以 `adq9-all1` 为起点增量冻结的 `adq9-all4`，SHA-256 `e49a4e260c0e848d04a50dcb1da5cf38482cba0ba62bfcc2286733a216245864`。完整 `npm run test:review` 串行两阶段 **Node 1286/1286、Windows 窗口 18/18、跳过 0、退出 0**，`adq9-all4.log`。不涵盖之后开发的其他阶段和最新审查补丁。 |
| 9.3 优化 | `thread-storage.cjs` 增加 UTF-8 大行解码，兼容 UTF-16le。分段测量 `bench-store-runtime.cjs`、`bench-store-phases.cjs` 和 [性能记录](PERFORMANCE.md)。 | 正式 5 组旧库首屏 171.21 → 166.80 ms，重复首屏 146.16 → 14.19 ms，96 轮流式 22.55 → 0.57 ms，12 次保存加关闭 286.39 → 81.44 ms。最终整条保存 27.14 → 49.19 ms。主动检查点增加总时长，未保留，未改默认耐久性。 |
| 10、11 | `model-strategy-history`、`project-evidence-view` 等校验原项目、轮次、步骤和首验依据。Codex 默认、隐藏、重复与实际付费标记检查，旧 turn、嵌套线程 ID 和失败正文复验。经验目录绑定、已撤销引用的历史回声与来源校验，实际提交后才计数。 | 模拟 Codex 与存储 102/102、经验和性能 40/40。原始用户输入保留。删除后无法确定哪些文字属于旧经验时，后续上下文排除该段历史模型回复，保留文件变化和验证证据。继续修订候选实派限制及并发版本。 |
| 12.1–12.4 | `core/{goal-plan,goal-execution,goal-workspace,workflow-goal,goal-performance,goal-node-tests,project-commands,proposal-workspace,engine}.cjs`、主入口及 `Workflows`、`GoalEditor`、`GoalReports`。原配置不变。长期目标自建图、独立只读并行、隔离串行修改、预算、同项返工计数、重复版本暂停、强制真实基线复测与人工采纳。 | `goals1.log` 29/29。新增 `goal-long.test.cjs`、`fixtures/long-goal.cjs`。空测试文件被 Node 合成一次通过，`goals2.log` 15/17。增设逐用例事件清单，`goals3.log` 35/35。性能样本测的是测试进程耗时，单独预热。 |
| 12 独审 | 复现并补齐采纳途中撤权回滚、模型实报费用高于预留、非模型组每步查额度、已扣未发动作重开后不重复扣、迟到计费、模型身份漂移、取消与补证竞争、草稿额外改动和混合失败项不得覆盖已通过文件。 | `goals4.log` 66/66，`goals5.log` 85/85。合成项目真实 Node 测试，模型均为本地模拟。计时样本 723.57 / 730.84 / 735.07 → 120.07 / 130.33 / 139.15 ms 为构造延时的验证用例，不能当作产品性能提升。实窗和跨夜未计入。 |
| 13、现场准备 | `device-routing` 检查实际身份，`event-inbox` 二次复核 PR 与远程提交，统一面板、手机和效能的证据校验，子 Agent 报 144/144。新增 [双机](RELAY-FIELD.md)、[手机](MOBILE-FIELD.md) 及对应脚本和测试。 | 双机回环 4 包、15 次冻结，手机双模拟客户端 5/5。已交叉审查，继续加固演练工程身份、撤权记录和逐台权限。GitHub 插件可读仓库，GitHub 签名的 `D:\Codex\tools\gh\bin\gh.exe` 2.102.0 本机未登录且未加入 PATH，未使用其他应用凭据。 |

### 13:30–13:44 的窗口复验和第二轮审查

| 工作包 | 改动和验证 | 结果及限制 |
| --- | --- | --- |
| 12 窗口 | `tests/fixtures/goal-long-ui.cjs`，`adq12-ui1.log`，源码 `c30c157f08f075cfee2cee8cc85a92cad26a095efd150bae78d9c465fcd0b568`。 | `smoke-composer-order-ui.cjs` 1/1。实际设置 30 分钟、并行 2、5 轮、3 次返工、10 个动作，401 次被拒绝。两组共 8 次真实测试进程，展示结果、任务依赖、文件 SHA，未采纳。这里未实际等待 30 分钟。 |
| 8、9 | 核对 `task_relay` 索引与正文一致后才解除写锁或丢弃已消费密文，新增 `relay-consistency.test.cjs`。日常门禁保留已冻结交易的本机恢复、拒收、原包导出，禁止新接管和重新派发。存储竞争覆盖归档读、浅复制、深复制和删除重建，CLI 身份含二进制签名。 | `guard5.log` 154/154。子 Agent 交接门禁补丁 31/31。交叉复核普通双连接版本保护、排队工具替换各 4/4。新增冷摘要首次展开时项目和版本漂移反例待回归。 |
| 10 | 付费、权限、工作区、可用性和额度限制按目录、分页、别名、模型、思考档和实际会话合并，涉及 `{acp-models,antigravity-provider,codex-provider,cli-bridge,model-routing,model-limits}`。 | `pricing1.log` 115/115，另一组子 Agent 155/155。冻结 `29980e4877b1e5276ee4c06e7aed7809195a63f1db1439a1c2088223e92317db` 的 `adq10-all1.log` 完整 `npm run test:review`：Node 1408/1408，Windows 18/18，无跳过，总退出 0。未使用付费服务。 |
| 13 只读现场 | GitHub 插件确认仓库 `Dx-Hd/AgentDeck` 为公开。PR #1 头分支 `ci/verify-windows-actions`，提交 `959b2dca9088e0859f6a2353fbf8f2617c4dabbe`，本机分支一致。两项检查成功，0 普通评论、0 行内评论、0 开放 Issue。 | 非工作台原推送，无本机 gh 登录。增加 `event-public-pull.cjs` 和显式公开来源，绝不伪造推送记录。一次公开读取 HTTP 403，配额接口报告剩余 0，北京时间 14:19:32 重置，届时复查。 |
| 实验室 | `verify-relay-field*` 新增项目和库身份、侧文件拒绝、按合成清单清理，4/4。`verify-mobile-field*` 核对逐台动作、撤销后有效签名拒绝，8/8。 | 已集中询问真机配合及临时文件传输授权。没有新的双机或真机回执。旧代码与演练不同，真机前需用同版 CJS 再核对。 |

### 13:45–14:17 的独立验收

| 工作包 | 实施与结果 | 证据和后续 |
| --- | --- | --- |
| 11 组合回归 | `adq11-all1` 完整 `npm run test:review`，Node 1421/1421、Windows 实窗 18/18，无跳过，退出 0。 | 源码 `c7b435d3620c1d2ca8988967ec3645ccd978aa1cd261006f963125fe280e0523`，日志 `adq11-all1.log`。 |
| 9.3 实窗 | `tests/bench-electron-history.cjs` 和 [窗口测量](PERFORMANCE-ELECTRON.md)。500 条合成对话的 5 对独立实窗重开中位 992.934 → 897.987 ms，工作集总和 530532 → 442264 KiB。 | 初次处理旧库曾增加约 9 MiB。调整 `thread-storage.cjs`、`store.cjs` 首次读取的大段正文保留时间后重测 5 对，530844 → 456108 KiB，正文中位 1061.07 → 1073.41 ms。首次最慢值仍比基线慢。 |
| 12 金额 | `core/goal-cost.cjs`、`goal-plan.cjs`、`goal-execution.cjs`、`cli-bridge.cjs`、`engine.cjs`、`automations.cjs`、流程 UI 和试验入口。仅允许明确确认、约束单次硬上限且能返回同币种实耗的适配器使用非零费用。一次确认只允许一个目标，直接运行和保存规则共享同一凭证。 | `goal-billing1.log` 12/12、`goal-billing2.log` 140/140、`goal-billing3.log` 18/18，真实本地模拟 CLI 进程，未产生真实费用。 |
| 12 组合回归 | `adq12-all1` 完整 `npm run test:review`，Node 1444/1444、Windows 实窗 18/18，无跳过，退出 0。 | 源码 `892b77c10ea8741da6a5d5fcf542d063427d027a5444b70b52e5a0c892da989c`，日志 `adq12-all1.log`。不覆盖之后的现场脚本和浏览器修复。 |
| 12 跨夜 | `tests/soak-goal-overnight.cjs`、`fixtures/overnight-goal-{record,run}.cjs`。在 `adq-field2` 快照短测通过，退出码序列 [1,0]。14:09:31 开始 `--overnight`，首轮真实测试失败，已观察返工等待和 SQLite 完整。 | 进程会话 78694，日志 `%TEMP%/ad-goal-night-0VV7Zr`，夜测指纹 `2dc4cb368240934e20f40f38bcce96faf20ce437cc39bdbdb4aef09366c10c19`。12 月 15 日 03:30 取运行检查点，07:00 放行模拟返工，07:15 截止。用同一快照 `node desktop/tests/soak-goal-overnight.cjs --check <日志目录>` 核验。尚无跨夜结论。 |
| 13.3 首次 iPhone | 真实 Tailscale + Safari，`adq-field1` 原始记录 `mobile-e5293aae-5c38-4c75-b7af-54ca73355cba.json`，正文 SHA-256 `f38d80389f9f7d9efaead6f32ee531855b6322dc3156fdffe2b5ce969149bda1`。 | 首次摘要、报告、实际增 1 改 1、审批和决策各 1、续期后读取均有效。触发超时演练后未见读取，撤权后未见签名拒绝，`incomplete`，退出 1。通道已关，不补造记录。排查并发读匹配、后台恢复和限时清屏。 |
| 8 指定接收机 | `field-source-copy.cjs`、`field-pair-panel.cjs`、`verify-relay-field-target.cjs`、`field-pair-panel.test.cjs`。初版无人取回已关闭，改为一次启动，接收机本地核对、自动返回双签名记录。 | `adq-field3` 定向 3/3，TCP 回环 4 包 15 锁。实机服务会话 62512，回执 `%TEMP%/ad-pair-record-BIDa5W`，指纹 `e7f1ea46fd2915a48dec32f457eaedaef745787fdd0418adb46de4416a1fc83f`。接收页已在对端浏览器显示，尚未完成交接。 |

### 14:18–14:27 的实机与修复

| 工作包 | 经过及结论 | 证据 |
| --- | --- | --- |
| 8 真实双机第一次 | 用户在接收电脑启动协助模式，137 个文件逐个核验。两端通过 Tailscale 完成首次配对，核对共同指纹，收到首份加密包。目标浏览器提交本机确认时 HTTP 403，未接管。来源端终止，本轮没有双签名回执，不能标记通过。 | `adq-field3`，清单 SHA-256 `25a29775c4abae175dcb0de8b25619003e527407eb4d27589940d34887b43818`。当地终端的启动由用户操作，操作技能禁止远程操控终端。来源与接收机图形确认由主 Agent 操作。 |
| 8 真实表单修复 | 在 `tests/fixtures/field-pair-ui.cjs` 和 `smoke-dispatch-access-ui.cjs` 用真实浏览器表单复现来源丢失。核实 `no-referrer` 使本机表单失去所需来源，改为 `same-origin`，保留非同源 403，增加接收端先返回时等待来源端重开和完整性核对。 | `adq-fui1.log` 原样复现 403。修订版 `adq-field4.log.node` 7/7，`adq-field4.log` 副屏实窗 1/1。两端四次表单均发出同源请求且返回 303。准备换用本次修订复测。 |
| 13.1 公开 PR | `event-public-pull.cjs`、`event-inbox.cjs`、`event-policy.cjs` 和 `scripts/verify-public-pr.cjs`。子 Agent 的账号和公开路径模拟 89/89。实际 `node desktop/scripts/verify-public-pr.cjs --read https://github.com/Dx-Hd/AgentDeck/pull/1`，14:19:38 开始，8 次匿名只读请求返回 200，检查成功 2、失败 0。Issue 接口中的 1 条 PR 正确排除，评论与实际开放 Issue 均为 0。 | `public-live-1.json` 正文 SHA-256 `63ab2502bab20fd0487808e6fb4221314e3c15ec81e90f7b59cbfc16b04731d5`。真实内存 Store 和 EventInbox 的首个定时回调单次执行。无预览联网、账号访问、新任务、派发、提醒或 GitHub 写入。已停用并关闭，未验证接收真实失败或评论。 |
| 13.3 实验修复 | `device-bridge.cjs` 将每次请求的匿名 Symbol 与现场观测匹配，避免两次同设备读取混用。旧版重叠读取实测两个 401，修复后均为 200，旧请求取消后不影响新请求。`device-browser.cjs` 补缓存页恢复、限次重试、取消迟到保护、签名和解析共同限时。`device-mobile.cjs`、`device-decisions.cjs` 校验长期目标实际截止及性能回执。 | `mobile-stage1.log` 39/39，`mobile-stage2.log` 99/99。`adq-mui1.log` 实窗 1/1，`tests/fixtures/mobile-field-ui.cjs` 在真实 Electron 内使用模拟 Android 声明、回环签名连接。审批、决策、续期各 1，读取等待 12013 ms，清屏、自动恢复后撤权，原签名读被拒绝。无 Android 真机结论，iPhone 等待复验。 |
| 12 契约 | `CLI-ADAPTERS.md` 新增 `costControl`、`chargeLimit` 和 `confirmedCost` 示例，列明适配器硬上限义务、真实回执、异常中断和一次性确认。 | 本机使用合成金额，不据此声称第三方已正确计费。 |

### 14:28–14:50 的实机与组合回归

| 工作包 | 验收和变更 | 本机记录 |
| --- | --- | --- |
| 8 双机复验通过 | 14:30:59–14:32:32，批次 `BFD3BA264D8FD01D`。两台独立 Windows、Git 与 Node 运行时。自动直传、暂停、离线重开续做、交还、再移交拒收。两端重开各 2 次，核验 4 份密文、15 次冻结和 3+1 次模拟写入。受控通道已关闭。 | `relay-BFD3BA264D8FD01D/{source,target,result}.json`，原始摘要及复现见 [交接实测](RELAY-FIELD.md)。`adq-field4` 的 check 退出 0，源码 `7bb43481fda7f2987f4cc3e6d7f83c6c27de8b38c44f78340176cf8807bd3a31`。独审重算交叉签名、两台主机、16+14 个阶段和合成 Git 基线一致。14:35 当时工作树离线 check 退出 2，因其他模块变动，100 个已加载模块未变。此后另有改动，不能将冻结证据外推到当前整树、真实模型或系统重启。 |
| 13.3 窗口 | `adq-mui1.log` 的实窗专项通过，源码 `7d939ca62c5a38eb55df5078d7eb86d38fe98ddc0db9d8d42f046d1e9b533fbf`。长目标实际时长上限到点后，旧手机请求被拒绝；性能目标只展示已核对样本，变造后显示未验证。 | 14:33 后 iPhone 及 Android 未出现在工作台在线列表，已提示 iPhone 恢复时继续，暂无新回执。实测移动端只能用用户选定的现场真机。 |
| 13.1 窗口及限频 | `adq-bui1.log` 测试变量冲突，2、3 因未等全局 15 秒轮询间隔超时。另复现同项目 1 分钟 5 次用完时自动读取会误报远端网络错误。`event-inbox.cjs`、`event-policy.cjs` 按实际下次可用时间排队，单测 `events4.log` 91/91。 | 公开读取在没有工作台推送记录的另一项目验证。切项目会重置筛选，`adq-bui4.log` 未选择待确认，补明确操作。`adq-bui5.log` 1/1，副屏窗口确认错误仓库、未联网预览、更换链接失效、匿名模拟 8 次读取、Issue 入箱、无自动派发及账号访问。 |
| 13 整体 | `adq13-all1.log`，冻结 `6a332187455808c6fe1a057e2b213b17d8ad36c9d9333cf260796c13d5f63b8d`，初跑 1499/1507，窗口未启动。6 个真实子进程场景超过 6 秒，短时等待漏掉中间检查点，含 1 个父用例。两个文件原样单跑 `adq13-reproduce.log` 162/162。 | `package.json` 只给 Node 测试增加 `--test-concurrency=4`，所有用例、超时、判定和阶段顺序不变。`adq13-all2.log` 以原快照只更新 package.json，Node 1507/1507，无跳过。 |
| 9.3 继续优化 | `engine.cjs`、`store.cjs`、`thread-storage.cjs` 的普通长轮同步检查点复用增量记录，保留完整通知，标题、其他轮次或全量更新变化回退原写法。新增 `project-threads.cjs` 供验证、模型历史和收件箱按项目读取。 | `streamcheckpoint1.log` 17/17，含变更竞争、会话清空及丢失最终落盘。实际 Engine 基准夹具 `bench-engine-round.cjs` 自检长轮整存 6 → 2 次，短轮不变，待正式五对计时。 |
| 9.3 项目验证 | `project-verification.cjs` 为同次测试的清单、审查前验证和待复审证明只读取一次结束时工作区，在读取前后核对授权与任务。 | `tests/fixtures/project-verification-scan.cjs`、`workspace-performance.test.cjs`，`proofscan1.log` 13/13。真实 Node 测试，工作区在开始与结束时各校验一遍目录成员、每个文件内容与版本。取消、内容/要求/写入版本漂移不可冒充有效清单。 |

### 14:51–14:57 的实测

| 工作包 | 验收和变更 | 本机记录 |
| --- | --- | --- |
| 13 组合回归 | `adq13-all2.log` 结束，`npm run test:review` 退出 0。Node 1507/1507，实窗 18/18，无跳过。 | 前后指纹 `dc7c3593de8bca0effe124988287047d59320725f0a2af816f5ade22a163440b` 一致。下列性能优化在另一个快照，需要再做最终回归。 |
| 9.3 长对话 | `adq13-all2` 与 `adq9-core2` 五对实测。96 轮历史下保存合计中位 221.64 → 96.70 ms，末次全量写入 34.29 → 45.29 ms。短对话整轮略慢。 | `perf/engine-round-1.json`，两端通知、SQLite 内容重读、调用次数一致，见 [性能记录](PERFORMANCE.md)。 |
| 9.3 验收读取 | `tests/bench-verification-scan.cjs`，实际 Node 测试、复核前后工作区与清单签章，1,026 个文件 5 对。首次命令单参数误展开，未生成样本。纠正 PowerShell 调用后小样本自检及正式测量完成。 | `perf/proof-scan-1.json`，同一目录 20 个独立进程，复核前测试中位 1359.55 → 1020.83 ms，待复审测试 1362.44 → 1061.56 ms。 |

### 14:58–15:05 的进程中断和恢复检查

| 工作包 | 复现与修复 | 证据及待验 |
| --- | --- | --- |
| 8.4 进程退出 | `relay-workbench.test.cjs` 和 `fixtures/relay-send-interruption.cjs`。独立 Windows Node 进程在对端已确认但本地未记送达、接管已落库但未清收件、交还已停写但尚未发送、来源恢复完毕但未清收件的 4 个时点直接退出。真实回环、两套 SQLite 和 Git，设备与模型模拟。 | `relay-crash1.log` 1/1、`relay-crash2.log` 55/55。四次重开数据库完整，原包重发不重复入箱，接管和交还各一次，原任务及续做各派发一次，冻结期两端均拒绝写入，无关目录不受影响。不是物理断电或重启 Windows。 |
| 9.3 冷存储 | 独审在 `tests/thread-storage.test.cjs` 新增 7 项。旧轮普通测试日志、并行测试等待清理时的日志和依赖分别复现缺失。修订 `core/engine.cjs` 和 `thread-storage.cjs`，旧轮活跃、并行检查未结束或流式更新涉及其他轮时回退完整写入，仍发原有通知。 | 独审单文件 24/24，含跨项目不加载正文、旧 Map、目录变动、旧轮中断。优化后需用修订快照再计时。 |
| 9.2 电源事件 | `tests/observe-windows-power.cjs` 与 `fixtures/windows-power-observer.cjs`。初次自检未进入 Electron 引导，通过特定子进程参数接入并加截止保护。自检 4/4，`power1.log`、`power-self.log`，Windows Electron 45.5.0 模拟事件按序完成。 | `adq9-power1` 快照，15:04:14 左右开启无窗口被动监听，最长 985 分钟，会话 92623，`%TEMP%/ad-power-log-SvNl2I`。只记录首次通过的成对事件和检查结果，未控制系统锁屏或休眠。用原脚本 `--check <记录目录>` 复核。没有实测事件时保持未验证。 |

### 15:06–15:13 的计费与实窗复查

| 工作包 | 复现与处理 | 证据 |
| --- | --- | --- |
| 12.1 逐笔核对 | 独审用本地 Node CLI 模拟三笔 0.10 合计浮点尾差、七位小数误入已确认费用、同号重复相加，以及重开后模型步骤与动作费用不一致。首个模型已占用 0.15 预算，临时库同时降低预留和合计后原实现错误再派 0.15。另有费用高于预留时重开可采纳。 | `goal-cost.cjs`、`goal-plan.cjs`、`goal-execution.cjs` 和 `workflow-goal.cjs` 改为对照原授权、模型、尝试、动作号、单次上限及费用回执。重开及每次确认、继续、采纳均需核对。按币种和整数微单位合计，重复同号只计一次，冲突待核对。首次复验 `costledger1.log` 65/65，回执与正常恢复都覆盖。无真实模型或扣费。 |
| 12.4 实窗 | `GoalReports.jsx`、`tests/fixtures/goal-{long,metered}-ui.cjs`、`tests/smoke-composer-order-ui.cjs`、`scripts/test-windows-ui.mjs`。副屏真实工作台经本地注册的测试适配器执行两次只读调用。改价清空授权、预留不足拒绝、预留 0.4 与实报 0.3 USD 分开，变更在草稿区，无采纳。 | `adq12-meter1.log` 首次模拟交付缺少继承条件 getSearchView，触发返工时预算用尽而暂停。修正交付内容并加继承条件断言。`adq12-meter2.log` 实窗 1/1，退出 0，指纹 `5862e9b9d7f55efb4d7e221887f7514194c452276ab3fd7362ea80f9577fc38e`。之后新增预扣存疑提示及冲突反例，待最终窗口回归。 |

### 15:14–15:32 的回归、交接检查和文档

| 工作包 | 结论 | 本地证据 |
| --- | --- | --- |
| 9、12 计费追验 | `costledger2.log` 121/121，通过未设预算的分币种实报、零金额和微单位临界值、同号冲突、缺失回执、重开及正常人工复核。 | `tests/goal-cost.test.cjs`、`CLI-ADAPTERS.md`，复用旧目标版本，不释放已预留额度。 |
| 9.3 长对话复测 | `adq9-core3` 加入旧轮并行验证保护。长轮整轮中位 2611.96 → 2521.31 ms，末次保存仍慢。 | `perf/engine-round-2.json`，5 对记录和摘要见 [性能记录](PERFORMANCE.md)。 |
| 8.4 任务集合 | `task-relay.cjs`、`thread-storage.cjs`、`store.cjs`、`providers.cjs`、`device-hub.cjs`，新增版本核对，交接事务内再次核对，非本项目的冷历史不再全部常驻。`tests/thread-storage.test.cjs` 和 `cli-adapters.test.cjs`。 | `views-race-before.log` 3 个旧实现反例失败，新增、修改已展开行和删除均复现。`views-race-after.log` 5/5，`views-core.log` 137/137。含子目录、待采纳、外部任务和退出时序。此改动之后的实体双机尚无新回执。 |
| 9.3 面板 | `tests/bench-project-views.cjs` 交错 5 对，任务结果逐项一致。初版 `views-1.json`，修订版 `views-2.json` 首次打开中位 202.52 → 26.72 ms，JS 堆 48,898,424 → 9,963,848 字节。写入前核对变慢约 20 ms，保留全部检查。 | `adq9-core3` 与 `adq9-view2`，脚本及测量边界在性能记录。 |
| 8.1 日常入口 | `relay-workbench.cjs`、`task-relay.cjs`、`TaskRelay.jsx` 和 `device-control.css`。日常模式能在本机核对 Git 基线、增删改和排除项，无建连、身份创建或冻结。 | `preflight1.log` 1/1。实窗 `adq8-ready1.log` 漏算示例本地标记，增加保留该文件及排除 1 项的断言。`adq8-ready2.log` 1/1，副屏实窗、双窗回环及手机模拟，指纹 `ca82fac89bbfe80d831363b1e0e910338f05e972f2a0c21f4ce5bced7cf8e991`。 |
| 说明 | 更新 `README.md`、`MOBILE-FIELD.md`、`PERFORMANCE.md`、`CLI-ADAPTERS.md`。归档首次不完整手机记录，原件和副本 SHA-256 一致。 | 电源被动观察和实际跨夜任务运行中。用户无需为这些本机检查执行命令。 |

### 15:33–15:47 的标准配置和公开同步

| 工作包 | 变化和结果 | 复核入口 |
| --- | --- | --- |
| 日常配置边界 | `core/workbench-features.cjs`、`main.cts`、`TaskBoard.jsx`、`ui/src.jsx`、`relay-workbench.cjs`。迁移、经验、长期目标、自动同步、项目总览、移动增强独立配置。普通资料目录、别名、资料库和边车硬链接不能开启试验。 | `cap1.log` 2/2。先在 `adq11-local1` 快照仅打开本机经验和项目总览，标准模式专项 1/1。未改常用数据库。 |
| 组合回归一 | `feature-review-1.log` 指纹 `6d288d20781da34ea70d91e6ef7f99fc9fbc6d756f707929ff5d01736947c0f6`，Node 1544/1544，窗口 17/18，退出 1。交接面板出现超时。 | `adq11-local2.log` 延迟设备共享状态，确认按钮在加载完成前已可点。`DeviceControl.jsx` 初次读取期间禁用。`adq11-local3-dispatch-access-ui.log` 与 `adq11-local3-composer-order-ui.log` 各 1/1，未更改等待时限。 |
| 13.1 限流 | `public-live-2.json`，15:37 授权时匿名 GitHub 返回 403、remaining 0、reset 北京时间 16:19:48。账号和模型调用均 0，已关闭。修订 `event-public-pull.cjs`、`event-inbox.cjs`、`event-policy.cjs`、`BoardInsights.jsx`，对匿名 403/429、Retry-After 和最后一份成功额度统一按时间延迟。 | `public-limit1.log` 4 项反例失败，修正后 `public-limit2.log` 4/4，`public-limit4.log` 96/96。另测 SQLite 关闭重开、跨项目等候、反复点击无请求。只保存截止时间。 |
| 13.1 窗口 | `adq11-local3-delivery-record-ui.log` 实窗验证限流时间与不再发请求，随后因关闭设置仍显示旧错误而失败。清除已失效的通知，保留其他提醒和原断言。`adq11-local4-delivery-record-ui.log` 1/1。 | `adq11-local4` 指纹 `2e1049ef17c5bd20c795dc5e5ea5f8c730174591871af4ba0ea5675ed8eddf63`，标准配置仅试开本机经验与项目总览。`feature-review-2.log` 完整回归会话 65732。 |
| 13.1 两轮验证 | `scripts/verify-public-pr.cjs --watch` 以原设定的 15 分钟间隔核验两次，记录每轮待办数量、去重和通知，不保存原文。新增的模拟测试把同步回调误写为异步，修正夹具后 `public-watch3.log` 14/14。 | 尚未真实完成新版本两次读取。16:19:48 之后再用 `--watch https://github.com/Dx-Hd/AgentDeck/pull/1` 做匿名只读验收。限额、部分分页或源提交改变都不能算通过。 |

### 15:48–15:53 的验收与标准配置

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 11、13.2 日常模式源码 | `adq11-local4` 的 `npm run test:review` 退出 0，Node 1549/1549、Windows 副屏 18/18，跳过 0。真实窗口验证按范围管理经验、单独停用通用引用、项目总览、浏览器基础模式，以及后台拒绝未经开放的自动同步。 | `feature-review-2.log` 和 `adq11-local4-delivery-record-ui.log`，主进程与界面、核心、构建源逐文件比对。15:51 将 `core/workbench-features.cjs` 的 experience、projectOverview 设为与该已测副本相同。整树余下差异仅进度文件、公开 PR 验收脚本和对应测试。未启动日常库、未发布。 |
| 9.3 首屏候选 | `ui/workspace-history.mjs`、`ui/src.jsx`、`tests/workspace-history-ui.test.cjs` 尝试合并侧栏与默认选择，仍按需读取正文。 | `start-thread1.log` 19/19，含更晚版本、删除、旧回复、空白新对话和用户抢先切换。开始相同数据 10 个真实窗口的对照，收益未确认。 |

### 15:54–16:09 的真实性和恢复复核

| 工作包 | 实际发现及处理结果 | 本机证据 |
| --- | --- | --- |
| 9.3 首屏对照 | 重开 500 条对话，5 对真实窗口。合并首次选择中位 898.10 → 904.43 ms，延后绘制屏外项 903.35 → 1000.79 ms。未保留这两项产品改动。 | `perf/launch-1.json`、`perf/render-2.json`。第一种候选及通过的测试保留在 `adq9-launch1`，第二种仅在 `adq9-render2` 改 CSS。恢复后与 `adq11-local4` 的产品源码逐文件相同。保留测量工具对已缓存帧的数字观测。 |
| 8.4 锁屏和休眠 | `relay-workbench.cjs`、`task-relay.cjs`、`relay-files.cjs`、`relay-files-transaction.cjs` 沿用同一代授权。文件扫描或续做准备中失效，则不得签发或启动。装入或交还时失效，回滚本机文件，保持冻结直至重新核对原包。 | `tests/relay-workbench.test.cjs`，`lifecycle-transfer1.log` 4 项实际复现，`lifecycle-transfer2.log` 4/4。是真实文件操作和模拟电源事件。 |
| 8.4 安装记录 | `relay-journal.cjs` 增加阶段更新、清理和恢复时的原文及摘要匹配，未占有的记录不能清除。切换写权时如存在未完成日志则拒绝。 | 第二个 SQLite 连接在准备、应用和清理时占用或替换安装记录。`recovery-claim1.log` 3 项复现，`recovery-claim2.log` 3/3，`relay-lock-review.log` 98/98。16:02 查询，指定 Windows 在线，iPhone 与 Android 均未列出。 |
| 12.3 真实用例 | `goal-node-tests.cjs`、`goal-workspace.cjs`、`project-test-observer.cjs`、`project-test-script.cjs`、`goal-performance.cjs`。空文件、TODO 和部分跳过即使退出码为 0 也不签发目标通过，维持真实日志与退出码，暂停补证。 | `mixed-tests1.log` 6 项失败后 `mixed-tests2.log` 6/6，含 Node、Python unittest 和 Go 真实测试进程。原用例没有删除、降级或跳过。 |
| 12.3 旧回执 | `delivery-criteria.cjs`、`project-evidence-view.cjs`、`workflow-goal.cjs`、`goal-execution.cjs` 为新回执绑定用例摘要及统计，重新核对旧回执。`tests/goal-long.test.cjs`、`tests/goal-project-types.test.cjs` 覆盖旧验收缺失和过期。 | `mixed-proof1.log` 5 种不一致均可错误采纳，修复后 `mixed-proof2.log` 1/1、`goalproof1.log` 151/151。继续复现文件写回中途证据改变，`mixed-proof3.log` 失败，补核验后 `mixed-proof4.log` 5/5。 |

### 16:10–16:16 的整体验收

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 8–13 综合 | `adq13-all3` 指纹 `7e016992e21124f0ea40260c8b6cd6fc7651afa95e2b269f55ca75c14fcaede1`，包括锁屏期间的授权复核、安装日志竞争、部分跳过与验收证据变更防护。 | `adq13-all3.log`，`npm run test:review` 退出 0，Node 1569/1569、Windows 副屏实窗 18/18，跳过 0。仅对应当时快照，现场设备单独记录。 |
| 12.4 新增跨进程时钟试验 | 新增 `tests/soak-scheduled-goal.cjs` 和 `tests/fixtures/scheduled-goal-station.cjs`。使用临时 AgentDeck 库内的两条合成输入，真实系统时钟和调度器，不注册操作系统任务。 | `adq12-wall1` 开始短时演练。16:16:01.207 实际发出模拟审查请求，退出 73，16:16:01.624 在另一进程确认旧任务暂停，不可重发。第二个定时点为 16:17。 |

### 16:17–16:27 的实测时钟与恢复

| 工作包 | 实际状态 | 证据与下一次检查 |
| --- | --- | --- |
| 12.4 两次真实定时 | `adq12-wall1` 16:17:02.453 短测正常结束。新增 `tests/fixtures/overnight-goal-files.cjs` 供两个试验共用，逐项核验临时文件身份、链接和内容，只清理登记文件。计划按北京时间明确排除当日第一项可能触发的时间，日志逐条关联摘要，核对经过时长。 | `overnight-files1.log` 3/3、`scheduled-goal-files1.log` 2/2。16:24:37 至 16:26:02 的 `adq12-wall2` 用三个工作进程，中途检查正确返回未结束 2，闭合后返回 0，代码 73 退出后的审查未重派，第二项真实 Node 测试先 1 后 0，未采纳。日志目录 `%TEMP%/ad-timed-check-tfNaTO`，原始摘要 `c1fdfdd69084f290226fdc07fd266127847561c341b5d38495c3e9f4a748d584`。另以只读副本验证截断、改时间、改结果、改时长、改报告、未闭合 6 例，见 `timed-negative.log`。 |
| 12.4 真正隔夜 | `adq12-wall3` 指纹 `c130f62c90b16dde8e55e9a4079821a129e28c7e907a4cd66fa3c34624a198f4`。16:26:18 计划验收已挂起，工具及运行核心指纹 `1b1c92e3f31e3efb8f018edc555588cc6d0cfd2208c799cf673aa720dd11b1f7`。同一快照另开实际目标跨夜测试，覆盖新增测试证据门槛，原任务仍保留。 | 会话 25949，`%TEMP%/ad-timed-check-VF25xU` 的 `trace.ndjson` 仅有 started、armed，12 月 15 日 00:15 和 06:35 到点，06:41 截止。会话 3480，`%TEMP%/ad-goal-night-cvsh6l` 的 `events.ndjson` 已到 waiting，指纹 `05d751355d7921ed0ec3e87b8aec92801c4e0ea127023d9e3029ab8057d19c5e`。原 78694 和新版均待 03:30 检查、07:00 返工。用各自原始快照的 `soak-scheduled-goal.cjs` 和 `soak-goal-overnight.cjs` 加 `--check` 核对。均为模拟模型、真实系统时间和临时数据库。 |
| 13.1 GitHub | 在上轮匿名限流复位后 16:19:56 启动 `verify-public-pr.cjs --watch`，只读当前仓库的同一公开 PR，使用真实计时器，禁用账号和派发。 | 会话 57053，待 `public-live-watch-1.json` 和 `.log`。等待期间不改其核心文件，未作两轮通过结论。 |

### 16:28–16:38 的双进程、GitHub 与费用复核

| 工作包 | 结果 | 证据及范围 |
| --- | --- | --- |
| 8、13 通道演练 | `adq12-wall3` 交接本机回环 4 包、15 次拒写，手机演练 9/9。 | `wall3-rehearse.log`、`wall3-mobile.log`。均为临时目录和模拟端，非新一轮实体设备。 |
| 8.4、9.2 续做竞争 | 新增 `tests/fixtures/relay-concurrent-action.cjs` 和 `relay-workbench.test.cjs` 用另一 Windows Node 进程在本机首次保存前先完成续做或交还。原实现第一种未拒绝，第二种保存多余任务。修订 `store.cjs` 和 `thread-storage.cjs`，首次续做在写事务内核实任务集合、接管状态和来源任务。 | `relay-concurrent1.log` 两种失败，`adq8-race1` 修正快照 `relay-concurrent2.log` 2/2、`relay-concurrent-review.log` 242/242。同步修订后对比整个快照，只有新增的费用测试不同。真实独立进程、SQLite 与临时 Git，非两台实体电脑。 |
| 13.1 定时读取通过 | 本仓库公开 PR 第 1 号，16:19:59.142–16:20:04.180 和 16:35:04.184–16:35:11.642，第二次启动晚于计划 4 ms。共 15 次匿名 GET 全部 200，每轮核对两项成功检查、两类评论和 Issue。无待办和通知，无账号调用、外部写入、派发或模型调用。已停用、关闭，临时库完整。 | `public-live-watch-1.{json,log}`，回执内容摘要 `ccf2d1533f77eb23af90f743e4c8d069881202eac3e423867633a66d645deaf7`，文件 `0aa61ba85e0cdf56053a4ef0211ecf33cb55b98c34615769c2b468e9270e6740`。两轮 0 失败、0 评论、0 开放 Issue，无法据此证明非空数据去重。读取代码指纹 `a115b3cd32e5643bd6f38620ea8a7e5b2f3c73f00b9cdf8d1e2ff06cad767402`，期间未变。之后合入续做事务修正。 |
| 10、12、13 历史费用 | 测试库单步实报原为 0.12，另存为 0.01 后目标报告已拒绝采纳，经济策略仍采样 0.01，项目总额误显 0.13。修改 `workflow-goal`、`goal-execution`、`model-strategy-history`、`efficiency`，复用目标约束、原始回执和逐笔核对。 | `goal-cost.test.cjs` 的 `cost-history1.log` 复现，`cost-history2.log` 通过步骤、动作、预留、缺失记录及恢复原账。改动 `BoardInsights.jsx` 并增加实窗核对，等待结果。只使用演练适配器。 |

### 16:39 的费用复验

- `cost-history3.log` 164/164，覆盖普通模型组和目标、项目及看板。新增 `intactGoal` 统一继续、写回、报告和历史统计的规则。预算与明细不符期间保留轮次，模型历史不采样，费用和首验不计为有效。
- `tests/smoke-composer-order-ui.cjs`、`tests/fixtures/goal-metered-ui.cjs` 在真实 Windows 副屏打开同一合成项目，先看到 0.3 USD，临时库仅改变预留合计，效能和项目总览均提示一轮待核对且不再展示金额。恢复原合计后显示 0.3 USD。模型使用本机测试适配器，原账不变，只有两次已授权的模拟调用，未采纳。`adq10-price1.log` 实窗 1/1，指纹 `201868fcca75176f91d65deb3a736c5142637e941b8015df113d9efaa0950b0a`。
- 同一实现的 `adq13-all4` 执行构建和整套回归。

### 16:40–16:50 的权限与全量复核

| 范围 | 结论 | 证据 |
| --- | --- | --- |
| 组合回归 | `adq13-all4`，构建通过，16:46 完成组合回归，Node 1574/1574、Windows 实窗 18/18，跳过 0，前后指纹 `201868fcca75176f91d65deb3a736c5142637e941b8015df113d9efaa0950b0a`。 | `adq13-all4.log` 总退出码 0，包括双进程争用、疑点费用排除、跨日日期和临时目录保护。以下权限变更发生在另一个工作树状态。 |
| 9.1 权限格式 | `core/permission-policy.cjs`、`tests/dispatch-reliability.test.cjs`、`tests/smoke-dispatch-access-ui.cjs`。补具体文件追加、替换和内容、最终 JSON 对象、文件路径及不要解释等。纯输出和等待批准的要求保持只读。明确文件限制、引用示例、外部来源和审查员权限不扩大。 | `reply-narrow1.log` 同时复现拒绝明确改动与给单纯输出写权限。修复后 `reply-narrow2.log` 2/2、`reply-narrow3.log` 195/195。补充批准和职位场景 `reply-narrow4.log` 失败、5 通过。`adq9-words1.log` 副屏实窗 1/1，包含预览与实际派发。 |
| 9.1 独立问句 | 继续查到「是否应该修改」「等审批通过后」和不指定输出格式的读文件请求误判，覆盖等用户同意、单纯咨询、明确读取后再编辑，以及修改界面里引用的文本。 | `reply-narrow6.log` 失败，7 仍漏掉交给用户确认，8 定向 7/7。扩展实窗并重新跑派发、交接和恢复相关验证。16:44 在线设备查询仍未发现手机。 |
| 进度与基线 | `OVERNIGHT-TEST.md` 补充跨进程和定时检查步骤，`README.md` 补权限、限流及费用核对说明。 | 对照最初逐文件副本与 `before.json`，416 份原件长度与摘要相符。16:44 当前 522 份，新增 106、变化 87、移除 0。此处只反映接手后的工作树差异。 |

### 16:51–17:03 的后台定时实窗

| 工作包 | 观察结果 | 记录 |
| --- | --- | --- |
| 9.1 权限 | 新增等审批、带问号咨询、单独读取和读取后明确编辑。实窗查看输入提示和实际派发，前两类开发与审查均只读，最后一类仅开发可写。 | `reply-narrow9.log` 394/394，`adq9-words2.log` 实窗 1/1，指纹 `4faa418ad74593d6ef6a232a152d7c63afffab9fd51cae43ef4570f3f1363bba`。 |
| 12.4 后台实窗 | 新增 `tests/soak-workbench-night.cjs`、`tests/fixtures/desktop-night-{proof,window}.cjs`、`tests/desktop-night.test.cjs`。第 1 次 Electron 找不到临时 appData，改为进程级隔离路径。第 2 次全新资料无预存流程，使用正式格式校验的独立模板。第 3 次实际测试退出 1，唯一允许修改的文件已通过原有文件条件，系统暂停，不越过原门槛。 | `adq12-window1.log`、`adq12-window2.log`、`adq12-window3-incomplete.json`。增加必需返回值核验，仍需函数名条件、真实 Node 测试、原文件不变。未调整产品返工限制。`deskclock1.log` 2/2。 |
| 实际后台与重开短测通过 | `adq12-window4` 16:59:39 保存规则并退出。17:01:00 在后台真实调度，模拟写入建议和审查各两次，真实测试退出 1→0，原函数名条件两轮都通过。17:01:04 再开副屏，查看实际报告后停用本条规则。一个对话一个轮次，采纳仍需人为决定，原文件不变。 | `%TEMP%/ad-night-window-VocGn5`，`--check` 返回 `quick-only`，末条摘要 `96e6d2f2589a8fc0dcaf24a422b88cc24d8c691d1d384bd1fa1a2e664ab22558`。保留 `night-desktop-quick/` 中 7 份逐文件核对副本，含 `report.md` 和 `report.png`。三次 Electron 各 4 个进程，末次工作集合计 398804、434172、457872 KiB。未验证通宵。 |
| 收尾限制 | 自动审批拒绝清理 3 个未通过的短测独立目录及上次未进入观察的空 Electron 配置，仅返回策略阻止。未执行递归清理，保留现场。 | `%TEMP%` 下 `ad-night-window-V0Lvkr`、`ad-night-window-xB4rD6`、`ad-night-window-c2d0ww`、`ad-power-log-DC5qXR`，复核总量约 25 MiB，不含日常库。 |
| 下一工作包 | 实窗显示每轮报告完整展开。当前项目所有目标在工作台一次性计算并传送，影响长历史使用。计划保留原报告接口，增加按页读取、时间和状态筛选及定位，验证窗口与资源数据。 | 本机短测截图和 Node 测量作为前项，真实跨夜窗口在最终受测快照上启动。 |

### 17:04–17:18 的报告分页和独立审查

| 工作包 | 观察与修复 | 证据 |
| --- | --- | --- |
| 12.4、13.2 报告 | 子 Agent 对照真实短测报告和截图，确认两条同名流程无法快速区分，首项测试过但审查中断时待办为空。发现原目标账目或审查失效后仍可能显示待采纳。补 `goal-report-page.cjs`、`workflow-goal.cjs`、`project-evidence-view.cjs`、`engine.cjs`、`task-board.cjs`、`team-activity.cjs` 和 `main.cts`，对齐看板、核验状态、手机摘要和导出报告。 | `goal-page1.log` 两种真实反例失败，加入规则快照名、时间、运行号、失败和缺证项原文及逐轮退出码后，`goal-page2.log` 4/4。费用异常或审查中断不能显示采纳操作。原数据未改写。 |
| 9.2 旧草稿 | 上述变更初次组合时发现两个旧草稿已验证的记录未被正确识别。一是独立草稿无持续目标审查步骤，二是精简看板通过原型继承对话 ID，复核时展开对象丢失该 ID。按实际记录类型区分，显式绑定原对话 ID，保留原权限和工作区核对。 | `goal-page3.log` 161/163、`goal-page4.log` 同两项失败。修复后 `goal-page5.log` 21/21，含真实进程、文件与性能回执。所有既有断言不变。 |
| 9.3 资源 | 子 Agent 新增 `bench-goal-overview.cjs`，先在 `adq12-window4` 自检。主 Agent 用 `adq12-reports1` 同一新版本的全量接口和分页接口各 5 次、100 和 500 条共 20 个独立进程实测。 | 500 条首次查询含序列化 15.59 → 3.40 ms，JSON 901001 → 9053 字节。全量摘要、首页与排序逐字段一致。模拟暂停工作量，非 Electron 绘制。见 `perf/report-pages1.json` 及 [性能数据](PERFORMANCE.md)。 |
| 12.4 桌面 | `GoalReports.jsx`、`goal-reports.css`、`goal-pages-ui.cjs`、`smoke-composer-order-ui.cjs`，每页 5 条，支持待处理、执行中、已结束、按日期、最近 24 小时及最近一夜。夜间按本机 20:00 至次日 08:00 显示，跨时段也计入，不影响预算或调度。 | `adq12-pages1.log` 副屏实窗 1/1，指纹 `750765d7048bc2937177b8d74f4a908131959c1a3627e1d4cef32b9668192a58`。6 条同名真实工作台任务使用模拟写入建议，均等待人工项，实测翻页、展开、筛选、无数据和编辑框不串页。 |
| 13.3 手机 | 独立 Agent 修改 `device-browser.cjs`、`device-mobile.cjs` 和对应测试。分开显示对话轮次和目标轮次，超过 8 条时才显示截断提示，缺项和未验证数字不再显示为已达标。 | 独立定向 7/7。主 Agent 的 `adq12-pages1` 真实桌面窗口配合回环浏览器已通过。无新增实体手机现场结论。 |

### 17:18–17:32 的报告与截止时间

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 12.4 后台报告 | `goal-page6.log` 230/230。按工作台时间 17:19 触发、失败返工后通过，再开副屏查看「最近 24 小时」，显示规则名、计划时间、运行号和待采纳状态。截图只来自独立副屏应用，原项目不变。 | `adq12-window5`，`%TEMP%/ad-night-window-cVkAXG` 的 7 份核对副本在 `night-desktop-pages/`。短测 `quick-only`，摘要 `79f2cabdd93a170b4d7b3bc34055c66f0caa16c727840942660361ab2a30b2c3`。 |
| 9.2 不完整记录 | `goal-plan.cjs`、`goal-execution.cjs`、`workflow-goal.cjs`、`goal-report-page.cjs`、`project-evidence-view.cjs`、`task-board.cjs`、`GoalReports.jsx` 和 `Conversation.jsx`，恢复时遇到不完整的持续目标不重派，显示待核对，保留同项目其余报告。 | `goal-malformed1.log` 首次读取直接异常。修复后 `goal-malformed2.log` 6 种缺失情况在临时库逐一重开，完整记录可查、异常记录不能继续或采纳，原记录不改。`goal-malformed3.log` 254/254，`adq12-pages2.log` 副屏实窗 1/1。 |
| 13.3 手机 | `device-browser.cjs`、`device-mobile-browser.test.cjs` 增加只在授权详情中的「最近一夜」本地筛选，时间按手机本地 20:00 至次日 08:00。未知开始时间仍可在默认的全部时段查看。筛选不新增网络请求、不重建输入框。 | 子 Agent 的上海时区内存 DOM 7/7、纽约夏令时 1/1。主 Agent 的 `tests/fixtures/device-ui.cjs` 在 Windows 真实回环浏览器核对对话和目标轮次、三种宽度、点选两个时段与零操作。未把桌面浏览器认作手机实测。 |
| 9.2、12.1 定时截止 | `core/automations.cjs`、`ui/Automations.jsx`、`automation-reliability.test.cjs`、`goal-pages-ui.cjs`。截止后禁止再调度或手动触发，保留已接受任务，尚未派发时复核时钟，不能把过期规则顺延。 | `goal-window1.log` 夹具答复条件字段有误，修正后 2 复现错误，3 定向 6/6，4 关联 143/143。`adq12-limit1.log` 副屏实测计时自动停用、过期后按钮禁用、未产生任务，退出 0。 |
| 9.2 规则竞争 | 旧保存请求覆盖新暂停、延迟的启用误开启替换规则、编辑项目或职位后旧请求仍会发送。保存中核对原规则和退出状态，持久标记修改前尚未送出的申请。仅改显示名称不撤销原请求。 | `rule-concurrent1.log` 真实反例，`rule-concurrent2.log` 10/10。继续做重开和竞争复验。 |

### 17:33–17:45 的规则派发与设备实窗

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 12.4 计时后台 | 17:33 实时触发，真实 Node 退出码 1、0，模拟执行器 4 次，重开副屏显示截止前没有其他触发机会，未采纳。只验证短流程。 | `adq12-window6`，`ad-night-window-BDwEqo` 的 7 件记录原样校验到 `night-desktop-limit/`，校验摘要 `dde54668c859852439da53b0819896ea680eddf991be6bb3d4da43ae29c8184a`。 |
| 9.2 并发时钟 | 两个独立 SQLite 客户端发生重复派发和旧规则覆盖暂停。修复 `store.cjs`、`automations.cjs`、`engine.cjs`，用同一写事务核对规则原文、任务集合与初次入队，派发前再核有效性。过期窗口暂停，显示重开提示。 | `automation-reliability.test.cjs` 覆盖预留、重开、暂停、同时解锁待发请求与批写回滚，`rules-writers1–4.log` 从失败到 6/6，`rules-writers5–6.log` 补执行器入口后的暂停，17/17。 |
| 9.2 目录锁定 | `rules-writers7.log` 379/380。调整待发判断时误将修改默认交付目录视作撤销本次手动交付。保留用户触发时的目录，定时交付的目录变化仍撤销未发送请求。 | `rule-folder1–2.log` 复现后定向 13/13。后续会验证物理目录变化。 |
| 13.3、9.2 实窗 | `adq9-rule1.log` 在切回全部时段超时。独立诊断 `adq9-mouse1` 记录恢复窗口后点击时仍为 780×360，下一轮切换失败。修改 `tests/fixtures/device-ui.cjs`，每次等待宽高实际生效并恢复，严格核对两处选中状态。 | `adq9-mouse2.log` 独立诊断副屏 10 次三种尺寸切换均通过，含 `goal-pages-ui.cjs` 的双连接冲突弹窗，数据库新名称保留且完整性为 ok，未激活主屏。诊断版实窗 1/1，待正式测试套件复验。 |

### 17:46–17:53 的同库授权与停用复核

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 9.2 并发重验 | 上一轮保留手动交付目录的修复在关联用例中复验。 | `rules-writers8.log` 380/380，无跳过。 |
| 9.2 规则与权限 | 独立审查指出旧编辑器可重新启用已暂停规则，定时改手动后旧请求仍发出，另一个工作台撤销职位后旧窗口仍派发，删除失败也会留下部分历史。主 Agent 在临时库复现。更新 `core/store.cjs`、`engine.cjs`、`automations.cjs`、`automation-recovery.cjs`、`main.cts`、`ui/Automations.jsx`，写入前检查原授权，派发前复核，规则和溢出历史原子保存。 | `automation-reliability.test.cjs`、`tests/fixtures/goal-pages-ui.cjs`。初测 `rules-auth1.log` 34/45，修复后 2 为 97/99，程序直接使用上次保存结果更改规则的两组旧用例不兼容。编辑版本只来自工作台快照，保存已有规则时主进程必须核对。3 为 99/99。标准副屏 `adq9-rule2.log` 1/1，正文保留、暂停未撤销、未新建任务，第二连接更新有效，手机宽高恢复后再点击。 |
| 9.2 交付位置 | 独立审查员在临时 Windows 目录和 SQLite 库复现初次保存、重开补写时误投。修正 `core/delivery-record.cjs` 和 `tests/automation-delivery-record.test.cjs`，绑定实际输出目录，恢复原位置后可重试。 | 独立测试从 18/21 到 21/21，主 Agent 在 `rules-auth3.log` 重新执行。 |
| 12.4 截止停用 | 独立审查发现仅凭界面标签无法证明次晨自动停用。强化 `fixtures/desktop-night-{proof,window}.cjs`、`desktop-night.test.cjs` 及 `OVERNIGHT-TEST.md`，次晨必须核对关闭后的数据库、单条历史、无待派发、夜间筛选和控件状态。 | `adq12-window7`，17:52 短测后台执行，实际 Node 退出码 1、0，4 次模拟调用，原项目未变。7 份记录在 `night-desktop-guard/`，摘要 `33f248dd8a418df1aa15cc330eb3a7e793fba57f9dc4a50235392ddade88b938`。短测收尾为 `quick-cleanup`，不能算作次晨自动停用。 |
| 9.2 多次启动 | `smoke-tray-active-work.cjs` 与 `fixtures/secondary-workbench.cjs` 在原进程运行一项、排队一项时，以同一配置再次启动真实 Electron。普通路径被原工作台接收，相同物理目录的 Windows 目录联接未产生唤起事件。 | `adq9-second1.log` 退出 1。第二进程未获得实例锁，无第二次写入证据。现核对 `main.cts` 在申请实例锁之前统一物理路径。 |

### 17:54–18:09 的整套回归、独立复核与实窗

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 9.2 重复启动 | `main.cts` 在申请单实例锁之前解析物理目录，SQLite 和工作台使用同一路径。原目录和 Windows 目录联接都唤起同一实例，在途任务和排队记录不变。 | `adq9-second2.log` 1/1，随后整套复验。 |
| 完整回归 | `adq13-all5`，17:54 构建并执行 `npm run test:review`，18:01:41 结束。1,630 项 Node、18 套 Windows 实窗全部通过，无跳过、取消或待做项。 | 源码指纹 `92f17f82c02de8622844f6c450c2b19fbdd33b2c4b26c4c8a273e0377d9e8230`，日志 `adq13-all5.log` 的 SHA-256 为 `df9811a6f987f4e60f1decd3b355c208049350b60b5af080ddff3a96ae5c647d`。以下变更另验。 |
| 8.1–8.4 交接预览 | `TaskRelay.jsx`、`relay-workbench.cjs`、`task-relay.cjs`、`main.cts`。迟到的取消与确认只处理原令牌，刷新、关闭、离开、重载、失联确认失败、五分钟到期均释放草稿。只有历史拒收回执时仍可以做只读检查。 | `relay-workbench.test.cjs` 的 `relay-clean1–4.log` 分别 0/3、3/3、4/5、5/5。到期边界采用模拟时钟。副屏 `adq11-global1.log` 1/1，`tests/fixtures/relay-ui.cjs` 实际等待在途任务结束并四种途径退出预览，检查成功且仅 1 次模拟执行。 |
| 8.2 目标设备 | `RelayConnection.jsx`、`device-network.cjs`、`relay-transfer.cjs`、`device-network.test.cjs` 仅对电脑直传允许在线 Windows，单独复核身份。手机浏览器入口保留。 | 独立测试 5/5。主 Agent 的 `tests/fixtures/relay-transfer-ui.cjs` 副屏两端验证同名 iOS、Android 和 Windows 选择、手机单独在线、实际回环 TCP 直传，`adq8-clean1.log` 1/1。 |
| 10.1 指标 | `model-strategy-history.cjs`、`project-evidence-view.cjs`、`efficiency.cjs`、`model-history-{receipts,time}.test.cjs`、`BoardInsights.jsx`、`StepModelDecision.jsx`。核对首验回执内部字段、答复摘要、返工归属、时间顺序。未来时间和交叠重试不参与耗时，费用独立保留。 | 独立审查复现两批各 4 个失败，修复后定向 127/127。区分推荐的步骤依据与看板的整轮口径。 |
| 11.1–11.3 经验 | `project-experience.cjs`、`experience-layers.cjs`、`ProjectExperience.jsx`、`experience-layers.test.cjs`、`tests/fixtures/project-experience-ui.cjs`。本地记录改版后可重新核对通用版，需单独确认，升级原版本，记录引用沿革。旧库来源未核对的记录不参与引用或冲突。 | 独立审查本地 SQLite 先复现后修复，37/37。主 Agent 的 `adq11-global1.log` 验证先停用旧引用、只预填通用版、新任务只引用确认后的新版本及删除联动。 |
| 现场准备 | `adq-field5` 的 `verify-relay-field.cjs rehearse` 批次 `66114FADDF3F6535`，本机模拟 4 包、15 次写保护。移动工具 `--self-test` 9/9。 | 仅回环。清单 140 项、1,817,651 字节，见 `adq-field5.log`。18:06 只有已授权 Windows 对端在线，iPhone 和 Android 均未见。 |

### 18:10–18:23 的同版回归与正式计时

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 9.3 权限复核 | `store.cjs` 用单个 SQLite 查询比较所有受保护设置。保留 UTF-16 兼容、UTF-8 字节复用及原始 TEXT 列。两次优化均执行 `tests/thread-storage.test.cjs` 等的 20 项反例。 | `settings-guard1–3.log` 均 20/20。新增 `tests/bench-settings-guard.cjs`，160 条规则各 40 条跳过记录，在内存库复核中位数 3.3802 → 1.0847 ms，2 条保存增加约 0.027 ms。基线、原始和权衡见 [性能记录](PERFORMANCE.md#同步自动化规则和权限)。 |
| 完整回归 | `adq13-all6`，18:11–18:18:45，1,651 项 Node、18 套真实 Windows Electron，全数通过。跳过、待做、取消均为 0。 | 534 个项目文件，测试前后指纹 `3267bf856ad28dee4213662abe4cbf00da7ae956066370260d25950b7a12c909`，`adq13-all6.log` SHA-256 为 `20e465e8919503240e9cbd70e08864e288ac7c385e6a02631378dbcd310f02c7`。18:20 对照工作树 534 项全同，随后仅记录文档或另记的变更。 |
| 12.4 同版短测 | 同版长期任务 `ad-goal-night-ZIzy8y` 4,962 ms，实际 Node 1、0，未采纳。实时计划任务 `ad-timed-check-OoUGrh`，18:21、18:22 两次触发，退出 73 后不重发，实际 Node 0、1、0，未采纳。副屏实窗同样 18:21 触发，18:21:04 重开，已核对界面截图与 Markdown。 | 真实窗口短测 7 个文件在 `night-desktop-all6-quick/`，摘要 `8ffd67b9a02eb56e9c5c8f3a7cd557759c9826028e43288df919878be9ce78c6`。计划短测摘要 `1481438d2435f7729ed737a26e2ea7ae65a3d35896084705822cb7cd2715700c`。仅短测，提供方均模拟。 |
| 12.4 实际时钟 | 18:22:24 开始，冻结版本 `adq13-all6`，三个独立临时项目，均未完成。会话 12438 实窗，`ad-night-window-UpCPtg`，阶段 set，次日 00:02 触发、07:05 再开。10532 定时器，`ad-timed-check-az74dv`，已 armed，次日 00:15 和 06:35 触发。52550 长任务，`ad-goal-night-TXNLZc`，第一轮已失败，waiting，次日 03:30 检查、07:00 返工。 | 用原快照下 `desktop/tests/soak-workbench-night.cjs`、`soak-scheduled-goal.cjs`、`soak-goal-overnight.cjs` 各自的 `--check` 对应日志复核。受测摘要依次为 `6e205d48…c6e3`、`47cc1f93…242b`、`7fab6081…d93d`。与之前三项运行独立保留，均未授权模型或更改系统电源。 |
| 现场准备 | 同版 `all6-field-check.log`，本机 TCP 回环 4 包、15 项冻结检查，移动模拟 9/9。受测核心指纹 `b905193ab9ff3a6666dc4927dd6d6ad648a4ac215b71d9bf627374e3f5b2392f`。 | 需在现有 Tailscale 的指定对端验收时，限 140 项，1,818,301 字节，文件清单 `a8301f80201acde7fb5cff95a4b2d5b818b0c80a3fc57820fe2f343a1ad843d6`。18:23 接收电脑在线、手机未见，已合并告知一次。 |
| 13.1 真实非空事件 | 因项目 PR 无待办，选择公开 Octokit REST PR #647 做匿名只读隔离验证。本地临时目录 `ad-public-events-eYDyfL` 只有 1 个已匹配的 Git 提交对象，没有检出工作树或运行该项目代码。 | 会话 32372，自 18:13:44 起使用 `adq13-all6` 的 `verify-public-pr.cjs --watch`，待 `public-live-watch-nonempty1.json`。 |

### 18:24–18:46 的真实事件、窗口与启动

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 13.1 公开非空事件 | `adq13-all6`，Octokit REST #647 两轮匿名定时读取在 18:29:07 结束。19 次 GET 全部 200。每轮 8 个成功检查、1 个失败，另有 43 个 Issue。唯一普通评论来自机器人，正确排除。第 2 轮实际起点晚于计划 14 ms，44 项待办的 ID 和版本不变，首次提醒 1 次，次轮 0 次。已重置关闭，完整性通过，未派发或写回。 | `public-live-watch-nonempty1.json` 原件 SHA-256 `2b4a6a8dffd50914de50b1c7faffb908f74e9c29182c0851871b1c001fefc055`，正文摘要 `ec9625402ff395199491617e1771bf358f3b5bc752de392ac1f1b98dc5861356`。未使用 GitHub 账号执行测试。 |
| 13.1 窗口补测 | 在 `scripts/verify-public-pr.cjs` 复用原请求约束，新增 `tests/observe-public-window.cjs`、`tests/fixtures/public-window.cjs`。用户数据目录、模型、项目均隔离。外部项目只取已匹配公共分支的单个提交对象，不运行或检出其内容。 | `live-comment-view1.log` 未通过，原临时 SQLite 已记录 43 个 Issue、1 条普通评论，关闭重置后仍未满足断言。第 2 次增加诊断，在预览前拦截 1 次模型目录请求，无 GitHub 请求，没有实际账号或模型调用。 |
| 9.2、10.2 启动 | `ModelChoices.jsx`、`src.jsx`、`main.cts`、`smoke-background-startup.cjs`、`smoke-tray-active-work.cjs`。只在工具可用且原生窗口显示时自动读取输入框的模型目录。用户主动打开模型菜单仍可重试。 | `adq9-preload1.log` 只测到提供器，未发现更早的 IPC 行为。2 加 IPC 断言后失败，3 仅靠网页可见性，隐藏窗口仍请求。4 用原生状态后探测挂起、成功及失败均通过。5 真实副屏主动查找和恢复后自动更新，未触发模型执行。 |
| 13.1 两组真实窗口 | `adq13-visible3` 上同一构建，Octokit REST [#499](https://github.com/octokit/rest.js/pull/499) 有 1 条普通评论和 43 个 Issue，[#647](https://github.com/octokit/rest.js/pull/647) 有 1 个失败检查和 43 个 Issue。两次真实副屏按项目与规则核对过滤、暂停、关闭设置并正常退出，关闭后 SQLite 只读核对。每次 10 个匿名 GET 请求、全部 200、1 次合并提醒，账号调用、派发、未许可的请求均为 0。 | `live-comment-view3.json` 文件摘要 `f52812813607f1d3c5a0482923590758f03eab612b658275721f122edd15564e`，`live-checks-view1.json` 为 `4cc5c15ed0b131a4d8b60c357c76397d933381eb6a2d4211941d1c0b6bac0d8a`。两份正文逐一核对。受测窗口与验证器指纹 `c4d95905a35b449e5166f69c0ea094d7f1c191c4ef058da0be66fb869c22cbb9`。 |
| 13.1 行内评论 | GitHub 插件筛选公开元数据和讨论类型，在项目外建立同样的只含提交的临时仓库 `ad-public-events-eP1mf4`，对应 [electron/release-status #335](https://github.com/electron/release-status/pull/335)。 | 新的匿名读取要等本轮 GitHub 限额窗口 19:13:48 后再安排，仍需核对评论是否对应当前提交。 |

### 18:47–19:12 的窗口复核与持续目标边界

| 工作包 | 结果 | 证据 |
| --- | --- | --- |
| 13.1 离线复核 | `tests/observe-public-window.cjs` 增加离线核对，检查仓库、原提交、页序、待办身份、优先级、提醒、清空授权、零派发和实际配置目录；`fixtures/public-window.cjs` 增加逐页可见 ID 比对。 | 两次 `public-window.test.cjs` 和 `event-public-pull.test.cjs` 53/53，分别见 `event-window1.log`、`event-window2.log`。旧实窗通过原构建指纹和新只读 SQLite 核对，未冒充旧版已有逐页检查。详见 [真实事件](PUBLIC-EVENT-TEST.md)。 |
| 完整回归 | `adq13-all7`，18:51–18:57:18。Node 1,654/1,654，Windows 实窗 18/18，零跳过。 | 源码指纹 `d5ff25f8cf13d386cababc32aa84268256a20829d1bacaa6eb8a8b754ea631f9`，`adq13-all7.log` SHA-256 `5a14960ba39291b9d11b53dc24aecb5a4a778a39caca80ce7bc2511fcbbb498c`。以下改动另验。 |
| 9.2、12.1 排队到期 | 独立审查员在 `engine.cjs`、`goal-queue-expiry.test.cjs` 加单一到期计时器；主 Agent 在 `goal-execution.cjs` 处理暂停、取消和过期。项目被占用时仍到点停止，无新派发，不停止持有项目的在途工作。 | 初测 0/7，修复后 9/9，含真实 1.3 秒计时及关联 72/72。 |
| 9.2、12.1 撤权和预算 | `goal-execution.cjs`、`goal-plan.cjs`、`goal-settings-recovery.test.cjs`。复核第二连接撤权，草稿安装后撤销能回退，人工补证和恢复前检查权限，明确未送出的额度等待在用户暂停后复用同一动作。任何派发、计费、写入或验证痕迹均不得复用。 | `goal-settings1–2.log` 从 0/9 到 9/9。实际临时 SQLite、文件、模拟模型，普通取消仍可操作。 |
| 12.2、12.4 保留草稿 | `workflow-goal.cjs`、`engine.cjs`、`goal-execution.cjs`、`goal-report-page.cjs`、`task-board.cjs`、`team-activity.cjs`、`device-{browser,mobile}.cjs`、`GoalReports.jsx`。未处理的目标不允许被新轮次覆盖。可以明确保留草稿并结束，留下验收结果，不写回项目。历史续聊后的旧目标不提供错误的恢复、补证、采纳按钮，可查看差异。 | `goal-preserve1–3.log` 先复现，后两次 16/16。`adq12-retain1.log` 副屏确认与原件、8 份真实测试回执、差异复核通过。关联 13 文件 256/256，`goal-retain-matrix1.log`。 |
| 13.1 事件核心 | 独立审查修复 `event-inbox.cjs`、`event-policy.cjs`、`team-activity.cjs` 和相应测试。替换同名目录后不展示原项目内容，状态编号重跑不复用旧确认，重复分页不误清待办，远端失效与主动忽略分开。 | 4 类原始反例复现，定向 167/167，仅离线。 |
| 13.2 提醒 | `main.cts`、`src.jsx`、`TaskBoard.jsx`、`BoardInsights.jsx`、`EventReminder.jsx`、`event-reminders.mjs`、`event-reminders.test.cjs` 与 `fixtures/board-insights-ui.cjs`。按项目、授权版本和实际窗口可见性处理，切换项目不提前消耗。 | 离线 4/4，`adq13-board1.log` 副屏实窗 1/1，模拟远端，返回对应项目仅显示一次优先提醒。提醒暂存限本窗口，事件待办保存在本机。 |

### 19:14–19:30 的逐页实测与回归修复

| 范围 | 实现与结果 | 本机证据及限制 |
| --- | --- | --- |
| 13.1 实窗全量核对 | `tests/observe-public-window.cjs` 在副屏按分类读完各页，空分类亦核对。关闭后用只读连接复查 ID、提醒版本、调度关闭和未派发。19:14 的 [electron/release-status #335](https://github.com/electron/release-status/pull/335) 读到 2 条行内评论和 7 个 Issue。 | `adq13-public4`，`live-inline-view1.json`，`ad-public-window-pUQBKL`，匿名 GET 8 次均 200，核对通过。 |
| 13.1 暂停与重置 | 19:16 真窗快速点击重置未完成，`ad-public-window-vNwv2r` 的库已暂停，旧策略版本被拒绝。用 `tests/fixtures/board-insights-ui.cjs` 延迟列表重现。`ui/BoardInsights.jsx` 保存成功即用服务器返回的授权版本，过时的列表响应不能覆盖新状态。 | `live-checks-view2.log` 与 `adq13-board2.log` 留存失败。副屏模拟复验 `adq13-board3.log` 1/1。19:22 在 `adq13-public5` 重试 [Octokit REST #647](https://github.com/octokit/rest.js/pull/647)，真实失败检查 1 条，Issue 43 条共 3 页，10 次 GET 均 200。暂停后重置、合并提醒 1 次、零任务。独立核对 `live-checks-view3.json` 和 `ad-public-window-1carMn` 通过。 |
| 12.4 历史待办 | `adq13-all8` 首阶段 1,689/1,690，实窗未执行。保护旧目标时误将所有状态合并成需处理。`core/task-board.cjs` 恢复旧草稿和待补证的原分组，`core/team-activity.cjs` 与看板同步说明实际可用操作，仍禁止旧轮次继续派发或采纳。 | `goal-settings-recovery.test.cjs` 新增临时库重开后核对。原断言保留，`goal-board-old1.log` 复现，`goal-board-old2.log` 57/57。19:29:43 冻结 `adq13-all9` 重新构建并跑全量。 |

### 19:31 的定时同步复核

19:16:14–19:31:45，`adq13-public4` 的 [Octokit REST #499](https://github.com/octokit/rest.js/pull/499) 两次定时匿名公开读取完成。19 次 GET 全部 200。两轮各 1 条普通讨论、43 个 Issue，第二轮按原定 15 分钟间隔启动（偏差 +13 ms），未变化的 44 个待办只合并提醒 1 次。打开预览未联网，零任务、派发和账号调用。停用、关闭、完整性及源码无变化均已核对。`public-live-watch-discussion1.json` 内容摘要 `0e312407a467265afa657e6ec28c6335a528433f3aa5c8fda13d3c4c7eb02068`，文件摘要和实窗复核见 [GitHub 实测](PUBLIC-EVENT-TEST.md)。

### 19:32–19:43 的完整回归和独立审查

| 范围 | 实现与结果 | 本机证据与边界 |
| --- | --- | --- |
| 8–13 冻结整套 | `adq13-all9` 19:29:43–19:36:00。构建通过，Node 1,690/1,690，Windows 副屏实窗 18/18，零跳过。 | 源码 SHA-256 `72cd327647a59f14d2224c90ff9468a538ce829e35be4e07a56ab74f16e7832c`，日志 `adq13-all9.log` 文件 SHA-256 `09c0d70824cba0ab8f964d4ad1feb30817da4e2123ce7763489fdf842dc536d3`。以下改动另验。 |
| 9.1 自然语言权限 | `core/permission-policy.cjs`、`tests/dispatch-reliability.test.cjs`、`tests/smoke-dispatch-access-ui.cjs`。按整句判断暂不执行、等待同意、引用和附条件授权。补单一文件、首行/尾行、末尾追加和成功或失败二选一的答复格式，不放开只读职位、外部来源和保留其他文件的请求。 | `natural-restrict1–5.log` 初测 5/8，两轮新增反例修复后，6 文件 204/204。`adq9-permission8.log` 真实窗口 1/1，开发、审查、即时预览、临时文件内容逐项核对。模拟执行器。 |
| 10.2 经理提取 | `core/engine.cjs`、`core/model-routing.cjs`、`tests/model-suggest-authorization.test.cjs`。只读提取也经过模型选择，核对额度、费用、撤权与实际调用前的目录和工具身份。结果失效即丢弃，无对话落库。 | 独立反例原始日志已核对并保留在 `manager-model1/`。2/33 → 33/33，追加后 36/38 → 38/38，相关 143/143。模拟工具，实际服务未调用。 |
| 8.4、10.1、12.4 独立复核 | 发现停机时原项目改名、同路径新项目继承模型组授权、目标过期后报告仍提示继续、交还摘要遗漏后续轮次、夜间回执只校验部分字段等缺口。分开处理。 | 原跨夜目录只读，所有新快照需独立核对，不能沿用上版结论。 |

### 19:43–19:58 的授权、交还和倒计时验证

| 范围 | 实现与结果 | 本机记录 |
| --- | --- | --- |
| 8.3–8.4 | `relay-lock.cjs`、`task-relay.cjs`、`relay-workbench.test.cjs` 补暂停和预览期间原目录改名、原路径别名、子目录和新接管的限制。原进程没有退出前，新任务和另一次接收都须等待。 | 独立测试重现并修复。关联 59/59，历史 `adq-field4` 核心与新核心在本机临时双库互换方向 2/2。真实进程和系统重启须区分。 |
| 8.3 交还报告 | `task-relay.cjs`、`ui/TaskRelay.jsx` 交还双方预览首轮续做和后续轮次总数，重新核对对话版本。旧包计数未知与 0 区分。保留首轮证据，后续对话正文和编号不外传。 | 独立专项 0/4 → 4/4。主 Agent 补 `tests/fixtures/relay-transfer-ui.cjs`。同机副屏两个真实工作台窗口自动交还通过，`adq8-later1.log`，不代表最新双机通过。 |
| 10.1–10.2 物理目录授权 | `project-directory.cjs`、`store.cjs`、`engine.cjs`、`model-routing.cjs`、`model-strategy-history.cjs` 以目录和模型配置共同核对授权，和原设置原子保存。目录更换与旧组缺少依据需明确复核。禁止冲突的目录样本参与推荐。 | `model-binding1–3.log` 0/2 → 2/2 → 321/321。旧记录、真实目录、两连接、强制第二行写失败、重开核验。`manager-model1/dir-*.log` 历史 0/7 → 9/9，相关 187/187。 |
| 10.2 UI 与预览 | `main.cts`、`preload.cjs`、`ui/src.jsx`、`ProjectTeam.jsx`、`ProjectModelsDialog.jsx` 和对应真实窗口夹具。保留原候选，显示需要重新授权，改动付费选项后须重新确认。另修另一个窗口中途撤权仍显示原选择的问题。 | `adq10-rebind1` 指纹 `8aae7399a8685e821651345728ece05e00a2fdadb4b9314589fb6ec96bfb4423`。副屏 1/1，目录换新、旧确认失效、重新核对后可恢复，未授权阶段零派发。撤权后旧预览 `manager-model1/preview-*.log` 47/54 → 54/54 → 119/119，后续完整回归覆盖。 |
| 12.4、13.3 过期提醒 | `workflow-goal.cjs`、`ui/GoalReports.jsx`、`goal-plan.cjs`、`goal-execution.cjs`、`task-board.cjs`、`team-activity.cjs`、`device-browser.cjs` 和相应测试。暂停到期后按真实截止刷新，不自动派发，不改原始验收，服务器拒绝旧操作。 | 独立报告 4/4、相关 142/142。主 Agent `expired-board1–2.log` 3/4 → 45/45。`adq12-deadline1.log` 副屏实窗 1/1，在打开的报告中实际等到截止，不能补证，可取消，版本、已用动作与原件不变。手机使用工作台时钟，模拟快慢客户端 0/2 → 2/2，相关 12/12。 |
| 12.4 跨夜验收工具 | `tests/fixtures/overnight-goal-record.cjs`、`scheduled-goal-station.cjs`、`desktop-night-{window,proof}.cjs`、`soak-scheduled-goal.cjs` 和相关测试。补报告、测试用例、动作、轮次与文件一致性。 | 11/11。19:48–19:50 在 `adq12-proof2` 做三种独立短测。长任务 `ad-goal-night-sqW1kq` 实际退出 1→0；定时 `ad-timed-check-Ph15g1` 进程退出 73，重开未重发，实测 0、1、0；实窗 `ad-night-window-BqpecC` 三次启动，模拟调用 0、4、0，实测 1→0。均未采纳，均不能作为跨夜通过。 |

### 19:59–20:19 的回归、模型推荐性能和真实进程驻留

| 范围 | 实现与结果 | 本机记录 |
| --- | --- | --- |
| 8–13 完整回归 | `adq13-all10` 19:57:36–20:05:42，构建通过，Node 1,763/1,763、Windows 18/18，零跳过。经理提取候选遇付费目录被拒，恢复后只读调用 1 次，没有新会话。 | 指纹 `c5861054b7f06d77b16071ed668b1b76dd866c31ed45e5551c0b9d31ceb9bc93`，日志 SHA-256 `443711d5c50221749e12874aaa570f21480df6b987e5a9e08977086eed244ba1`。 |
| 9.3、10.1 推荐性能 | `core/model-strategy-history.cjs`、`core/thread-storage.cjs`、`core/project-evidence-view.cjs`、`tests/model-directory-history.test.cjs`、`tests/thread-storage.test.cjs`、`tests/bench-model-history.cjs`。未打开对话复用小份统计，读取时复核实际版本、目录、角色与证据。首版发现同连接删除、未配对的进度记录及嵌套校验时钟回退，修复后通过。 | `model-sample1–6.log` 首次读到 4 份正文，改为 1 份。新增反例后 11/15，校正测试自身双重模拟时钟还原问题后 78/78，扩展 324/324。UTF-8、UTF-16le、UTF-16be 原库兼容。五对独立进程从 152.05 → 136.16 ms 首读、137.50 → 6.32 ms 复读，堆多约 470 KiB，见 [性能原始指标](PERFORMANCE.md#模型推荐的历史读取)。核心文件与 `adq10-history3` 逐一比较一致。 |
| 9.2–9.3 长驻资源 | `tests/soak-workbench-resident.cjs`、`tests/fixtures/resident-{window,evidence}.cjs` 和 `tests/resident-evidence.test.cjs`，共用 `soak-workbench-night.cjs` 的隔离环境、清点、回收和实窗校验。 | `adq9-resident1` 在副屏启动后隐藏同一 Windows 工作台，20:17:39–20:18:03。独立临时库，标准功能配置。短测 7 次只读派发，两个 PID 未变，跨度 24.005 秒。检查 `ad-night-window-ljdg9C` 为 `quick-only`，摘要 `16367f7f8eaee077bf54d1515c45e17ca536de0d2f35ee483e5233b8020d8965`。不能证明实际跨夜。 |
| 清理限制 | 独立审查员自行创建的 `%TEMP%\ad-model-verify-2vvmexaa.sbz` 中临时库和夹具已回收，现场核对为空。自动审批对删除空目录的 PowerShell 请求给出 `blocked by policy`。 | 保留目录，不绕过审批。此前 17:03 的四处临时目录处理见原记录。 |

### 20:20–20:29 的四条计时验证和锁屏现场

`adq13-all11` 受测指纹 `ec184c94c7d368773e953545b44265276aff889305f194621083d3e69c318a46`。20:21 之前补充 `resident-window.cjs` 发送当时及提供方调用前的时限检查，`soak-workbench-resident.cjs` 用临时文件写完后再发布不可覆盖的完整记录，按固定前缀核对。新增 `resident-ledger.test.cjs`。关联 14/14，`resident1.log`。冻结后以下进程均使用该版本。设备状态必须另验。

| 场景 | 短测与实际进度，均用模拟提供方 | 原快照与本机临时目录，需读回核实 |
| --- | --- | --- |
| 副屏隐藏驻留 | 20:22:12–20:22:36 实际 7 轮，读到第 6 轮时为 open，结束后为 quick-only，零追加派发，已核对原库。20:28:12 启动真实时钟。 | 短测 `ad-night-window-o8xuYy`，文件 `all11-resident.log`。正式观测 `ad-night-window-EuDSUJ`，进程会话 35807，20:29:12 首条正常，合计 63 条，次日 06:54 前结束。 |
| 长目标 | `ad-goal-night-9KDazK` 5,256 ms，原测试 1→0，待人工核对。新一轮 20:28 开始，状态 waiting。 | `ad-goal-night-xfDoXM`，15722。次日 03:30 检查，07:00 返工。 |
| 定时恢复 | `ad-timed-check-UlfARa`，20:24 和 20:25，子进程退出 73，未重发，实际测试 0、1、0，quick-only。正式轮次已 armed。 | `ad-timed-check-b7TcgG`，7453。次日 00:15、06:35 触发。 |
| 后台实窗 | `ad-night-window-VbLRnP`，20:24 按时触发，20:24:04 重开报告，实际测试 1→0，未采纳，quick-only。核对截图 SHA-256 `7ded9f1ce7508d2b34345bb7bece6bae54c35a99f47cf0571217bbaf40b86083`，显示 2 轮、6 次动作、原文件与验证结果。 | `ad-night-window-HwgHGS`，41234。已保存配置并退出，23:59 后台启动，次日 00:02 触发、07:05 重开。 |
| 完整回归失败 | Node 1,779/1,779，跳过 0。Windows 14/18。事件收件箱因暂停拒绝刷新，剪贴板备份获 Win32 5 拒绝，交接拒绝访问，设备配对页没有设备码。保留全部断言，解锁后复验。 | `adq13-all11.log` SHA-256 `3e320f159d384ae71b987263208c6e4138a464afdceafe14f1d2ea75817d1c12`。新增 `observe-windows-power.cjs --state` 20:27:06 现场读回 locked，`ad-power-log-VkNAcC/desktop-state.json`。已告知用户只需正常解锁。不得代操作系统锁屏或放开权限。 |

### 20:31–20:37 暂停断点，覆盖上述运行状态

- 20:31:08 锁屏启动，20:33:43 真实解锁。`adq9-lockboot1` 的 `observe-windows-power.cjs`、`fixtures/windows-power-observer.cjs`、`power-lifecycle.test.cjs` 验证 5/5。真实 Electron 观察 `%TEMP%\ad-power-log-6nhD8P\checks.ndjson` 已正常闭合，SHA-256 `8af45fc80839485c0ee178137847ed89c84b82eb1505e49b855faba602a7ac4a`，锁定时停止共享回调和轮询、解锁后恢复轮询。早期 `ad-power-log-SvNl2I` 也收到完整 lock 事件，此后按用户要求结束，未得到休眠或断电结果。
- 解锁后 `adq13-all11` 独立复验 `all11-unlocked.log` 仅 `smoke-verification-log-ui.cjs`、`smoke-delivery-record-ui.cjs` 通过。用户叫停时 `smoke-composer-order-ui.cjs` 正在执行，`smoke-dispatch-access-ui.cjs` 未轮到。不可算全部通过。
- `permission-policy.cjs`、`dispatch-reliability.test.cjs` 修复明确文件指令“写入第二版，完成后仅回复结果”误只读。普通、接力和远端负例 8/9 → 9/9，11 文件 354/354，`natural-revision1–3.log`。新增 `fixtures/relay-manual-restart-ui.cjs` 并接入 `smoke-dispatch-access-ui.cjs`。首次 `adq8-restart1.log` 自动直传通过，新增手动异常退出用例未通过，退出后 SQLite 已清理 WAL。最后修改仅在独立测试库写入前开启并保持一个只读事务，确保重开时核验真实 WAL；该修改未执行验证。保留旧断言。
- 用户要求暂停。20:37:35 停止本轮所有尚在运行的隔离测试，检查匹配进程为 0，无待运行命令。四组跨夜及旧快照观测未闭合，均为中断，保留记录。未安排自动续跑。再次开始时不要继续旧时钟文件或假造闭合。
- 恢复顺序为先核对 Git 工作树、未提交差异、`adq8-restart1.log` 和 `all11-unlocked.log`，电脑正常解锁后优先复验手动异常重开与输入窗口，再用新冻结快照构建和完整回归，短测通过后按 [跨夜说明](OVERNIGHT-TEST.md) 另开独立夜测，驻留另用 `node desktop/tests/soak-workbench-resident.cjs --overnight`（北京时间 18:55–23:35）。双机和手机验收按上面范围，不能将旧版、模拟、未闭合结果记作新版本通过。

### 12 月 15 日 09:13–09:17 恢复与手动交接实窗

| 范围 | 观察 | 本机证据及边界 |
| --- | --- | --- |
| 恢复 | 先读本页断点并核对 Git、原始日志和源码。HEAD 仍为 `df8d48fdc5b95ce850f24184e42bd94e3e75b070`。与上次 `adq8-restart1` 对照 554 个文件，只有本页和 `tests/fixtures/relay-manual-restart-ui.cjs` 有变化。 | 当前已解锁，副屏 ID 3263914300、不激活。原 `adq13-all11` 的 `all11-resume-composer.log`、`all11-resume-dispatch.log` 均 1/1。合计原始 14/18 和后续 4 套分别重验通过。单次整套失败记录仍保留。 |
| 8.4 手动备用与恢复 | `adq8-restart2` 六段真实 Windows Electron。先读取旧状态，测试连接保留只读快照以使 WAL 留到重开核验。冻结端和交还端分别以 73、74 直接退出，重开只读，重导出字节一致，接收端一次续做。确认交还后来源可新建文件，六段 SQLite 完整。 | 指纹 `78f41a3525cdf5ab94040145d80b8ba3ba6a265f7688c1c98e885660cce0df58`。日志 `adq8-restart2.log` SHA-256 `f8aa3dd05d03a9620112015f019df3ba0e0ce7dbe5f9c33f08c9d04c8858390b`，47,914 ms 内含手动重开 15,896 ms。同一台 Windows，两个独立项目，模拟工具，无物理断电结论。 |
| 8、13 演练 | `adq13-all12` 与上行同指纹。`all12-field-check.log` 本机直传回环 4 包、15 锁，手机模拟 9/9，未开启真机通道。 | 初始核对 Windows 接收端在线，无在线 iOS 或 Android。电源观察使用独立 `adq13-all12`，`ad-power-log-OzfVW5`，最长 1,340 分钟，不主动锁屏或改变系统设置。 |

### 09:20–09:28 全量回归、目录授权和移动恢复

| 范围 | 交付及反例 | 证据和后续 |
| --- | --- | --- |
| 8–13 完整回归 | `adq13-all12` 冻结指纹 `78f41a3525cdf5ab94040145d80b8ba3ba6a265f7688c1c98e885660cce0df58`，构建成功，09:20:13 全部结束。 | Node 1,781/1,781，Windows 18/18，零跳过。日志 `adq13-all12.log` SHA-256 `3d584fd37de3eed54e902017c3bc22e1484d70237cd8d95815f8d93f3c66983d`。以下改动另验。 |
| 11.2 经验停用 | `project-experience.cjs`、`ProjectExperience.jsx`、`experience-layers.test.cjs`、`fixtures/project-experience-ui.cjs`。停用或过期通用经验的直接编辑也要独立确认重新启用。 | 审查员反例 0/3 → 3/3，相关 40/40。主 Agent `adq15-focus1.log`、`adq15-rule1.log` 均确认只勾选跨项目引用不能隐式启用。 |
| 13.3 配对后首读 | `device-bridge.cjs`、`device-browser.cjs`、对应客户端和桥接测试、`fixtures/{device-ui,mobile-field-ui}.cjs`。增强配对成功时以响应头表示原标签页可重读。原有配对正文、旧客户端、设备授权和动作限制保持。 | 新增失败项 0/7 → 7/7，关联 101/101。`adq15-focus1` 同一快照两套副屏实窗通过，模拟手机首次断开后配对 1 次、读取 2 次、操作 0 次，后续超时 12,009 ms 后恢复，撤权后 401。无新手机真机结论。 |
| 9.2、12.1 项目授权 | `core/{automations,project-directory,engine}.cjs`、`main.cts`、`preload.cjs`、`Automations.jsx`、`automation-reliability.test.cjs`、`fixtures/goal-pages-ui.cjs`。已复现定时、手动、插件、额度和重开时误投同路径新目录。现在以目录身份绑定规则、保留历史，换目录或缺少旧记录自动停止派发，按原规则和新目录显式核对。 | `automation-project1–4.log` 复现，13/13、222/222，新增旧库后 59/59。`adq15-rule1.log` 实窗 1/1，核对后再次替换仍拒绝，保存不派发。首次反例清理先于库关闭，后续调整夹具关闭顺序。已核对首批 5 份 `ad-directory-rule-*` 各仅留临时测试库，自动审批以 `blocked by policy` 拒绝清理，保留为失败证据。 |
| 12.1 费用 | `goal-cost.cjs`、`goal-execution.cjs`、`goal-cost.test.cjs`。计费授权绑定实际项目，提交前已知目录不符不预扣，进入派发后才中断的保留预扣，不更改旧账。 | 独立 0/6 → 6/6，扩展 9/9，6 文件 123/123，日志 `metered-directory1.log` SHA-256 `281efa128c50cd8fb21ed8f1ca3eb59085db12c527ee0fa2638fbaa70a2ab52b`。均为模拟账单。 |

### 09:29–09:40 交付去向、答复归属与经验传播

| 范围 | 变更 | 证据与限制 |
| --- | --- | --- |
| 9.2 项目、输出和恢复 | `project-directory.cjs`、`automations.cjs`、`engine.cjs`、`delivery-record.cjs`、`main.cts`、`ui/{Automations,AutomationRecovery}.jsx`。项目发生过错投风险后，即使原目录归位也需解除待核对状态。交付目录随当次触发保存，旧轮次不会靠重启重获写入权。重存前显示原位置，重存完成后按实际目录打开。 | `automation-folders1.log` 0/7，运行中更换、改规则名、重启、原目录缺失及旧记录均复现误写。修复后 `automation-folders2.log` 7/7、`automation-folders3.log` 130/130、`automation-project5.log` 234/234。未使用个人目录或日常库。 |
| 9.2 真实界面 | 扩展 `automation-reliability.test.cjs`、`automation-delivery-record.test.cjs`、`fixtures/goal-pages-ui.cjs` 和 `smoke-automation-delivery-record-ui.cjs`。两处路径相同时分别确认，第二次变化拒绝；保存只影响新任务。 | `adq15-reports1.log` 双重替换时优先出现交付目录提示，未通过。改为先检查项目，保留原断言并增加项目错误校验。`automation-folders4.log` 14/14，`adq15-reports2.log` 2 套副屏 12,647 和 58,667 ms，SHA-256 `4b80a867e9cfe06027b0f7dbb965585ea33362f3a668ecc1a15882b6b0a11ef4`。 |
| 12.2 答复来源 | 新增 `delivery-answer.cjs`，涉及 `delivery-{remediation,criteria,record}`、`{project-evidence,final-delivery}-view`、`automation-delivery-preview.cjs`，从 `automations`、`automation-recovery`、`workspace-feed` 传递当前原始对话。返工文件后不挪用审查意见，修正答复后以本次实际答复为准。复制、摘要和自动保存均复核验收证据。 | `goal-reply-source.test.cjs` 等独立检查 `reply-source1.log` 133/133、`reply-source2.log` 77/77。包含 SQLite 重开、旧缓存正文与损坏证明。两个测试集有重叠。 |
| 11.3、8.3 跨范围 | `experience-context`、`engine`、`planning`、`project-experience`、`workflows`、`extension-packs`、`relay-context` 和 `task-relay`。识别生成的分工及移交片段中来自本地经验的原文，离开许可范围时要求重填或隐藏。兼容既有归档、参数化模版，保留用户明确输入。 | 独立 `experience-goals.test.cjs` 10 项，相关最终 85 项及交接 4 项通过。含真实临时库、两连接冷读、本机加密包。按原文及 JSON 转义值识别，不承诺识别语义改写，旧无来源手动包保留原兼容行为。 |
| 8、13 演练及说明 | `README.md`、`OVERNIGHT-TEST.md` 补目录复核、首次读取恢复及整夜驻留的实际标准。 | `adq15-reports2` 快照 `ba295780453c36e39d6ba3a5ad43981d6f331b10848046ea8d787858a28710f5`，`reports2-field.log` 回环 4 包、15 次只读保护、手机模拟 9/9。尚未开通今天的真机通道。 |

### 09:40–09:51 异步保存、模型选择与验收复核

| 范围 | 交付和反例 | 证据与后续 |
| --- | --- | --- |
| 9.2 独立复查 | `manifest-intake.cjs`、`delivery-record.cjs`、`engine.cjs`、`automation-overview-summary.cjs` 和 `automation-delivery-record.test.cjs`。异步创建空临时文件后先验证身份再写入，发布前、进入复制回退、处理同名文件和记录成功前检查目录。仅移除本次创建的临时文件。新交付保存摘要，打开时复核内容与文件身份，旧记录用原归档重建，无法核对则保留原任务。 | 独立临时 SQLite 重现后 `automation-publish1.log` 0/5、`automation-publish2.log` 12/12、`automation-publish3.log` 202/202。`automation-open1.log` 旧回执、打开中换目录、同长度内容变化均未拦住，修复后 `automation-open2.log` 66/66。不主张阻止其他外部程序在系统打开文件后再修改文件。 |
| 10.2–10.3 | `model-strategy-evidence.cjs`、`model-routing.cjs`、`handoff.cjs` 和 `model-scope-audit.test.cjs`。独立审查排除实际产出验收答复和修复答复的模型。手动指定重试及其委派续办锁定指定模型，失去资格停止，网络中断只允许按原授权重试同一模型一次。恢复时再核对原选择。 | 独立红例分别 0/6、1/8 和 0/1，13 个文件 200/200。日志 `model-choice1.log` SHA-256 `152f0b8dc22232ba8f927e8f0041ddf95819ceb58883645bf2cb90944fd64064`。临时库与模拟提供方，未用付费模型。 |
| 9.2、12.3 证据来源 | 第二轮审查发现同名新目录的文件或命令可被用作原任务验收。`project-experience.cjs` 只读查询已有目录，`engine.cjs` 在执行和读取前后核实，新旧库不补授权，原项目恢复后可复验。手动复验遇错保留历史，启动补验缺证标记未验证。 `project-commands.cjs`、`project-verification.cjs` 增加测试发现与启动间校验，核对回执。 | `automation-evidence1–3.log`，7 种反例修正后 8/8、252/252。命令测试初版误把 Node 脚本当作本机 Python/Go 分支，改为真实 Python 清单并保持模拟启动。`automation-verify1–4.log` 修复前 0/5，修后 13/13、158/158。 |
| 8.3–8.4 | `TaskRelay.jsx`、`DeviceControl.jsx`、`fixtures/relay-transfer-ui.cjs` 和 `relay-workbench.test.cjs`。冲突时区分包内文件与准备写入的文件；冻结后提示保留原包，浏览器共享期间说明互斥。 | 排队暂停 3/3，内存 React 渲染 15/15。新增双窗冲突清单和拒收路径待实窗。 |
| 回归 | `adq13-all13` 冻结于 09:45，指纹 `56f559f9bb7fa1859bc7282e217e75ad776f611e1909336de3dcca6e294d4014`。Node 1,864/1,864，副屏回归进行中。 | `smoke-recovery-pages.cjs` 旧规则没有目录授权，原“可重新启用”超时。保持原库和原断言，新增旧规则未核对时禁用、本人确认后保留全部历史且仍暂停，再启用检查。需重验。后续更改不计入该快照。 |

### 09:51–09:59 两个实窗失败的修复与匿名同步候选

| 任务 | 验证结论 | 证据 |
| --- | --- | --- |
| 9.2、8.4 | `adq13-all13` 最终 Node 1,864/1,864，副屏 16/18，整套失败。旧库确认流程补齐后在 `adq15-ready1` 重新暂停、确认、启用，原历史不变。双窗冲突显示包内文件、大小及摘要，禁用接管、允许拒收，取消后保留本机文件和原收件。 | `ready1-pages.log` 2/2。排队暂停零派发、取消预览不能复用，与已有时钟到期测试分开。 |
| 9.2、10.3 | 第二项失败来自本轮派发前保护把“额度读取已取消”覆盖成通用退出原因。调整 `automations.cjs`，未准备派发的退出分支保留真实额度取消记录，`automations.test.cjs` 同时核对暂停与退出的不同回执。 | `quota-exit1.log` 0/1 → `quota-exit2.log` 92/92。`adq15-quota1.log` 副屏 1/1，3,847 ms。 |
| 13.1 匿名只读 | `core/{workbench-features,event-inbox,event-policy}.cjs`、`main.cts`、`ui/{src,TaskBoard,BoardInsights}.jsx`，测试包括策略、公开 PR、配置、派发、`public-window` 与 `verify-public-pr.cjs`。单独区分公开 PR 和账号同步。旧账号授权停用、预览过期、另一窗口撤权和缺少来源时拒绝，原手动 gh 保持单页。 | 离线独立 `event-public-only.log` 132/132、集成 `public-window3.log` 120/120。候选 `adq15-public1` 仅公开模式及两处新增预期为真。指纹 `3d85851ec9fce0b472eecd09bb0ee749489a8b740d12fa7c8e76915bcd5394e0`，`adq15-public1-build.log` 112/112，`public-only-local1.log` 实窗 1/1。 |
| 13.1 真实 GitHub | 同一候选副屏使用无试验变量的独立资料目录。匿名 GET 分别 10、8、10 个，普通评论 1 和 Issue 43、行内评论 2 和 Issue 7、失败检查 1 和 Issue 43。各合并发出一次主进程通知，账号和模型调用 0。审查发现仅公开模式的页面队列过滤掉通知，须补实际横幅展示。 | `public-only-view1–3.json` 原窗口目录分别为 `ad-public-window-Bxnt1v`、`ad-public-window-kciCXz`、`ad-public-window-NHTPEx`。离线检查均为 matched。待 `public-only-watch1.json` 和整套回归。 |
| 8、13 真机前置 | 同一候选 `public1-field.log` 直传 4 包、15 锁，手机模拟 9/9，142 份文件合计 1,880,704 字节，清单 SHA-256 `6d0c3bc9a62f1effd7122de1178be770652477cb24f46bb2bd52cd3047036736`。 | Windows 目标机在线，未看到 iOS 和 Android。09:57 询问是否可配合扫码，本次未开真机通道。 |

### 10:01–10:17 真实 iPhone、双机、公开交互与完整回归

| 验收项 | 结果与实际范围 | 证据 |
| --- | --- | --- |
| 完整回归 | 受测 `adq15-public1` 指纹 `3d85851ec9fce0b472eecd09bb0ee749489a8b740d12fa7c8e76915bcd5394e0`，10:05 构建后的完整检查结束，Node 1,887/1,887，Windows 18/18，零跳过。 | `adq13-all14.log` SHA-256 `545262083dbffdae5686eea43f21c3986775a3d69a6845ecf29e7d3aca498c4d`。本次双机和手机同一副本，日常资料目录没有打开。 |
| 13.3 iPhone | 10:01 用户确认在场。使用 Tailscale、真实 iPhone Safari、独立临时项目和模拟模型。第一轮提前中断，原签名撤权后 401，但超时不满足。第二轮 10:07:39–10:10:30 各项仅提交一次，受控超时 11,925 ms、恢复 200、撤权后 401，`--check` 通过。10:11 持机人明确确认夜间报告、横竖屏、后台切回、超时清屏与自动恢复、撤权清空和未重复操作。 | 原件 `mobile-field/mobile-eafba93b-48ad-4149-af7a-0de2f280434f.json`、`mobile-field/mobile-ee651ff5-b884-4d9a-9f0d-82ef21e4e494.json`，详情见 [手机验收](MOBILE-FIELD.md)。本机从 Chrome 扩展打开控制页曾遇到 403，未降低来源校验。两次原件均保留 `physical:unverified`，持机人目视记录和工具结果分列。两通道已退出。 |
| 8.2–8.4 双机 | 10:13:53–10:15:52，用户在指定接收端手动启动一次临时验收。我通过已有 UU 远程操作浏览器核对真实指纹。两端各重开核心两次，4 份密文，9+6 次冻结保护，3+1 次模拟执行。接管后断开交接通道、离线续做、封存、重开、原包重发、原机核对交还、再移交和明确拒收均符合要求，来源最终可写、接收机仍只读。 | `relay-CABB663F144E975C/` 三份原件重新读取，退出 0、源码匹配。详见 [双机验收](RELAY-FIELD.md)。两端验收服务退出，保留对端临时目录。未使用真实付费账号、未关闭物理网络、未重启 Windows。 |
| 13.1 双轮 | `adq15-public1` 09:56:10 至 10:11:32 对公开 #647 共 19 个真实匿名 GET。每轮 44 项，第二次是在预定时间后 6 ms，原 ID 和版本一致，提醒次数为 1 和 0。 | `public-only-watch1.json` SHA-256 `1704857e51877e18325d51f84429ce0a73ffcd027fcc6773ab400359406cae9c`，完整、重置、关闭，账号和模型调用 0。 |
| 13.1 修复 | `event-reminders.mjs` 识别仅公开的配置并复核实际有效来源。修复停用功能期间移除项目、重开或另一连接旧缓存让停用的自动读取重新出现。涉及 `core/event-{policy,inbox}.cjs`、`event-{reminders,policy,public-pull}.test.cjs`、`observe-public-window.cjs`、`public-window.test.cjs` 和真实窗口夹具。 | `reminder-standard1.log` 0/1 → `reminder-standard2.log` 16/16，独立旧订阅 7/7、关联 126/126，合并 `public-view4.log` 142/142。候选 `adq15-public2` 构建后 119/119。真实 #647 窗口 `ad-public-window-BDlxc9`，`public-only-view4.json`：10 个 GET，切到另一项目不显示，回到对应项目显示 44 项和优先 1 项，切走消失，切回不重显。原件重读匹配。 |

### 10:18–10:32 新版入口与回归

| 工作 | 实际结果 | 证据与边界 |
| --- | --- | --- |
| 13.1 匿名同步 | 候选 `adq15-public2` 指纹 `f659bf7b6b70cfd9b0d91ab813cb2571ffd848d109eec319f11a771c850ec3b2`，Node 1,895/1,895，Windows 17/18。唯一失败是 `smoke-composer-order-ui.cjs` 的设备页首次输入为空。 | `adq13-all15.log` SHA-256 `0ed79e75f159fc140dc09d5aad86f905498e201106ade78c05916cdc675315e0`。原日志没有命中和焦点记录，不能断言成因。未据此开启标准功能。 |
| 8.1 项目级授权 | `main.cts`、`core/{relay-workbench,workbench-features,engine,relay-authorization}.cjs`、`ui/{src,ProjectModelsDialog,DeviceControl,TaskRelay}.jsx`。候选标准入口由本人打开当前项目，绑定本机目录，默认不联网，不保存下次开启意愿。关闭、切项目、移除、锁屏、休眠和退出撤销授权，保留冻结、收件与原回执恢复。 | 独立 `tests/relay-workbench.test.cjs` 添加 7 项。两个原失败为同一项目关开后排队中、发送前的旧请求复活。按每次开启身份绑定，修复后旧请求零发送，各自明确重试 1 次，11 项定向和包含它们的 110 项关联回归通过。 |
| 8.2–8.4 无试验开关实窗 | `workbench-features.test.cjs`、`smoke-dispatch-access-ui.cjs`、`fixtures/relay-{transfer,manual-restart}-ui.cjs`。独立候选 `adq15-entry1` 仅将项目交接与公开订阅及相应两项预期设为真。副屏双实窗启动后两端主动开启，暂停、冲突、接管、续做与交还通过。手动包 6 进程退出码 0、73、0、74、0、0，实际派发 0、1、0、1、0、1，库均完整。 | `adq15-entry1.log`，指纹 `0cc248efe833a540c550d2f080da123e5b4d8bf1c724d48cde05444ab65e09f9`，配置 2/2、实窗套件 1/1。这里的 Tailscale 和执行器为模拟。10:16 后已无现场操作，10:25 释放残留控制会话，不关闭用户的 UU 窗口。 |
| 9.4 实窗输入 | `tests/fixtures/device-ui.cjs` 在原等待期限内核对两次稳定的原生尺寸、页面视口和命中，单击一次检查可信事件及元素焦点，单次输入必须逐字一致。只保存几何和事件，不保存短码或表单值。 | 独立离线 7 个场景。副屏候选 `adq15-entry2` 的首次三次配对输入均核对到单次真实点击和完整文字。完整结论待日志终态。 |

### 10:33–10:45 跨设备模型权限和现场验收工具

| 工作 | 修复与检查 | 证据 |
| --- | --- | --- |
| 8.1、9.4 实窗 | `adq15-entry2` 的原失败套件和标准交接套件均通过，关闭、重开及配对过程未抢系统焦点。 | `adq15-entry2.log`，指纹 `22ae8074d1e57b69b12e6ebdf020b68c6fba97a68e4393ac393cb6eb377d14aa`。68,282 / 47,040 ms，原始失败记录保留。 |
| 8、10、13 本机授权 | `core/{model-routing,device-routing,relay-authorization,engine,run-recovery,provider-errors}.cjs`、`ui/Conversation.jsx`、`tests/{device-hub,relay-workbench}.test.cjs`。独立复现接管写任务忽略实际会话返回的只读、工作区不可用或额度耗尽。改为确认本机固定职位，汇总目录、档位及会话限制，拒绝无费用授权的外接工具，校验项目及职位较高保留线，派发前复核。设备任务不借用普通模型组的付费或自动切换授权。 | 修复前 3 个限制各越过发送点 1 次，修复后 `relay-device-dynamic1.log` 前三项和付费项均 0。手机申请独立用例初次 3/25，最终 `device-hub.test.cjs` 50/50。含没设保留线但余额为零、余额未知、额度下降、目录读取中途撤权。只用合成数据。 |
| 9.2、10.3 重启和切换 | 确凿额度错误和审查无正文时会错误预留另一个工具，重启可能在交接入口未开启时留下无执行器的排队任务。现在不自动预留，旧预留中断待查，保留原失败历史并只允许本人按原配置重试。运行中换工具不会中止原调用。 | `relay-fallback-before.log` 0/4 → `relay-fallback-after1.log` 2/4。模拟两小时限额内明确重试也不可提交，额度观察时钟过重置点后由用户重试，通过 4/4。合并 `receiver-profile1.log` 43/43，`device-direct-core1.log` 较早定向 222/222。未改系统时钟。 |
| 8、13 实窗 | `fixtures/relay-{transfer,manual-restart}-ui.cjs`、`smoke-composer-order-ui.cjs` 提供本机模拟模型目录和配额。标准候选 `adq15-entry3` 设备只读经理、手动双窗口、自动直传、多进程重开均通过。 | `adq15-entry3.log`，指纹 `2373d4831324733cbaff965fed031dd9bc289b90beab9699f83ffc6f4f3da2ee`，两套分别 66,710 / 49,005 ms。 |
| 8、13 现场工具 | `scripts/verify-relay-field-{lab,proof,target}.cjs`、`field-pair-panel.cjs`、`verify-mobile-field-panel.cjs`、相应 `relay-field`、`field-pair-panel`、`mobile-field` 测试和 `fixtures/field-pair-ui.cjs`。双端每次重开均先核对关闭状态，再按项目主动进入，签名记录各 3 次。来源先关远端下载，仅本机成功页等待 4.5 秒，收件端要收到完整响应才显示完成。单手机和双手机、候读、挂起、恢复、撤权提示分离，不再提示在延迟期间刷新。同步更新 README、PLAN、RELAY-FIELD、MOBILE-FIELD。 | `project-relay-field1.log` 三组 24/24。候选 `adq15-entry4` 指纹 `4a14ccfdfb590b1b705b8210a07e2b642c03476c1292be3eda89b1a538c3f6cf`，`adq15-entry4.log` 2/2 配置、1/1 实窗。原两轮 4 次同源表单 303，模拟核验后两页自动进入静态结果，停服仍可读，无新增 POST。Windows 双机和 iPhone 的真实回执仍属 `adq15-public1`，未复用为新版本通过。 |

### 10:45–10:53 候选组合回归

- `adq15-entry4` 按项目交接和仅公开 PR 入口共同开启的临时候选。10:52:53 结束，完整 `npm run test:review`，Node 1,946/1,946、18 套 Windows 实窗全通过，无跳过。源码前后指纹 `4a14ccfdfb590b1b705b8210a07e2b642c03476c1292be3eda89b1a538c3f6cf`，`adq13-all16.log` SHA-256 `15c840d1b70e2b0ff43940a13c843bc3c92f0615c3b863cf4f6cda254c8139c9`。标准模式两端主动开启的实窗另见 `adq15-entry4.log`，两种配置都保留。主树同一时期的本机相关回归 `receiver-profile2.log` 322/322。
- 新双机入口保留在候选，等待同版实体核对。公开模式已新增 [12 月 15 日的真实访问记录](PUBLIC-EVENT-TEST.md)。11、12 阶段独立检查新发现过期历史经验建议和队列中的项目身份问题，均在后续快照单独修复与验证。

### 10:48–11:02 目标、经验和启动恢复

| 范围 | 方法与发现 | 验收 |
| --- | --- | --- |
| 12.1–12.3 目录 | `core/{goal-cost,workflow-goal,goal-execution,goal-workspace,project-commands,proposal-workspace,engine,device-decisions}.cjs`、主进程、`tests/goal-project-identity.test.cjs`。排队、手动暂停重开、强退后重开时，同路径替换可先复制新项目并跑 4 次基准脚本才被拒绝。现复用源对话持久目录身份，在初始化、异步额度后、草稿生成中、启动测试进程前、续做、人工补证及采纳时复核。启用范围回退后仍可核对差异、明确保留草稿或取消，不能继续执行或采纳。 | 独立 2/7，初修 9/11，补草稿内和进程前两处后含回退共 15/15。旧库无目录记录不会绑定现在的目录；同一原目录移回后明确恢复可继续。主树 `goal-origin1.log` 191/191，零跳过。 |
| 11.2 候选 | `core/experience-candidates.cjs`、`tests/experience-goals.test.cjs`。原审查引用过已删除任务经验和过期通用原文，旧尝试仍可出现在新建议中。仅在能与原始用户要求或有效补充独立核对时摘录，其他情况改用通用建议，历史证据不改。 | 独立新增 0/3 → 3/3，相关 53/53。真实 Engine、临时跨项目库和模拟提供方，新尝试的未引用意见保留。 |
| 11.3 上下文 | `core/{experience-context,engine,providers,codex-provider,antigravity-provider}.cjs`、`tests/{experience-context,codex-context,antigravity-context}.test.cjs`。对同一草稿、工具和会话回溯实际引用，包括历史尝试。压缩前及 CLI 连接后再核对，保留只读用量。运行中撤销经验后拒绝向旧会话即时补充，保留已送达的记录和引用。 | 首测 1/8 → 8/8，补不同提供方与旧尝试后 11/11，组合 70/70。主树 `memory-context-node1.log` 143/143，含两个模拟原生请求边界。即时补充 `memory-steer-red1.log` 0/1 → `memory-steer-green1.log` 5/5。 |
| 10、12 无模型组 | `core/{model-routing,goal-execution,engine}.cjs`、`tests/goal-direct-model.test.cjs`、`fixtures/desktop-night-window.cjs`。按原项目读取额度保留要求、按草稿目录核对实际能力；计费、目录、会话权限、回报与声明一致性沿用一次授权和原始费用。预扣前最后一次校验，返回不符时保留已实际派发和金额，不接受编辑。 | 独立 3/20、1/5、0/1 修复后 26/26。主树 `goal-direct1.log` 305/308，原付费上限及两类接管错误提示被通用提示覆盖。恢复相应优先级，不改原断言，`goal-direct2.log` 35/35。全量随后复验。 |
| 9.2–9.3 旧库 | `core/{store,thread-storage}.cjs`、`tests/{store-startup.test,bench-store-recovery}.cjs`。首次迁移的三组建表合并到一个保存点，失败回滚并关闭连接；有效流式补丁与末次中断合并为一次完整写入。 | 与 `adq15-entry4` 比，8 项 2/8 → 8/8，扩展 84/84。UTF-8 和两种 UTF-16、并发只读事务、未解决的交接和压缩状态均覆盖。`adq15-speed1` 仅有两个生产文件不同，指纹 `fd775d2df2cafd8b02d7b16b31aed11b2efdd83b2c31c346e6b99bbcc6c457ec`。正式基准已开始。 |

### 11:02–11:15 真实启动对照、公开事件与扫码

- 阶段 9.3 对照 `adq15-entry4` 与仅含两份启动修正的 `adq15-speed1`。独立 5 对 96 轮长对话中断恢复，开关库合计中位数 84.077 → 58.955 ms，WAL 5,347,792 → 2,678,032 字节。500 条已迁移历史重开库接近持平。副屏再交换两端顺序，共 40 次独立启动，首次迁移第一条历史可见中位数 1,333.29 → 1,259.02 ms，普通重开 1,051.68 → 1,075.09 ms。未承诺日常启动稳定提速。原始数据、前后顺序、分位数与可复现命令见 [Node](PERFORMANCE.md)、[Windows](PERFORMANCE-ELECTRON.md)。
- 阶段 13.1 `adq15-entry4` 公开 #647 实际双轮 19 GET，提醒 1、0，第二次晚 3 ms。仅公开候选 `adq15-public3` 指纹 `d16849f07656d60ebdfa5b4f10f0754ee314a7d0ed70da6cb275e782b6434a0c`，定向 67/67、`smoke-composer-order-ui` 1/1。真实 #647 窗口另有 10 GET，44 条，优先 1，跨项目隐藏、消费后不重显。账号与模型调用 0。原件 `public-only-watch2.json`、`public-only-view5.json`，见 [GitHub](PUBLIC-EVENT-TEST.md)。
- 阶段 13.3 `ui/{DeviceControl.jsx,device-control.css,device-pairing.mjs}`、`tests/{device-pairing.test,smoke-dispatch-access-ui,fixtures/device-address-ui,bench-electron-history}.cjs`。本机生成仅含 Tailscale 访问地址的二维码，仍须独立配对码，切换目标清空勾选，读取状态失败隐藏地址和旧码。查找期间不能开启。新增构建依赖 `uqr@0.1.2` 和测试解码器 `jsqr@1.4.0`，仅获取固定公开版本、关闭安装脚本，锁文件逐项复核。两份 package 元数据和 `scripts/package-win.mjs` 同步许可证清单，未执行打包。
- `address-qr1.log` 地址正反例 1/1。`adq15-qr1` 副屏从实际窗口像素解码得到确切的显示地址，停用、断线、同名设备切换清权和完整套件均通过。网络只用回环，地址模拟。测试同时观察到原夹具虽替换实际模型调用，却仍能探测本机 Antigravity 目录。目录读取报错，未用真实模型推理。现已在本套件替换工具探测、目录和额度读取，正复验 `adq15-qr2`。

### 11:15–11:31 并发保护、公开事件和单台手机

- 公开订阅单独开放的候选 `adq15-qr2` 指纹 `7eba1448ea6bc44c29dd54966973f8a2a7f2ad3a13963ba31d932cabd3a471d9`，定向 29/29，副屏派发套件 63,746 ms 通过，读取并解码实际窗口二维码像素。11:16 真实公开 PR #335 另有 8 次匿名 GET、9 条、提醒 1 次，已停用并离线重核，见 [公开读取](PUBLIC-EVENT-TEST.md)。`adq15-qr3` 的只读结果、交付记录夹具也已隔离工具目录，47/47 和两套实窗通过。
- 阶段 9.2 独立审查发现，第二个窗口启动期间，原进程仍可能更新完整对话或连续写入流式补丁。现在 `core/thread-storage.cjs` 读取重启记录时同快照检查未合并补丁，在取得写锁后再次核对补丁标识、时间及版本。另一方即使写入同文也拒绝覆盖。新增 `tests/store-stream-race.test.cjs`，使用另一个实际线程写临时库，UTF-8、UTF-16LE 和 UTF-16BE 三种编码。旧版 0/12，首修 3/12，当前 12/12，写入方中断后新开库仍保留最后的文字和用量。原件 `tmp1yyz5y.tmp` SHA-256 为 `8bbeec64cedb7846e2a4cc6804305dd24255781839aa98eb0fc7b5ae08042e09`。
- 阶段 13.3 `main.cts`、`core/{workbench-features,device-hub,device-bridge,device-network}.cjs`、`ui/DeviceControl.jsx` 以及手机现场脚本与测试，新增独立的单台 iPhone 入口，默认关闭。须用户选中 Tailscale iOS 设备并额外授权任务详情，继续核验网络设备、短码、签名和有效授权，Safari 声明只用于兼容性判断。普通模式、Android 与多设备权限分开。签名回环和网络状态 31/31，现场协议定向 1/1。新版须另验真实设备。

### 11:31–11:45 完整回归、独立反例和计费确认

| 项目 | 结论与可核对原件 |
| --- | --- |
| 完整回归 | `adq15-qr4` 只在候选开启公开 PR 定时读取，前后源码 `4e2223a9c218d908a2880ee8d9b3494c80c2fe16daabcb59651c8899663adbe3`。Node 2,025/2,025，未跳过，副屏 18/18。日志 `adq13-all17.log` SHA-256 `108d0c2d4285eb9e72a3c5fd755dedcd74650293ca46f1a4908fd19207d8498f`。独立审查随后发现以下反例，未直接据此开放。 |
| 恢复性能 | 仅替换两个生产文件的 `adq15-speed2` 重新与 `adq15-entry4` 交替比较。5 对 96 轮对话的开关库合计中位数 77.234 → 55.028 ms，关闭 1.614 → 9.175 ms，WAL 5,347,792 → 2,678,032 字节。500 条历史首次迁移打开 141.150 → 136.129 ms。原始记录见 [性能对照](PERFORMANCE.md)。 |
| 13.1 事件 | 独立 `tests/event-scope-change.test.cjs` 在 `adq15-qr4` 仅 6/21。目录移走后显示暂停，恢复可能自动联网。手动刷新、待办分析和重新确认同一 PR 的版本变化也缺持久暂停。两个连接争同一轮时模拟 GET 6 次，修后 3 次。`core/event-{policy,inbox}.cjs` 现按原授权版本和预计时刻落库，拒绝过时的写入。失效时停止、撤掉旧确认、隐藏原目录信息、允许重置，目录回来仍要重新确认。旧测试新增断言明确核对暂停和再次确认各升一版。 |
| 13.1 提醒 | `ui/{BoardInsights.jsx,event-reminders.mjs}` 及事件测试、`fixtures/board-insights-ui.cjs`。旧待办可能在新项已被处理后冒充新提醒。现在按本次窗口实际通知过的项与版本统计，总数和优先数由一次本机读取给出，禁用失效来源的分析按钮，仍可忽略。按批次查询导致旧模拟响应 3 项失败，增加缺批次、序号和计数反例后专项 152/152，独立 21/21。 |
| 8、13.3 组合 | `adq15-iphone1` 候选 `0f29f172b402507d2ccdb1da7dac9879f273201f4c1472f4d9937ce63feeee16` 实窗 48,398 ms，通过逐项目入口、单台模拟 Safari 及两个 Electron 窗口交还。独立增强客户端断线清屏与撤权 401，网络和移动端 32/32。后续 `goal-standard-ui1.log` 有一次未解码出实际二维码，改用同一张原生图像的精确像素尺寸，要求连续两帧一致后一次解码。`adq15-rules2` 复测 224×224 两帧，内容仅为访问地址。 |
| 10、12 计费 | 旧版 `adq15-rules1.log` 副屏确实保留了原项目的计费勾选。修改 `ui/{Workflows,GoalEditor,Automations}.jsx` 和 `fixtures/goal-metered-ui.cjs`，项目、目标、参数或预算变化撤销确认，创建单次规则保留原授权范围，取消不创建。`adq15-rules2` 复验 58,430 ms，通过模拟预扣 0.4、回报 0.3 USD 与两笔限额。日志 `goal-approval-ui2.log` SHA-256 `a11ff7377b10029b417a2f49b4dccc540a22ebee852b1d70dc511cd90928874c`，真实费用 0。 |
| 12 长期目标 | `adq15-rules2` 指纹 `c796cdf7f305256a7feb73de154fa017b7cefebda8e662cf1aef213c9739d59e`，`smoke-dispatch-access-ui.cjs` 与新 `fixtures/goal-standard-ui.cjs` 标准配置独立临时项目，从普通任务和流程表单创建 v2 规则，手动触发一次，执行中暂停，禁用后续触发。恢复保留剩余预算，真实 Node 验收、模拟审查通过，双确认后仅改测试项目 title.txt。`adq15-rules2.log` 51,141 ms，SHA-256 `07de34111e5d03b9e5c62d2162e5f47d1610393c158458897725d70200a018b7`。未采纳实际产品改动。 |
| 12 跨夜工具 | `fixtures/{overnight-goal-execution,overnight-goal-record,overnight-goal-run,scheduled-goal-station,desktop-night-proof,desktop-night-window,resident-window}.cjs`、三份 `soak-*`、相应测试。两套 Node 限隔离核心并记录实派动作。两套实窗逐次核对实际开关及是否继承试验变量。旧记录不能代替新版。主树 `night-modes1.log` 176/176。事件工具入口另行选择模式。`adq15-rules3` 前后指纹 `efb46263ae8c6d95115099d88e4ec284acdcfed670784003d662c0b34fc08463`，事件实窗含延迟列表、提醒和停用旧待办，通过 18,956 ms，外部请求模拟。四套短测另记。 |

### 11:44–11:48 四项短测和公开绑定复核

- 11:46，`adq15-rules3` 的 Node 普通、定时，Windows 三次启动和持续驻留短测 4/4，独立离线读取 4/4。两套实窗均无试验变量，原报告截图实际可读，最近 24 小时、3 项通过、剩余 0/6 次动作和待本机采纳与事实相符。两套 Node 仍为隔离核心。日志名及回执摘要见 [夜测](OVERNIGHT-TEST.md)。今晚需新建四组真实计时记录。
- 阶段 13.1 已有分支授权发生变化时原先仍会先发一次匿名 GET。新增 4 个反例 0/4，现在每组读取先核对已知的本机提交，保留读取后的远端与本机复核。Git 元数据缺失暂停，不能变成联网重试。`core/event-public-pull.cjs`、`core/event-inbox.cjs` 和 `tests/event-public-pull.test.cjs`，7 组关联测试 158/158，含另一个窗口的停用、忽略和并发任务。原件 `public-check-red15.log` 和 `public-check-green15.log`。
- 11:47 冻结 `adq15-rules4`，源码指纹 `25e05ad188988a8fe10e40b94709a484fed0c6283b6a3d9e148a73a7199cd15c`。四个候选开关同上，运行 `adq13-all18.log`。工作树仍是默认限制，未对日常工作台放行。

### 11:49–12:07 交接回执、模型和权限

- `adq15-rules4` 11:54:41 组合回归 2,062/2,062，跳过 0，副屏 18/18，前后源码一致。原件 `adq13-all18.log` SHA-256 `6bd1a65577ca45c9fdc0b2602bd5722295829987431169958fe0febe3393ccff`。11:56 将环境、Git 和只读验收串在一起的 PowerShell 被自动审批以 `blocked by policy` 拒绝，命令没有生成回执。随后在受测副本直接运行工作台自带的只读窗口验证，11:57 #335 八个 GET、两条行内评论、七条 Issue，当前项目合并提醒 1，其他项目 0，已读不重显，关闭后 `--check` 同版。临时目录 `ad-public-window-xTsc7f`，`public-only-view7.json` 的 SHA-256 为 `393f4d06c1f407839dce7fb8f9ac35088f4688694bec384a5fe787c4e84a8859`。另启动 #647 双轮验证。
- 9.1 明确修改后限定回复与只要建议均有误判。扩展 `core/permission-policy.cjs` 的明确多文件、保存、单行输出和「只返回」解析，保留禁改、待同意、示例、程序逻辑和审查只读。新增 `tests/dispatch-reliability.test.cjs` 两组原失败后全文件 11/11，`smoke-dispatch-access-ui.cjs` 通过预览、实派与临时交付文件检查。与计费和调度共 16 组 245/245，`account-and-policy15.log` 摘要 `22bc77e8846ce5331a7e08acfc062df6aacff01b81541409117e01f6d662aaa5`。
- 10、12 独立复核 `core/{model-routing,efficiency,model-strategy-history}.cjs` 和 `tests/{model-routing-bounded,model-planning-type}.test.cjs`。普通任务缺费用硬上限时不推荐需要该上限的适配器，原组设置、明确指定和禁止容灾仍生效。规划阶段不再把经理本人的只读权限认成全轮只读。对可信长期目标拆解按规划归类，不能把多人共同完成的必需答复或不可信执行记给单个开发模型。模型组初次 2/12 → 12/12，规划初次 3/5 → 5/5，作者归属初次 7/9 → 9/9，扩展 262/262。临时库和模拟提供方。
- `core/cli-bridge.cjs`、`tests/cli-{adapters,compatibility}.test.cjs` 和 `CLI-ADAPTERS.md`。登记时未计费、运行时增加硬上限的外接工具，原直调仍发送了模拟正文。现每次提交前在临时目录独立核对，未获授权时不提交。初次 0/1，组合 108/109，唯一失败为旧测试未记录新增的两次握手。补严格握手顺序、无正文、各次独立目录与清理断言，35/35。没有使用付费模型。
- 阶段 8 同一任务再次移交拒收后，上一轮长期只读的「交还包」和本轮「拒收回执」都能导出，旧界面会误导用户选择旧包。已改 `core/{relay-workbench,task-relay}.cjs`、`ui/TaskRelay.jsx`、`main.cts`，加本轮回执、送达提示、编号、分类型默认文件名及重名保护，旧库原项目未登记时提示重新选择，不放宽目录检查。`tests/relay-workbench.test.cjs` 三项初次 0/3，修复后关联 78/78。
- `tests/smoke-composer-order-ui.cjs`、`fixtures/{relay-ui,relay-manual-restart-ui}.cjs`。旧默认文件名失败见 `adq15-export1.log`。第二次两端完全相同，预览显示 0 项，原测试预期需写文件失败，保留 `adq15-export2.log`。另启来源窗口写入明确的第三版差异后，核对 1 项需写入再拒收。旧包被拒、不会覆写同名文件，来源保留第三版、目标保留第二版只读。`adq15-export3` 前后 `64723f71d26e425629486027e440255a5d01bea0bb255ab0dff0e1867bbdff57`，两套实窗 71,666 ms 和 59,697 ms。标准候选六进程退出 0、73、0、74、0、0，重导出字节一致。两份日志 `adq15-export3.log` 与 `project-export15.log` 的 SHA-256 为 `fca1f03f3d8939a6cc551fa34a5e45b2299fe2b0ee930e4d4dfebbf47b20c955`、`182ab6782496ac699ad37468a60d6a94796eb6817d31a2d1ac9acc18ea7eec48`。
- 13.3 `scripts/verify-mobile-field{,-session}.cjs`、`tests/mobile-field.test.cjs`、`MOBILE-FIELD.md`。实测回环中先发起请求、后续期、才读完会误计为续期后读取，改按请求开始时刻和已授权动作核对。新增 `--check-iphone`，现场模拟 15/15。11,993 ms 的签名回环仍不可算真机。三份历史验收原件普通读取保持原结论，严格检查均拒绝，原件未变。
- 阶段 8 两端验收脚本、`field-pair-panel.cjs`、`tests/relay-field.test.cjs`、`RELAY-FIELD.md`。签名增加实际配置、逐次进入次数、重开次序，连接按 Windows 身份持续核对。`check-project` 对上午 `CABB663F144E975C` 返回 historical、unverified、退出 1，原快照 `check` 仍为通过，原件未改。

### 12 月 15 日 12:08–12:15 · 现场工具、公开读取及扩展检查

- `project-field-green15.log` 设备与交接工具及关联检查 104/104，耗时 164,689 ms，SHA-256 `650ba6aca544e1b70eccdca09eaea994bf9dc089226f3743fbd1107afc8446bf`。候选 `adq15-field5` 在隔离副本开启项目交接、单台 iPhone、公开事件和长目标，完整回归日志 `adq13-all19.log`，源码指纹 `aa3e1ac6f9644596055a888fff1afd0b5d8ba31183a70fe787ad1971e58e8ba1`。Node 阶段 2,093/2,093，实窗另记。
- `adq15-rules4` 公开来源 #647 真实计时两轮，11:58:11.519–12:13:42.380，第二轮迟 12 ms，19 次 GET 全部为 200，事件均为 44 条，提醒分别 1 次、0 次。库完整且版本一致，原件与摘要见 [公开事件验收](PUBLIC-EVENT-TEST.md)。独立复核发现手动刷新后优先级被覆盖、暂停状态提示错误及旧页面跨版本读取问题，修复前保留日常限制。
- 阶段 12 报告筛选会停在打开页面时的时段。新增模拟闰日及跨月、跨页过期反例，初次 0/1，`core/goal-report-page.cjs`、`ui/GoalReports.jsx`、`tests/goal-report-page.test.cjs` 修正后专项 2/2，实窗待复验。独立复查发现补交人工证明后待办、恢复按钮和报告轮次可能沿用旧状态，单独修复。

### 12 月 15 日 12:18–12:25 · 冻结候选回归、核对依据和同步来源

- `adq15-field5` 在 12:18:30 组合回归结束，2,093/2,093，跳过 0，副屏 18/18。结束指纹仍为 `aa3e1ac6f9644596055a888fff1afd0b5d8ba31183a70fe787ad1971e58e8ba1`。原始 `adq13-all19.log` SHA-256 `3ca80a17c07fa55f5579651ec97991bd5786958f0c37727d02558ef2d7233703`。后续按修复结果另验。
- 12.2、12.4 `core/{workflow-goal,goal-execution}.cjs`、`ui/GoalReports.jsx`、`tests/goal-manual-readout.test.cjs`、`tests/fixtures/goal-pages-ui.cjs`。首次人工结论与已补证的最新轮次分开，新增 `canResumeNow`，必需项待确认时无恢复按钮。已损坏的人工证据不能通过提交另一项或恢复重新生效。授权经理所有候选预扣额都超过余额时不建议恢复且不再消耗动作。先后 0/3、4/6 和 9/12，修复后新增 13 条及相关 13 文件 216/216。独立临时库和模拟提供器。
- `adq15-readout1` 实窗 `filter-actual15-1.log` 83,877 ms，副屏真实时钟移除第六项、分页自动收起，人工提交后轮次更新、保持暂停、无直接采纳且无新增派发，截止时自动收回按钮。源码前后 `d53f1b06ae6e06da4ec1b7324e392d8272eaf5d9b7d45e6597ebad5a7544e9c5`，日志 SHA-256 `758a115a981fc06c69b5a2a5fb167ed02e7170cdebc27768b23ca043378b2745`。后续预扣逻辑未含在这份窗口记录。
- 13.1 `main.cts`、`core/event-inbox.cjs`、`ui/BoardInsights.jsx`、`tests/{event-scope-change.test,fixtures/board-insights-ui}.cjs`。手动同步绑定所见版本，不改未变更内容的优先级或重复提醒。暂停入口明确说明重新预览，拒绝原目录变动、缺版本、重置前的旧请求。初测 0/4，修后 4/4，扩展 144/145，恢复目录核对的错误优先级后 145/145。旧断言未动。`adq15-public4` 仅开放公开 PR，开关 2/2，模拟 GitHub 的副屏 `refresh-live-ui15-1.log` 21,095 ms，通过，SHA-256 `ea19324ef5e5c0071799b228892734ce802093edc08dd3894993e38efe210042`。
- 同一公开候选 12:21 实窗 #335 匿名 GET 8 次，2 条行内评论和 7 条 Issue，合并 1 次，其他项目隐藏，已读不重显，无账号调用或派发，重开复核同版通过。`ad-public-window-2eD0GK` 和 `public-only-view8.json` SHA-256 `d90d2ff709477d9399cc2b5f79a20855d1a0a94469ac74f164add15bd78a89b6`。12:22 启动同一版 #647 计时两轮。
- 8.1 复查命中五处问题。写入权展示、切换项目资格和接管期间移除提示，新反例 0/2 → 2/2。关闭入口后核验返回包缺成功确认，暂停后中断文件修复未说明阻塞原因，0/2 → 2/2，定向 15/15。当前修改 `main.cts`、`core/{engine,relay-lock,task-relay,relay-workbench,relay-context}.cjs`、`ui/{src,Conversation,TaskRelay}.jsx`、`ui/workspace.css`、`tests/{task-relay.test,relay-workbench.test,fixtures/relay-transfer-ui,fixtures/relay-manual-restart-ui}.cjs`。新副屏与组合回归另记。

### 12 月 15 日 12:25–12:33 · 项目交接与跨夜短测

- `ownership-core15-1.log` 8 个文件，108/108，耗时 176,123 ms，SHA-256 `2b3439e06b4d257f1a7194b27446513f58e1353a2e242f14c4e9b47a788a1c9f`。标准项目副屏 `adq15-owner1.log` 66,654 ms 通过，SHA-256 `616b8b1c8719fa390d9620ded46a3f1a98651a0c7176f617282fe6d341799b29`。加入未登记项目切换和预算实窗场景，`tests/fixtures/{relay-transfer-ui,goal-metered-ui}.cjs`。
- `adq15-owner2` 四项候选的指纹为 `325d40ec865d3e9210374032d94d790db053183bcd816a0ba7e88d34abba595c`。实窗 `smoke-composer-order-ui` 80,429 ms，`smoke-dispatch-access-ui` 61,558 ms，前后指纹不变。首次计费预扣已用尽，人工项可补，恢复与采纳不可用，动作和调用数不增加。两套独立 Windows 窗口用回环 TCP 与模拟设备、临时项目，切换失败的项目保持连接，冻结和交还状态与项目列表、对话及按钮一致，未发送草稿保留。标准开关六个进程退出 0、73、0、74、0、0，恢复时关闭入口仍有本轮编号和恢复说明。日志 `adq15-owner2.log` SHA-256 `21d96fd0462c6dea030cc417a3fe607653aecaee1077fbaf64dcf131a6e46976`。
- 同版现场预演 `adq15-owner2-practice.log`，双端回环 4 包，15 次锁检查，开启 6 次，`projectProtocol=unverified`，手机脚本 15/15。日志 SHA-256 `911acefedbeba8d223f2c49dc76b2ff71c2d53968a1f5e8179e2e24ffab36125`。12:27 指定 Windows 在线，iOS/Android 各 0，未开启设备通道。另核对本机 PATH 与默认安装位置均没有 `gh`，账号同步不能实测。电源记录仍 open，未观察到本轮锁屏和休眠。
- 12.4 同一版本四项短测、四次独立读回、实窗报告图核对已完成，详见 [短测记录](OVERNIGHT-TEST.md)。真实跨夜未验证。组合回归在 `adq13-all20.log` 另记。

### 12 月 15 日 12:37–12:45 · 公开同步复查、窗口回归与重命名恢复

- 13.1 `adq15-public4` 12:22:18.128–12:37:50.956 对公开 #647 的 2 轮读取完成，共 19 个 GET 均为 200，第二轮比计划晚 15 ms。44 条待办的编号与版本相同，提醒 1、0，预览、账号、派发和任务创建均为 0，关闭时库完整。原件见 [公开来源验收](PUBLIC-EVENT-TEST.md)。
- `adq15-owner2` 组合 `adq13-all20.log` SHA-256 `5fa44336219b0ea1f3a09b1a0d61aea24f52ed3b450b12b674ea661da191cd2c`，Node 2,115/2,115、未跳过，副屏 17/18，组合失败。项目选择专项在新增目录身份复核时访问了仅用于显示的 D 盘示例路径，得到 ENOENT。原有夹具只映射了目录选择。只在 `tests/smoke-project-selection-ui.cjs` 对身份校验增加同样的真实临时目录映射，断言 6 个目录身份不同且始终一致。生产代码未变。单文件复验 `adq15-select1` 指纹 `47b78e031ab21bcda86f88eed172f9f92ec0ee08c01c512b99de3c90ca69c032`、实窗 12,057 ms 通过，`project-selection15-1.log` SHA-256 `a3e1d5523e762ad8c66fa7afb95b8504f8e2a817cbbd20266305183729d7c6c9`。保留组合失败记录，待重跑新版本。
- 8.1 `core/{engine,relay-lock}.cjs`、`main.cts`、`ui/src.jsx`、`tests/{relay-consistency.test,task-relay.test,fixtures/relay-transfer-ui}.cjs`。按原目录身份识别被替换的原位置及改名后的项目、子目录，恢复原目录后重新判断。旧库没有登记过的子目录也依据历史索引显示冻结，提示查看原项目。无交接时不扫描历史，显示状态不作为写权限依据。初次 0/4，新增及原一致性 5/5，含移除与切换过程中目录再变等的定向测试 6/6。
- 13.1 `core/event-inbox.cjs`、`main.cts`、`ui/BoardInsights.jsx`、`tests/{event-scope-change.test,fixtures/board-insights-ui}.cjs`。复现公开订阅页上原账号事件在另一个窗口重置后被按当前来源确认，已有手动刷新版本不足以保护确认。单项目和全部项目均按事件自身项目校验所见版本，创建只读任务前再核验。按钮和卡片注明匿名或本机账号。新增 0/5 → 5/5，8 组 175/175，待实窗。
- 新增文档索引 `README.md`。桌面使用说明补充预算、核验、交接状态与订阅。两个性能候选只在冻结副本 `adq9-history3` 与 `adq9-rich3`，各自 24/24 离线检查。试验结果待记录。

### 12 月 15 日 12:45–12:54 · 首屏实测与新候选

- 重开、首次迁移各做两批并交换构建顺序，共 40 个 Electron 窗口，500 条历史及 11 份内容核对一致。重开首条可见中位 1174.24 → 1135.59 ms，首次迁移 1377.02 → 1365.44 ms。重开切换 P95 增加 2.90 ms，工作集未明显变化。保留 `ui/src.jsx` 普通行重绘优化，自动化日期继续实时重算。原始文件、SHA-256 和样本单位见 [历史窗口性能](PERFORMANCE-ELECTRON.md)。长对话测量新增 `tests/bench-electron-conversation.cjs`、`fixtures/bench-conversation-*.cjs` 和 `bench-conversation.test.cjs`，原脚本仅导出复用函数。离线 3/3，`conversation-quick15-1.json` 一对短测通过，未据此合入正文优化。
- 冻结候选 `adq15-owner3`，输入 `7acceb260709456395115c4c3de14b1f2cd11202ae7d90eb52a71b0eca712bb8`。实窗四套分别 21,222、10,402、58,518 和 63,392 ms，通过收件箱、目录选择、历史搜索、标准候选双工作台及多进程手动恢复。确认携带该事件项目的策略版本，收件箱说明账号及匿名的不同来源。旧库子对话在关联项目交还后仍只读，「查看原项目」打开原交接记录。指纹前后一致。日志 `adq15-owner3.log` 的 SHA-256 为 `695dc9414c69c8b8714702ca8c63ead313c7f3234b3e39fe501bd1182d23f429`。
- 同版演练 `adq15-owner3-practice.log` SHA-256 `377777dd7e73c6eac61c02d99633178411d4a7417ad9e6458dcad4747c6c9390`。标准候选回环检查 4 份密文、15 次冻结、6 次主动开启，仍为 `projectProtocol=unverified`。手机检查 15/15。双机授权范围内输入为 142 个文件、1,928,758 字节，清单 `c713e28c1337d3011ca73137848f9b08acb08a3bfffc53422b60c45f5e614451`。12:51 已合并询问两台电脑和手机的现场时间，尚未开启外部通道。
- 原工作树 `inventory-owner3.json` SHA-256 `574045712cd09bf56d661f14eaffd7f24fba3ac24d87e961af03d42be29f3654`，接手 416 份文件无缺失，295 份未变、121 份已有改动、162 份新增。截至 12:51 源码输入 `7ed164f66276229e2704e469a8debfc2284457c1e5272c41f0c47c6b78672dcc`，默认限制保留。完整回归另记。

### 12 月 15 日 13:02–13:27 · 组合复验、长对话及截止保护

- `adq15-owner3` 在 13:02:29 组合通过，Node 2,127/2,127、跳过 0，副屏 18/18。前后源码 `7acceb260709456395115c4c3de14b1f2cd11202ae7d90eb52a71b0eca712bb8`。日志 `adq13-all21.log` 的 SHA-256 为 `4e84d9b298f30bb766eed22d82a22035b636edbec0338402e3cd4ca77cbb7caa`，覆盖上次目录选择回归。
- 同版 #335 真实公开窗口 `ad-public-window-xZ54rh` 八次只读，行内评论 2、Issue 7，提醒一次。#647 12:57:43–13:13:14 真实 15 分钟两轮，19 个 GET 均为 200、第二轮比计划晚 7 ms，44 条事件版本一致且无重复提醒。无账号调用、派发或外部写入。只读核对见 `public-only-view9.json` 和 `public-only-watch5.json`。
- `ui/components.jsx` 保留按相同文本复用正文的改动。96 轮长对话，2 批互换顺序共 10 对 40 个实窗，输入中位 43.75 → 38.60 ms、收尾工作集 1,008,678 → 971,316 KiB，首次打开执行中对话慢 43.62 ms。见 [性能记录](PERFORMANCE-ELECTRON.md)。窗口使用合成数据和真实 SQLite、IPC、浏览器绘制。
- 阶段 9.2、12.1 新增 `core/goal-clock.cjs`、`tests/goal-clock-{rollback,multi}.test.cjs`，修改 `core/{store,goal-execution,goal-plan,workflow-goal,engine}.cjs`、`ui/GoalReports.jsx` 和 `tests/goal-expired-readout.test.cjs`。旧实现观察截止后回拨仍能重新补证、恢复、应用迟到回复，13 项先过 2 项。保留原始版本和验收依据，单独保存截止与本轮已观察时间，在同进程使用单调时钟约束排队和执行。重开、操作前、异步返回后复核。首轮 58/58，事务回滚、老库补表、坏记录和页面时钟回拨追加初次 1/4，修正后 4/4，扩展 313/313。
- 真实 SQLite WAL 写竞争及刚读到剩 1 秒后回拨，初次 1/7。加锁或回滚期间仅为本轮写本地时间恢复记录，另一个连接操作前可见；已确认的正常任务仍用原期限。首次扩展 35/36，一项正常等待任务误停。改为保护已核准队列的较短时限，36/36。补真实等待 1.1 秒且不释放工作槽反例，0/1 → 与原正常队列正例 2/2。最终 24 文件 348/348，0 跳过。日志 `clock-cross15-2.log` SHA-256 `5df11bc0cd82bf6458dcd5c4000077587fd2d253693d4039306cfc5deb0be4ae`。只在测试进程模拟时间，未改系统时钟。
- 首版测试子进程断开 IPC 后等待未结束。已确认并停止只属于该测试的进程，第二版改为子进程收到释放指令后提交、关闭并结束，完整反例重跑。失败临时目录 `ad-long-goal-eXdlwr`、`ad-long-goal-20nLKh` 均保留。前一目录的 PowerShell 清理被自动审批拒绝，理由仅为 `blocked by policy`，没有绕过。
- 冻结 `adq15-clock1` 581 份文件，原工作树指纹 `9c15b51e3063c291074cbe5219fc65ad7a7a059759a07dc9e61cf21d15eb3514`。四项候选同上，构建通过，指纹 `fbf4490dfc2a173d86c1902b1ae90bf1b303271632c9bc0942f53ca9f23744d9`。#335 真实窗口 `ad-public-window-q0h7cQ` 八个 GET、9 条事件、提醒一次，已复核同版。组合与定时读取另记。

### 12 月 15 日 13:28–13:40 · 截止记录、窗口退出和测量

- `adq15-clock1` 13:34:46 结束，2,151/2,151，0 跳过，18/18 套副屏实窗，前后指纹同上。`adq13-all22.log` SHA-256 `4f20fdf4c7ed35ca2b9712c39b604a603e566c17f47db7ad3b9ec96772f08b46`。已另做 4/4 短测、现场工具本机预演（4 份包、15 项锁、6 次项目入口、15 项移动流程），见 `OVERNIGHT-TEST.md`、`adq15-clock1-practice.log`。未折算成跨夜、双机或手机结果。
- 此轮组合测试之后的源码另验。`core/goal-clock.cjs`、`store.cjs`、`tests/goal-clock-{multi,recovery}.test.cjs`。SQLite 保存期间跨过截止时刻 0/1 → 1/1，时间恢复记录被截断 0/3 → 连同已有多连接用例 11/11。损坏记录阻止继续和补证，允许读取、取消和关闭，其他目标独立保存。`clock-write-green15.log` 和 `clock-recover-green15.log`，后者 SHA-256 `546402bf7618c3cc841ea75350b7501cfbc0cb3a0179e71f746e0d41ff279035`。
- `main.cts`、`core/windows-ui-suites.cjs`、`tests/smoke-tray-overview.cjs`、`tests/fixtures/tray-close-error-ui.cjs`。第一次正常实窗保留原筛选、托盘和单实例断言。第二次真实打开同一临时库，真实关闭后注入异常。`adq15-quit1` 超过 15 秒挂起，`quit-red15-1.log` 退出 1。改为单独收尾并保证执行退出，`adq15-quit2` 两次启动共 3,233 ms，实际关闭一次、报错一次、任务未重派、SQLite 完整。退出时另有 Chromium GPU 诊断，未影响断言。`quit-green15-2.log` SHA-256 `87e0351ef7e49e0ae9ef7f79f07fc2e026f1fdebf5b66570e4fcbccc62a6d9b5`。独立审查另复现了队列保存更早抛错，正在继续核对。
- `tests/bench-goal-clock.cjs`、`bench-goal-overview.cjs` 真库同样本 5 组，独立子进程只读时钟越过截止。500 条到期任务，新增截止保护前开库中位 17.71 ms，逐条提交后 234.20 ms，日志 2,970,552 字节。两版原文、计划、绑定、分页及完整报告相同，动作和调用均为 0。原件 `perf/clock-open15-1.json`。保留保护，继续检查集中落库的效果。

### 12 月 15 日 13:41–13:49 · 批量到期、正常退出与公开订阅

- `core/goal-clock.cjs`、`store.cjs` 在自有事务批量写入已确认到期的目标，仅在提交后记为已保存。失败、忽略单行、落库后未正常退出和回拨反例在 `goal-clock-recovery.test.cjs`。6 文件 81/81，`clock-batch15-1.log`。同等保护下 500 个目标首次开库 232.77 → 34.24 ms，WAL 3,122,992 → 74,192 字节。重开无改善，重开后全量报告中位增加 1.57 ms。完整对照见 [性能数据](PERFORMANCE.md)。
- 13:42:39，`adq15-clock1` 的 #647 两轮按时完成。19 次匿名 GET 都是 200，44 项未变，提醒 1 次后不重复，预览、账号调用、模型派发及写入 GitHub 都是 0。见 [公开同步原件](PUBLIC-EVENT-TEST.md)。将 `workbench-features.cjs` 标准配置的 `publicEventSync` 置为真，更新 `workbench-features.test.cjs` 和 `smoke-dispatch-access-ui.cjs` 的逐项预期。首次使用需要本人选中项目并预览后确认。账号自动读取仍关，未启动用户日常工作台。
- `core/engine.cjs`、`tests/engine-close-recovery.test.cjs`。活动调用和两个排队任务共用隔离项目，真实 SQLite 触发器故障和另一连接提交权威版本均导致提前中断，2/6 → 6/6。现按线程记录失败并停止派发，健康队列可收尾，活动工具收到一次停止信号，重开两次并发调度无重复。等待停止改用单调时钟。
- `main.cts`、`windows-ui-suites.cjs` 及托盘用例继续修正。首次注入停止派发后的同步错误，`adq15-quit3` 弹出错误对话框。核实测试路径、PID、启动参数和父进程后只结束该隔离进程。测试增加未捕获异常直接判失败，`adq15-quit4` 再次复现。逐个收尾后 `adq15-quit5` 通过，加入退出期间二次退出又在 `adq15-quit6` 失败，第二次请求会早于执行器停止和数据库关闭。现重复请求等待同一次收尾，`adq15-quit7` 3 次副屏启动共 3,836 ms，`quit-repeat-green15-7.log` SHA-256 `c0a2fef5b2cd766d84e5dc777d0ff7c9293f1bbb0a10b94c3e070b5d952d6557`。
- `core/model-strategy-history.cjs`、`tests/model-strategy.test.cjs`。均衡模式遇到一个部分缺证的候选，原可比较的两个模型也失去推荐。新增 5 项中 4 项先失败，修复后全文件 60/60。按共同指标数、可比候选数和固定指标顺序选组，再据已有数据排名。授权、混币和单项偏好不变。模拟提供器，无真实计费。
- 手机端 `device-decisions.cjs` 和对应测试修复回拨后截止状态与桌面不一致，2 个反例先失败，修后 15/15。扩展 25 文件含退出、权限、模型、自动化、公开事件、手机共 577/577、0 跳过，`exit-combined15-1.log` SHA-256 `26d58f6e40737ebe1600fcc92517ad848aa2ebe34ee1300186d1950687a41391`。另由 `verify-mobile-field-session.cjs`、`mobile-field-fingerprint.test.cjs` 绑定实际核心依赖，专项 1/3 → 3/3。三份手机历史结果本体未改，均不作新验证。

### 12 月 15 日 13:49–14:07 · 经验有效期与正式现场准备

- `core/experience-expiry.cjs`、`experience-layers.cjs`、`project-experience.cjs`、`store.cjs`、`ui/ProjectExperience.jsx`、`tests/experience-expiry-observed.test.cjs`。到期项目来源、单独到期全局版本、旧计划和旧修改预览最初 0/5，修后 5/5。真实 WAL 写锁、未提交保存点、失败编辑、职位和任务范围扩充至 10/10。独立复查发现读取到决定间刚到期时仍能复活，10/12 → 12/12。现按版本记不可逆的过期事实，原有效期、经验正文和引用不改。重新确认生成新版本。跨模块首次 280/280，批量落库后局部 48/48。
- `tests/fixtures/project-experience-ui.cjs` 追加实窗。冻结 `adq15-exp1` 的 `smoke-composer-order-ui.cjs` 67,026 ms 通过。原时间保留，隔离进程一次 IPC 读到过期再回拨，窗口标出通用版 v5 已过期。新任务无引用，单勾跨项目授权无法恢复，单独启用后仅引用 v6。未改系统时钟。原件 `experience-clock-ui15-1.log` SHA-256 `21744e14cedc99ff09b7ae0ddef61e6a21522a6cd993fbd5dbca754028429295`。
- `bench-experience-expiry.cjs`，100/500 条、每档半数过期、真实双连接写占用、各 5 对。有写占用只把观察连接的等待设为 5 ms。500 条常规首次匹配 103.02 → 10.19 ms。下一轮优化避免已存恢复标记的重复等锁，冲突时复读 74.93 → 8.80 ms。完整数据和退化另记。未访问账号或日常数据库。
- 优先处理真实跨夜，Windows 接电空闲 30 分钟可睡眠。新增 `core/night-power.cjs`、`tests/night-power.test.cjs`、`main.cts`、`preload.cjs`、`ui/{Automations.jsx,automations.css,src.jsx}`，限长期目标候选，默认关闭、接电、本机操作、到点及退出释放。模拟电源 17/17，实际尚未验证。两项跨夜窗口验收增加子进程退出与关库证明，定向 24/24，未改计划和系统设置。
- 14:02:18 用户确认本次双机与 iPhone 及短暂 UU 浏览器操作。冻结 `adq15-field1`，基于 `adq15-exp3` 启用标准项目移交与单台 iPhone，长期运行关闭，未包含其后夜间改动。构建、回环双端和 15 项手机演练通过；指纹 `aa0cad732772691720bc8fd38a2fae3706ab0ad28ab92eeff9b5c45c83f35eea`。14:03 开始现场，接收机等待手动启动。14:06:50 开始同版组合 `adq13-all23`。未把现场就绪当作通过。

### 12 月 15 日 14:08–14:20 · iPhone 实机通过与接收机启动修复

- 恢复后核对首轮：接收端已取回全部 144 份文件，用户截图显示校验 OK，紧随 `EACCES`，控制页拒绝连接，尚未握手。14:15:35 已停来源临时通道，未获签名。UU 远端分辨率变化时浏览器误开 Gemini 侧栏，曾显示分享本机连接失败页。立即收起，没有向侧栏发送提示词。用户后续选择自行操作两台电脑，不再调用 Computer Use。
- `adq15-field1` 的 `adq13-all23.log` 于 14:16:06 完成，Node 2,186/2,186、无跳过，Windows 副屏 18/18，受测指纹与开测前相同。日志 SHA-256 `84afbac40c44fedc816b9c4eaa244ff6b30caca7647d6c544a86ed7e90e983be`。
- 14:10:10–14:15:46 标准单台 iPhone 真实 Tailscale 通道，Safari 协议和同版 `--check-iphone` 全部通过，14:16:49 用户明确确认本轮视觉观察，已撤权、结束共享。见 [手机实机记录](MOBILE-FIELD.md)。Android、物理断网和不同版本另验。
- `scripts/verify-relay-field-target.cjs`、`field-pair-panel.cjs`、`tests/field-receiver-port.test.cjs`、`field-pair-panel.test.cjs`。仅当接收机预选回环端口被拒或占用时，由系统分配一次，不动设备通信端口或系统设置。真实占用、模拟拒绝、其他故障保留等 0/3 → 专项 10/10。日志 `pair-port-green15-2.log`。原问题与端口拒绝相符，未断言 Windows 原始原因。
- 已获本次重试授权。`adq15-field2` 仅在上个冻结版本上替换这四份工具和测试，指纹 `088497161b829f6a2d6c4ae488d63fdf5b5ce6f0f9207541babfa2e0b39a7199`。自动审批拒绝校验并用 Start-Process 打开本机来源验收页，理由 `blocked by policy`。未绕过，用户手动打开，14:20 接收端已取回全部文件。

### 12 月 15 日 14:21–14:27 · 两端标准项目交接与保持运行

- `adq15-field2` 的 [双机实测](RELAY-FIELD.md) 已于 14:21:57 完成，用户手动操作，无 Computer Use。会话退出 0，独立复核源码和双签名也为 0，4 份密文、15 次写保护、6 次项目开启，最终来源已恢复可写。已归档 `relay-D9F3FF290A5C86F7`，原件哈希逐份一致。同一份 iPhone 原件在这个候选的严格检查也通过。组合回归 `adq13-all24.log` 待收尾。
- `core/night-power.cjs`、`main.cts`、`ui/Automations.jsx`、`tests/night-power.test.cjs`。模拟提前解除失败、原句柄失效、主时钟回拨、供电异常与旧申请跨越休眠。修前 17/28，修后 28/28，0 跳过，见 `power-cycles-{red,green}15.log`。未改变系统设置。

### 12 月 15 日 14:28–14:35 · 双机候选全量与实际电源请求短测

- `adq15-field2` 的 `adq13-all24.log` 组合退出 0，2,189/2,189 无跳过、18/18 套副屏实窗，源码前后相同。日志 SHA-256 `b60664fe7d37f5d163e6fe1b63912653ded2f03eee75e88f3b3401865faaf9c5`。另以 `AGENTDECK_TEST_PROJECT_HANDOFF=1` 运行同版标准入口，子进程不传试验开关。定向实窗 53,433 ms，通过自动直传和手动交接，强制中断退出 73、74 后原任务仅续做一次。日志 `field2-standard15.log` SHA-256 `9ce9fe09f3b50294642fba391a87c41a5b951005e5d53beca426906789b25b73`。
- `core/workbench-features.cjs`、`tests/workbench-features.test.cjs`、`tests/smoke-dispatch-access-ui.cjs`、README、开发计划已切换为按项目交接和单台 iPhone 入口。增强多机模式、账号自动同步及长期目标保持隔离。未动用户配置、系统设置或安装版本。
- 新增 `tests/soak-night-power.cjs`、`fixtures/night-power-{window,evidence}.cjs`、`night-power-evidence.test.cjs`。沙箱创建目录连接与硬链接被拒 4 项，原样转到 Windows 运行 `night-power-cross15b.log`，62/62 通过。冻结候选 `adq15-power1` 试验变量关闭、标准长期目标开启。副屏临时项目 `ad-night-window-adJ803` 记录 8/8，工作台按钮、已安装的托盘菜单回调、真实到期均解除，14:33:00.009 结束。关库和独立读回通过，0 任务、规则、模型调用。摘要 `b81b71ad3bcaa468a43b4900f1947c76834f297e574c845288b56c7463d0b21a`。仅短测，未验证真实跨夜。

### 12 月 15 日 14:34–14:37 · 五组现场预演

- `adq15-power1` 的接电、驻留、定时目标、首次失败后复验和三次实窗重开都通过短测。用对应版本的 `--check` 逐一重读均退出 0。详见 [时间和证据目录](OVERNIGHT-TEST.md)。真实跨夜五组待 18:55 后启动。
- 工作树清单 `inventory-field2-1435.json`，原 416 份全部在，291 份原样，125 份有更新，新增 182 份。HEAD 仍为 `df8d48fdc5b95ce850f24184e42bd94e3e75b070`，无暂存、无删除。标准代码构建通过，`standard-all25.log` 正在运行，预期源码指纹 `a74ce717b306138698cc3f5aa36e0bb55d22865e88f17ab5542937f56d32ce17`。

### 12 月 15 日 14:45 · 带项目交接与单台 iPhone 的标准源码

- 标准工作树构建与组合回归完成。Node 2,234/2,234、0 失败、0 跳过，副屏真实窗口 18/18。前后源码指纹均为 `a74ce717b306138698cc3f5aa36e0bb55d22865e88f17ab5542937f56d32ce17`。原件 `standard-all25.log` SHA-256 `5fe41ff234f35787f01c3fd2be0bde4a383ef5c208e39f2d5b122f319a385f54`。标准版的长期目标仍关闭，候选组合 `adq13-all26.log` 单独运行。

### 12 月 15 日 14:54 · 跨夜候选组合回归

- `adq15-power1` 使用标准长期目标入口，`adq13-all26.log` SHA-256 `a6f382daf0255e07aec155c75f6b38ae3862cb799469e4fc61e4e0507802eacf`。2,234/2,234 项 Node，18/18 套真实副屏窗口，0 跳过，受测源码前后一致。真实表单新建、仅一次手动运行、暂停恢复保留预算、测试及模拟审查、两次确认后只采纳临时文件通过。未修改正式项目。
- 接下来在北京时间 18:55–23:35 内于这个不可变副本启动 [跨夜验证](OVERNIGHT-TEST.md) 的五项 `--overnight`，分别留存进程、目录和结果，标准工作树暂不启用长期目标。必须等到次日现场记录完成并各自 `--check` 通过。

### 12 月 15 日 18:57 · 已开始真实跨夜计时

在同版 `adq15-power1` 运行，启动前核对指纹 `61408648ea48dbfe6d15491245b94cf77e4a594e9dad61eb4c2205364179e854`。下列目录在 Windows 用户临时目录，复核时用各自脚本的 `--check`。不要重复启动、改写受测副本或操纵系统时间。

| 脚本（desktop/tests/*.cjs） | 进程会话 | 日志目录 | 核对节点（北京时间） |
| --- | --- | --- | --- |
| soak-workbench-night | 88734 | ad-night-window-HLEBur | 18:57:41 首窗退出，00:02 运行，07:05 重开 |
| soak-goal-overnight | 96006 | ad-goal-night-ZweCkw | 03:30 核验，07:00 返工，07:15 截止 |
| soak-scheduled-goal | 31877 | ad-timed-check-TPutd6 | 00:15、06:35 两次调度 |
| soak-workbench-resident | 98787 | ad-night-window-22oq4u | 共 72 次，06:54 前收尾 |
| soak-night-power | 50380 | ad-night-window-imB8ZT | 中间 74 次，到 07:20 释放 |

另有 `adq13-all12` 被动观察 41310，`ad-power-log-OzfVW5`。18:57 状态 open，系统休眠、断电及该次锁屏未验证。

### 12 月 15 日 19:24 · 应用更新后独立重测

18:57 的五组及电源观察已随应用更新中断。19:23 记录显示首次配置已关闭，驻留最后为 19:18:39 第 3 条，接电最后为 19:07:39 第 1 次中间采样。复查无对应进程，保留原件不计通过。19:24 前后核实 `adq15-power1` 指纹不变，再次使用各自独立的临时目录，未合并样本。

| 脚本 | 新会话 | Windows 临时目录 |
| --- | --- | --- |
| soak-workbench-night | 76799 | ad-night-window-I8nxZH |
| soak-goal-overnight | 58621 | ad-goal-night-GHnP1s |
| soak-scheduled-goal | 5617 | ad-timed-check-BcQBC0 |
| soak-workbench-resident | 33732 | ad-night-window-nFCPJ4 |
| soak-night-power | 56467 | ad-night-window-fWNkgm |
| adq13-all12 被动观察 735 分钟 | 13145 | ad-power-log-oiM73L |

本次驻留按启动时刻实际计划 69 次，接电中间采样 71 次。各项仍以原脚本独立判断。

### 12 月 16 日 00:20 · 第二批三组实窗失败，保留两组核心测试

- 同版复核与子进程退出码分别记录。76799、33732、56467 均退出 1，离线检查仍是 open，不能据此判为继续运行。驻留 17/69，末条 22:05:22，窗口所在屏从 3263914300 变为 3083317905。接电 16/71 次中间采样后触发意外窗口断言，旧回执无法区分显示、焦点和新建。后台阶段启动找不到 3263914300。00:19 无窗口探针仅返回主屏 3083317905。未确认物理原因，未改显示或电源设置。
- 标准工作树 tests/fixtures 下 night-shutdown.cjs、desktop-night-window.cjs、night-power-window.cjs、resident-window.cjs 及 tests/night-shutdown.test.cjs 增加副屏瞬断、主屏变更和意外窗口事件的分项记录。独立审查复现请求退出至关库期间的漏判，现从启动前监听并在发布退出回执前再判。沙箱硬链接 EPERM 后原生 Windows 专项 63/63，四脚本语法及 git diff --check 通过。未改冻结副本。新诊断尚未实窗验证。
- 下次须恢复稳定副屏后重做三组短测和独立跨夜，不拼接样本。长期目标保持隔离。5617、58621 及被动观察独立继续。

### 12 月 16 日 00:35 · 补充现场信息

用户说明副屏由本人关闭，无需处理副屏。上述缺屏按环境变化记录，不推断为工作台故障。旧版接电窗口事件仍无法判定直接原因。保留三组失败，不转到主屏、不改原验收要求。

### 12 月 16 日 00:41 · 按用户要求今天所有实窗改用主屏，三组短测通过

- 以现场主屏 3083317905 运行。三项 soak 脚本在首份回执绑定指定屏幕角色，fixtures/desktop-night-proof、night-shutdown、windows-ui-display、三项窗口 fixture 与 night-shutdown.test 更新。默认副屏不变。手动复现见 OVERNIGHT-TEST.md。用户授权本日主屏，未擅自切换系统显示设置。
- 新副本 adq16-primary1 使用 adq15-power1 原编译和核心文件加本轮测试改动，指纹 5b0e4cc04cbac788fc2ddc3885c79bdcbbd9470f2eefaf8c252d7cc538e19d67。原生专项 74/74，三个 --quick 和同版 --check 都退出 0，均为 primary、quick-only。
- ad-night-window-509rXM 定时任务 00:40:00 执行，00:40:04 复查。模拟调用 4 次、真实测试 1→0。核对报告截图，2/2 轮、4/4 步，待本机采纳。ad-night-window-6ex0vE 驻留 7/7，24 秒，进程 4、句柄 2、监听数 2。ad-night-window-lENHJQ 接电 8/8，00:41:00.005 解除，数据库完整，无派发，无项目变更。
- 三组需在下一可用跨夜时段独立重跑。原两组核心和被动观察继续使用原版本。

### 12 月 16 日 07:01 · 两组核心跨夜通过

冻结 adq15-power1。进程退出与同版检查均为 0，输出留在 .agentdeck-overview-test/progress8/night16-core.json。副屏失败及主屏短测输出另存 night16-displays.json。两组核心均为隔离 Node、fixture-override、模拟提供方，不作为标准界面通过记录。

- ad-timed-check-BcQBC0：00:15 和 06:35 两次调度，子进程模拟中断退出 73，未重发中断任务。6 次模拟调用，实际测试 0、1、0，未采纳。9 条事件闭合，摘要 96a87352f21a89b337deadf5c2883b6b681801795742b7106d9e86c1aa1dac54。
- ad-goal-night-GHnP1s：03:30:00 检查点 active，07:00:01 闭合，源匹配，overnightVerified=true，耗时 41,737,787 ms，峰值 RSS 73,696 KiB，7 次模拟调用，实际测试 1→0，待用户确认显示，未采纳。

### 12 月 16 日 07:40 · 被动观察结束

ad-power-log-oiM73L 观察 735 分钟，退出及 --check 均为 1，incomplete。锁屏解锁、挂起恢复、断电本轮均未验证。保留此前独立锁屏记录。未主动触发。证据 night16-observe.json。下一窗口 18:55 起使用 adq16-primary1 启动三组主屏实窗。

### 12 月 16 日上午 · 阶段 9、10、11、13 补漏与主屏组合回归

- 9：permission-policy.cjs、dispatch-reliability.test.cjs、smoke-dispatch-access-ui.cjs。完成后只报修改摘要、变更文件列表或测试结果的明确文件修改，原先真实派发为 read。修复后独立审查又复现 8 个将时间条件、否定语及无空格第二路径当作文件名的问题，已补反例，11/11。保留只读来源、审查角色与待同意限制。
- 10：model-limits、model-routing、model-strategy-evidence 和 model-strategy.test。仅在排除重复、原作者和额度已耗尽的模型时统一全角、空格与大小写，正向授权仍用原始名称。子 Agent 专项 312/312。
- 11：experience-layers、project-experience、experience-expiry-observed.test。多条选取结束时再次核对经验及来源有效期。两条过期反例修复前失败，子 Agent 专项 79/79。
- 13：device-browser 与 device-mobile-browser.test。轮询时保留未变的授权输入框，避免刷新打断组词。复核发现编号相同时，换版与基线变化会还原旧草稿，按任务、版本、动作和基线绑定后 42/42。模拟 DOM 和回环，12 月 15 日真机记录不覆盖本次手机改动。
- 测试工具：scripts/test-{windows-ui,review}.mjs、windows-ui-display 及其测试、七个 smoke 脚本和 device-ui、device-address-ui、resident-evidence。显式 AGENTDECK_UI_TEST_PRIMARY=1 绑定主屏，不切换到其他显示器，仍查隐藏与焦点。专项 38/38。首轮 std16-a 在 codex-msix-path.test 加载既有工作树的 studio/ModelIcon.jsx 时失败，按相对路径转换嵌套 JSX 后 6/6。未回退工作树现有 Studio 界面。std16-b 组合回归启动，启动前指纹 7a7f35e78f3ff2395526f10a94158cb6b37efb70909b4bbc8f5480f0e8ac27f7。

### 12 月 16 日 09:49 · 当前界面主屏短测

- std16-a 2,252/2,253，唯一失败为嵌套 JSX 测试，未跑该次窗口。独立复核再发现 5 类条件或连接词误判及两种合法中文路径回退，追加含空格的两种变体后修正，权限专项 11/11。std16-b 的 Node 阶段开始后该判定又有变化，最终须以最新指纹复验。
- adq16-main1（b005355408d6）为更改最后几条权限前的副本，保留原 Studio UI。主屏实窗和同版检查均为 0。ad-night-window-UKkaC2 定时报告 09:48 执行，2/2 轮、4/4 步、待本机采纳；ad-night-window-gUuApi 驻留 7/7；ad-night-window-ZhMXqM 接电观察 8/8，09:49:00.009 自动解除。仅短测。输出 main1-quick.json。

### 12 月 16 日 09:58 · 根据用户最新要求恢复副屏

- std16-b：Node 2,253/2,253，窗口 17/18，期间测试源也发生变动，不认全通过。新例“不要修改代码”触发具名保护，实派还禁止二次委派。access16-c 复现委派标记不一致，现同时核对具名保护的整轮只读文案、禁止委派、草稿状态和实际文件。access16-d 在目标机启动时历史子目录恢复与新任务点击竞争，改为先核对已打开历史子目录，再点击，保留原接管项目断言。
- 09:57 用户明确副屏恢复后全部用副屏，主屏 std16-c 在 Node 阶段停止启动器，退出 -1，不计通过。探针返回右侧副屏 3263914300，窗口 x=2744。access16-side1 真实窗口、设备回环和权限通过，48,807 ms。
- 标准版 aa3a3b4719a6be9ece3b06627a500870fb3ed65a0bfc61f072fa426f0bbcf2a5 启动 std16-side1。adq16-main2 仅 Node 2,253/2,253。最新候选 adq16-side1 只切换 longGoals 和两处对应测试预期，指纹 6a673587ac8196fa9d743bd690cbe2dd7ff1db937eaf502aa86dd10f63340e8b。用户要求优先，后续只在副屏。

### 12 月 16 日 10:14 · 最新副屏候选回归

- adq16-side1 五组短测和 --check 退出均为 0。Windows 临时目录 ad-goal-night-PDwJ9Z、ad-timed-check-rD13VK、ad-night-window-vs74yP、ad-night-window-akbUZ9、ad-night-window-BdGSrZ。两组模拟调用各 7、6，未重发。三份窗口均为 secondary 3263914300，定时调用 4 次、驻留 7 条、接电 8 条，10:00:00.010 解除。side1-quick.json 仅代表短测。
- candidate16-side1.log SHA-256 9512c65c9c49628a49736c1e6d723cd42a96558db9664b534fc642b987fb2285，候选指纹 6a673587ac81 前后一致，Node 2,253/2,253，副屏 18/18，退出 0。未对外发布。
- std16-side1.log 标准 Node 2,253/2,253，窗口 17/18。与候选 Node 并行时 smoke-composer-order-ui 触及原 90 秒限制。候选该套 70,994 ms 通过。保持期限与断言，在候选结束后单独重跑标准全部窗口 std16-side2。

### 12 月 16 日 10:18 · 标准副屏回归完成

std16-side2.log SHA-256 83a6b555a7eb3652f8bd81ea6f9c7a77841b6c3283a40ab36c08d169b22c910e，标准指纹 aa3a3b4719a6 前后一致，独立重跑 18/18，超时项本次 69,664 ms。标准 Node 与 UI 分开取证。git diff --check 通过，无跟踪文件删除。待 18:55 仅在右侧副屏启动 adq16-side1 五组。

### 12 月 16 日 18:55–18:56 · 最新版副屏五组跨夜开始

探针确认主屏 3083317905、右侧副屏 3263914300 在线。adq16-side1 指纹 6a673587ac81 和标准 aa3a3b4719a6 不变。模拟提供方，各自 Windows 临时目录，分别用原副本的 desktop/tests 对应脚本 --check 复核。

| 脚本 | 会话 | 临时目录 | 目标 |
| --- | --- | --- | --- |
| soak-workbench-night | 34209 | ad-night-window-UdmqO1 | 00:02 执行、07:05 重开 |
| soak-workbench-resident | 84969 | ad-night-window-0D7SNa | 72 次 |
| soak-night-power | 63692 | ad-night-window-hfnQaT | 74 次中间采样、07:20 解除 |
| soak-scheduled-goal | 22984 | ad-timed-check-EbDAax | 00:15、06:35 |
| soak-goal-overnight | 75443 | ad-goal-night-Wwau8o | 03:30、07:00 |

不改验收副本，不自动切换屏幕，不拼接历史记录。

### 12 月 16 日 21:10 · 仅重跑接电项

63692 退出 1。ad-night-window-hfnQaT 已有 7 次中间采样，20:11:35.416 记录隐藏后显示，未记录屏幕移除或获得焦点，未闭合。日志 side1-power-first.json。代码检查确认托盘图标、打开菜单和同配置二次启动都能唤起，不能从该回执确定触发者。未移除断言。副屏和候选源码未变，21:10 同版新临时目录 ad-night-window-1IARyR，会话 57556，独立计划 60 次中间采样，截止 07:20，不合并原样本。其余四项继续。

### 12 月 17 日 07:22 · 五项闭合，长期目标已进入标准源码

- adq16-side1 五个独立进程退出 0，同版 --check 全 0。持续目标 43,414,676 ms，保留人工确认。定时中断恢复未重发，副屏工作台 00:02 自动执行并于 07:05:01 读回夜间报告，截图显示 2/2 轮、4/4 步、待本机采纳。驻留 72/72。接电重测 60/60 次中间采样，07:20:00.003 自动解除。首次接电失败原因仍未确定。详见 OVERNIGHT-TEST.md。
- 原始输出 .agentdeck-overview-test/progress8/side1-overnight.json SHA-256 9536cda0b9e5f1ee250276ca3160287d4cef7cb1e9fa1df4d2f8cf91386b2a7b。核对截图摘要后保留 side1-overnight-report.png、side1-overnight-power.png。
- 标准工作树仅切换 core/workbench-features.cjs 的 longGoals 和 tests/workbench-features.test.cjs、tests/smoke-dispatch-access-ui.cjs 内两处预期。npm run build 通过。标准源码指纹与 2,253/2,253、18/18 的候选完全一致，构建摘要也一致。用标准脚本重新检查五份原件再次通过。README、DEVELOPMENT-PLAN 和 OVERNIGHT-TEST 已更新。git diff --check 通过，未删除跟踪文件、未暂存或提交。
- verify-mobile-field --self-test 15/15。当前未见在线手机且 gh 不在 PATH。后续配合项为新版 iPhone 输入复验、Android 和双机同连，登录账号 GitHub 自动同步，实际休眠、重启与断电恢复及真实付费额度容灾。未开共享、未使用日常库或真实计费。

### 12 月 17 日上午 · 双手机实际配对记录

- 右侧副屏本机控制页，双机试验模式，iPhone Safari 与 Galaxy S22 Chrome。首轮 mobile-0f4e5154-7475-4ff5-8707-7f1495272530.json 同名 Android 设备错配，已关闭。用户确认实际设备后另起新轮。
- mobile-9f53dbcf-1dd6-49bc-8c97-eb3c2d94fb4c.json 的 --check 摘要 f8778af61191c483e47ae2b4227b3c71faf1ad4deea5a62d71d90c83fcb4481d，双端分别一次审批、一次决策、一次续期，重复 0 次，超时后恢复。iPhone 撤权后读取被拒，Android 仍可读取，随后撤权但结束时未收到最后一次拒绝回执，protocol=incomplete。两端服务已关闭。
- 用户确认两台实际看到夜间报告，横竖屏正常，后台返回与超时恢复、中文组词均正常。目视结果与协议分开记录。仅对副屏临时助手增加撤权拒绝回执计数和提前停止提示。第三轮独立复验中。

### 12 月 17 日 11:24 · 双手机验收通过

第三轮 mobile-2ab8bed7-e860-4615-8d2c-94fa92ce2429.json，独立 --check 与原始摘要一致，protocol=passed，sourceStatus=current。iPhone Safari 和 Galaxy S22 Chrome 各 2 次动作、1 次续期、0 重复。两份撤权拒绝及另一端继续读取均已证实。用户确认撤权清空无重提。进程退出 0，通道已关闭。详见 MOBILE-FIELD.md。仅双手机试验配置，未改变产品开关。

### 12 月 17 日 11:38 · GitHub 真实账号只读读取通过

- 当前源码 6a673587ac81。持机人亲自完成官方便携版 gh 2.108.0 授权。自动审批拒绝启动登录终端，使用副屏静态指引后由本人操作。未修改系统 PATH 和 Git 凭据助手。未记录验证码。用户可继续使用电脑。
- 项目 GitDelivery 真实读取 Dx-Hd/AgentDeck，开放 PR #1 两次读回一致，合并 PR #2、#3 分支核对通过，共 6 项检查成功。无开放 Issue 或开放 PR 评论。事件专项 56/56，独立空库缺推送记录时拒绝预览与手动同步。见 PUBLIC-EVENT-TEST.md 与 gh-account-read17.json。
- 当前日常库仅以只读连接核对交付记录数量，未发现推送回执。真实账号后台轮询、非空提醒与去重仍未验证，未扩大入口。需原生工作台推送来源，禁止代为推送。本次 CLI 仅在临时目录，后续若日常使用需单独处理安装。

### 12 月 17 日 11:50 · 真实账号自动同步首次发现失败

- 用户授权在独立私有仓库 Dx-Hd/AgentDeck-Verification 建仓及完成测试，确认有免费额度，允许两次标准 Linux 工作流，每次 1 分钟上限。正式仓库无外部写入。临时目录 C:\Users\11151\AppData\Local\Temp\ad-verify-kbqvchlk57，独立工作台 isolated-2.sqlite、accept.cjs 与 events.jsonl。首个临时任务因基线 CRLF 与 LF 要求不符退出，保留原库，将样本基线改为 LF 后使用新库。未改固定测试。
- GitHub 仓库编号 1500115704，主分支 7f1e228，Engine 使用本地模拟开发职位实际修改 result.txt，经检查、预览和提交，GitDelivery 推送 9a8cbb3 并创建草稿 PR #1。真实 Actions 49970664780 的 marker 因 pending 不等于 verified 失败。11:49:38 账号轮询新增一条高优先级待办，通知一次，模型调用 0。退出重开，等待原定 11:54:38 轮询，会话 28623。

### 12 月 17 日 11:58 · 重启去重、暂停、返工与 GitHub Actions 复验

- 11:54:48 重启后自动轮询，原待办 ID 和版本 1 保持，未重复提醒。11:55:10 暂停，待办保留。独立复核提出区分旧项归档与云端成功，已在提交后、推送后、刷新后取证。11:56:18 原开发职位按真实失败日志返工，实际 npm test 通过，工作台提交 5719036。11:56:24 旧项已在本地归档，早于推送。11:56:32 推送后 Actions 49971687590 成功。正式测试文件与工作流未变。共两次云端运行，均为 attempt 1。PR 仅 1 个变更文件，保持草稿。
- 首次副屏独立验证脚本区分仓库大小写导致读取停止，修为同仓库忽略大小写比较。第二次展示真实提醒，但暂停后立即关闭时 IPC 报 statement has been finalized。新增 tests/event-policy.test.cjs 反例复现，在 core/event-inbox.cjs 对已关闭后的界面列表及通知请求返回空结果。专项 124/124。11:55:31 使用独立库复用该任务原始交付记录，副屏实窗再次显示 1 条高优先级事件并暂停，退出无异常。窗口库与主轮询去重库分别计数，未改授权或派发条件。
- 首次返工查询遇到 GraphQL EOF；验收工具需另核对 PR 草稿状态与 remote 参数，均在实际返工前纠正，无额外任务或工作流。等待 11:59:48 原定时刻后验证暂停状态。当前运行 gh17-close-regression.log 全回归。

### 12 月 17 日 12:00 · 真实账号自动同步验收通过，范围为 GitHub 失败检查

- 暂停后重启，跨过 11:59:48 原定时刻，0 次自动读取和 0 次提醒。12:00:20 重新预览确认后的自动读取命中草稿 PR #1 的 5719036，检查为 SUCCESS，已归档 1、待办 0、主库通知累计 1。12:00:29 再次暂停并关库。数据库完整。监控、推送和返工均已结束。
- 真实 GitHub 仅使用新私有仓库，主分支保持 7f1e228。两个工作流运行各 1 次，PR 仍为草稿，不合并。独立副屏 UI 和核心库证据位于 .agentdeck-overview-test/progress8/github-account-17/。验收边界见 PUBLIC-EVENT-TEST.md。未触发付费模型，未确认 GitHub 账单。其他账号评论和 Issue 未取得非空现场样本，日常版 eventSync 仍为 false。

### 12 月 17 日 12:05 · 收件箱退出修复回归完成

gh17-close-regression.log SHA-256 e3b57cc7ace4dee98e9a1afe62f09b85882862a642a6ca31b84b149a49ca921f。受测源码指纹 7ba74f98b7456bcfdd24c22a896f3112b2a69d17876ea3263c33d305ed886a10，2,254/2,254 Node，0 跳过，右侧副屏 18/18，退出 0。与五项跨夜版本比较，core、ui、scripts、tests 中仅 event-inbox.cjs 与 event-policy.test.cjs 变动。未重跑跨夜。下一项需其他账号真实评论或 Issue 样本，未邀请外部用户。

### 12 月 17 日 12:22 · 剩余真机验证准备

- 在当前源码 7ba74f98b745 上运行手机 --self-test 15/15。Windows 支持 S3 和休眠。电源工具 --self-test 通过，真实 --observe 25 会话 96218，临时目录 ad-power-log-LibYtu，开始 12:20 左右，不主动改变系统状态。以 node desktop/tests/observe-windows-power.cjs --check 对应目录为准。
- .agentdeck-overview-test/progress8/windows-restart17.cjs 使用独立项目、真实 Engine/Store 和本地模拟职位。第一项通过文件验收，第二项写入后在派发中以 73 退出。rehearsal-1 双重开通过，检查任务状态、文件摘要、外键和完整性，无自动重派。boot-1 已预置，before.json SHA-256 8d5130e49481c8406dd2df73ea72d87caece0782955369efad299d6f5a0520d5。重启前检查按预期拒绝打开现场。**实际 Windows 重启后**，核对 before.json 摘要后运行 node .agentdeck-overview-test/progress8/windows-restart17.cjs check boot-1，不重复 stage，不把该结果当作断电。
- GitHub 测试仓库当前只有本人协作者，草稿 PR #1 无评论、无开放 Issue。未新增外部写入。

### 12 月 17 日 12:46 · 被动观察结束，等待持机人配合

ad-power-log-LibYtu 完成 25 分钟观察，进程和 --check 均退出 1，incomplete，摘要 f9db2161c2964ac79c06ac82795b2a7f34e325fc4436f6fa162285d57ee8b335。只有 opened、closed，库完整。系统电源日志也未查到本轮睡眠与恢复，不记通过。用户准备好后重新开启观察器再做实际操作。未开启手机共享。只读统计本机两个已登记 CLI 适配器，均未声明成本硬上限。未调用付费模型，未改系统、外部仓库或账号。boot-1 保持待复核。

### 12 月 17 日 13:08 · 真实睡眠唤醒及锁屏解锁通过

13:02:45 启动 observe-windows-power.cjs --observe 15，Windows 临时目录 ad-power-log-v5BS0V。用户执行锁屏、睡眠并确认唤醒。系统 Kernel-Power 42（13:04:06）和 107（13:04:13）均记录目标与实际状态 4。隔离 Electron 45.5.0 观察器在锁屏及睡眠周期核对暂停、停止共享回调、测试操作中断、旧授权检查失效、解锁后轮询恢复及唤醒调度通知，SQLite 完整。进程及 --check 均退出 0，lockUnlock 与 suspendResume 都为 observed。备份 .agentdeck-overview-test/progress8/windows-sleep17.ndjson，SHA-256 30e6760e4fc02ea49e66e38a52274ef1d001bdf89d12a674eb34da999fdfeed6。未连接真实共享设备或付费模型。系统休眠、重启、断电单独核对。boot-1 原始摘要未变。

### 12 月 17 日 13:30 · Windows 真实重启后恢复通过

系统 LastBootUpTime 为 13:25:47，晚于 12:22 预置时间，原始摘要和源码指纹 7ba74f98b745 均匹配。13:29:54 用原始 boot-1 执行 check，退出 0。连续两次重开独立 SQLite，两个任务都在，首项完成且文件验收仍通过，第二项及其写入步骤均标记中断。原有部分写入、调用记录摘要不变，重派 0，完整性和外键检查通过。回执 .agentdeck-overview-test/progress8/windows-boot-1/after.json SHA-256 ac45e0200145c73e2c60049163b11275f4fad2cc14282a5f184c8b7c349e26c4。测试进程先中断，再由用户重启 Windows，覆盖系统重启后恢复，不覆盖物理断电或系统直接终止运行中的任务。

### 12 月 17 日 13:41 · 新版单台 Safari 与断网观察

重启后重新探测右侧副屏 2515218738，窗口 x=2824。首轮中止，原因未确认。第二轮 --check-iphone 10/10，第三轮只做物理断网，持机人确认断网清空、恢复网络后原页自动恢复。第三轮完整协议保持 incomplete，不与第二轮拼接。控制页及共享服务均已退出，无额外派发。详见 MOBILE-FIELD.md。

### 12 月 17 日 13:46 · Windows 真实休眠恢复

13:42:26–13:45:22，独立 Electron 观察器 ad-power-log-u6ACt4。用户确认恢复。Windows Kernel-Power 记录 19789、19791（事件 42、107）目标与实际状态均为 5，对应 [PowerSystemHibernate](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ne-winnt-system_power_state)。系统启动时间仍为 13:25:47。观察器和 --check 均退出 0，锁屏与挂起恢复均 observed，已验证轮询暂停恢复、测试操作取消、停止共享回调、旧授权检查失效、调度唤醒通知和临时 SQLite 完整性。未连接真实共享或模型，不涵盖物理断电。

证据位于 .agentdeck-overview-test/progress8/windows-hibernate17.ndjson 和 windows-hibernate17.json。观察器只存通过项和模式，原始摘要与上一轮 S3 睡眠相同。区分两次验收依据为不同目录和实际系统事件，休眠事件摘要文件 SHA-256 ae13c2ca180c7a6d4bb54dea44262cd978517952da0d7b786ee0f691eea4695e。

### 12 月 17 日 14:33 · 备用机连通性中断

14:19 对 DESKTOP-PRBJT6T 收到 10 ms 应答。用户仅能通过 UU 远程接触该台式机，授权本轮 Tailscale 临时目录传输。辅助工具 .agentdeck-overview-test/progress8/spare-check17.cjs 首次本机依赖路径不符，保留 desktop/core 层级后本机回环 143 份通过校验，进程中断后重开两次、重复派发 0、库完整。仅验证演练工具。14:22 后定向通道未收到页面或下载请求，14:24 至 14:33 多次复查无应答。服务已到期退出，端口无监听。备用机未执行，物理断电未验。待重新连通后另开临时页，不复用旧地址。无人现场时不远程断电。

### 12 月 17 日 14:43 · 收尾第一轮

- 独立检查 2.5.88 与 2.5.235 合成库，分别借助 SQLite 在线备份及关库复制，4 个备份各重开两次，8/8，校验正文、角色权限、停用状态、任务中断、库完整性和外键。原件 .agentdeck-overview-test/progress8/compat17/backup.json。仅合成数据库。
- tests/upgrade-release.cjs 从 2.5.235 直接运行旧规则时遇 AUTOMATION_PROJECT_CHANGED。保留产品拦截，补充未确认与明确重新核对后运行的断言。正式脚本升级 16 项通过，详见 compat17/upgrade-confirm1.log。未执行安装。
- 独立审查复现等待本地 Git 核对期间预览过期或被替换时仍多读一次账号。core/event-policy.cjs、tests/event-policy.test.cjs 修复，相关专项 162/162。14:42 使用测试仓库原交付授权路径重新预览、只读轮询并暂停，7 次 gh 调用，原提交状态成功，新增通知 0、待办 0、无模型派发，无远端写入。原件 github-account-17/close-review.log。
- 源码文档与随应用提供的说明分开，避免试用说明引用未随包提供的四份记录。未提升版本。双手机和账号自动同步仍限隔离，避免开放未覆盖设备和账号范围。

### 12 月 17 日 14:54 · 历史切换、外观和项目面板

- tests/fixtures/bench-conversation-window.cjs 分开检查默认首屏和打开项目面板后的交互，保留 Git 探测要求。2.5.235 与 2.5.236 优化前历史切换两轮分别 34.9→43.5 和 34→44 ms。ui/src.jsx 在切换历史时保留静态波浪背景，等待时仍不显示旧任务。优化前后实测 43.7→38.8 ms，首屏中位数增加，见 [性能记录](PERFORMANCE-ELECTRON.md)。
- tests/smoke-appearance.cjs 改为逐档返回任务验证字号，发现差异标签丢失。ui/src.jsx 和 ui/ProjectPanel.jsx 按项目和任务恢复选择，切换检查请求时重置。独立临时工作区两次启动通过 14 项，含原文校验、不同任务草稿和预览隔离。脚本策略为隐藏窗口和焦点模拟。scripts/test-windows-ui.mjs 新增单独复跑入口，不合并进原 18 套。

### 12 月 17 日 14:59 · 累计试改恢复和发布输入

- 独立复核发现从预览进入累计试改后，进设置再返回会退到预览。首次测试数据没有草稿目录，改用真实 ProposalWorkspaces 临时草稿，观察到原差异正文后仍在返回时超时（close17-theme-red2.log）。ui/ProjectPanel.jsx、ui/src.jsx 仅按项目、任务和试改 ID 恢复。现场重新解析目标文件并读取差异，提案消失则回预览。tests/smoke-appearance.cjs 增加试改正文校验。close17-theme-green.log 记录两次启动、15 项通过，指纹 755518b5f6874ec1a15197d79c0ae9e030346924f705fe82e77e43c047a3001a。
- [发布前核对](RELEASE-CHECKLIST.md) 已新增。静态检查 9 项依赖与锁文件及安装版本一致，Electron 45.5.0、6 份依赖许可、应用入口及项目管理进程可用文件均在，3 份随附说明内的 2 个本地链接可解析。README、desktop/README、CHANGELOG、CLI-ADAPTERS、PUBLIC-EVENT-TEST、PERFORMANCE-ELECTRON 已同步。未执行打包脚本。
- 临时目录清理命令被执行策略拦截。保留本轮 6 个手工启动的 agentdeck-appearance-smoke-* 和 3 个 ad-screen-* 隔离目录。标准窗口脚本使用自己的临时目录并自行回收。

### 12 月 17 日 15:06 · 完整回归

- 指纹 `755518b5f6874ec1a15197d79c0ae9e030346924f705fe82e77e43c047a3001a`，运行前后一致。npm run test:review 退出 0，Node 2256/2256，跳过 0。Windows Electron 18 套均退出 0，右侧副屏 2515218738，不激活，不验证系统前台焦点。外观专项另计 15 项。
- 本机 .agentdeck-overview-test/progress8/close17-review1.log SHA-256 `3373e54a0faebfe6622aa7b11d6514cb9fcfd03eea92f64df02fd57b0f1239ad`。close17-theme-green.log SHA-256 `f706ef57cc148a25ff832c09090bd2c46a3d9ed79d5f80e15c8c0c020f1f48dc`。
- 从 adq16-side1 同版本升级到当前源码，15 项通过，已复核过的自动化无须额外授权，原件 compat17/same-confirm1.log。复核三批双机现场 9 份原件、系统睡眠和启动回执、休眠事件摘要、GitHub 上轮回归日志的文件摘要，均与记录一致。沿用原快照证据等级，未重跑双机、手机、跨夜或系统电源测试。

### 12 月 17 日 15:10 · 性能复测与中断恢复

- 最终性能输入 91d6e86e8639 与 449102e99411 调换顺序实测，见 [完整对照](PERFORMANCE-ELECTRON.md)。历史切换中位数 40.2→35.5 ms，长对话工作集 753200→726188 KiB。三轮历史切换中位数都下降，首屏与内存变化方向不一致。长对话输入 P95 最后一轮增加 6.4 ms。原件 perf/close17-reverse-history.json、perf/close17-reverse-conversation.json。
- npm run build、git diff --check、回归指纹复核通过。后续先核对指纹与回执。另一个真实账号在授权测试仓库产生非空 PR 评论和 Issue 后，可在隔离工作台核对过滤、去重和提醒。真实模型容灾及结算须先确认服务、账号权限与费用授权。物理断电保持暂停，发布由用户决定。

### 12 月 17 日 15:23 · 私有测试仓库协作邀请

经用户授权，核对目标账号公开邮箱后向 Dx-Hd/AgentDeck-Verification 发出协作邀请。GitHub 返回 write，读回确认为待接受。仅限测试仓库。待协作者发布 PR #1 普通评论、当前 result.txt 行内评论及开放 Issue 后，按原交付记录复验提醒、去重与暂停。邀请不计作事件验收通过。

### 12 月 17 日 15:33 · 真实协作者新事件

- 工作树指纹 755518b5f687。独立库以原交付 5719036 和已归档失败检查为起点。15:30:53 首轮自动读取普通评论、行内评论、开放 Issue 各 1 条。规则把 Issue #2 标为优先，其余普通，共 1 次合并提醒。无模型派发。单独对照 GitHub 只读接口，三条远端 ID、作者和正文均匹配。
- 独立 Electron 库从真实任务重新启用账号试验配置。右侧副屏 2515218738 不激活，逐条核对收件箱、优先级及类型筛选，随后暂停退出。证据 github-account-17/friend-ui-a.log、friend-a-banner.png、friend-a-inbox.png、friend-match.json。核心库已重开等待真实时间轮询，未完成前不判定重启和暂停。

### 12 月 17 日 15:41 · 真实账号自动提醒专项通过

核心重启后 15:36:13 原定轮询完成，三条事件及归档不变，重复提醒 0。暂停重开至 15:41:15，跨过下一轮时刻，新增读取与提醒均为 0。四次关库均完整，模型调用 0。详见 [GitHub 现场记录](PUBLIC-EVENT-TEST.md)。本轮仅修改现场记录、发布清单和进度，未更改产品源码或协作者权限。同步已暂停。

### 12 月 17 日 15:55 · 真实模型容灾专项

用户授权少量现有额度，计费测试暂停。源码指纹 `755518b5f6874ec1a15197d79c0ae9e030346924f705fe82e77e43c047a3001a`。使用实际 Engine、Store、模型组和两个内置 CLI，独立临时项目与 SQLite，固定顺序、低思考、只读，禁止付费候选，每个工具最多发送 1 次。没有变更日常工作台配置。

| 北京时间 | 观察 |
| --- | --- |
| 15:51 | Codex 通过 ChatGPT 登录，额度接口只返回一周窗口，剩余 28%。agy usage 返回 Gemini 周剩余 77%、五小时剩余 100%。两个模型目录可读取。 |
| 15:52:32–37 | 只在测试项目设置 Codex 保留线 30%。实时剩余 27%，关闭容灾时停止，开启容灾但禁止跨工具时也停止。两次实际模型请求均为 0。 |
| 15:52:58 | 允许跨工具，Codex 仍低于保留线，工作台跳过 Codex，真实 Gemini 4 Neon 返回 MAPLE-791。提供方确认模型 gemini-4-neon，任务一次完成。 |
| 15:53:14 | 重开同一对话，反向用例在向 Antigravity 提交前注入 model unavailable。恢复时工具身份变化触发安全拦截，无实际发送。保留失败记录。agy.exe 修改时间为 15:53:12，复核版本 1.5.32，Google LLC 签名有效，未绕过身份核对。 |
| 15:54:12 | 重新发起反向用例，使用独立的 20% 保留线，三次实时额度核对均为 27%。同一受控故障后工作台消耗 1 次重试机会，改派真实 gpt-6.2-sol。新会话收到上轮结果，用户本轮没有重复给出前缀和数值，模型按要求返回 MAPLE-792。 |
| 15:54–55 | 只读重开核对两条完成记录、一次身份拦截、改派原因、完整性与外键。项目目录为空。复查 Codex 周剩余 27%，Gemini 周剩余 77%、五小时剩余 100%。账户百分比不能归因到单次请求。四组离线专项 130/130，含网络重试上限、已有输出不重派、权限拒绝和证据隔离。 |

本机证据 `.agentdeck-overview-test/progress8/model-live17/`。results.jsonl 的 SHA-256 为 `bd6dc5630f350ad8a11eb54710a3a04cfd5cbad35b4f710dc1521ac27d9d211c`，reopen.json 为 `46e70926b324e0a291d27657735628bf8d5acd34d348019567d8b502bbd12d5e`。另存 usage-after.txt、offline.log 与临时验证程序 check.cjs。该程序仅用于本轮授权的独立临时库，不自动复跑。现场证据仅覆盖配额保留线、发送前故障、只读上下文接续。没有耗尽账号、制造真实服务商中断或验证付费账单。

### 12 月 17 日 16:01 · OpenAI 计费前置检查

用户重新开启计费验收，仅授权一次 OpenAI 官方 API 探测，预算 0.01 USD，接受平台月限额不可保证逐笔硬封顶。GPT-6 Luna，固定短文本、无工具、最多 32 个输出 token，不重试，不发送项目内容。独立探测不授予工作台扣费权限，不能将估算作为实际结算。

- 只读核对当前登记的 Claude Code 和 Muse Web，均未声明 costControl。隔离目标预览检查内置 Codex 和 Antigravity 均在缺少单次硬上限时停止，调用 0，生成票据 0。goal-cost.test.cjs 39/39，副屏 smoke-composer-order-ui.cjs 退出 0，含计费改价清空、预扣不足、两条合成回执。均为本地验证。
- 探测程序已验证估算公式及 6 个反例。临时证据 .agentdeck-overview-test/progress8/billing17/，窗口日志在上级 close17-billing-ui.log。恢复时先检查 attempt.json，一旦存在不得重发，即使没有 response.json。16:01 副屏打开本地输入窗口。

### 12 月 17 日 16:05 · OpenAI 实际按量 API 探测，仅一次

- 16:05:08（08:05:08 UTC）本地独立探测请求完成。HTTP 200，GPT-6 Luna、标准服务、无工具，回复符合预期。输入 10 个 token，其中缓存 0，输出 5 个。用户授权的唯一一次请求已使用。不可凭本次授权重发或改用其他模型。
- [官方公开价](https://developers.openai.com/api/docs/pricing)按每百万输入 0.10、输出 0.50 USD 独立复算，(10 × 0.10 + 5 × 0.50) / 1000000 = 0.00000350 USD。这是估算。未取得账单凭证，不推定为零或结算成功。工作台现有金额协议最多 6 位小数，实测拒绝第 7 位非零的金额，不四舍五入为已扣款。
- 本机 billing17/attempt.json 和 response.json 对应同一请求，response.json SHA-256 `fd4e6d33d9e7693df2bec2b10796fc735f1c4c575c10bf0603f5b3c4bcc70c2c`。未把密钥或回复正文写入回执。未更改日常库、授权或预算。仅证明独立请求和用量，未验证 AgentDeck 逐笔硬限额与真实结算闭环。
- 后续核对 [OpenAI 用量面板](https://platform.openai.com/usage) 的项目、UTC 日期、模型、请求数及 [Cost data 导出](https://help.openai.com/en/articles/20001072-exporting-monthly-usage-details-from-the-api-usage-dashboard)。[成本接口](https://developers.openai.com/api/reference/resources/admin/subresources/organization/subresources/usage/methods/costs)按日汇总，其他调用混入时不能直接认作这一笔。平台[月限额](https://help.openai.com/en/articles/9186755-managing-projects-in-the-api-platform)有执行延迟，不作为单次硬上限凭据。

### 12 月 17 日 16:06 · 账单核对状态

持有人反馈暂时看不到明细或只显示 $0.00。无法判定实际扣款为零，保持 settlement=unverified。下一步仅核对原请求所在项目 12 月 17 日 UTC 的 Cost data 明细及是否有其他用量。若导出仍无足够精度或无法分离其他用量，保留未核实，不追加请求。

### 12 月 17 日 16:16 · 小额精度和单次上限

- 仅本地开发，不核对新账单，不使用 API。core/goal-cost.cjs、goal-execution.cjs、workflow-goal.cjs、cli-bridge.cjs 增加 8 位金额、单次上限及新版逐笔预留。v1 硬上限与结算仍为 6 位。v2 必须声明硬上限和单次范围，发送前以动作号、币种、金额、请求摘要和有效期核验，结算需回显摘要与确认状态。保留未核实预扣。按原始 JSON 数值拒绝金额下溢及浮点舍入后伪装合规的数字。
- ui/GoalEditor.jsx、GoalReports.jsx、BoardInsights.jsx、StepModelDecision.jsx、goal-money.mjs 处理上限、授权重置、预览和费用展示。同步更新 README、CLI-ADAPTERS、CHANGELOG。tests/goal-cost.test.cjs、tests/fixtures/goal-metered-ui.cjs 增加 0.0000035 和 0.00000001 的重开与结算、超额、过期、跨请求、月度额度和错误精度反例。
- 计费及调度 83/83，原件 billing17/limits1.log。实窗初次因旧用例单次上限高于新总额提前被拦截，且测试期间文件变动，保留失败记录。清空单次上限隔离原用例后副屏专项通过，close17-billing-ui3.log。独立复核后补充限额时钟倒退拦截和报告显示。最终构建通过，928ea507da39 正在进行完整回归。

### 12 月 17 日 16:24 · 计费保护回归通过

- 指纹 `928ea507da3975b7bef9dc46bb0e70c7dcc0583525c44a4082f0cd4ace36a1ec`，构建通过。npm run test:review 退出 0，Node 2260/2260，跳过 0，Windows Electron 18/18，右侧副屏 2515218738 非激活。前后源码一致。close17-billing-review1.log SHA-256 `391a94c7ba571e93e85047f69fbf6a1f04e50745c1569fee3df8d853a4d57c57`。2.5.235 到当前源码升级脚本 16 项通过，见 compat17/billing17-legacy.log。
- [计费协议](CLI-ADAPTERS.md) 的 v2 逐笔预留与 8 位费用已用独立本地进程及 SQLite 重开验证。实窗使用合成报价核对用户上限与审批。仅依赖月度限额或事后账单的 OpenAI 直连仍不具备逐笔封顶能力，未接入收费目标。不复用之前的探测授权。用户要求稍后再核对原账单，本轮未查账、未发送推理请求。

### 12 月 17 日 16:28 · OpenAI 第二轮独立计费探测

用户要求约 0.50 USD，并在右侧副屏确认单次授权。只向 OpenAI 官方接口发送合成台账，不含项目或日常工作台数据。未重复使用第一轮的授权。先计数一次，56,753 输入 token，标准价折算最高输出 1,149 token 时为 0.499984 USD。该计算用于发送前检查，不提供服务端封顶承诺。

16:27:54（08:27:54 UTC）GPT-6.3 Astra 推理一次，HTTP 200，已完成，无重试。实际输入 56,753，缓存 0，输出 149。按[标准价](https://developers.openai.com/api/docs/pricing)复算输入 0.454024、输出 0.005960、合计 0.459984 USD。独立复核 5,150 行模拟台账，模型识别超限 000731、重复 002828、币种错误 003321 以及 002829 缺号。上述为合成材料，无实际重复扣款含义。

证据在本机 .agentdeck-overview-test/progress8/billing17/half-dollar/，含 attempt.json、inference.json、response.json、audit.txt。response.json SHA-256 为 2b24a98e40eea3a938f422f6da366e1563491b051db9c24a83f75ab885c9899e。只读核对原回执，不能再派发或因金额差距追加调用。该探测未经过工作台 v2 适配器，不作为硬上限或已结算凭据。

### 12 月 17 日 16:34 · 专用测试密钥用量对照

用户两张「使用情况」截图的直接 API 请求由 1 次变为 2 次，输入由 10 增至 56,763，输出由 0 增至 149，总数由 10 增至 56,912。增量与第二轮本地回执一致。两份本地回执合计输入 56,763、输出 154、总数 56,917。第一轮本地输出为 5，面板初次显示 0，差异原因未核实。截图未展示支出金额。16:39 用户确认金额一致，未独立读取账单明细。不追加请求。

### 12 月 17 日 16:48 · 正式发布准备

将截图所列发布事项写入 DEVELOPMENT-PLAN 和 RELEASE-CHECKLIST。远端 main 仍为 6f4b5d2。本地 .github/workflows/windows-ci.yml 已与该主线配置逐行核对，保留手动上传和一天留存。.gitignore 仅增加根目录 node-compile-cache 的忽略规则，未删除缓存。desktop/README.md 使用相对输出路径。git diff --check 通过，源码回归指纹仍为 928ea507da39。未执行主线合并、远端 CI、打包或发布。下一步按标准配置区分账号事件与多手机权限，核对正式入口和公开材料。

## 待配合与验收状态

已观察 Windows 实际锁屏与解锁、睡眠唤醒、休眠恢复及重启后恢复，双电脑、双手机、单台 iPhone、GitHub 真实账号及模型切换结果见逐次记录。物理断电暂停，OpenAI 两轮各执行一次获准推理，用户确认金额一致，按要求结束对账。第一轮 5 个输出 Token 差异保留，不再追查。若后续自然遇到额度耗尽或服务商中断，可按授权另行核对，不主动消耗到上限。未使用日常库做实验。提交、推送及草稿 PR 仅限已授权的私有验收仓库，正式项目未提交、推送、打包或发布。
