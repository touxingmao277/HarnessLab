import { askText, askChoice, askConfirm } from "./actions";
import { useEffect, useRef, useState } from "react";
import { api, isActive, byId, modelName, post, pretty } from "./api";
import {
  button,
  iconButton,
  FileInput,
  Assets,
  useFields,
  useResource,
  useSubmission,
  Check,
  removeButton,
  Policy,
  Select,
  Modal,
  Logo,
  upload,
  useUI,
  toolLabel,
} from "./ui";
import {
  ArrowUp,
  Globe,
  Paperclip,
  Activity,
  Square,
  Plus,
  Folder,
  Search,
  Ellipsis,
  Copy,
  GitBranch,
  RotateCcw,
  MessageCircle,
  SlidersHorizontal,
  Box,
  Wrench,
  FlaskConical,
  CodeXml,
  BookmarkPlus,
} from "lucide-react";
import Markdown from "react-markdown";
import gfm from "remark-gfm";
import math from "remark-math";
import katex from "rehype-katex";
import "./chat.css";

export function Branch({ s, ordinal, version, close, edit }: any) {
  const { refresh, choose } = useUI();
  const {
    data: opts,
    bind,
    field,
    fields,
  } = useFields({
    ordinal,
    version: version || s.version,
    history: true,
    files: true,
    memory: true,
    tools: true,
    summary: s.summary || "",
    private: false,
  });
  async function branch() {
    const next = await post("sessions/" + s.id + "/branch", opts);
    await refresh();
    choose(next.id);
    if (edit != null) localStorage.setItem("input-" + next.id, edit);
    close();
  }
  return (
    <Modal title="创建独立分支" close={close}>
      <p>原会话保持不变。选择需要继承的数据。</p>
      <VersionPicker {...bind("version")} />
      <div>
        {fields("checkbox", {
          history: "历史",
          memory: "记忆",
          files: "文件",
          tools: "工具记录",
          private: "兼容私有状态",
        })}
      </div>
      {field("summary", "补充摘要", "textarea")}
      {button("创建分支", branch, undefined, "primary")}
    </Modal>
  );
}

function Project({ p, close }: any) {
  const { state, refresh, project } = useUI();
  const { data: d, update: change, bind, field, json } = useFields(p);
  return (
    <Modal title="项目设置" close={close}>
      {field("name", "名称")}
      {field("instructions", "项目指令", "textarea")}
      <div className="row">
        <VersionPicker hint="全局默认版本" {...bind("version")} />
        <Select hint="继承模型" items={state.models} {...bind("model")} />
        <Policy {...bind("policy")} />
      </div>
      {json("memory", "项目记忆")}
      {json("skills", "启用的技能说明（字符串数组）")}
      {json("rules", "工具规则")}
      <div className="row">
        <FileInput
          caption="添加项目文件"
          multiple
          onFiles={async (files) => {
            const added = await upload(d.id, files, true);
            change("assets", [...d.assets, ...added]);
            refresh();
          }}
        />
      </div>
      <Assets
        files={d.assets}
        remove={async (f) => {
          const u = await api("projects/" + p.id + "/files/" + f.id, undefined, "DELETE");
          change("assets", u.assets);
          refresh();
        }}
      />
      <div className="row">
        {button(
          "保存项目",
          async () => {
            await api("records/project/" + p.id, d, "PATCH");
            await refresh();
            close();
          },
          undefined,
          "primary",
        )}
        <i />
        {p.id !== "home" &&
          removeButton(
            "删除项目",
            "project/" + p.id,
            "删除项目与全部会话？已冻结案例和运行快照将保留。",
            async () => {
              await refresh();
              project("home");
              close();
            },
          )}
      </div>
    </Modal>
  );
}

