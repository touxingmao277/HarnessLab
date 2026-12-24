import { askConfirm } from "./actions";
import { useState, useEffect } from "react";
import { api, byId, post } from "./api";
import {
  Check,
  FileInput,
  useFields,
  toggle,
  useUI,
  Select,
  useResource,
  button,
  removeButton,
  Details,
  toolNames,
  toolLabel,
  options,
} from "./ui";

import {
  Bot,
  Blocks,
  Cpu,
  HardDrive,
  SlidersHorizontal,
  Plus,
  RefreshCw,
  PlugZap,
  Laptop,
  Download,
} from "lucide-react";
import "./settings.css";

const blank = {
  name: "",
  url: "",
  model: "",
  provider: "openai",
  tools: true,
  vision: false,
  currency: "USD",
};

const localExample = {
  ...blank,
  provider: "local",
  url: "http://host.docker.internal:11434/v1",
  name: "Ollama · Qwen2.5",
  model: "qwen2.5:1.5b",
  stream_usage: true,
};
const protocols = {
  openai: "OpenAI 兼容",
  local: "本地兼容接口",
  claude: "Claude 原生",
  gemini: "Gemini 原生",
  custom: "自定义兼容接口",
};

const tabs = [
  { title: "模型连接", icon: Bot, hint: "选择默认模型，管理本机和远程模型连接。" },
  {
    title: "工具与 MCP",
    icon: Blocks,
    hint: "设置工具的访问权限，接入网页搜索和外部服务。",
  },
  { title: "运行环境", icon: Cpu, hint: "为每个运行容器分配资源，控制任务耗时与并发。" },
  {
    title: "存储与备份",
    icon: HardDrive,
    hint: "查看本地占用，管理缓存、记录保留和配置导出。",
  },
  { title: "通用", icon: SlidersHorizontal, hint: "调整工作台的默认显示方式。" },
];
const resources = {
  cpu: "CPU 核数",
  memory: "内存（MiB）",
  pids: "进程上限",
  idle: "空闲回收（秒）",
};
const limits = {
  timeout: "运行超时（秒）",
  parallel: "实验并发上限",
  calls: "模型调用上限",
  output: "最大输出（字节）",
  attachment: "附件上限（MiB）",
};

