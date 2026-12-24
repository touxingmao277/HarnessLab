import { askText, askChoice, askConfirm } from "./actions";
import { useEffect, useState, lazy, Suspense } from "react";
import {
  button,
  iconButton,
  FileInput,
  removeButton,
  promptButton,
  useResource,
  useUI,
  Select,
  Modal,
  versionName,
} from "./ui";
import { api, byId, isActive, post, pretty } from "./api";
import { Conversation, Answer } from "./Chat";
import {
  RefreshCw,
  Plus,
  FolderPlus,
  Save,
  TerminalSquare,
  GitBranch,
  MessagesSquare,
  X,
  GitCompare,
  Ellipsis,
} from "lucide-react";
import "./studio.css";
const Editor = lazy(() => import("./Editor")),
  Terminal = lazy(() => import("./Terminal"));

export default function Studio() {
  const { state, refresh, notify, source, trace, sid, page } = useUI();
  const current = byId(state.sessions, sid)?.version || state.settings.default_version;
  const [drafts, draft] = useState<Record<string, any>>(() =>
    JSON.parse(localStorage.drafts || "{}"),
  );
  const hasDraft = (id: string) =>
    Object.keys(drafts).some((k) => k.startsWith(id + "/"));
  const [h, select] = useState(() => {
    const work = localStorage.work;
    const draft = hasDraft(work);
    const owner = byId(state.versions, current)?.owner;
    return [draft ? work : null, owner, work, "default"].find((id) =>
      state.harnesses.some((x) => x.id === id),
    );
  });
  const [newProject, create] = useState(false),
    [from, open] = useState<any>(),
    [right, show] = useState(true);
  const root = "harnesses/" + h;
  const [d, load, set] = useResource(root),
    [s] = useResource(root + "/session");
  const [log, display] = useState(""),
    [diff, compare] = useState<any>();
  const [path, file] = useState("main.py"),
    [tabs, list] = useState(["main.py"]),
    [panel, view] = useState("files");
  const [shell, terminal] = useState(""),
    [sync, preview] = useState<any>(),
    [replay, result] = useState<any>(),
    [toolPolicy, setToolPolicy] = useState("recorded"),
    [line, locate] = useState(0);
  const key = h + "/" + path;
  const dirty = hasDraft(h);
  const setDraft = (k, v) => {
    const x = { ...drafts };
    if (v == null) delete x[k];
    else x[k] = v;
    draft(x);
    localStorage.drafts = JSON.stringify(x);
  };
  const activate = (p, n = 0) => {
    if (!p) return;
    list((l) => (l.includes(p) ? l : [...l, p]));
    file(p);
    locate(n);
  };
  const switchTo = (id) => {
    if (dirty) notify("未保存内容已保留在本机浏览器");
    localStorage.work = id;
    select(id);
    terminal("");
    if (id === h) return;
    set(null);
    file("main.py");
    list(["main.py"]);
    result(null);
  };
  useEffect(() => {
    if (d && path === "main.py" && !("main.py" in d.files))
      activate(Object.keys(d.files)[0]);
  }, [d]);
  useEffect(() => {
    if (source) {
      open(source);
      result(null);
      show(true);
      api("versions/" + source.version).then((v) => {
        if (state.harnesses.some((x) => x.id === v.owner) && v.owner !== h)
          switchTo(v.owner);
        display(
          "来源快照 " +
            v.sha +
            " · " +
            v.snapshot +
            "\n" +
            Object.entries(v.files)
              .map(([f, t]) => "\n—— " + f + " ——\n" + t)
              .join(""),
        );
      });
    }
  }, [source]);
  async function createProject(opts) {
    const name = await askText("新工作区名称", "我的 Harness");
    if (!name) return;
    const a = await post("harnesses", { name, ...opts });
    await refresh();
    switchTo(a.id);
    create(false);
    display("");
  }
  async function save(as?: string) {
    if (!drafts[key] && !as) return;
    try {
      const x = await post(root + "/files", {
        action: "write",
        path: as || path,
        content: drafts[key]?.text ?? d.files[path],
        expected: as ? null : drafts[key].hash,
      });
      set(x);
      setDraft(key, null);
      compare(null);
      if (as) activate(as);
      notify("已保存到工作区");
    } catch (e) {
      const x = await api(root);
      if (as || x.hashes[path] === drafts[key].hash) throw e;
      compare({ x, path, old: x.files[path] || "", next: drafts[key].text });
    }
  }
  useEffect(() => {
    const fn = (e) => {
      if (page === "Studio" && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", fn, true);
    return () => window.removeEventListener("keydown", fn, true);
  }, [key, drafts, page]);
  async function change(action, p = "") {
    if (!p) p = await askText("相对路径，例如 agent/loop.py");
    if (!p) return;
    const to = action === "rename" ? await askText("新路径", p) : null;
    if (action === "rename" && !to) return;
    if (
      action === "delete" &&
      !(await askConfirm("删除工作树中的 " + p + " 及其下文件？"))
    )
      return;
    const x = await post(root + "/files", {
      action,
      path: p,
      to,
      expected: action === "write" ? null : d.hashes[p],
      tree: d.digest,
      content: "",
    });
    set(x);
    activate(
      action === "write"
        ? p
        : to && x.files[to] != null
          ? to
          : path in x.files
            ? path
            : Object.keys(x.files)[0],
    );
  }
  async function git(action, params = {}) {
    if (dirty) throw Error("请先保存浏览器中的修改");
    const r = await post(root + "/git", { action, ...params });
    await load();
    await refresh();
    notify(r.sha ? "已记录候选 " + r.sha.slice(0, 10) : "分支已更新");
  }
  async function publish(v) {
    const old = d.repo.published;
    let info = old
      ? (await post(root + "/git", { action: "compare", a: old, b: v.id })).diff
      : "首次发布";
    const scope = await askChoice(
      "将 " +
        d.repo.name +
        " 的已发布版本改为 " +
        versionName(v) +
        "。\n发布自检使用测试模型并禁用外部工具，请先在实验中核对真实表现。未提交修改不包含在内。请选择发布范围。\n" +
        info.slice(0, 1300),
      { global: "设为全局默认", project: "设为当前项目默认", harness: "仅发布到工作区" },
    );
    if (!scope) return;
    await post(root + "/publish", {
      expected: old,
      version: v.id,
      scope,
      project: localStorage.pid || "home",
    });
    await load();
    await refresh();
    notify("验证通过，已切换指针");
  }
  async function connect() {
    const r = await post(root + "/sync", { action: "open" });
    terminal(r.folder);
    notify(r.dirty ? "终端保留上次副本，有差异，请先比较" : "已同步独立开发副本");
  }
  async function apply(action) {
    const r = await post(root + "/sync", { action, check: sync.check });
    if (action === "import") set(r);
    else terminal(r.folder);
    preview(null);
  }
  async function test(opts) {
    if (dirty) throw Error("请先保存编辑器内容再启动草稿");
    const r = await post(root + "/test", opts);
    const poll = async () => {
      const run = await api("runs/" + r.id);
      if (isActive(run.status)) return setTimeout(poll, 500);
      const match = Array.from(
        (run.error || "").matchAll(/\/work\/[^/]+\/([^"]+)", line (\d+)/g),
      ).at(-1);
      if (match) activate(match[1], +match[2]);
      if (opts.source) result(run);
    };
    poll();
    return r;
  }
  if (!d || !s) return <article>正在读取工作树…</article>;
  const versions = state.versions.filter((x) => x.owner === h);
  return (
    <>
      <aside className="studioSide">
        <div className="row">
          <Select
            className="grow"
            value={h}
            onChange={switchTo}
            items={state.harnesses}
          />
          {iconButton("项目管理", <Ellipsis />, () => create(true))}
        </div>
        <div className="row">
          {button(
            "资源管理器",
            () => view("files"),
            undefined,
            panel === "files" ? "selected" : "",
          )}
          <button
            className={panel === "git" ? "selected" : ""}
            onClick={() => view("git")}
          >
            <GitBranch />
            {d.branch} {d.status ? "●" : ""}
          </button>
        </div>
        {panel === "files" ? (
          <>
            <div className="row">
              <small>工作树</small>
              <i />
              {iconButton("新建文件", <Plus />, () => change("write"))}
              {iconButton("新建目录", <FolderPlus />, () => change("mkdir"))}
              {iconButton("重读磁盘", <RefreshCw />, load)}
            </div>
            {[...d.dirs, ...Object.keys(d.files)].sort().map((p) => (
              <div key={p} className={"line " + (path === p ? "selected" : "")}>
                <button
                  title={p}
                  onClick={async () => {
                    if (p in d.files) return activate(p);
                    const file = await askText("新建文件", p + "/");
                    if (file) change("write", file);
                  }}
                >
                  {p in d.files ? "  " : "▾ "}
                  {p}
                  {drafts[h + "/" + p] ? " ●" : ""}
                </button>
                {iconButton("重命名或删除", <Ellipsis />, async () => {
                  const action = await askChoice(p, { rename: "重命名", delete: "删除" });
                  if (action) change(action, p);
                })}
              </div>
            ))}
            <i />
            <small>{d.path}</small>
            {button(
              "重建依赖环境",
              async () => display(pretty(await post(root + "/build"))),
              undefined,
              "outline",
            )}
          </>
        ) : (
          <>
            <pre>{d.status || "工作树干净"}</pre>
            {button(
              "查看 Git Diff",
              () => display(d.diff || "没有已追踪文件的差异"),
              <GitCompare />,
            )}
            {promptButton(
              "提交为候选",
              "提交说明",
              (message) => git("commit", { message }),
              "",
              "primary",
            )}
            {button("记录当前 HEAD", () => git("snapshot"))}
            <Select
              items={d.branches.map((x) => ({ id: x, name: x }))}
              value={d.branch}
              onChange={(branch) => git("switch", { branch })}
            />
            {promptButton("创建分支", "新分支名称", (branch) =>
              git("branch", { branch }),
            )}
            <details>
              <summary>提交历史 · 从指定提交复制</summary>
              {d.history.map((line) => (
                <button
                  style={{ textAlign: "left" }}
                  key={line}
                  onClick={() =>
                    createProject({ harness: h, commit: line.split(" ")[0] })
                  }
                >
                  {line.slice(0, 8) + " " + line.slice(41)}
                </button>
              ))}
            </details>
            {versions.map((v) => (
              <div
                className="version tw:p-2.5 tw:border-t tw:border-line tw:text-xs"
                key={v.id}
              >
                <b>{v.sha.slice(0, 8)}</b> {v.id === d.repo.published ? "· 已发布" : ""}
                <p>{v.message}</p>
                <div className="actions">
                  {button("从此复制", () => createProject({ version: v.id }))}
                  {button("发布 / 回退", () => publish(v))}
                </div>
              </div>
            ))}
          </>
        )}
      </aside>
      <main className="editor">
        <header>
          {button("保存", () => save(), <Save />, "outline")}
          {button(
            "终端",
            () => (shell ? terminal("") : connect()),
            <TerminalSquare />,
            shell ? "selected" : "",
          )}
          {button("同步差异", async () =>
            preview(await post(root + "/sync", { action: "preview" })),
          )}
          <i />
          {button(
            "Test Chat",
            () => show(!right),
            <MessagesSquare />,
            right ? "selected" : "",
          )}
        </header>
        <div className="tabs tw:flex tw:items-center tw:flex-none tw:bg-slate-50 tw:overflow-x-auto tw:border-b tw:border-line">
          {tabs
            .filter((p) => p in d.files || drafts[h + "/" + p])
            .map((p) => (
              <div
                key={p}
                className={
                  "tw:flex tw:flex-none tw:items-center " + (path === p ? "selected" : "")
                }
              >
                <button onClick={() => activate(p)}>
                  {p}
                  {drafts[h + "/" + p] ? " ●" : ""}
                </button>
                <button
                  onClick={() => {
                    list(tabs.filter((x) => x !== p));
                    if (p === path) file(tabs.find((x) => x !== p) || "");
                  }}
                >
                  <X />
                </button>
              </div>
            ))}
        </div>
        <div className="editorBox tw:flex-1 tw:min-h-32 tw:overflow-hidden">
          <Suspense fallback="正在加载本地编辑器…">
            {path && (path in d.files || drafts[key]) ? (
              <Editor
                key={key + line}
                path={key}
                value={drafts[key]?.text ?? d.files[path]}
                line={line}
                change={(text) =>
                  setDraft(
                    key,
                    text === d.files[path]
                      ? null
                      : { text, hash: drafts[key]?.hash ?? d.hashes[path] },
                  )
                }
              />
            ) : (
              <article>在左侧打开文件</article>
            )}
          </Suspense>
        </div>
        {shell && (
          <Suspense>
            <Terminal key={shell} h={h} />
          </Suspense>
        )}
      </main>
      {right && (
        <section className="testing tw:phone:w-[clamp(316px,29vw,550px)] tw:flex tw:flex-col tw:border-l tw:border-line">
          <header>
            <b>Test Chat</b>
            <i />
            <small>快照 · {d.digest.slice(0, 9)}</small>
          </header>
          {from && (
            <div className="replay tw:max-h-[39%] tw:overflow-auto tw:bg-panel tw:p-3">
              <small>
                来源 {from.id} · {from.duration_ms} ms ·{" "}
                {from.usage?.total_tokens ?? "未知"}{" "}
                {from.usage?.estimated ? "测试估算（字符）" : "Token"}
              </small>
              <p>{from.text}</p>
              <Select
                aria-label="重放工具策略"
                value={toolPolicy}
                onChange={setToolPolicy}
                items={{ recorded: "仅匹配录制", readonly: "只读文件" }}
              />
              {button(
                "从原版复制",
                () => createProject({ version: from.version }),
                undefined,
                "outline",
              )}
              {button(
                "Replay",
                async () => {
                  if (await askConfirm("重放会重新调用模型，可能产生费用。"))
                    test({
                      input: "",
                      client_request_id: crypto.randomUUID(),
                      source: from.id,
                      tool_policy: toolPolicy,
                    }).then(result);
                },
                undefined,
                "primary",
              )}
              {replay && (
                <>
                  <button onClick={() => trace(replay.id)}>
                    {replay.status} · Trace
                  </button>
                  {replay.ended && (
                    <p>
                      相对来源 · 耗时 {replay.duration_ms - from.duration_ms} ms ·
                      输入差值{" "}
                      {from.usage?.usage_source === replay.usage?.usage_source &&
                      from.usage?.input_tokens != null &&
                      replay.usage?.input_tokens != null
                        ? replay.usage.input_tokens - from.usage.input_tokens
                        : "未知"}{" "}
                      · 快照 {replay.draft?.slice(0, 10)}
                    </p>
                  )}
                  {replay.ended && (
                    <Answer
                      studio
                      m={{
                        run: replay.id,
                        summary: replay,
                        status: replay.status,
                        content: replay.text,
                        assets: replay.artifacts,
                      }}
                    />
                  )}
                </>
              )}
            </div>
          )}
          <Conversation key={h} s={s} studio start={test} />
        </section>
      )}
      {newProject && (
        <Modal title="管理 Harness" close={() => create(false)}>
          <div className="row">
            {["minimal", "default", "blank"].map((template) => (
              <button
                key={template}
                className="outline"
                onClick={() => createProject({ template })}
              >
                新建 {template}
              </button>
            ))}
          </div>
          <div className="row">
            <FileInput
              caption="导入本地 UTF-8 项目"
              multiple
              webkitdirectory=""
              onFiles={async (entries) => {
                let files = {};
                for (const f of entries) {
                  const rel = f.webkitRelativePath.split("/").slice(1).join("/");
                  if (!/(^|\/)(\.git|\.env|\.venv|__pycache__|node_modules)/.test(rel))
                    files[rel] = await f.text();
                }
                createProject({ files });
              }}
            />
          </div>
          {button("复制工作树", () => createProject({ copy: h }))}
          {promptButton(
            "重命名",
            "名称",
            async (name) => {
              await api("records/harness/" + h, { name }, "PATCH");
              await load();
              refresh();
            },
            d.repo.name,
          )}
          {removeButton(
            "移除",
            "harness/" + h,
            "移除工作区入口？本地源码和已有版本保留。",
            async () => {
              await refresh();
              switchTo("default");
              create(false);
            },
          )}
        </Modal>
      )}
      {log && (
        <Modal wide title="版本与工作区" close={() => display("")}>
          <pre>{log}</pre>
        </Modal>
      )}
      {diff && (
        <Modal wide title="磁盘已更改 · 左侧磁盘 / 右侧草稿" close={() => compare(null)}>
          <div style={{ height: "50vh" }}>
            <Suspense>
              <Editor path={path} original={diff.old} value={diff.next} />
            </Suspense>
          </div>
          {button("重载磁盘", () => {
            setDraft(key, null);
            set(diff.x);
            compare(null);
          })}
          {promptButton("另存草稿", "另存路径", save, path + ".copy")}
        </Modal>
      )}
      {sync && (
        <Modal wide title="本地工作树 → 终端副本" close={() => preview(null)}>
          <pre>{sync.diff || "没有差异"}</pre>
          {button("用工作树刷新终端副本", () => apply("refresh"))}
          {button(
            "确认将右侧改动导入工作树",
            () => apply("import"),
            undefined,
            undefined,
            dirty || !sync.diff,
          )}
        </Modal>
      )}
    </>
  );
}
