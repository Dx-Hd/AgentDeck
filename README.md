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

多屏测试时，可将 `AGENTDECK_UI_TEST_DISPLAY_ID` 设为目标 Electron 显示器 ID，并将 `AGENTDECK_UI_TEST_PRESERVE_FOCUS` 设为 `1`，使测试窗口位于该屏且不激活。目标屏不可用时测试会失败；不设置时沿用原行为。不激活模式不验证系统前台焦点；需要验证原生焦点时，可另设 `AGENTDECK_UI_TEST_NATIVE_FOCUS=1`，此时测试可能切换当前焦点。

运行 npm run package:win 可构建便携版，默认输出到 release/Windows。

- [Windows 使用与开发说明](desktop/README.md)
- [版本记录](desktop/CHANGELOG.md)
- [CLI 适配器说明](desktop/CLI-ADAPTERS.md)