export default function Settings() {
  const { state, refresh, notify, page, navigate } = useUI();
  const config = useFields(state.settings);
  const connection = useFields(
    state.settings.model === "fixture"
      ? blank
      : byId(state.models, state.settings.model) || blank,
  );
  const { data: cfg, set, update: change } = config;
  const [tab, choose] = useState(0);
  const [keyText, changeKey] = useState("");
  const [clearKey, removeKey] = useState(false);
  const [policy, show] = useState<any>();
  const active = tabs[tab];
  useEffect(() => {
    if (page === "Settings") change("developer", state.settings.developer);
  }, [page]);

  async function save(...keys: string[]) {
    const patch = Object.fromEntries(keys.map((k) => [k, cfg[k]]));
    const saved = await api("settings", patch, "PATCH");
    set((old) => ({ ...old, ...Object.fromEntries(keys.map((k) => [k, saved[k]])) }));
    show(null);
    await refresh();
    notify("设置已保存");
  }
  async function saveSearch() {
    const key = keyText.trim();
    const enable = !clearKey && (!!key || cfg.tools.includes("search"));
    await api(
      "settings",
      {
        tools: toggle(state.settings.tools, "search", enable),
        search_provider: "tavily",
        tavily_key: key,
        clear_tavily: clearKey,
      },
      "PATCH",
    );
    changeKey("");
    removeKey(false);
    change("tools", toggle(cfg.tools, "search", enable));
    show(null);
    await refresh();
    notify("搜索设置已保存");
  }
  const configured = state.settings.tavily_configured;
  return (
    <>
      <aside className="settingsNav">
        <h5>工作台设置</h5>
        {tabs.map(({ title, icon: Icon }, i) => (
          <button
            className={i === tab ? "selected" : ""}
            key={title}
            onClick={() => {
              choose(i);
              navigate("Settings");
            }}
          >
            <Icon />
            {title}
          </button>
        ))}
      </aside>
      <main className="settingsPage">
        <article key={tab}>
          <div className="preferences">
            <h2>{active.title}</h2>
            <p>{active.hint}</p>
            {tab === 0 && (
              <>
                <section className="panel">
                  <h3>全局主模型</h3>
                  <div className="row">
                    <Select
                      aria-label="全局主模型"
                      className="grow"
                      items={state.models}
                      {...config.bind("model")}
                    />
                    <button className="primary" onClick={() => save("model", "aliases")}>
                      保存默认设置
                    </button>
                  </div>
                  <details>
                    <summary>模型别名与连接 ID</summary>
                    {config.json("aliases", "别名映射（连接 ID 或其他别名）")}
                    {state.models.map((x) => (
                      <div key={x.id} className="row">
                        <span>{x.name}</span>
                        <i />
                        <code>{x.id}</code>
                      </div>
                    ))}
                  </details>
                </section>
                <ModelEditor connection={connection} />
              </>
            )}
            {tab === 1 && (
              <>
                <section className="panel">
                  <div className="row">
                    <h3>工具权限</h3>
                    <i />
                    <Select
                      aria-label="默认权限"
                      {...config.bind("policy")}
                      items={{
                        manual: "手动",
                        semi: "半自动",
                        auto: "自动",
                        custom: "自定义",
                      }}
                    />
                  </div>
                  <p>
                    {
                      {
                        manual: "每次调用都需审批。",
                        semi: "读取文件、运行 Python 可直接执行，其他工具需要审批。",
                        auto: "允许直接调用所有已启用的工具。",
                        custom: "按工具名指定 allow、ask 或 deny，未指定时默认拒绝。",
                      }[cfg.policy]
                    }
                  </p>
                  <div className="toolOptions">
                    {config.checks("tools", options(toolNames))}
                  </div>
                  {cfg.policy === "custom" && config.json("rules", "自定义规则")}
                  <div className="row">
                    <button
                      className="primary"
                      onClick={() => save("policy", "tools", "rules")}
                    >
                      保存工具权限
                    </button>
                    <button
                      onClick={async () => show(policy ? null : await api("tools"))}
                    >
                      {policy ? "收起策略" : "查询有效策略"}
                    </button>
                  </div>
                  {policy && (
                    <div className="policyRows">
                      <small>当前已保存的全局策略</small>
                      {!policy.length && <p>暂无可用工具</p>}
                      {policy.map((t) => (
                        <Details
                          key={t.function.name}
                          title={
                            toolLabel(t.function.name) +
                            " · " +
                            { ask: "需要审批", allow: "允许", deny: "拒绝" }[t.decision]
                          }
                          value={t}
                        />
                      ))}
                    </div>
                  )}
                </section>
                <section className="panel">
                  <div className="row">
                    <h3>Tavily 联网搜索</h3>
                    <i />
                    <small
                      className={
                        configured && state.settings.tools.includes("search")
                          ? "ready"
                          : ""
                      }
                    >
                      {configured
                        ? state.settings.tools.includes("search")
                          ? "已启用"
                          : "已停用"
                        : "未配置"}
                    </small>
                  </div>
                  <p>保存密钥后自动启用。搜索网页和新闻会消耗 Tavily 额度。</p>
                  <div className="row">
                    <input
                      className="grow"
                      aria-label="Tavily API Key"
                      type="password"
                      autoComplete="new-password"
                      value={keyText}
                      placeholder={
                        configured ? "已保存 · 留空保持不变" : "Tavily API Key · tvly-…"
                      }
                      onChange={(e) => {
                        changeKey(e.target.value);
                        removeKey(false);
                      }}
                    />
                    <button className="outline" onClick={saveSearch}>
                      保存搜索设置
                    </button>
                  </div>
                  <div className="row">
                    <small>
                      {configured
                        ? "已配置，保存时不会回显密钥"
                        : "密钥仅保存在本机数据目录"}
                    </small>
                    <i />
                    <a href="https://app.tavily.com/" target="_blank" rel="noreferrer">
                      获取密钥 ↗
                    </a>
                  </div>
                  {configured && (
                    <Check
                      value={clearKey}
                      onChange={(v) => {
                        changeKey("");
                        removeKey(v);
                      }}
                    >
                      保存时移除密钥并停用
                    </Check>
                  )}
                </section>
                <McpImport set={set} clearPolicy={() => show(null)} />
              </>
            )}
            {tab === 2 && (
              <>
                <section className="panel">
                  <div className="row">
                    <h3>Docker 引擎</h3>
                    <i />
                    {state.runtime.error ? (
                      <em>不可用</em>
                    ) : (
                      <small className="ready">已连接</small>
                    )}
                    <button className="outline" onClick={() => refresh()}>
                      <RefreshCw />
                      刷新
                    </button>
                  </div>
                  {state.runtime.error && <em>{state.runtime.error}</em>}
                  <Details
                    title={
                      "容器与镜像详情 · " + state.runtime.containers.length + " 个容器"
                    }
                    value={state.runtime}
                  />
                </section>
                <section className="panel">
                  <h3>容器资源</h3>
                  <div className="grid">{config.fields("number", resources)}</div>
                  <hr />
                  <h3>任务限制</h3>
                  <div className="grid">{config.fields("number", limits)}</div>
                  <div className="row">
                    <button
                      className="primary"
                      onClick={() =>
                        save(...Object.keys(resources), ...Object.keys(limits))
                      }
                    >
                      保存运行设置
                    </button>
                  </div>
                </section>
              </>
            )}
            {tab === 3 && <Storage config={config} save={save} />}
            {tab === 4 && (
              <section className="panel">
                <h3>开发者模式</h3>
                <p>在对话中显示用量和耗时，方便查看 Trace、调试回答和保存测试用例。</p>
                <Check {...config.bind("developer")}>默认展开开发者指标</Check>
                <div className="row">
                  <button className="primary" onClick={() => save("developer")}>
                    保存设置
                  </button>
                </div>
              </section>
            )}
          </div>
        </article>
      </main>
    </>
  );
}

