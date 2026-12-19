# AgentDeck Windows

AgentDeck 是 Windows 多 AI 职位协作工作台。此仓库从 2.3.0 的 Windows 源码开始维护。

## 本地开发

在 Windows 上使用 Node.js 24.5 或更高版本，在仓库根目录运行以下命令。

~~~powershell
npm ci
npm test
npm start
~~~

在 Windows 上从 AgentDeck 打开本项目的一轮任务，可在右侧「验证」或项目团队审查前测试中选择 `test:review`（按顺序运行 `npm test` 与 `npm run test:windows-ui`，任一阶段失败即停止并返回非零退出码，两项均通过后输出完成标记），或单独选择 `test:windows-ui` 并运行，同一轮会保存验证结果。
也可以在仓库根目录运行 `npm run test:review` 或 `npm run test:windows-ui`。

多屏测试时，可将 `AGENTDECK_UI_TEST_DISPLAY_ID` 设为目标 Electron 显示器 ID，并将 `AGENTDECK_UI_TEST_PRESERVE_FOCUS` 设为 `1`，使测试窗口位于该屏且不激活。不激活模式下，已配置的 ID 不再可用时会使用当前唯一的右侧副屏，否则在无法确定该副屏时报错。不激活模式不验证系统前台焦点，默认分两组并行运行；如需进一步缩短等待，可另设 `AGENTDECK_UI_TEST_PARALLEL_HIDDEN_LANES=2` 启用三组并行；需要验证原生焦点时，可另设 `AGENTDECK_UI_TEST_NATIVE_FOCUS=1`，此时保持串行并可能切换当前焦点。

运行 npm run package:win 可构建便携版，默认输出到 release/Windows。

- [Windows 使用与开发说明](desktop/README.md)
- [分阶段开发计划与验收标准](desktop/DEVELOPMENT-PLAN.md)
- [阶段 8–13 开发进度与验收记录](desktop/DEVELOPMENT-PROGRESS.md)
- [版本记录](desktop/CHANGELOG.md)
- [CLI 适配器说明](desktop/CLI-ADAPTERS.md)
- [发布前核对与回退](desktop/RELEASE-CHECKLIST.md)
- [双机交接](desktop/RELAY-FIELD.md) · [手机现场](desktop/MOBILE-FIELD.md) · [GitHub 事件](desktop/PUBLIC-EVENT-TEST.md) · [跨夜运行](desktop/OVERNIGHT-TEST.md)
- [核心性能](desktop/PERFORMANCE.md) · [Windows 实窗性能](desktop/PERFORMANCE-ELECTRON.md)
