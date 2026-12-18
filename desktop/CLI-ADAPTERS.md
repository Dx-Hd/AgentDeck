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

握手请求在临时目录中运行。返回 `id`、实际可实施的读写模式和模型目录，`defaultModel` 必须存在于目录。每个模型可报自己的思考档位和默认值。

发送每次任务前，工作台会重新请求一次 `describe`。这次握手不附带项目、会话或任务正文。若工具改为要求金额硬上限，原普通派发、连接检查和重试都会停在发送之前。需重新校验适配器，核对计费范围并授权本次目标。请将模型、档位和实际限制完整列入握手回执。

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

## 持续目标的金额硬上限

此扩展用于标准工作台中设有金额上限的长期目标。仅当适配器能够在**产生费用之前**强制执行单次金额上限，才能通过 `describe.result.costControl` 声明这项能力。适配器需要在本机可靠执行上限、关联每次请求与实际费用，在无法保证时停止调用。仅能估价或事后查询账单的工具应省略该字段。以下数字只用于演示协议。

```json
{"version":1,"enforcement":"hard","maxPerRequest":0.15,"currency":"USD"}
```

金额以货币单位表示，范围为 0 至 1000000。币种使用三个大写英文字母。用户可填写总预算和可选的单次费用上限，最多八位小数。单次留空时沿用适配器声明的硬上限，填 0 时只允许硬上限为 0 的候选。适配器报价高于单次上限或剩余总额，工作台会排除该模型。不会擅自降低报价再发送。每次派发前按报价预留，核对程序、目录、职位、模型、档位和权限。模型组还须允许付费和实际选择的提供方。

### 原有计费协议 v1

上例的单次硬上限和确认金额仍最多六位小数。小额计费必须显式升级并重新登记，旧授权不可沿用。

授权后 `run.params.chargeLimit` 包含本次动作的唯一编号和硬上限。适配器应按编号防止重复扣款。以下为一次示例请求的附加字段。

```json
{"version":1,"id":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","maximum":0.15,"currency":"USD"}
```

成功回执的 `result` 除原有模型、权限、正文等必填字段外，还须原样返回编号，并提供已确认的实际费用。零费用也需要回执。

```json
{"chargeId":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","confirmedCost":{"amount":0.12,"currency":"USD"}}
```

金额超限、币种不一致、编号错误或缺少结算依据时，工作台停止后续动作。已预留金额不自动退回可用预算，断线也不推定费用为零。报告分别展示预留和有依据的金额，最终账单由用户向服务方核对。一次预览确认仅能用于直接启动一个目标或创建一条规则。计费规则仅允许首个获准实例使用该授权，不能把一次批准沿用到后续实例。

### 逐笔预留协议 v2

外层协议仍为 `agentdeck-cli-v1`。适配器必须能够在收费前逐笔执行硬上限。仅有月度限制、提醒、价格估算或输出 token 限制时不得声明此能力。工作台只能核对受信任适配器的承诺和回执。服务端若不支持，适配器必须拒绝，不能用估价或事后补报代替。此前独立的 OpenAI API 试验不具备这项能力。

在 `describe.result.costControl` 中声明以下内容。v2 最高支持八位小数，最小金额单位 0.00000001。

```json
{"version":2,"scope":"request","enforcement":"hard","maxPerRequest":0.00000351,"currency":"USD"}
```

1. 工作台先持久化本次预扣。重新握手后，在独立空目录调用 `reserveCharge`，超时 8 秒，仅发送 `chargeLimit`（version 为 2）、`model`、`effort`、`access` 和 `requestHash`。摘要为未添加 grant 的 run.params 按原字段顺序经 JSON.stringify 后取 UTF-8 SHA-256 小写十六进制。预留不得产生推理或计费。
2. 适配器以动作 id 幂等地锁定限额并绑定请求摘要。成功时 result 原样回传 chargeLimit 的四个字段、requestHash，另提供 `scope="request"`、`enforcement="hard"` 和未来 60 秒内的 `expiresAt`（Unix 毫秒）。信息不符、过期或已撤权时不发送任务。
3. run.params 增加 `grant={requestHash,expiresAt}`。在调用模型之前，适配器必须重新核对本机预留、摘要、有效期及真实费用边界，原子地消费一次额度。超时不得重新计费。服务方无法保证时拒绝执行。
4. 结算除了常规字段外，必须返回 `chargeId`、`requestHash`、`settlement="confirmed"` 和仅含 amount 与 currency 的 `confirmedCost`。示例金额 0.0000035 可原样保留。估算、超过八位小数或缺少结算依据均不能计入已确认金额。

本地验证使用 `node --test desktop/tests/goal-cost.test.cjs`，运行独立的模拟适配器进程。没有接入真实账单。

工作台按币种分别汇总回执。报告中预扣为已经占用的上限，实报金额只累计能识别的单笔回执，未返回的费用不按零计。相同动作号与金额的重复条目只展示一次费用，冲突回执不加入合计。即使实际金额更低，已占用的上限也不会自动释放。

重开工作台后，会按批准的职位、模型和每次最高金额对照动作号、执行尝试、预留及费用回执。记录缺失、冲突或上限变化时不能继续扣费，也不能确认或采纳草稿。请核对适配器的原始账单。未设置费用预算的目标仍可展示其他来源明确返回的分币种金额。
