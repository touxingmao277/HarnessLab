import { askConfirm } from "./actions";
import { useState, useEffect } from "react";
import { api, byId, post, pretty } from "./api";
import {
  Check,
  FileInput,
  useFields,
  toggle,
  useUI,
  Select,
  Policy,
  Page,
  button,
  removeButton,
  Details,
  toolNames,
  toolLabel,
  options,
} from "./ui";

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

export default function Settings() {
  const { state, refresh, notify, page } = useUI();
  const config = useFields(state.settings);
  const connection = useFields(blank);
  const { data: cfg, set, update: change } = config;
  const { data: m, set: model } = connection;
  const [tab, choose] = useState(0),
    [info, view] = useState<any>();
  const [keyText, changeKey] = useState("");
  const [clearKey, removeKey] = useState(false);
  useEffect(() => {
    if (page === "Settings") change("developer", state.settings.developer);
  }, [page]);
  const save = async (searchOnly = false) => {
    const key = keyText.trim();
    const tools = key || clearKey ? toggle(cfg.tools, "search", !clearKey) : cfg.tools;
    const patch = searchOnly
      ? { tools: toggle(state.settings.tools, "search", tools.includes("search")) }
      : { ...cfg, tools };
    if (searchOnly || key || clearKey)
      Object.assign(patch, {
        search_provider: "tavily",
        tavily_key: key,
        clear_tavily: clearKey,
      });
    const saved = await api("settings", patch, "PATCH");
    changeKey("");
    removeKey(false);
    if (searchOnly) {
      const { search_provider, search, tavily_configured } = saved;
      set({ ...cfg, tools, search_provider, search, tavily_configured });
    } else set(saved);
    await refresh();
    notify("设置已保存");
  };
  const tabs = ["模型连接", "工具与 MCP", "运行环境", "存储与备份", "通用"];
  useEffect(() => {
    if (tab === 3) api("storage").then(view);
  }, [tab]);
  return (
    <>
      <aside>
        {tabs.map((t, i) => (
          <button
            className={i === tab ? "selected" : ""}
            key={t}
            onClick={() => {
              view(null);
              choose(i);
            }}
          >
            {t}
          </button>
        ))}
      </aside>
      <Page title={tabs[tab]}>
        {tab === 0 && (
          <>
            <div className="row">
              <Select
                value={m.id}
                hint="新建模型连接"
                items={state.models}
                onChange={(id) => model(byId(state.models, id) || blank)}
              />
              {m.id
                ? button(
                    "测试连接",
                    async () =>
                      notify((await post("models/" + m.id + "/test")).text || "已连接"),
                    null,
                    "outline",
                  )
                : button(
                    "填入本机 Ollama 示例",
                    () => model(localExample),
                    null,
                    "outline",
                  )}
              {m.id &&
                m.id !== "fixture" &&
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
            {m.id !== "fixture" && (
              <div className="panel">
                {connection.select("provider", "协议", protocols)}
                {["openai", "local", "custom"].includes(m.provider) && (
                  <Check {...connection.bind("stream_usage", m.provider !== "custom")}>
                    流式请求附带用量统计（不兼容时关闭）
                  </Check>
                )}
                <div className="grid">
                  {connection.fields("text", {
                    name: "连接名称",
                    model: "模型 ID",
                    url: "Base URL（含 API 版本）",
                  })}
                  {connection.field("key", "API Key（留空保留）", "password", {
                    placeholder: m.masked,
                  })}
                  {connection.fields("number", {
                    input_price: "百万输入 Token 价格",
                    output_price: "百万输出 Token 价格",
                  })}
                  {connection.field("currency", "货币单位")}
                </div>
                {connection.fields("checkbox", {
                  tools: "工具",
                  vision: "图片",
                  env: "读取 HARNESSLAB_MODEL_KEY",
                  clear: "清除本地密钥",
                })}
                {button(
                  "保存连接",
                  async () => {
                    model(await post("models", m));
                    await refresh();
                    notify("连接已保存，可测试请求");
                  },
                  null,
                  "outline",
                )}
              </div>
            )}
            <h4>全局主模型</h4>
            <Select items={state.models} {...config.bind("model")} />
            {config.json("aliases", "模型别名 → 连接 ID 或别名")}
            <pre>{state.models.map((x) => x.name + " · " + x.id).join("\n")}</pre>
          </>
        )}
        {tab === 1 && (
          <>
            <label>
              默认权限
              <Policy {...config.bind("policy")} />
            </label>
            {config.checks("tools", options(toolNames), (x) => (
              <>
                {x.name} · {x.id}
              </>
            ))}
            {cfg.policy === "custom" &&
              config.json("rules", "自定义规则（工具名 → allow / ask / deny）")}
            <h3>Tavily 联网搜索</h3>
            <p>
              输入密钥并保存即可启用。普通问题搜索网页，新闻问题使用新闻检索。每次实际请求消耗
              Tavily 额度。
            </p>
            <label>
              Tavily API Key
              <input
                type="password"
                autoComplete="new-password"
                value={keyText}
                placeholder={cfg.tavily_configured ? "已保存 · 留空保持不变" : "tvly-…"}
                onChange={(e) => {
                  changeKey(e.target.value);
                  removeKey(false);
                }}
              />
            </label>
            <div className="row">
              <button className="primary" onClick={() => save(true)}>
                保存搜索设置
              </button>
              {cfg.tavily_configured && (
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
              <a href="https://app.tavily.com/" target="_blank" rel="noreferrer">
                获取密钥 ↗
              </a>
            </div>
            <small>
              {cfg.tavily_configured ? "已配置，保存时不会回显密钥" : "未配置密钥"} ·
              仅保存在本机数据目录
            </small>
            <McpImport set={set} />
          </>
        )}
        {tab === 2 && (
          <>
            <pre>{pretty(state.runtime)}</pre>
            <div className="grid">
              {config.fields("number", {
                cpu: "CPU 核数",
                memory: "内存 MiB",
                pids: "进程上限",
                idle: "空闲回收秒数",
                timeout: "单次运行秒数",
                parallel: "实验并发上限",
                calls: "模型调用上限",
                output: "输出字节上限",
                attachment: "附件 MiB",
                retention: "大型 Trace 正文保留天数，0 永久，工具录制保留",
                cache_mb: "缓存 MiB",
              })}
            </div>
          </>
        )}
        {tab === 3 && (
          <>
            <pre>{pretty(info)}</pre>
            <p>备份前请停止应用并复制完整 data 目录。导出的普通配置不包含密钥。</p>
            <a className="btn" download="harnesslab.json" href="/api/export">
              导出配置
            </a>
            {button("清理缓存", async () => view(await post("storage/clean")))}
          </>
        )}
        {tab === 4 && <Check {...config.bind("developer")}>默认展开开发者指标</Check>}
        {tab !== 3 && <div>{button("保存设置", () => save(), null, "primary")}</div>}
      </Page>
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

function McpImport({ set }: any) {
  const { state, refresh, notify } = useUI();
  const [text, edit] = useState(""),
    [id, select] = useState(""),
    [busy, lock] = useState(false),
    [policy, show] = useState<any>();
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
      show(null);
      notify(remove ? "已移除 MCP 服务" : "已导入 " + saved.mcp_tools.length + " 个工具");
    } finally {
      lock(false);
    }
  }
  return (
    <section className="mcpImport tw:grid tw:gap-2 tw:mt-2 tw:mb-4 tw:wrap-anywhere">
      <h3>导入 MCP 服务</h3>
      <small>
        粘贴 Streamable HTTP 地址或导入 mcpServers JSON。一次启用一个服务。stdio
        命令仅在断网沙箱内运行，需镜像已安装对应程序。请勿填写密钥。
      </small>
      <textarea
        className="tw:text-ui tw:min-h-22"
        aria-label="MCP 配置"
        placeholder={
          'https://example.org/mcp 或 {"mcpServers":{"docs":{"url":"https://example.org/mcp"}}}'
        }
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
      {error && <small className="danger">{error}</small>}
      {selected && <pre>{selected.address}</pre>}
      <div className="row">
        <label className="btn">
          选择 JSON 文件
          <FileInput
            hidden
            accept=".json,application/json"
            onFiles={async ([file]) => {
              if (file.size > 131072) return notify("请选择小于 128 KB 的 JSON 文件");
              update(await file.text());
            }}
          />
        </label>
        <button className="primary" disabled={!selected || busy} onClick={() => apply()}>
          {busy ? "处理中…" : "导入并发现工具"}
        </button>
      </div>
      {current.mcp ? (
        <>
          <div className="row">
            <b>
              {current.tools.includes("mcp") ? "已启用" : "已停用"} ·{" "}
              {current.mcp_tools?.length || 0} 个工具
            </b>
            <button disabled={busy || !!text} onClick={() => apply()}>
              重新发现
            </button>
            <button disabled={busy} className="danger" onClick={() => apply(true)}>
              移除服务
            </button>
          </div>
          <pre>{current.mcp}</pre>
          {current.mcp_tools?.map((t) => (
            <Details
              key={t.function.name}
              title={toolLabel(t.function.name)}
              value={t.function}
            />
          ))}
        </>
      ) : (
        <small>尚未导入服务，联网搜索可独立使用。</small>
      )}
      <button
        className="outline"
        onClick={async () => show(policy ? null : await api("tools"))}
      >
        {policy ? "收起策略" : "查询有效策略"}
      </button>
      {policy && <pre>{pretty(policy)}</pre>}
    </section>
  );
}