export function Answer({ m, studio, branch, retry }: any) {
  const { state, trace, debug, addCase, notify } = useUI();
  const r = m.summary;
  const dev = studio || state.settings.developer;
  return (
    <div className="answer tw:flex tw:gap-3 tw:mb-7 tw:wrap-anywhere">
      <Logo small />
      <div className="grow">
        <b>HarnessLab</b>{" "}
        <small>{[...new Set(r?.models?.map(modelName))].join(" / ")}</small>
        {r?.tool_log?.map((t, i) => (
          <div className="sourceList" key={i}>
            <div className="chip">
              <Wrench />
              {toolLabel(t.name)} ·{" "}
              {t.action === "reused"
                ? "复用会话来源"
                : { completed: "完成", failed: "失败", denied: "未授权" }[t.status] ||
                  t.status}
            </div>
            {t.error && !r.error && <small className="danger">{t.error}</small>}
            {t.sources?.length > 0 && (
              <details
                open
                className="tw:mt-1.5 tw:mb-2.5 tw:px-3 tw:py-2 tw:bg-slate-50 tw:rounded-xl"
              >
                <summary className="muted">{t.sources.length} 条参考来源</summary>
                {t.sources.map((x, j) => (
                  <a
                    className="tw:block tw:mt-1 tw:text-accent tw:hover:underline"
                    key={j}
                    href={x.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    [{j + 1}] {x.title}
                  </a>
                ))}
              </details>
            )}
          </div>
        ))}
        <div className="markdown tw:text-body tw:leading-relaxed tw:mt-1.5 tw:overflow-auto">
          <Markdown
            remarkPlugins={[gfm, math]}
            rehypePlugins={[katex]}
            components={{ img: ({ alt }) => <span>［图片 · {alt}］</span> }}
          >
            {m.content || (!r ? "正在运行…" : "")}
          </Markdown>
        </div>
        <Assets files={m.assets} />
        {r?.error && (
          <pre className="danger">
            {dev ? r.error : r.error.trim().split("\n").at(-1)}
          </pre>
        )}
        {r && (
          <>
            <small>
              {r.status !== "succeeded" && r.status + " · "}
              {dev &&
                [
                  r.duration_ms == null ? "" : r.duration_ms + " ms",
                  (r.usage?.total_tokens ?? "未知") +
                    (r.usage?.estimated ? " 测试估算（字符）" : " Token"),
                  r.draft?.slice(0, 10),
                ]
                  .filter(Boolean)
                  .join(" · ")}
            </small>
            <div className="actions">
              {iconButton("复制", <Copy />, () =>
                navigator.clipboard.writeText(m.content).then(() => notify("已复制")),
              )}
              {retry && iconButton("重试", <RotateCcw />, retry)}
              {branch && iconButton("从此处分支", <GitBranch />, branch)}
              {dev && button("Trace", () => trace(m.run), <Activity />)}
              {!studio &&
                button("Studio", () => debug({ ...r, text: m.content }), <CodeXml />)}
              {button("加入测试集", () => addCase(m.run), <BookmarkPlus />)}
              {button("Lab", () => addCase(m.run, true), <FlaskConical />)}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
// The API returns committed versions newest first. Keep pinned conversations intact.

function latestWorkspaces(state: any) {
  const newest = new Map([...state.versions].reverse().map((v) => [v.owner, v]));
  return state.harnesses.map((h) => newest.get(h.id)).filter(Boolean);
}

function VersionPicker({ value, ...rest }: any) {
  const { state } = useUI();
  const items = latestWorkspaces(state);
  const pinned =
    value &&
    !byId(items, value) &&
    (byId(state.versions, value)?.name || "已归档") + " · 旧版";
  return (
    <Select
      title="Harness 与版本"
      items={items}
      value={value}
      pinned={pinned}
      {...rest}
    />
  );
}

export function Conversation({ s, p, studio, start, version, changeVersion }: any) {
  const { state, refresh, notify, choose } = useUI();
  const [messages, load, list] = useResource(
    s ? "sessions/" + s.id + "/messages?summary=true" : "",
    [],
  );
  const last = messages.at(-1);
  const busy = isActive(last?.status) ? last.run : "";
  const [files, attach] = useState<any[]>([]),
    [model, pick] = useState(s?.model || ""),
    [policy, mode] = useState(s?.policy || p?.policy || state.settings.policy);
  const draftKey = "input-" + (s?.id || p?.id);
  const [tool, selectTool] = useState("");
  const searching = tool === "search";
  const cfg = state.settings;
  const mcpTools = cfg.tools.includes("mcp") ? cfg.mcp_tools || [] : [];
  const chosen = mcpTools.find((t) => t.function.name === tool)?.function;
  const fields = Object.keys(chosen?.parameters?.properties || {});
  const simpleField =
    fields.find((k) => ["query", "url", "topic"].includes(k)) || fields[0];
  const simple =
    chosen &&
    simpleField &&
    chosen.parameters.properties[simpleField].type === "string" &&
    (chosen.parameters.required || []).every((k) => k === simpleField);
  const [text, edit] = useState(localStorage.getItem(draftKey) || ""),
    [once, toggle] = useState(false),
    [tools, show] = useState<any[]>([]),
    [branch, fork] = useState<any>();
  const { sending, submit } = useSubmission();
  const bottom = useRef<HTMLDivElement>(null),
    input = useRef<HTMLTextAreaElement>(null);
  const versionModel = byId(state.versions, version)?.manifest.model;
  const baseModel = versionModel || p?.model || cfg.model;
  function resolveId(id: string) {
    for (let n = 0; n < 32 && cfg.aliases[id]; n++) id = cfg.aliases[id];
    return id;
  }
  const defaultId = resolveId(baseModel),
    defaultName = byId(state.models, defaultId)?.name;
  const actualId = resolveId(model || baseModel);
  const canOverride =
    !!model &&
    actualId !== resolveId(s?.model || baseModel) &&
    actualId !== resolveId(cfg.model);
  const onceOnly = once && canOverride;
  const actual = byId(state.models, actualId);
  const storeText = (v: string) => {
    edit(v);
    localStorage.setItem(draftKey, v);
  };
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, tools]);
  useEffect(() => {
    if (!busy) return;
    const es = new EventSource("/api/runs/" + busy + "/events");
    let seq = 0,
      output = "",
      cards = new Map();
    es.onmessage = async (data) => {
      const e = JSON.parse(data.data);
      if (e.seq <= seq) return;
      seq = e.seq;
      if (e.type === "message.delta") {
        output += e.payload.text;
        const content = output;
        list((xs) =>
          xs.map((m) =>
            m.run === busy && m.role === "assistant"
              ? { ...m, content, status: "running" }
              : m,
          ),
        );
        return;
      }
      if (/^run\.(completed|failed|timed_out|cancelled|interrupted)$/.test(e.type)) {
        es.close();
        show([]);
        await load();
        refresh();
        return;
      }
      if (e.type === "tool.requested")
        cards.set(e.span_id, { key: e.span_id, ...e.payload, status: "运行中" });
      const card = cards.get(e.span_id);
      if (!card) return;
      if (e.type === "approval.required") {
        card.approval = e.payload;
        card.status = "等待授权";
      } else if (e.type === "approval.resolved") {
        card.approval = null;
        card.status = e.payload.status === "allow" ? "已允许，执行中" : "未允许";
      } else if (["tool.completed", "tool.failed", "tool.denied"].includes(e.type)) {
        card.status = e.type;
        card.approval = null;
      }
      show([...cards.values()]);
    };
    return () => es.close();
  }, [busy]);
  async function send(value = text, assets = files, retryLookup?: any) {
    if (busy || sending || (!value.trim() && !assets.length)) return;
    if (assets.some((a) => a.image) && !actual?.vision)
      return notify("需要选择支持图片的模型");
    let lookup = retryLookup;
    if (tool && retryLookup === undefined) {
      if (!value.trim()) return notify("请填写搜索内容或工具参数");
      if (!searching && !chosen) return notify("工具已变更，请重新选择");
      let args: any;
      if (searching) args = { query: value.trim() };
      else if (simple && !value.trim().startsWith("{"))
        args = { [simpleField]: value.trim() };
      else {
        try {
          args = JSON.parse(value);
        } catch {
          return notify("请按参数提示输入 JSON 对象");
        }
        if (
          !args ||
          typeof args !== "object" ||
          Array.isArray(args) ||
          (chosen.parameters.required || []).some((k) => !(k in args))
        )
          return notify("请补全 MCP 工具所需的参数");
      }
      lookup = { name: tool, args };
    }
    const fields = {
      lookup,
      input: value,
      assets: assets.map((a) => a.id),
      model,
      policy,
    };
    await submit({ ...fields, version, once }, async (request) => {
      const current =
        request.session ||
        s ||
        (await post("sessions", {
          project: p.id,
          version,
          model: onceOnly ? "" : model,
          policy,
        }));
      request.session = current;
      if (s && !studio)
        await api(
          "records/session/" + s.id,
          { policy, ...(!onceOnly ? { model } : {}) },
          "PATCH",
        );
      const opts = { ...fields, session: current.id, client_request_id: request.id };
      const r = start ? await start(opts) : await post("runs", opts);
      if (!r) return;
      selectTool("");
      storeText("");
      attach([]);
      if (onceOnly) {
        toggle(false);
        pick(s?.model || "");
      }
      if (!s) {
        await refresh();
        choose(current.id);
      } else await load();
    });
  }
  const empty = !messages.length && !studio;
  return (
    <main className="conversation tw:bg-white tw:overflow-auto">
      {!studio && (
        <header>
          <b className="tw:truncate tw:max-w-[45%]">{s?.title || "新对话"}</b>
          {s?.parent && (
            <span className="chip">
              <GitBranch />
              分支
            </span>
          )}
          <i />
          {s && button("创建分支", () => fork({}), <GitBranch />)}
          {button(
            "开发者模式",
            async () => {
              await api("settings", { developer: !state.settings.developer }, "PATCH");
              refresh();
            },
            <CodeXml />,
            state.settings.developer ? "selected" : "",
          )}
        </header>
      )}
      {!empty && (
        <section className="feed tw:flex-1 tw:overflow-auto">
          <div className="thread">
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div className="user tw:text-right tw:mb-4" key={i}>
                  <div className="tw:inline-block tw:text-left tw:whitespace-pre-wrap tw:wrap-anywhere tw:max-w-[86%] tw:rounded-2xl tw:rounded-br-sm tw:bg-slate-100 tw:px-4 tw:py-2.5 tw:text-body">
                    <Assets files={m.assets} />
                    {m.content}
                  </div>
                  {!studio &&
                    button("编辑后分支", () => fork({ ordinal: i - 1, edit: m.content }))}
                </div>
              ) : (
                <Answer
                  key={m.run}
                  m={m}
                  studio={studio}
                  branch={!studio ? () => fork({ ordinal: i }) : null}
                  retry={
                    i === messages.length - 1 && !busy
                      ? () =>
                          send(
                            messages[i - 1].content,
                            messages[i - 1].assets,
                            m.summary?.lookup || null,
                          )
                      : null
                  }
                />
              ),
            )}
            {tools.map((t) => (
              <div className="panel" key={t.key}>
                <b>
                  {toolLabel(t.name)} · {t.status}
                </b>
                {t.approval && (
                  <>
                    <p className="toolTarget tw:wrap-anywhere tw:my-1 tw:text-accent">
                      {t.approval.request.target}
                    </p>
                    <div className="approvalArgs tw:wrap-anywhere tw:whitespace-pre-wrap tw:max-h-28 tw:overflow-auto tw:font-semibold">
                      {typeof t.approval.request.args?.query === "string" &&
                      Object.keys(t.approval.request.args).length === 1
                        ? t.approval.request.args.query
                        : pretty(t.approval.request.args)}
                    </div>
                    <details>
                      <summary className="muted tw:my-1.5">请求详情</summary>
                      <pre style={{ maxHeight: 130 }}>{pretty(t.approval.request)}</pre>
                    </details>
                    <small>仅授权本次请求</small>{" "}
                    {[true, false].map((v) => (
                      <button
                        key={String(v)}
                        className={v ? "primary" : "danger"}
                        onClick={async (e) => {
                          const btn = e.currentTarget;
                          btn.disabled = true;
                          try {
                            await post("approvals/" + t.approval.id, { approve: v });
                          } catch (err: any) {
                            btn.disabled = false;
                            notify(err.message);
                          }
                        }}
                      >
                        {v ? "允许本次" : "拒绝"}
                      </button>
                    ))}
                  </>
                )}
              </div>
            ))}
            <div ref={bottom} />
          </div>
        </section>
      )}
      <div className={"inputarea " + (empty ? "welcome tw:text-center" : "")}>
        {empty && (
          <>
            <Logo />
            <h1 className="tw:mt-4 tw:mb-1.5 tw:font-semibold tw:text-3xl tw:tracking-tight tw:max-phone:text-2xl">
              今天想探索什么？
            </h1>
            <p className="muted tw:mb-7 tw:text-sm">
              从一次对话开始，在 Studio 调试，再到 Lab 验证。
            </p>
          </>
        )}
        <div className="composer">
          <Assets files={files} remove={(f) => attach(files.filter((x) => x !== f))} />
          {!studio && (
            <div className="row lookupBar tw:mb-1.5">
              <button
                className={searching ? "selected" : "outline"}
                aria-pressed={searching}
                onClick={() => {
                  if (cfg.search_provider === "tavily" && !cfg.tavily_configured)
                    return notify("请在设置 → 工具与 MCP 中填写 Tavily API Key 并保存");
                  if (!cfg.tools.includes("search") || !cfg.search)
                    return notify("请在设置 → 工具与 MCP 中启用并保存网页搜索");
                  selectTool(searching ? "" : "search");
                  input.current?.focus();
                }}
              >
                <Globe />
                联网搜索
              </button>
              {mcpTools.length > 0 && (
                <Select
                  title="指定 MCP 工具"
                  hint="MCP 工具"
                  value={chosen ? tool : ""}
                  items={mcpTools.map((t) => ({
                    id: t.function.name,
                    name: toolLabel(t.function.name),
                  }))}
                  onChange={(v) => {
                    selectTool(v);
                    input.current?.focus();
                  }}
                />
              )}
              {tool && (
                <small>
                  仅本次 ·{" "}
                  {searching
                    ? "优先复用相关来源，补搜时会结合上文"
                    : simple
                      ? "输入 " + simpleField
                      : "输入 JSON 参数 " + fields.join(", ")}
                </small>
              )}
            </div>
          )}
          <textarea
            rows={studio ? 2 : 3}
            value={text}
            ref={input}
            onChange={(e) => storeText(e.target.value)}
            placeholder={
              searching
                ? "输入搜索词，例如 杭州西湖旅游攻略"
                : chosen
                  ? "输入工具参数"
                  : "输入消息，Shift + Enter 换行"
            }
            onKeyDown={(e) => {
              if (
                e.key === "Enter" &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.preventDefault();
                send();
              }
            }}
          />
          <div className="row">
            <label
              className="attach tw:cursor-pointer tw:inline-flex tw:m-0 tw:p-2"
              title="添加附件"
            >
              <Paperclip />
              <FileInput
                hidden
                multiple
                onFiles={async (files) => {
                  const added = await upload(s?.id || p.id, files);
                  attach((current) => [...current, ...added]);
                }}
              />
            </label>
            {!studio && (
              <VersionPicker
                value={version}
                onChange={(v) => (s ? fork({ version: v }) : changeVersion(v))}
              />
            )}
            <Select
              title="主模型"
              className="modelPicker"
              aria-description={
                model
                  ? "会话选择"
                  : versionModel
                    ? "工作区默认"
                    : p?.model
                      ? "项目默认"
                      : "全局默认"
              }
              hint={defaultName || "未设置"}
              value={model === defaultId ? "" : model}
              items={state.models.filter((x) => x.id !== defaultId)}
              onChange={(id) => {
                toggle(false);
                pick(id === defaultId ? "" : id);
              }}
            />
            <Policy value={policy} onChange={mode} />
            <i />
            <button
              className="primary send tw:self-end tw:p-2 tw:rounded-xl"
              title={busy ? "停止" : "发送"}
              disabled={
                !busy &&
                (sending || !!state.runtime.error || (!text.trim() && !files.length))
              }
              onClick={() => (busy ? post("runs/" + busy + "/cancel") : send())}
            >
              {busy ? <Square /> : <ArrowUp />}
            </button>
          </div>
        </div>
        {canOverride && (
          <Check value={once} onChange={toggle}>
            仅本次覆盖模型
          </Check>
        )}
        {actual && !actual.tools && (
          <small>所选模型不支持工具，Default 将不提供工具。</small>
        )}
        {empty && (
          <div className="suggestions tw:flex tw:flex-wrap tw:justify-center tw:gap-2.5 tw:max-phone:gap-1 tw:my-5">
            {[
              ["试发问候", "你好", MessageCircle],
              ["验证记忆", "我的项目代号是青松，请记住。", Box],
              ["调用工具", '/tool python {"code":"print(sum(range(101)))"}', Wrench],
            ].map(([label, msg, Icon]: any) => (
              <button
                className="outline"
                key={label}
                onClick={() => {
                  storeText(msg);
                  input.current?.focus();
                }}
              >
                <Icon />
                {label}
              </button>
            ))}
          </div>
        )}
        {!studio && (
          <div className="foot muted tw:text-center tw:mt-3">
            {actual?.id === "fixture"
              ? "测试模型仅用于验证数据流 · 不产生 API 费用"
              : "消息将按 Harness 逻辑发送至所选模型"}
          </div>
        )}
      </div>
      {branch && <Branch s={s} {...branch} close={() => fork(null)} />}
    </main>
  );
}

