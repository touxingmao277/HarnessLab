import { createContext, useContext, useState, useEffect, useRef } from "react";
import { X, FileText, Download, Activity, Upload } from "lucide-react";
import { askConfirm, askText } from "./actions";
import { api, post, pretty, byId, modelName } from "./api";
export const UI = createContext<any>({});
export const useUI = () => useContext(UI);
export const toolNames = {
  search: "网页搜索",
  read: "读取文件",
  write: "生成文件",
  python: "运行 Python",
  mcp: "MCP 扩展工具",
};
export const toolLabel = (name: string) => toolNames[name] || name.replace(/^mcp_/, "");
export const versionName = (v: any) =>
  v
    ? v.name +
      " · " +
      (v.draft
        ? "草稿 " + v.snapshot.slice(0, 8)
        : v.sha.slice(0, 7) + " " + (v.message || "").slice(0, 34))
    : "未选择";
export const num = (n: any) =>
  n == null
    ? "未知"
    : Number(n.toFixed(4)).toLocaleString("zh-CN", { maximumFractionDigits: 4 });

// Centralize loading and ignore stale responses after a project, dataset or item switch.
export function useResource(path: string, initial?: any, delay = 0) {
  const [data, set] = useState(initial);
  const sequence = useRef(0);
  async function load() {
    const request = ++sequence.current;
    const result = await api(path);
    if (request === sequence.current) set(result);
    return result;
  }
  useEffect(() => {
    set(initial);
    if (!path) return;
    const timer = delay ? setTimeout(load, delay) : undefined;
    if (!delay) load();
    return () => {
      clearTimeout(timer);
      sequence.current++;
    };
  }, [path, delay]);
  return [data, load, set] as const;
}

export function useFields(initial: any) {
  const [data, set] = useState(initial);
  const update = (key: string, value: any) => set((old) => ({ ...old, [key]: value }));
  const bind = (key: string, fallback?: any) => ({
    value: data[key] ?? fallback,
    onChange: (value: any) => update(key, value),
  });
  function field(key: string, label: string, type = "text", props = {}) {
    const Control = type === "textarea" ? "textarea" : "input";
    function edit({ target }) {
      const value = target.value;
      const nullable = key.endsWith("_price") && value === "";
      update(key, type === "number" ? (nullable ? null : +value) : value);
    }
    return (
      <label key={key}>
        {label}
        <Control
          type={Control === "input" ? type : undefined}
          value={data[key] ?? ""}
          onChange={edit}
          {...props}
        />
      </label>
    );
  }
  function fields(type: string, labels: Record<string, string>, props = {}) {
    return Object.entries(labels).map(([key, label]) =>
      type === "checkbox" ? (
        <Check key={key} {...bind(key, false)}>
          {label}
        </Check>
      ) : (
        field(key, label, type, props)
      ),
    );
  }
  function select(key: string, caption: string, items, hint?: string, label?) {
    return (
      <label>
        {caption}
        <Select items={items} hint={hint} label={label} {...bind(key)} />
      </label>
    );
  }
  function checks(key: string, items, label = (x) => x.name) {
    const selected = data[key];
    return items.map((x) => (
      <Check
        key={x.id}
        value={selected.includes(x.id)}
        onChange={(on) => update(key, toggle(selected, x.id, on))}
      >
        {label(x)}
      </Check>
    ));
  }
  function json(key: string, label: string) {
    return <JsonField label={label} {...bind(key, {})} />;
  }
  return { data, set, update, bind, field, fields, select, checks, json };
}

export function toggle(values: string[], id: string, on: boolean) {
  return on ? [...new Set([...values, id])] : values.filter((x) => x !== id);
}

// Retain the ID and any newly-created session across retries of the same submission.
export function useSubmission() {
  const request = useRef<{ signature: string; id: string; session?: any }>(null);
  const [sending, setSending] = useState(false);
  async function submit(fields, send) {
    if (sending) return;
    const signature = JSON.stringify(fields);
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    setSending(true);
    try {
      await send(request.current);
      request.current = null;
    } finally {
      setSending(false);
    }
  }
  return { sending, submit };
}

export function Check({ value, onChange, children }: any) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={value}
        onChange={(e) => onChange(e.target.checked)}
      />
      {children}
    </label>
  );
}