function ModelEditor({ connection }) {
  const { state, refresh, notify } = useUI();
  const { data: m, set: model } = connection;
  return (
    <section className="panel">
      <div className="row">
        <h3>连接管理</h3>
        <i />
        {m.id
          ? button("新建连接", () => model(blank), <Plus />, "outline")
          : button(
              "填入本机 Ollama 示例",
              () => model(localExample),
              <Laptop />,
              "outline",
            )}
      </div>
      <div className="row">
        <Select
          aria-label="选择模型连接"
          className="grow"
          value={m.id}
          hint="新建模型连接"
          items={state.models}
          onChange={(id) => model(byId(state.models, id) || blank)}
        />
        {m.id &&
          button(
            "测试连接",
            async () => notify((await post("models/" + m.id + "/test")).text || "已连接"),
            <PlugZap />,
            "outline",
          )}
      </div>
      {m.id === "fixture" ? (
        <p>内置测试模型按固定规则回答，无需密钥。新建连接后可切换到真实模型。</p>
      ) : (
        <>
          <div className="grid">
            {connection.field("name", "连接名称", "text", {
              placeholder: "例如 本机 Qwen",
            })}
            {connection.select("provider", "协议", protocols)}
            {connection.field("model", "模型 ID", "text", {
              placeholder: "服务端提供的模型名称",
            })}
            {connection.field("url", "Base URL（含 API 版本）", "text", {
              placeholder: "https://api.example.com/v1",
            })}
          </div>
          {connection.field("key", "API Key", "password", {
            placeholder: m.masked ? "已保存 · 留空保留" : "本机免密服务可留空",
            autoComplete: "new-password",
            disabled: m.env || m.clear,
          })}
          <div className="row">
            {connection.fields("checkbox", { tools: "工具调用", vision: "图片输入" })}
            {["openai", "local", "custom"].includes(m.provider) && (
              <Check {...connection.bind("stream_usage", m.provider !== "custom")}>
                流式用量统计
              </Check>
            )}
          </div>
          <details key={m.id || "new"}>
            <summary>密钥来源与计费</summary>
            <Check
              value={m.env}
              onChange={(env) => model({ ...m, env, key: env ? "" : m.key })}
            >
              读取 HARNESSLAB_MODEL_KEY
            </Check>
            {m.id && (
              <Check
                value={m.clear}
                onChange={(clear) => model({ ...m, clear, key: clear ? "" : m.key })}
              >
                清除本地密钥
              </Check>
            )}
            <div className="grid">
              {connection.fields(
                "number",
                {
                  input_price: "百万输入 Token 价格",
                  output_price: "百万输出 Token 价格",
                },
                { min: 0, step: "any" },
              )}
              {connection.field("currency", "货币单位")}
            </div>
          </details>
          <div className="row">
            {button(
              "保存连接",
              async () => {
                model(await post("models", m));
                await refresh();
                notify("连接已保存，可测试请求");
              },
              null,
              "primary",
            )}
            <i />
            {m.id &&
              removeButton(
                "删除连接",
                "model/" + m.id,
                "删除 " + m.name + "？默认配置及别名正在使用时会阻止删除。",
                async () => {
                  await refresh();
                  model(blank);
                },
              )}
          </div>
        </>
      )}
    </section>
  );
}