export default function Chat() {
  const { state, sid, pid, choose, project, refresh } = useUI();
  const [query, search] = useState(""),
    [edit, set] = useState(false),
    [v, version] = useState("");
  const s = byId(state.sessions, sid),
    p = byId(state.projects, s?.owner || pid) || state.projects.at(-1);
  const term = query.trim().toLowerCase();
  const [hits] = useResource(
    term ? "search?q=" + encodeURIComponent(query) : "",
    [],
    200,
  );
  const projects = term
    ? state.projects.filter((x) => x.name.toLowerCase().includes(term))
    : [];
  const sessions = state.sessions.filter((x) =>
    term ? x.title.toLowerCase().includes(term) || hits.includes(x.id) : x.owner === p.id,
  );
  async function menu(item) {
    const action = await askChoice("会话操作", { rename: "重命名", delete: "删除会话" });
    if (action === "rename") {
      const title = await askText("重命名会话", item.title);
      if (!title) return;
      await api("records/session/" + item.id, { title }, "PATCH");
    } else if (
      action === "delete" &&
      (await askConfirm("删除会话？已保存案例和运行快照会保留。"))
    ) {
      await api("records/session/" + item.id, undefined, "DELETE");
      if (sid === item.id) choose("");
    } else return;
    await refresh();
  }
  const selected =
    s?.version ||
    [v, p.version, state.settings.default_version].find((id) =>
      byId(state.versions, id),
    ) ||
    state.versions[0]?.id;
  const latest = byId(state.harnesses, byId(state.versions, selected)?.owner)?.published;
  return (
    <>
      <aside>
        {button(
          "新对话",
          () => {
            choose("");
            version("");
          },
          <Plus />,
          "primary new",
        )}
        <div className="row">
          <Folder />
          <Select
            className="grow"
            value={p.id}
            items={state.projects}
            onChange={(v) => {
              version("");
              project(v);
            }}
          />
          {iconButton("项目设置", <SlidersHorizontal />, () => set(true))}
          {iconButton("新建项目", <Plus />, async () => {
            const name = await askText("项目名称");
            if (name) {
              const x = await post("projects", { name });
              await refresh();
              project(x.id);
            }
          })}
        </div>
        <div className="search tw:flex tw:items-center tw:gap-1.5 tw:bg-white tw:border tw:border-line tw:text-muted tw:rounded-lg tw:px-2.5">
          <Search />
          <input
            className="tw:w-full tw:border-none tw:py-2 tw:px-0 tw:text-ui"
            placeholder="搜索项目、会话或消息"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        {projects.map((x) => (
          <button
            key={x.id}
            onClick={() => {
              search("");
              project(x.id);
              version("");
            }}
          >
            <Folder />
            {x.name}
          </button>
        ))}
        <h5>会话记录 · {sessions.length}</h5>
        <div className="history tw:overflow-auto tw:phone:min-h-21 tw:max-phone:max-h-25 tw:max-phone:w-full">
          {sessions.map((x) => (
            <div key={x.id} className={"line " + (sid === x.id ? "selected" : "")}>
              <button
                onClick={() => {
                  project(x.owner);
                  choose(x.id);
                }}
              >
                {query.trim() ? byId(state.projects, x.owner)?.name + " / " : ""}
                {x.title}
              </button>
              {iconButton("管理会话", <Ellipsis />, () => menu(x))}
            </div>
          ))}
          {!sessions.length && <p className="muted">发送消息后，会话会保存在这里。</p>}
        </div>
        <i />
        {s && latest && latest !== selected && (
          <small>已有其他发布版本，请在输入框切换。</small>
        )}
        <div className="local muted tw:flex tw:items-center tw:gap-2 tw:border-t tw:border-line tw:pt-3 tw:max-phone:hidden">
          <Box />
          本地工作区 <i />
          SQLite
        </div>
      </aside>
      <Conversation
        key={s?.id || p.id}
        s={s}
        p={p}
        version={selected}
        changeVersion={version}
      />
      {edit && <Project p={p} close={() => set(false)} />}
    </>
  );
}