export const options = (labels: Record<string, string>) =>
  Object.entries(labels).map(([id, name]) => ({ id, name }));

export function button(
  label: string,
  onClick: () => unknown,
  icon?: any,
  className?: string,
  disabled = false,
) {
  return (
    <button className={className} onClick={onClick} disabled={disabled}>
      {icon}
      {label}
    </button>
  );
}

export function iconButton(title: string, icon, onClick: () => unknown) {
  return (
    <button title={title} onClick={onClick}>
      {icon}
    </button>
  );
}

export function promptButton(
  label: string,
  prompt: string,
  action: (text: string) => unknown,
  initial = "",
  className?: string,
) {
  return button(
    label,
    async () => {
      const text = await askText(prompt, initial);
      if (text) await action(text);
    },
    null,
    className,
  );
}

export function removeButton(
  label: string,
  record: string,
  prompt: string,
  after: () => unknown,
  className = "danger",
) {
  return button(
    label,
    async () => {
      if (!(await askConfirm(prompt))) return;
      await api("records/" + record, undefined, "DELETE");
      await after();
    },
    null,
    className,
  );
}

export function Page({ title, children, wide = false }: any) {
  return (
    <main>
      <article>
        <div className={wide ? "center results" : "center"}>
          {title && <h2>{title}</h2>}
          {children}
        </div>
      </article>
    </main>
  );
}

export function Details({ title, value, path, children }: any) {
  const [loaded, set] = useState();
  return (
    <details
      onToggle={(e) => {
        if (e.currentTarget.open && path && loaded === undefined) api(path).then(set);
      }}
    >
      <summary>{title}</summary>
      {children}
      <pre>{pretty(loaded ?? value)}</pre>
    </details>
  );
}

export function Select({
  items,
  value,
  onChange,
  hint,
  label = (x: any) => x.name,
  pinned,
  ...rest
}: any) {
  return (
    <select {...rest} value={value || ""} onChange={(e) => onChange(e.target.value)}>
      {pinned && (
        <option hidden value={value}>
          {pinned}
        </option>
      )}
      {hint && <option value="">{hint}</option>}
      {(Array.isArray(items) ? items : options(items)).map((x) => (
        <option value={x.id} key={x.id}>
          {label(x)}
        </option>
      ))}
    </select>
  );
}

export function Modal({ title, children, close, wide = false }: any) {
  return (
    <div className="veil tw:fixed tw:inset-0 tw:z-20 tw:grid tw:place-items-center tw:p-3 tw:bg-slate-950/25">
      <section role="dialog" className={"modal " + (wide ? "wide" : "")}>
        <header>
          <b>{title}</b>
          <i />
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <article>{children}</article>
      </section>
    </div>
  );
}

export function Logo({ small = false }: any) {
  return (
    <span className={"logo " + (small ? "small" : "")}>
      <svg
        viewBox="0 0 36 36"
        width="100%"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M7 10 18 4 29 10 29 23 18 30 7 24Z" opacity=".55" />
        <path d="M7 10 18 17 29 10M18 17V30M7 17 12 20M29 17 24 20" />
      </svg>
    </span>
  );
}

export function Assets({ files = [], remove }: any) {
  const [open, view] = useState<any>();
  return (
    <>
      {files.map((f: any) => (
        <span className="chip" key={f.id}>
          <button
            onClick={async () =>
              view({ ...f, ...(await api("assets/" + f.id + "/preview")) })
            }
          >
            <FileText />
            {f.name}
          </button>
          <a title="下载" download href={"/api/assets/" + f.id}>
            <Download />
          </a>
          {remove && (
            <button title="移除" onClick={() => remove(f)}>
              <X />
            </button>
          )}
        </span>
      ))}
      {open && (
        <Modal title={open.name + " · " + open.size + " B"} close={() => view(null)}>
          <small>{open.digest}</small>
          {open.image ? <img src={"/api/assets/" + open.id} /> : <pre>{open.text}</pre>}
        </Modal>
      )}
    </>
  );
}

