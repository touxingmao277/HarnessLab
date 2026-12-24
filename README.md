<p align="center">
  <img src=".github/assets/harnesslab.svg" width="68" height="68" alt="">
</p>

<h1 align="center">HarnessLab</h1>

<p align="center"><strong>本地运行的 Python Agent 开发与评测工作台</strong></p>
<p align="center">把一次答错的对话存成用例，修改上下文策略，用同一份输入比较不同 Git 版本。</p>

<p align="center">
  <a href="#快速启动">快速启动</a> ·
  <a href="#实测案例">实测案例</a> ·
  <a href="#在-lab-检查工具与记忆">逐轮断言</a> ·
  <a href="#技术亮点">技术亮点</a> ·
  <a href="#配置模型与工具">模型与工具</a> ·
  <a href="#开发与测试">开发与测试</a>
</p>

[![Studio 中编辑 Python 上下文策略，使用终端检查环境，在右侧 Test Chat 回放原始问题](.github/assets/studio-replay.png)](.github/assets/studio-replay.png)

| 工作台 | 你可以做什么 |
| --- | --- |
| **Chat** | 在多轮对话中使用项目记忆、附件、Tavily 搜索和自定义 MCP 工具。在 Trace 里查看模型实际收到的消息、工具参数和返回结果。 |
| **Studio** | 用 Python 控制上下文和工具调用。在同一页面修改代码、运行终端、回放问题，再提交、发布或回退版本。 |
| **Lab** | 对比各版本的回答、通过率、Token 用量和成本，找出改动后答错的用例。 |

## 快速启动

准备支持 Linux 容器的 Docker Desktop 或 Docker Engine，并安装支持 `build.provenance` 的 Docker Compose。首次构建需要访问 Docker Hub、Debian、npm 和 PyPI。宿主机无需安装 Python 或 Node。

```sh
git clone https://github.com/touxingmao277/HarnessLab.git
cd HarnessLab
docker compose up -d --build --wait
```

