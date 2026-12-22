# HarnessLab

HarnessLab 是一个本地运行的 Python Agent 开发与评测工作台。你可以把一条答错的对话保存为用例，修改负责组装上下文和调用工具的 Python 代码，再用同一份输入比较两个 Git 版本的回答、Token 用量和成本。

| 页面 | 主要操作 |
| --- | --- |
| Chat | 管理项目和会话，上传附件，选择工作区与模型，审批工具，查看来源和 Trace |
| Studio | 编辑 Python，打开终端，调试草稿，回放会话，提交、发布或回退版本 |
| Lab | 导入测试集，执行 Replay 或 Rerun，比较基准和候选，定位质量回退，单独重评 |
| 设置 | 管理模型连接、工具权限、Tavily、MCP、容器资源和存储 |

## 快速启动

准备支持 Linux 容器的 Docker Desktop 或 Docker Engine，并安装支持 `build.provenance` 的 Docker Compose。首次构建需要访问 Docker Hub、Debian、npm 和 PyPI。宿主机无需安装 Python 或 Node。

```sh
git clone git@github.com:touxingmao277/HarnessLab.git
cd HarnessLab
docker compose up -d --build --wait
```

打开 [本地工作台](http://localhost:3000)。首次启动会创建默认项目和三个工作区。`runner-init` 成功退出后，只有 `app` 常驻。执行 `docker compose down` 停止服务，数据保留在 `./data`。

端口冲突时复制 [.env.example](.env.example) 为 `.env`，修改 `PORT`。可用 `DATA_PATH` 更换数据目录。自定义目录请放在仓库外，避免将对话和凭据提交到 Git。

> 仅供个人可信电脑使用。服务默认绑定 127.0.0.1，应用通过 Docker socket 管理容器，具有较高宿主权限。请勿转发到公网或运行未经审阅的代码、依赖及 MCP 命令。

## 从一次对话到版本对比

使用默认的 **Default + 测试模型** 即可完成下面的练习，无需密钥。测试模型按固定规则回答，适合检查工作流。真实推理需另行配置模型。

1. 在同一会话依次发送「项目代号是青松」「一加一」「二加二」「项目代号是什么？」。打开开发者模式，点回答下的 **Trace** 查看实际模型输入。
2. 将最后一轮加入测试集，期望包含「青松」。也可以在 Lab 导入 [示例用例](examples/memory.jsonl)。
3. 从回答进入 Studio，选择「从原版复制」。在 `context_builder.py` 中把 `await ctx.history.get()` 改为 `await ctx.history.get(limit=4)`，保存并执行 Replay。观察最早的代号是否还在请求里。
4. 在 Git 面板提交为候选。到 Lab 选择同一测试集、原版、候选和关键词评估器，启动实验。比较输入量和通过率，点开回退样本核对两边的消息。
5. 恢复完整历史后重新提交并复测。确认结果后再发布。需要回退时重新发布旧版本，已有会话继续使用原版本。

**Replay** 使用该轮执行前的历史重新调用模型。**Rerun** 逐轮生成回答，每个版本使用自己的前序输出。实验默认按工具名和参数匹配录制结果，匹配失败会报错。评估失败可以只重评。真实模型、评估模型和联网服务可能分别计费。

## 配置模型与工具

### 模型连接

在「设置 → 模型连接」填写连接名、模型 ID、Base URL 和所需密钥，按实际能力启用工具、图片和流式用量。保存并测试连接后，选择全局主模型并保存。测试真实连接会发送一次请求，连接失败不会切换到测试模型。

| 类型 | Base URL 示例 | 使用提示 |
| --- | --- | --- |
| 本机 Ollama | `http://host.docker.internal:11434/v1` | 例如先在宿主机运行 `ollama pull qwen2.5:1.5b`，确认容器可以访问宿主服务 |
| OpenAI 兼容或自定义中转 | `https://api.openai.com/v1` | 使用服务提供方的地址，平台追加 `/chat/completions` |
| Claude 原生 | `https://api.anthropic.com/v1` | 使用 Messages 接口 |
| Gemini 原生 | `https://generativelanguage.googleapis.com/v1beta` | 使用原生模型路径 |

工作区或项目可设置默认模型。聊天框显示当前连接名。改选其他模型时，可在允许临时覆盖的情况下勾选「仅本次覆盖模型」。显式使用模型别名的代码保留自己的选择。

模型密钥保存在数据目录的 `config/`，也可选择从 `HARNESSLAB_MODEL_KEY` 读取。留空保存会保留已有密钥。更换地址前请重新填入或清除密钥。普通配置导出不含密钥，完整数据备份包含本地凭据。

### 权限与附件

默认半自动模式允许读取文件和在运行容器执行 Python，写入、搜索和 MCP 调用需要审批。手动模式逐次审批，自动模式允许已启用的工具，自定义模式按规则决定，未指定的工具默认拒绝。工具审批范围不包括用户 Python 代码自身的行为。

使用测试模型发送以下消息可体验文件写入审批。批准后可下载结果。

```text
/tool write {"name":"hello.txt","content":"你好"}
```

项目可保存指令、记忆、技能和文件。Default 支持文本、PDF、DOCX、PPTX、XLSX 等附件的内容提取。图片需要模型支持视觉输入。会话右侧的「…」可以重命名或删除会话。创建分支时可选择继承历史、文件和工具记录。

### Tavily 联网搜索

1. 在「设置 → 工具与 MCP → Tavily 联网搜索」填写 [Tavily API Key](https://app.tavily.com/)，点「保存搜索设置」。留空可保留已存密钥，勾选移除再保存可停用。
2. 在 Chat 点「联网搜索」并发送完整问题。半自动模式下核对查询词和目标地址后批准。普通网页和新闻检索最多展示五条来源，结果请结合来源日期和原文判断。
3. 在同一会话继续追问。例如先问某项赛事的冠军，再问「谁是 FMVP」。系统在最近四轮成功对话中查找可复用的摘要，命中时显示复用来源，不再请求 Tavily。仍会调用回答模型。

短追问采用关键词匹配，摘要可能缺少答案。需要刷新时点「联网搜索」并明确输入「重新搜索……」。补搜会结合上文主题。新会话和未继承工具记录的分支不会复用原会话的来源。

### 自定义 MCP 服务

MCP 与 Tavily 独立配置。进入「设置 → 工具与 MCP → 导入 MCP 服务」，粘贴 Streamable HTTP 地址或导入 JSON 文件。下面的示例地址需要替换。

```json
{"mcpServers":{"docs":{"url":"https://example.org/mcp"}}}
```

也支持带 `command` 和 `args` 的 stdio 配置。程序须预装在运行镜像内，命令在断网容器中执行。暂不支持导入 `env`、`headers`、`auth` 或 `cwd`，不要把密钥写入 URL 或命令。

多服务文件需要选择其中一个，点击「导入并发现工具」。一次启用一个服务，发现成功才替换旧服务。回到 Chat 可用「MCP 工具」指定本轮调用，也可在设置中重新发现或移除服务。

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

## 备份和恢复

先执行 `docker compose down`，复制整个数据目录，包括工作区隐藏的 Git 目录、快照、附件和凭据。另行保管环境变量。跨机器恢复还需用 `docker image save` 保存历史版本引用的 `harnesslab-pinned` 和 `harnesslab-deps` 镜像。

恢复时，将完整副本放入空目录，设置 `DATA_PATH`，必要时用 `docker image load` 导入镜像，然后重新启动。不要同时启动使用同一安装标识的两个副本。更新前先备份，迁移失败时恢复匹配的源码、数据和镜像。

## 常见问题

- 启动失败时，查看 `docker compose ps`、`docker compose logs --tail 100 app` 和[健康检查](http://localhost:3000/api/health)。确认 Docker 引擎已启动、目录可共享、镜像可用。
- 应用重启后如遇写请求被拒绝，请刷新页面。外部编辑导致文件摘要过期时，先对比磁盘和草稿，再重载或另存。异常中断后请先检查 Trace 里的工具副作用再重试。

## 开发与测试

应用使用 FastAPI、SQLite、React、TypeScript 和 Vite。[后端](backend) 负责模型、工具和调度，[运行器](runner/start.py) 在按需创建的容器中执行用户代码。前端可在 `frontend` 目录执行 `npm ci` 和 `npm run build`。平台代码更新后重新构建 Compose 镜像。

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