function JsonField({ label, value, onChange }: any) {
  const [raw, edit] = useState(pretty(value)),
    [error, fail] = useState(false);
  return (
    <label>
      {label}
      <textarea
        className="code"
        value={raw}
        onChange={(e) => {
          edit(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            fail(false);
          } catch {
            fail(true);
          }
        }}
      />
      {error && <em>JSON 格式错误，尚未应用</em>}
    </label>
  );
}

function Step({ e, id }: any) {
  const external = e.external_payload ?? (e.payload?.ref && e.payload?.size);
  const title = (
    <>
      <span className="muted">{e.seq}</span> {e.type}{" "}
      {e.payload?.name || e.payload?.model || e.payload?.key}{" "}
      <small>{e.duration_ms != null ? e.duration_ms + " ms" : ""}</small>
    </>
  );
  return (
    <Details
      title={title}
      value={e.payload}
      path={external && "runs/" + id + "/payload/" + e.seq}
    >
      <small>
        {e.timestamp} · {e.span_id} {e.parent_span_id && "← " + e.parent_span_id}
      </small>
    </Details>
  );
}

export function Trace({ id }: any) {
  const { trace, debug, addCase, state } = useUI();
  const [r, set] = useState<any>(),
    [events, list] = useState<any[]>([]);
  const load = async (after = 0) => {
    const a = await api("runs/" + id + "/trace?after=" + after);
    list((old) => (after ? [...old, ...a] : a));
    set(await api("runs/" + id));
  };
  useEffect(() => {
    load();
  }, [id]);
  return (
    <aside className="trace">
      <header>
        <Activity className="tw:text-accent" />
        <b>运行追踪</b>
        <i />
        <button onClick={() => load()}>刷新</button>
        <button onClick={() => trace("")}>
          <X />
        </button>
      </header>
      {r && (
        <article>
          <small>{id}</small>
          <h3>
            {r.status} · {r.duration_ms ?? "…"} ms
          </h3>
          <p>
            {versionName(byId(state.versions, r.version))} ·{" "}
            {r.models?.map(modelName).join(" / ")}
            {r.draft && <small>草稿 {r.draft.slice(0, 12)}</small>}
          </p>
          <div className="row">
            <button onClick={() => debug(r)}>前往 Studio</button>
            <button onClick={() => addCase(id)}>加入测试集</button>
          </div>
          <div className="metrics tw:flex tw:flex-wrap tw:gap-2 tw:my-4">
            <div>
              输入 Token<b>{num(r.usage?.input_tokens)}</b>
            </div>
            <div>
              输出 Token<b>{num(r.usage?.output_tokens)}</b>
            </div>
            <div>
              首段 ms<b>{num(r.first_ms)}</b>
            </div>
          </div>
          {r.usage && (
            <p className="muted">
              {r.usage.estimated ? "含测试模型字符估算 · " : ""}输入已知 {r.usage.known}/
              {r.usage.calls} 次 · 小计 {num(r.usage.input_tokens_subtotal)}
            </p>
          )}
          <Details title="版本、用量与输出" value={r} />
          <Details key={id} title="原始输入快照" path={"runs/" + id + "/input"} />
          <h4>执行步骤</h4>
          {events.map((e) => (
            <Step key={id + ":" + e.seq} e={e} id={id} />
          ))}
          {events.length % 100 === 0 && (
            <button onClick={() => load(events.length)}>继续读取</button>
          )}
        </article>
      )}
    </aside>
  );
}
export function FileInput({ onFiles, caption, ...props }: any) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      {caption && (
        <button
          type="button"
          className="outline fileButton"
          onClick={() => input.current?.click()}
        >
          <Upload />
          {caption}
        </button>
      )}
      <input
        {...props}
        ref={input}
        hidden
        type="file"
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files);
          e.currentTarget.value = "";
          if (files.length) onFiles(files);
        }}
      />
    </>
  );
}

export async function upload(owner: string, files: File[], attach = false) {
  return Promise.all(
    files.map((f) => {
      let form = new FormData();
      form.append("file", f);
      return post("assets?owner=" + owner + "&attach=" + attach, form);
    }),
  );
}

export function Policy(props: any) {
  return (
    <Select
      title="工具权限"
      {...props}
      hint="继承权限"
      items={{ manual: "手动", semi: "半自动", auto: "自动", custom: "自定义" }}
    />
  );
}