打开 [本地工作台](http://localhost:3000)，选择一种体验方式。

- **无需密钥** · 使用内置测试模型走通下方练习。它按固定规则回答。
- **本机推理** · 在宿主机执行 `ollama pull qwen2.5:1.5b`，再按[模型连接](#模型连接)添加 Ollama。本文三张界面截图均来自本地真实模型运行。

首次启动会创建默认项目和三个工作区。`runner-init` 成功退出后，只有 `app` 常驻。执行 `docker compose down` 停止服务，数据保留在 `./data`。

端口冲突时复制 [.env.example](.env.example) 为 `.env`，修改 `PORT`。可用 `DATA_PATH` 更换数据目录。自定义目录请放在仓库外，避免将对话和凭据提交到 Git。

> 仅供个人可信电脑使用。服务默认绑定 127.0.0.1，应用通过 Docker socket 管理容器，具有较高宿主权限。请勿转发到公网或运行未经审阅的代码、依赖及 MCP 命令。

<details>
<summary><strong>无需密钥的练习 · 从一次对话到版本对比</strong></summary>

选择 **Default + 测试模型**，按以下步骤操作。

1. 在同一会话依次发送「项目代号是青松」「一加一」「二加二」「项目代号是什么？」。打开开发者模式，点回答下的 **Trace** 查看实际模型输入。
2. 将最后一轮加入测试集，期望包含「青松」。也可以在 Lab 导入 [示例用例](examples/memory.jsonl)。
3. 从回答进入 Studio，选择「从原版复制」。在 `context_builder.py` 中把 `await ctx.history.get()` 改为 `await ctx.history.get(limit=4)`，保存并执行 Replay。观察最早的代号是否还在请求里。
4. 在 Git 面板提交为候选。到 Lab 选择同一测试集、原版、候选和内置断言评估器，启动实验。比较输入量和通过率，点开回退样本核对两边的消息。
5. 恢复完整历史后重新提交并复测。确认结果后再发布。需要回退时重新发布旧版本，已有会话继续使用原版本。

</details>

## 实测案例

### 缩短上下文，模型还记得什么？

一段七轮对话里，第一轮提到项目代号「青松」，第四轮约定首批内测 **30 人**。最后两轮分别追问代号和人数。只保留最近两轮时，模型回答了「未知」和「1000」。

在 **Chat** 打开回答下方的 **Trace**，可以核对当时发给模型的每一条消息。下图是完整历史版本的原始对话。把最后两个问题分别存为用例，就能反复检查同一组事实。

[![Chat 原始对话中模型答出青松和 30，右侧 Trace 显示最后一轮的 Token 用量与执行步骤](.github/assets/chat-trace.png)](.github/assets/chat-trace.png)

在 **Studio** 里只改一行历史选择代码，提交三个版本。然后在 **Lab** 对相同的两条用例执行 Replay，查看每个版本的回答和输入用量。

| 历史策略 | 项目代号 | 内测人数 | 通过用例 | 输入 Token 合计 | 较完整历史节省 |
| --- | --- | ---: | ---: | ---: | ---: |
| 完整历史 | 青松 | 30 | 2/2 | 419 | — |
| 最近两轮 | 未知 | 1000 | 0/2 | 192 | 54.2% |
| 首轮 + 最近三轮 | 青松 | 30 | 2/2 | **303** | **27.7%** |

保留首轮可以找回项目代号。再把近期窗口扩到三轮，第七轮提问时就能读到第四轮的人数。这次两个答案都正确，合计少用了 **116 个输入 Token**。

[![Lab 对比三个 Git 版本的通过率和输入用量，并标出最近两轮版本的两条回退样本](.github/assets/lab-compare.png)](.github/assets/lab-compare.png)

> 本次使用本机 Ollama 的 `qwen2.5:1.5b`，温度为 0。每个版本各跑两条用例，每条一次，按回答是否包含目标文本判定。Token 来自模型服务上报。节省比例仅适用于本次对话。

<details>
<summary><strong>复现实验 · 七轮输入和三种 Python 写法</strong></summary>

从 Minimal 工作区开始，将 `main.py` 替换为以下代码，先提交完整历史版本。

```python
async def run(ctx):
    with ctx.trace("选择对话历史"):
        history = await ctx.history.get()
        selected = history
        ctx.metrics.record("history", len(history), "条")
        ctx.metrics.record("selected", len(selected), "条")

    messages = [
        *selected,
        {"role": "user", "content": ctx.input},
    ]
    with ctx.trace("生成回答"):
        return await ctx.llm.chat(messages, temperature=0, stream=True)
```

配置好 [Ollama 连接](#模型连接)，用完整历史版本在同一会话中逐行发送以下消息。

```text
项目代号是青松。请只回复收到。
我们正在开发一款本地优先的笔记工具。用一句话概括它的价值。
第一版支持 Markdown 编辑和全文搜索。请用两个短语概括功能。
首批内测人数是 30 人。只回复收到。
发布渠道是桌面客户端。只回复收到。
之前设定的项目代号是什么？仅输出代号，没有提供就只输出未知。
首批内测安排了多少人？仅回答数字。
```

把第六、七轮加入同一测试集，期望分别包含 `青松` 和 `30`。回到 Studio，依次替换 `selected = history` 这一行，每次修改后单独提交。

- 最近两轮用 `selected = history[-4:]`。
- 首轮和最近三轮用 `selected = history[:2] + history[2:][-6:]`。先跳过首轮再取末尾六条，短会话也不会重复拼接。

在 Lab 选择这三个提交，使用内置断言的关键词检查和 Replay 模式，每个样本运行一次。模型版本和前几轮的实际回答会影响结果。

</details>

## 在 Lab 检查工具与记忆

从 Chat 将回答加入测试集，点 **添加断言**。已有案例可以展开后点 **复制并修改断言**。批量导入时，在「Lab → 测试集」点 **选择文件** 或直接粘贴 JSON 数组或 JSONL，校验预览后确认导入有效项。

可以保留关键词检查，或按轮添加更精确的条件。所有条件都满足才算通过。点开实验结果中的样本，逐项查看出错轮次、期望和实际差异，再打开对应的 Trace 排查。

| 想验证什么 | 怎么设置 |
| --- | --- |
| 只调用一次写文件工具，参数正确 | 工具名填 `write`，次数填 `1`，填写完整参数对象。回放时可指定来源为「录制回放」，避免误认为发生了真实写入。 |
| 本轮禁止调用工具 | 工具名填 `*`，次数填 `0`。只禁止某个工具时填它的名称。 |
| 第二轮把人数从 30 更新到 50 | 选择会话记忆，分别在第 1、2 轮检查同一键，期望值分别填 `30` 和 `50`。可另外检查项目记忆和运行状态。 |
| 追问时严格只回答 50 | 选择回答完全匹配，期望填 `50`。仅忽略回答首尾空白，`150` 或含否定的句子会失败。 |

轮次从 1 开始，留空检查最后一轮。**Replay** 检查目标轮，涉及前面轮次时选 **Rerun**。记忆断言读取该轮结束时的实际键值，需要 Harness 通过 `ctx.memory.write` 写入或预先配置。Default 不会自动把聊天内容写成键值，需要验证它能否从历史中找回事实时，请用回答断言。

<details>
<summary><strong>批量导入示例 · 逐轮断言</strong></summary>

在 Blank 工作区将以下代码保存到 `main.py` 并提交。这里由 Python 解析明确的更新指令，模型依据本轮读取的记忆回答。

```python
async def run(ctx):
    if ctx.input.startswith("人数="):
        await ctx.memory.write("seats", int(ctx.input.split("=")[1]))
    memory = await ctx.memory.search()
    if "seats" not in memory:
        return "未设置人数"
    prompt = f"当前人数是{memory['seats']}。请只输出当前人数的数字。"
    return await ctx.llm.chat([{"role": "user", "content": prompt}], temperature=0)
```

在 Lab 的测试集导入下方 JSON，选择刚才的提交、本地模型和 Rerun。可以把第二轮的期望改为 40 再试一次，详情中应提示该轮实际为 50。

```json
{
  "history": [
    {"role": "user", "content": "人数=30"},
    {"role": "assistant", "content": "30"},
    {"role": "user", "content": "人数=50"},
    {"role": "assistant", "content": "50"}
  ],
  "input": "现在多少人？",
  "expected": {
    "checks": [
      {"turn": 1, "scope": "session", "key": "seats", "value": 30},
      {"turn": 2, "scope": "session", "key": "seats", "value": 50},
      {"scope": "session", "key": "seats", "value": 50},
      {"tool": "*", "count": 0},
      {"equals": "50"}
    ]
  }
}
```

工具检查示例为 `{"tool":"write","count":1,"args":{"name":"x.txt","content":"hello"},"action":"recorded"}`。默认要求一次成功调用。指定参数时逐次完整比较，忽略 JSON 对象键顺序。实验依然遵守工具策略，录制不匹配会中止执行。需要自定义评分时，Python 评估器可从 `result["steps"]` 读取各轮工具与记忆。参见[内置评估代码](backend/assertions.py)。

</details>

## 技术亮点

前端使用 React、TypeScript 和 Vite。一个常驻的 FastAPI 服务管理模型连接、工具审批和实验调度，SQLite 使用 WAL 模式存储运行记录。运行 Python 代码时再按需启动容器。

| 机制 | 实现 |
| --- | --- |
| [运行快照](backend/jobs.py) | 记录本轮执行前的上下文和代码版本。**Replay** 用原始历史重新调用模型，适合排查某一轮。**Rerun** 让各版本逐轮生成自己的历史，适合观察错误如何传到下一轮。 |
| [事件追踪](backend/main.py) | 模型输出、工具调用和审批写入有序事件流。前端通过 SSE 接收更新，断线后可从上次的事件序号继续读取。 |
| [容器隔离](backend/runtime.py) | 用户代码在无网络、只读根文件系统的容器中以非 root 用户运行。工作目录使用 tmpfs，可限制 CPU、内存和进程数。 |
| [配对评测](backend/metrics.py) | 按用例和运行轮次配对成功运行的样本。只比较统计来源一致的输入用量，区分模型上报值和估算值，缺失值不会记作零。 |

实验默认按工具名和参数匹配录制结果，匹配失败会报错。评估失败时可单独重评。真实模型、评估模型和联网服务可能分别计费。

## 编写 Harness

工作区菜单只显示每个活动工作区的最新提交。历史提交在 Studio 查看，移除工作区会隐藏入口并保留已有会话的版本快照。

| 模板 | 初始行为 |
| --- | --- |
| [Default](templates/default) | 读取项目指令、技能、历史、记忆和附件，执行多步工具调用 |
| [Minimal](templates/minimal) | 只将本轮输入发送给模型，适合观察最小请求 |
| [Blank](templates/blank) | 提供待实现的入口，适合从头编写 |

在 Blank 工作区把 `main.py` 替换为下面的代码，再运行 Test Chat。

```python
async def run(ctx):
    history = await ctx.history.get(limit=4)
    messages = [*history, {"role": "user", "content": ctx.input}]
    return await ctx.llm.chat(messages, stream=True)
```

入口由 `harness.yaml` 声明。更多能力见 [Python SDK](sdk/harness_sdk/__init__.py) 和 [Default 示例](templates/default/main.py)。工作区是独立 Git 仓库。外部 IDE 提交后在 Studio 记录当前 HEAD。终端使用独立副本，需要预览并导回差异。额外依赖在工作区 `requirements.txt` 逐行写成 `package==version`，修改后点击「重建依赖环境」。

## 配置模型与工具

### 模型连接

在「设置 → 模型连接 → 连接管理」新建或选择连接，填写连接名、模型 ID、Base URL 和所需密钥，按实际能力启用工具、图片和流式用量。点「保存连接」后可测试请求。要将它设为默认，请在页面上方的「全局主模型」选中该连接，点「保存默认设置」。测试真实连接会发送一次请求，连接失败不会切换到测试模型。

| 类型 | Base URL 示例 | 使用提示 |
| --- | --- | --- |
| 本机 Ollama | `http://host.docker.internal:11434/v1` | 例如先在宿主机运行 `ollama pull qwen2.5:1.5b`，确认容器可以访问宿主服务 |
| OpenAI 兼容或自定义中转 | `https://api.openai.com/v1` | 使用服务提供方的地址，平台追加 `/chat/completions` |
| Claude 原生 | `https://api.anthropic.com/v1` | 使用 Messages 接口 |
| Gemini 原生 | `https://generativelanguage.googleapis.com/v1beta` | 使用原生模型路径 |

工作区或项目可设置默认模型。聊天框显示当前连接名。改选其他模型时，可在允许临时覆盖的情况下勾选「仅本次覆盖模型」。显式使用模型别名的代码保留自己的选择。

模型密钥保存在数据目录的 `config/`，也可选择从 `HARNESSLAB_MODEL_KEY` 读取。留空保存会保留已有密钥。更换地址前请重新填入或清除密钥。普通配置导出不含密钥，完整数据备份包含本地凭据。

<details>
<summary><strong>权限与附件</strong></summary>

默认半自动模式允许读取文件和在运行容器执行 Python，写入、搜索和 MCP 调用需要审批。手动模式逐次审批，自动模式允许已启用的工具，自定义模式按规则决定，未指定的工具默认拒绝。工具审批范围不包括用户 Python 代码自身的行为。

使用测试模型发送以下消息可体验文件写入审批。批准后可下载结果。

```text
/tool write {"name":"hello.txt","content":"你好"}
```

项目可保存指令、记忆、技能和文件。Default 支持文本、PDF、DOCX、PPTX、XLSX 等附件的内容提取。图片需要模型支持视觉输入。会话右侧的「…」可以重命名或删除会话。创建分支时可选择继承历史、文件和工具记录。

</details>

<details>
<summary><strong>Tavily 联网搜索</strong></summary>

1. 在「设置 → 工具与 MCP → Tavily 联网搜索」填写 [Tavily API Key](https://app.tavily.com/)，点「保存搜索设置」。留空可保留已存密钥，勾选移除再保存可停用。
2. 在 Chat 点「联网搜索」并发送完整问题。半自动模式下核对查询词和目标地址后批准。普通网页和新闻检索最多展示五条来源，结果请结合来源日期和原文判断。
3. 在同一会话继续追问。例如先问某项赛事的冠军，再问「谁是 FMVP」。系统在最近四轮成功对话中查找可复用的摘要，命中时显示复用来源，不再请求 Tavily。仍会调用回答模型。

短追问采用关键词匹配，摘要可能缺少答案。需要刷新时点「联网搜索」并明确输入「重新搜索……」。补搜会结合上文主题。新会话和未继承工具记录的分支不会复用原会话的来源。

</details>

<details>
<summary><strong>自定义 MCP 服务</strong></summary>

MCP 与 Tavily 独立配置。进入「设置 → 工具与 MCP → 导入 MCP 服务」，粘贴 Streamable HTTP 地址或导入 JSON 文件。下面的示例地址需要替换。

```json
{"mcpServers":{"docs":{"url":"https://example.org/mcp"}}}
```

也支持带 `command` 和 `args` 的 stdio 配置。程序须预装在运行镜像内，命令在断网容器中执行。暂不支持导入 `env`、`headers`、`auth` 或 `cwd`，不要把密钥写入 URL 或命令。

多服务文件需要选择其中一个，点击「导入并发现工具」。一次启用一个服务，发现成功才替换旧服务。回到 Chat 可用「MCP 工具」指定本轮调用，也可在设置中重新发现或移除服务。

</details>

## 运行维护

设置按区域单独保存。容器资源和任务限制在「运行环境」调整，缓存上限及 Trace 保留天数在「存储与备份」调整。开发者指标开关在「通用」中。

<details>
<summary><strong>备份和恢复</strong></summary>

先执行 `docker compose down`，复制整个数据目录，包括工作区隐藏的 Git 目录、快照、附件和凭据。另行保管环境变量。跨机器恢复还需用 `docker image save` 保存历史版本引用的 `harnesslab-pinned` 和 `harnesslab-deps` 镜像。

恢复时，将完整副本放入空目录，设置 `DATA_PATH`，必要时用 `docker image load` 导入镜像，然后重新启动。不要同时启动使用同一安装标识的两个副本。更新前先备份，迁移失败时恢复匹配的源码、数据和镜像。

</details>

<details>
<summary><strong>常见问题</strong></summary>

- 启动失败时，查看 `docker compose ps`、`docker compose logs --tail 100 app` 和[健康检查](http://localhost:3000/api/health)。确认 Docker 引擎已启动、目录可共享、镜像可用。
- 应用重启后如遇写请求被拒绝，请刷新页面。外部编辑导致文件摘要过期时，先对比磁盘和草稿，再重载或另存。异常中断后请先检查 Trace 里的工具副作用再重试。

</details>

## 开发与测试

[后端](backend) 负责模型、工具和调度，[运行器](runner/start.py) 在按需创建的容器中执行用户代码。前端可在 `frontend` 目录执行 `npm ci` 和 `npm run build`。平台代码更新后重新构建 Compose 镜像。

综合验收额外需要 PowerShell 7.3+、Python 3.10+、Node、Edge 和本机 Ollama。在项目根目录执行以下命令，已准备的依赖和模型可跳过。

```powershell
npm ci --prefix tests
python -m pip install python-docx python-pptx
ollama pull qwen2.5:1.5b
ollama pull qwen2.5:0.5b
npm test --prefix tests
```

[验收脚本](tests/accept.ps1) 在 3312 和 3319 端口分别启动隔离的基础组与真实模型组。基础组包含固定版本依赖镜像构建，可能访问 PyPI。两组都会中断、重建并恢复测试实例。成功后自动清理，失败时保留 `.cache/tests/<批次号>/`。

单独执行基础组可用 `pwsh -NoProfile -File tests/accept.ps1 -Suite Base`，无需 Ollama。加 `-Dependencies` 可检查依赖构建。只需真实模型组时使用 `-Suite Real`。加 `-KeepData` 可保留现场。默认使用受控搜索结果和本地 MCP，真实公网联调须显式传入 `-External`。Tavily 读取 `TAVILY_API_KEY`，会消耗查询额度。只读 MCP 搜索服务读取 `MCP_URL`、`MCP_TOOL`、`MCP_QUERY` 和 `MCP_DOMAIN`。只设置本次要验证的服务变量。
