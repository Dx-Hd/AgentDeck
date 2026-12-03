# AgentDeck Windows

AgentDeck 是 Windows 多 AI 职位协作工作台。此仓库从 2.3.0 的 Windows 源码开始维护。

## 本地开发

在 Windows 上使用 Node.js 24.5 或更高版本，在仓库根目录运行以下命令。

~~~powershell
npm ci
npm test
npm start
~~~

运行 npm run package:win 可构建便携版，默认输出到 release/Windows。

## GitHub Actions 构建

分支推送和 Pull Request 会触发 `Windows CI`。测试通过后，工作流会构建 Windows 便携包。

打开对应的 Actions 运行记录，在 **Artifacts** 下载 `AgentDeck-Windows-portable`。解压整个压缩包后运行 `AgentDeck.exe`。产物保留 7 天。

- [Windows 使用与开发说明](desktop/README.md)
- [版本记录](desktop/CHANGELOG.md)
- [CLI 适配器说明](desktop/CLI-ADAPTERS.md)