function size(n: number) {
  const unit = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10));
  return (
    Number((n / 1024 ** unit).toFixed(1)) + " " + ["B", "KiB", "MiB", "GiB", "TiB"][unit]
  );
}

function Storage({ config, save }) {
  const [info, reload, view] = useResource("storage");
  const { notify } = useUI();
  const names = {
    objects: "运行数据",
    traces: "追踪记录",
    cache: "缓存",
    snapshots: "快照",
    tmp: "临时文件",
    workspaces: "工作区",
    sessions: "会话文件",
  };
  return (
    <>
      <section className="panel">
        <div className="row">
          <h3>本地数据</h3>
          <i />
          <button className="outline" onClick={() => reload()}>
            <RefreshCw />
            刷新
          </button>
        </div>
        {info ? (
          <>
            <div className="storageStats">
              <div>
                目录文件合计
                <b>
                  {size(Object.values<number>(info.bytes).reduce((a, b) => a + b, 0))}
                </b>
              </div>
              <div>
                其中缓存<b>{size(info.bytes.cache)}</b>
              </div>
              <div>
                可用空间<b>{size(info.free_bytes)}</b>
              </div>
            </div>
            <small>数据目录 · {info.directory}</small>
            <details>
              <summary>各目录占用</summary>
              {Object.entries(names).map(([k, v]) => (
                <div className="row" key={k}>
                  {v}
                  <i />
                  {size(info.bytes[k])}
                </div>
              ))}
              <small>统计以上子目录的文件，不含数据库与密钥。</small>
            </details>
          </>
        ) : (
          <small>正在统计…</small>
        )}
      </section>
      <section className="panel">
        <h3>缓存与保留期限</h3>
        <div className="grid">
          {config.field("cache_mb", "缓存上限（MiB）", "number", { min: 0 })}
          {config.field("retention", "大型 Trace 正文保留天数", "number", { min: 0 })}
        </div>
        <small>保留天数为 0 时永久保留。工具录制不随正文过期。</small>
        <div className="row">
          <button className="primary" onClick={() => save("retention", "cache_mb")}>
            保存存储设置
          </button>
          <button
            className="outline"
            onClick={async () => {
              if (await askConfirm("清理本地缓存？会话与工作区文件会保留。")) {
                view(await post("storage/clean"));
                notify("缓存已清理");
              }
            }}
          >
            清理缓存
          </button>
        </div>
      </section>
      <section className="panel">
        <div className="row">
          <h3>配置与备份</h3>
          <i />
          <a className="btn outline" download="harnesslab.json" href="/api/export">
            <Download />
            导出配置
          </a>
        </div>
        <p>
          导出的配置不含密钥。完整备份前请停止应用，复制整个数据目录并妥善保管其中的凭据。
        </p>
      </section>
    </>
  );
}

function parseServers(text: string) {
  const input = text.trim();
  if (!input) return [];
  if (/^(https?:\/\/|stdio:)/.test(input))
    return [{ id: "server", name: "当前服务", address: input }];
  const config = JSON.parse(input);
  return Object.entries(config.mcpServers ?? { server: config }).map(
    ([id, value]: [string, any]) => {
      if (!value || value.env || value.headers || value.cwd || value.auth)
        throw Error("暂不支持环境变量、请求头或工作目录，请导入无需凭据的配置");
      if (typeof value.url === "string") return { id, name: id, address: value.url };
      const args = value.args ?? [];
      if (
        !value.command ||
        typeof value.command !== "string" ||
        !Array.isArray(args) ||
        args.some((x) => typeof x !== "string")
      )
        throw Error("需要服务 URL 或 command 和 args");
      return {
        id,
        name: id,
        address: "stdio:" + JSON.stringify([value.command, ...args]),
      };
    },
  );
}

