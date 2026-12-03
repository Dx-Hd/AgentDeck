# AgentDeck Windows

AgentDeck 是 Windows 多 AI 职位协作工作台。此仓库从 2.3.0 的 Windows 源码开始维护。

## 本地开发

在 Windows 上使用 Node.js 24.5 或更高版本，在仓库根目录运行以下命令。

~~~powershell
npm ci
npm test
npm start
~~~

在 Windows 上从 AgentDeck 打开本项目的一轮任务，在右侧「验证」选择 `test:windows-ui` 并运行，同一轮会保存验证结果。
也可以在仓库根目录运行 `npm run test:windows-ui`。

运行 npm run package:win 可构建便携版，默认输出到 release/Windows。

- [Windows 使用与开发说明](desktop/README.md)
- [版本记录](desktop/CHANGELOG.md)
- [CLI 适配器说明](desktop/CLI-ADAPTERS.md)
