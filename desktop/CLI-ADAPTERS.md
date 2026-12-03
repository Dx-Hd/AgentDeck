# 为 AgentDeck 接入其他 CLI

「工具连接」支持 Codex 的 App Server、Antigravity 的 ACP，以及可安装的 `agentdeck-cli-v1` 适配器。适配器负责调用厂商提供的本地 CLI，并把模型目录、任务和完成回执转换为下列协议。

## Claude Code

在「工具连接」点「接入 Claude Code」，选中本机官方 `claude.exe` 并校验。在「职位管理」为所需职位选择「Claude Code」。

模型选择器读取当前 Claude Code 配置中的实际模型 ID 和思考档位。使用自定义网关时，别名可能指向其他模型。调用资格和计费由当前账号或网关决定。只读任务使用 Claude 的文件读取和搜索工具，可修改任务另开放项目内的普通文件编辑。连续任务使用 CLI 返回的会话 ID。

## Muse 网页交接

在「工具连接」点「接入 Muse 网页交接」，选中从 Edge 或 Chrome 安装的 Muse 网页应用快捷方式，校验后将一个只读文字职位绑定到「Muse 网页交接」。

例如，给名为「茶茶」的职位发送 `@茶茶 帮我写三个欢迎语，每条十个字以内。`。在弹出的窗口核对任务，点「复制任务并打开 Muse」，到原网页粘贴并发送。把想带回的回复粘进交接窗口，点「交回工作台」。项目文件材料可由用户在网页中自行提供。关闭窗口会取消本轮交接。

如需用清单手动接入，可将 `cli-examples/claude-code.cjs` 或 `cli-examples/muse-web` 整个目录放在固定位置，用 Node 运行对应脚本，传入 `--manifest` 和 `claude.exe` 或 Muse 快捷方式的绝对路径。将标准输出以 UTF-8 保存为 `agentdeck-cli.json`，在「工具连接」导入。

## 先运行本地示例

1. 打开「工具连接」，点「导出示例」，选择目录。工作台将在新子目录内生成 `adapter.cjs` 和 `agentdeck-cli.json`，并填入本机可执行文件与脚本的绝对路径。
2. 点「导入适配器」，选择生成的 JSON。核对程序、启动参数和文件权限，点「校验并接入」。程序在独立的临时目录完成 `describe` 握手。
3. 在「本地回显示例」下点「开始实测」，或在「职位管理」为一个只读职位选择该工具。`local-echo` 在本机回显协议消息，不产生模型推理费用。

## 替换为自己的厂商桥接

复制导出的目录，为接口取独立 `id` 和可读名称，把可执行文件和参数改为自己的桥接器。在桥接器内使用厂商 CLI 公开支持的参数、认证方式和权限模式。模型目录和任务正文分别由 `describe` 和 `run` 提供。示例的模型和输出仅用于离线自检。

```json
{
  "schemaVersion": 1,
  "protocol": "agentdeck-cli-v1",
  "id": "team-coding",
  "name": "团队编码 CLI",
  "description": "团队维护的本地编码接口",
  "executable": "C:\\Tools\\team-bridge.exe",
  "args": ["--stdio"],
  "access": ["read", "write"]
}
```

Windows 使用绝对 `.exe` 路径。参数逐个直接传给程序。脚本形态的桥接器可把运行时作为 `executable`，把脚本的绝对路径作为单独的参数。示例优先选用本机 Node.js，便携包也可使用它随带的 Node 运行时。安装后的清单保存在当前工作台，移动程序或脚本后重新导入即可更新路径。

## 标准输入输出

在工具连接页点「兼容性自测」，可核对适配器实际提供的模型、声明的权限、只读回执以及取消运行的行为。自测使用工作台创建的临时项目。当前工具或模型无法完成的检查会在所属项目中单独列出。导入新的适配器版本或更换可执行文件后，可以再次运行自测。

每次请求启动一个进程。标准输入收到一条 UTF-8 JSON，并随即关闭。适配器向标准输出写一条含协议版本的 JSON，正常退出。诊断信息可写标准错误。一次响应最多 2 MiB，握手超时为 8 秒，任务超时为 30 分钟。用户停止任务会终止适配器进程，在 Windows 上同时终止其子进程。

握手请求在临时目录中运行。返回 `id`、实际可实施的读写模式和模型目录；`defaultModel` 必须存在于目录。每个模型可报自己的思考档位和默认值。

```json
{"protocol":"agentdeck-cli-v1","method":"describe","params":{}}
```

```json
{"protocol":"agentdeck-cli-v1","ok":true,"result":{"id":"team-coding","access":["read","write"],"defaultModel":"team-core","models":[{"id":"team-core","label":"团队模型","efforts":["low","high"],"defaultEffort":"low"}]}}
```

任务在指定项目目录运行。适配器应将 `access` 映射到厂商 CLI 的真实权限。无法落实这种权限时返回失败。`model` 或 `effort` 为空时使用厂商默认值，有值时以该请求为准。`outputSchema` 有值时，`text` 应为符合该结构的 JSON 文本，供派活、审查和交接读取。

```json
{"protocol":"agentdeck-cli-v1","method":"run","params":{"project":"D:\\Projects\\shop","role":{"id":"reviewer","name":"审查员"},"access":"read","model":"team-core","effort":"low","sessionId":"","outputSchema":null,"prompt":"核对搜索提示。"}}
```

```json
{"protocol":"agentdeck-cli-v1","ok":true,"result":{"text":"已核对搜索提示。","model":"team-core","effort":"low","access":"read"}}
```

`result` 必须回报实际模型、正文和实际使用的文件权限。已指定的模型、档位或权限不匹配时，工作台会将步骤标为失败。可选字段有厂商真实会话 `sessionId`、`contextUsage`（`used` 与可选 `capacity`）、项目内相对路径数组 `files` 及文本 `diff`。读写权限由受信任的本机程序实施，工作台只接受与任务一致的回执。只读回执包含文件改动时会报错。适配器可以利用传入的 `sessionId` 恢复厂商会话。v1 提供随任务返回的用量，手动压缩及单独读取历史会话仍由支持这些操作的原生接口提供。

```json
{"protocol":"agentdeck-cli-v1","ok":false,"error":"该账户无法使用所选模型。"}
```

可以导入同一 `id` 的新清单更新接口。校验失败时保留原有配置。移除前需先调整仍使用该接口的职位，并等运行中的任务完成。已完成任务的历史记录继续保有原来的 CLI 标识和模型。