function McpImport({ set, clearPolicy }: any) {
  const { state, refresh, notify } = useUI();
  const [text, edit] = useState(""),
    [id, select] = useState(""),
    [busy, lock] = useState(false);
  const current = state.settings;
  let list = [],
    error = "";
  try {
    list = parseServers(text);
  } catch (e) {
    error = e instanceof SyntaxError ? "请输入完整的 JSON 或服务地址" : e.message;
  }
  const selected = byId(list, id) || list[0];
  const update = (raw: string) => {
    edit(raw);
    select("");
  };
  async function apply(remove = false) {
    const mcp = remove ? "" : selected?.address || current.mcp;
    if (
      remove &&
      !(await askConfirm("移除当前 MCP 服务和已发现的工具？已保存的运行记录仍会保留。"))
    )
      return;
    if (
      !remove &&
      current.mcp &&
      current.mcp !== mcp &&
      !(await askConfirm("替换当前 MCP 服务？成功发现后才会切换。"))
    )
      return;
    lock(true);
    try {
      const tools = toggle(current.tools, "mcp", false);
      if (remove) await api("settings", { mcp: "", tools }, "PATCH");
      else await post("mcp/discover", { mcp });
      const saved = (await refresh()).settings;
      set((old) => ({
        ...old,
        mcp: saved.mcp,
        mcp_tools: saved.mcp_tools,
        tools: toggle(old.tools, "mcp", !remove),
      }));
      update("");
      clearPolicy();
      notify(remove ? "已移除 MCP 服务" : "已导入 " + saved.mcp_tools.length + " 个工具");
    } finally {
      lock(false);
    }
  }
  return (
    <section className="panel mcpImport">
      <div className="row">
        <h3>导入 MCP 服务</h3>
        <i />
        {current.mcp && (
          <small className={current.tools.includes("mcp") ? "ready" : ""}>
            {current.tools.includes("mcp") ? "已启用" : "已停用"} ·{" "}
            {current.mcp_tools.length} 个工具
          </small>
        )}
      </div>
      {current.mcp && (
        <>
          <div className="row">
            <span className="serverName">
              {current.mcp.startsWith("stdio:") ? "本地 stdio 服务" : current.mcp}
            </span>
            <i />
            <button disabled={busy || !!text} onClick={() => apply()}>
              重新发现
            </button>
            <button disabled={busy} className="danger" onClick={() => apply(true)}>
              移除服务
            </button>
          </div>
          {current.mcp.startsWith("stdio:") && (
            <Details title="当前命令" value={JSON.parse(current.mcp.slice(6))} />
          )}
          {current.mcp_tools.map((t) => (
            <Details
              key={t.function.name}
              title={toolLabel(t.function.name)}
              value={t.function}
            />
          ))}
        </>
      )}
      <p>
        粘贴 Streamable HTTP 地址或导入 mcpServers JSON。一次启用一个服务，请勿填写密钥。
      </p>
      <textarea
        aria-label="MCP 配置"
        placeholder="https://example.org/mcp"
        value={text}
        onChange={(e) => update(e.target.value)}
      />
      {list.length > 1 && (
        <Select
          title="选择导入的服务"
          items={list}
          value={selected.id}
          onChange={select}
        />
      )}
      {error && <em>{error}</em>}
      {selected && selected.address !== text.trim() && <pre>{selected.address}</pre>}
      <div className="row">
        <FileInput
          caption="选择 JSON 文件"
          accept=".json,application/json"
          onFiles={async ([file]) => {
            if (file.size > 131072) return notify("请选择小于 128 KB 的 JSON 文件");
            update(await file.text());
          }}
        />
        <button className="primary" disabled={!selected || busy} onClick={() => apply()}>
          {busy ? "处理中…" : "导入并发现工具"}
        </button>
      </div>
      {!current.mcp && <small>尚未导入服务，联网搜索可独立使用。</small>}
      <small>stdio 命令在断网沙箱内运行，所需程序须预装在镜像中。</small>
    </section>
  );
}
