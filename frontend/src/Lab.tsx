import { askText, askConfirm } from "./actions";
import { useEffect, useState } from "react";
import { api, byId, modelName, post, pretty } from "./api";
import {
  button,
  iconButton,
  FileInput,
  Select,
  useFields,
  useSubmission,
  useResource,
  Page,
  Details,
  removeButton,
  promptButton,
  useUI,
  Modal,
  versionName,
  num,
  Assets,
} from "./ui";
import {
  Plus,
  Database,
  FlaskConical,
  CodeXml,
  Play,
  ArrowRight,
  Activity,
  RefreshCw,
  X,
} from "lucide-react";

const kinds = {
  tool: "工具调用",
  session: "会话记忆",
  project: "项目记忆",
  state: "运行状态",
  equals: "回答完全匹配",
};

function parseRule(r) {
  const turn = r.turn ? { turn: Number(r.turn) } : {};
  if (r.kind === "equals") return { ...turn, equals: r.value ?? "" };
  if (r.kind === "tool") {
    if (!r.tool?.trim()) throw Error("请填写工具名，检查所有工具时填 *");
    if (r.count === "") throw Error("请填写调用次数，禁止调用时填 0");
    const count = Number(r.count ?? 1);
    return {
      ...turn,
      tool: r.tool?.trim(),
      count,
      ...(count && r.args?.trim() ? { args: JSON.parse(r.args) } : {}),
      ...(count && r.action ? { action: r.action } : {}),
      ...(count && r.status ? { status: r.status } : {}),
    };
  }
  if (!r.key?.trim() || !r.value?.trim()) throw Error("请填写键名和期望值");
  let value = r.value;
  try {
    value = JSON.parse(value);
  } catch {
    if (/^[\[{"']/.test(value.trim())) throw Error("请检查期望值的 JSON 格式");
  }
  return { ...turn, scope: r.kind, key: r.key, value };
}

function CaseChecks({ rules, change }) {
  return (
    <>
      <div className="row">
        <b>逐轮断言</b>
        <i />
        {button(
          "添加断言",
          () => change([...rules, { kind: "tool" }]),
          <Plus />,
          "outline",
        )}
      </div>
      <small>轮次从 1 开始，留空检查最后一轮。检查历史轮次请使用 Rerun。</small>
      {rules.map((r, i) => {
        function bind(key, fallback = "") {
          return {
            value: r[key] ?? fallback,
            onChange: (event) => {
              const value = typeof event === "string" ? event : event.target.value;
              change(rules.map((x, j) => (j === i ? { ...r, [key]: value } : x)));
            },
          };
        }
        return (
          <div key={i} className="panel">
            <div className="row">
              <Select aria-label="断言类型" items={kinds} {...bind("kind")} />
              <input
                aria-label="检查轮次"
                placeholder="最后一轮"
                type="number"
                min="1"
                style={{ width: 120 }}
                {...bind("turn")}
              />
              <i />
              {iconButton("移除断言", <X />, () =>
                change(rules.filter((_, j) => i !== j)),
              )}
            </div>
            {r.kind === "tool" ? (
              <>
                <div className="grid">
                  <label>
                    工具名
                    <input placeholder="如 write，* 表示全部工具" {...bind("tool")} />
                  </label>
                  <label>
                    调用次数
                    <input type="number" min="0" {...bind("count", "1")} />
                  </label>
                </div>
                {Number(r.count ?? 1) > 0 && (
                  <>
                    <label>
                      完整参数（可选）
                      <input
                        placeholder='{"name":"note.txt","content":"你好"}'
                        {...bind("args")}
                      />
                    </label>
                    <div className="grid">
                      <label>
                        调用来源
                        <Select
                          hint="不限"
                          items={{
                            recorded: "录制回放",
                            allow: "实际执行",
                            reused: "结果复用",
                          }}
                          {...bind("action")}
                        />
                      </label>
                      <label>
                        调用状态
                        <Select
                          items={{ completed: "成功", failed: "失败", denied: "拒绝" }}
                          {...bind("status", "completed")}
                        />
                      </label>
                    </div>
                  </>
                )}
              </>
            ) : r.kind === "equals" ? (
              <label>
                期望回答（忽略回答首尾空白）
                <input {...bind("value")} />
              </label>
            ) : (
              <>
                <div className="grid">
                  <label>
                    键名
                    <input placeholder="如 seats" {...bind("key")} />
                  </label>
                  <label>
                    期望值
                    <input placeholder="如 50 或 青松" {...bind("value")} />
                  </label>
                </div>
                <small>
                  检查该轮结束时写入的值。数字 50 与字符串 "50"
                  分开比较。仅在对话中提到的信息请用回答断言。
                </small>
              </>
            )}
          </div>
        );
      })}
    </>
  );
}

function Detail({ item, evaluators, refresh, close }: any) {
  const { trace, debug } = useUI();
  const [d, load] = useResource("items/" + item.id);
  const [evaluator, pick] = useState("");
  async function score(data) {
    await post("items/" + item.id + "/score", data);
    refresh();
    load();
  }
  return (
    <div className="panel">
      <b>
        {item.name} · 第 {item.repeat} 次
      </b>
      <p>
        {item.status} · {num(item.duration_ms)} ms · {num(item.usage?.input_tokens)}{" "}
        {item.usage?.estimated ? "输入字符估算" : "输入 Token"}
      </p>
      {item.error && <pre>{item.error}</pre>}
      {item.review && <b>人工复核 · {item.passed ? "通过" : "未通过"}</b>}
      {item.scores?.map(({ value, id }) => (
        <div key={id}>
          {value.evaluation_error ? (
            <em>{value.evaluation_error}</em>
          ) : (
            <b>{value.reason}</b>
          )}
          {Array.isArray(value.checks) &&
            value.checks.map((c, i) => (
              <div key={i} className="row">
                {c.passed ? <span className="chip">通过</span> : <em>未通过</em>}
                <small>
                  第 {c.turn} 轮 · {c.label} · {c.reason}
                </small>
              </div>
            ))}
        </div>
      ))}
      {d?.runs.map((r, i) => (
        <div key={r.id}>
          <div className="row">
            <small>第 {i + d.first_turn} 轮</small>
            {button(
              "Trace",
              () => {
                close();
                trace(r.id);
              },
              <Activity />,
            )}
            {button(
              "Studio",
              () => {
                close();
                debug(r);
              },
              <CodeXml />,
            )}
          </div>
          <pre>{r.text || r.error}</pre>
          <Assets files={r.artifacts} />
          <small>
            {r.id} · {r.models?.map((x) => x.alias + " → " + modelName(x)).join(" / ")}
          </small>
        </div>
      ))}
      <Details title="评分、用量与重试记录" value={d} />{" "}
      {item.status === "succeeded" && (
        <>
          <div className="row">
            <Select
              hint="原评估器"
              value={evaluator}
              items={evaluators}
              onChange={pick}
            />
            {button("仅重评", () => score({ evaluator }))}
          </div>
          <small>人工复核</small>
          {[true, false].map((x) => (
            <button
              key={String(x)}
              onClick={() => score({ passed: x, reason: "人工复核" })}
            >
              {x ? "通过" : "未通过"}
            </button>
          ))}
        </>
      )}
    </div>
  );
}

function Table({ rows, columns, open }: any) {
  return (
    <table>
      <thead>
        <tr>
          {Object.keys(columns).map((label) => (
            <th key={label}>{label}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row, index) => (
          <tr
            key={row.id ?? row.version}
            onClick={open && (() => open(row))}
            style={open && { cursor: "pointer" }}
          >
            {Object.keys(columns).map((key) => (
              <td key={key}>{columns[key](row, index)}</td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function cell(text, detail) {
  return (
    <>
      {text}
      <br />
      <small>{detail}</small>
    </>
  );
}

function coverage(s) {
  const totals = (data, unit) =>
    Object.entries(data)
      .map(([k, v]) => v + " " + unit(k))
      .join(" / ");
  const tokens =
    s.input_subtotal == null && s.input_known
      ? totals(s.input_by_source, (key) => (key === "estimated" ? "字符" : "Token"))
      : num(s.input_subtotal);
  const cost = s.cost_known ? totals(s.cost_subtotals, (k) => k) : "未知";
  return cell(
    `输入 ${tokens} · 已知 ${s.input_known}/${s.calls}`,
    `估价 ${s.cost_known}/${s.calls} · ${cost}`,
  );
}

function verdict(i, regressions) {
  if (regressions.includes(i.id)) return <em>质量回退</em>;
  if (i.evaluation_error) return "评分异常";
  if (i.passed == null) return "未评分";
  return i.passed ? "通过" : "未通过";
}

function Results({ id, lab, update }: any) {
  const path = "experiments/" + id;
  const [r, load] = useResource(path);
  const [filter, pick] = useState(""),
    [item, open] = useState<any>();
  useEffect(() => {
    if (!r) return;
    if (!["running", "queued"].includes(r.status)) {
      update();
      return;
    }
    const timer = setTimeout(load, 750);
    return () => clearTimeout(timer);
  }, [r]);
  async function control() {
    if (
      !pending &&
      !(await askConfirm("重新运行失败、中断和取消的任务，可能产生模型费用。"))
    )
      return;
    await post(path + (pending ? "/cancel" : "/retry"));
    await load();
  }
  if (!r) return <p>正在读取实验…</p>;
  const name = (id) => versionName(byId(r.versions_info, id));
  const regressions = r.summary.flatMap((s) => s.comparison.regressions);
  const rows = r.items.filter(
    (i) =>
      !filter ||
      (filter === "regression" && regressions.includes(i.id)) ||
      filter === i.status ||
      (filter === "failed" && (i.evaluation_error || i.passed === false)),
  );
  const pending = r.items.filter((x) =>
    ["running", "evaluating", "queued"].includes(x.status),
  ).length;
  return (
    <>
      <div className="row">
        <h2>{r.name}</h2>
        <span className="chip">{r.status}</span>
        <i />
        <button className={pending ? "" : "outline"} onClick={control}>
          {pending ? (
            "停止实验"
          ) : (
            <>
              <RefreshCw />
              仅重试失败项
            </>
          )}
        </button>
      </div>
      <p className="muted">
        {r.mode} · 已完成 {r.planned - pending} / {r.planned} · 并发峰值 {r.peak} /{" "}
        {r.concurrency}
      </p>
      <p className="muted">
        数据集修订 {r.dataset_revision} ·{" "}
        {r.tool_policy === "recorded" ? "仅匹配录制" : "只读文件"} · 参数{" "}
        {pretty(r.params)}
      </p>
      {r.summary.some((s) => s.sources.estimated) && (
        <p>测试模型用量按字符估算，节省比例仅用于验证流程。不同来源的用量不配对。</p>
      )}
      {r.mixed && <em>实际模型组合不同，请勿按单变量解释。</em>}
      <div className="panel" style={{ overflow: "auto" }}>
        <Table
          rows={r.summary}
          columns={{
            版本: ({ version }, i) =>
              cell(
                (i ? "" : "基准 · ") + name(version),
                `${r.plan[version]?.name} · ${r.versions_info[i]?.snapshot?.slice(0, 9)}`,
              ),
            "通过 / 已评 / 计划": (s) => [s.passed, s.scored, s.planned].join(" / "),
            通过率: ({ pass_rate, unscored, counts }) =>
              cell(
                pass_rate == null ? "未评分" : num(pass_rate) + "%",
                `未评 ${unscored} · 失败 ${counts.failed || 0} · 取消 ${counts.cancelled || 0} · 超时 ${counts.timed_out || 0}`,
              ),
            配对输入量: ({ comparison: c }) =>
              cell(
                num(c.base) + " → " + num(c.value),
                `Δ ${num(c.delta)} · ${c.paired} 对 · 已评分 ${c.scored} 对`,
              ),
            用量与费用覆盖: coverage,
            节省: ({ comparison: c }, i) =>
              !i ? "—" : c.saving == null ? "不可计算" : num(c.saving) + "%",
            通过率变化: ({ comparison: c }, i) =>
              i && c.points != null ? num(c.points) + " 个百分点" : "—",
            回退: (s) => <em>{s.comparison.regressions.length || ""}</em>,
          }}
        />
        <Details title="模型、按币种估价、独立评估用量与覆盖量" value={r.summary} />
      </div>
      <div className="row">
        <h3>样本结果</h3>
        <i />
        <Select
          hint="全部状态"
          items={{
            failed: "失败或未通过",
            timed_out: "超时",
            regression: "质量回退",
            cancelled: "已取消",
          }}
          value={filter}
          onChange={pick}
        />
      </div>
      <div style={{ overflow: "auto" }}>
        <Table
          rows={rows}
          open={open}
          columns={{
            案例: (i) => i.name,
            版本: (i) => name(i.version),
            重复: (i) => i.repeat + " · #" + i.attempt,
            回答: (i) => i.text?.slice(0, 65) || i.status,
            "输入 / 输出": (i) =>
              num(i.usage?.input_tokens) + " / " + num(i.usage?.output_tokens),
            耗时: (i) => num(i.duration_ms) + " ms",
            评分: (i) => verdict(i, regressions),
          }}
        />
      </div>
      {item && (
        <Modal wide title="逐轮对比" close={() => open(null)}>
          <div className="row">
            {r.items
              .filter((x) => x.case === item.case && x.version === item.version)
              .map((x) => (
                <button
                  key={x.id}
                  className={item.repeat === x.repeat ? "selected" : ""}
                  onClick={() => open(x)}
                >
                  第 {x.repeat} 次 · {x.status}
                </button>
              ))}
          </div>
          <div className="grid">
            {r.items
              .filter((x) => x.case === item.case && x.repeat === item.repeat)
              .map((i) => (
                <div key={i.id}>
                  <b>{name(i.version)}</b>
                  <Detail
                    close={() => open(null)}
                    item={i}
                    evaluators={lab.evaluators}
                    refresh={load}
                  />
                </div>
              ))}
          </div>
        </Modal>
      )}
    </>
  );
}

export default function Lab() {
  const { state, example, notify } = useUI();
  const [lab, load] = useResource("lab");
  const [ds, dataset] = useState("inbox"),
    [page, go] = useState("home"),
    [res, open] = useState("");
  const [cases, refresh] = useResource("datasets/" + ds + "/cases", []);
  const [raw, edit] = useState(""),
    [preview, view] = useState<any>();
  const [fileName, setFileName] = useState("");
  const editor = useFields({ id: "contains", name: "" });
  const { id: evalId, name } = editor.data;
  const code = editor.data.code ?? byId(lab?.evaluators ?? [], evalId)?.code ?? "";
  const entryForm = useFields(null);
  const { data: entry, set: create } = entryForm;
  const {
    data: opts,
    update,
    field,
    fields,
    checks,
    json,
    select,
  } = useFields({
    baseline: state.settings.default_version,
    candidates: [],
    cases: [],
    model: "",
    mode: "replay",
    evaluators: ["contains"],
    concurrency: 1,
    repeats: 1,
    timeout: state.settings.timeout,
    tool_policy: "recorded",
    drafts: [],
    params: {},
  });
  const { sending: starting, submit: start } = useSubmission();
  const [difference, setDifference] = useState("");
  function editCase(x, compare = false) {
    const { contains, checks = [], ...expected } = x.expected || {};
    create({
      raw: pretty({ ...x, expected }),
      compare,
      expected: contains || "",
      rules: checks.map((c) => ({
        ...c,
        kind: c.tool ? "tool" : c.scope || "equals",
        args: JSON.stringify(c.args),
        value: c.equals ?? JSON.stringify(c.value),
      })),
    });
  }
  useEffect(() => {
    if (example)
      Promise.all([api("runs/" + example.id + "/case"), api("runs/" + example.id)]).then(
        ([x, r]) => {
          editCase(x, example.compare);
          update(
            "model",
            r.primary_model ||
              r.models?.find((m) => m.role === "primary")?.connection ||
              "",
          );
          if (state.versions.some((v) => v.id === r.version))
            update("baseline", r.version);
        },
      );
  }, [example]);
  function results(id) {
    open(id);
    go("results");
  }
  function selectDS(id) {
    dataset(id);
    update("cases", []);
    view(null);
  }
  async function add() {
    const title = await askText("新数据集名称");
    if (title) {
      const x = await post("datasets", { name: title });
      await load();
      selectDS(x.id);
    }
  }
  async function submit() {
    const x = JSON.parse(entry.raw);
    x.expected ??= {};
    if (entry.expected) x.expected.contains = entry.expected;
    if (entry.rules.length) {
      x.expected.checks = [...(x.expected.checks || []), ...entry.rules.map(parseRule)];
    }
    const result = await ingest(true, JSON.stringify([x]));
    if (result.errors.length) throw Error(pretty(result.errors));
    create(null);
    update("cases", [result.valid[0].id]);
    if (x.expected.checks?.length) {
      if (!opts.evaluators.includes("contains"))
        update("evaluators", [...opts.evaluators, "contains"]);
      if (x.expected.checks.some((c) => c.turn && c.turn <= (x.history?.length ?? 0) / 2))
        update("mode", "rerun");
    }
    go(entry.compare ? "create" : "cases");
    notify("已冻结案例，可用于对比");
  }
  function updateImport(text: string, name = "") {
    edit(text);
    setFileName(name);
    view(null);
  }
  async function ingest(confirm, text?: string) {
    const result = await post("datasets/" + ds + "/import", {
      text: text ?? raw,
      confirm,
    });
    if (text === undefined) view({ ...result, confirm });
    if (confirm && result.valid.length) await Promise.all([refresh(), load()]);
    return result;
  }
  if (!lab) return <article>正在加载 Lab…</article>;
  const chooser = (
    <div className="row">
      <Select value={ds} items={lab.datasets} onChange={selectDS} />
      {iconButton("新增数据集", <Plus />, add)}
    </div>
  );
  const candidates = opts.candidates.filter((x) => x !== opts.baseline);
  const count =
    (opts.cases.length || cases.length) *
    (1 + candidates.length + opts.drafts.length) *
    opts.repeats;
  return (
    <>
      <aside>
        {button("新建实验", () => go("create"), <Plus />, "primary new")}
        {["home", "cases", "evaluate"].map((p, i) => (
          <button key={p} className={page === p ? "selected" : ""} onClick={() => go(p)}>
            {[<FlaskConical />, <Database />, <CodeXml />][i]}
            {["实验记录", "测试集", "Python 评估器"][i]}
          </button>
        ))}
        <h5>最近实验</h5>
        {lab.experiments.map((e) => (
          <button
            key={e.id}
            className={res === e.id && page === "results" ? "selected" : ""}
            onClick={() => results(e.id)}
          >
            {e.name} · {e.planned}
          </button>
        ))}
      </aside>
      <Page wide={page === "results"}>
        {page === "home" && (
          <>
            <h2>实验记录</h2>
            {lab.experiments.length === 0 && (
              <div className="panel">
                <h3>对比不同 Harness 的回答</h3>
                <p>从聊天回复保存快照，或在测试集中导入 examples/memory.jsonl。</p>
                <button className="primary" onClick={() => go("cases")}>
                  准备案例 <ArrowRight />
                </button>
              </div>
            )}
            {lab.experiments.map((e) => (
              <div className="panel row" key={e.id}>
                <b>{e.name}</b> <span className="chip">{e.mode}</span>
                {e.status} · {e.planned} 项<i />
                <small>{new Date(e.created * 1000).toLocaleString()}</small>
                <button onClick={() => results(e.id)}>
                  查看 <ArrowRight />
                </button>
              </div>
            ))}
          </>
        )}
        {page === "cases" && (
          <>
            <h2>测试集</h2>
            <div className="row datasetBar">
              {chooser}
              {promptButton("重命名", "重命名", async (name) => {
                await api("records/dataset/" + ds, { name }, "PATCH");
                await load();
              })}
              {ds !== "inbox" &&
                removeButton(
                  "删除数据集",
                  "dataset/" + ds,
                  "删除数据集及其案例？已冻结实验保留。",
                  () => {
                    selectDS("inbox");
                    load();
                  },
                )}
              <i />
              <div className="row">
                {button(
                  "手动添加",
                  () => editCase({ input: "你好", history: [], metadata: { tags: [] } }),
                  <Plus />,
                  "outline",
                )}
                {button("用于实验", () => go("create"), <Play />, "primary")}
              </div>
            </div>
            <div className="panel caseImport">
              <div className="row">
                <b>批量导入</b>
                <small>JSON 数组或 JSONL</small>
                <i />
                <FileInput
                  caption="选择文件"
                  accept=".json,.jsonl"
                  onFiles={async ([file]) => updateImport(await file.text(), file.name)}
                />
              </div>
              {fileName && <small role="status">已读取 {fileName}</small>}
              <textarea
                className="code"
                aria-label="批量导入内容"
                placeholder={'也可以在这里粘贴案例，例如\n{"input":"你好"}'}
                value={raw}
                onChange={(e) => updateImport(e.target.value)}
              />
              <div className="row">
                {button(
                  "校验预览",
                  () => ingest(false),
                  undefined,
                  "outline",
                  !raw.trim(),
                )}
                {raw && button("清空", () => updateImport(""))}
                {preview && (
                  <>
                    <small>
                      有效 {preview.valid.length} · 错误 {preview.errors.length}
                    </small>
                    <i />
                    {!preview.confirm &&
                      button("确认导入有效项", () => ingest(true), undefined, "primary")}
                  </>
                )}
              </div>
              {preview && (
                <div className="importPreview">
                  {preview.errors.map((e) => (
                    <em key={e.line}>
                      第 {e.line} 行 · {e.error}
                    </em>
                  ))}
                  {preview.valid.map((x) => (
                    <div key={x.line}>
                      {preview.confirm ? "已导入" : "第 " + x.line + " 行"} ·{" "}
                      {x.input || x.external}
                    </div>
                  ))}
                </div>
              )}
            </div>
            {cases.map((x) => (
              <details key={x.id}>
                <summary>
                  {x.external} · {x.input} {x.metadata?.partial ? " · 部分复现" : ""}
                </summary>
                <pre>{pretty(x)}</pre>
                {button("复制并修改断言", () => {
                  const { id, owner, ref, external, source, updated, created, ...data } =
                    x;
                  editCase(data);
                })}
                {removeButton(
                  "删除副本",
                  "case/" + x.id,
                  "移除此案例副本？已有实验仍保留冻结数据。",
                  refresh,
                )}
              </details>
            ))}
          </>
        )}
        {page === "evaluate" && (
          <>
            <h2>Python 评估器</h2>
            <Select
              items={lab.evaluators}
              value={evalId}
              onChange={(id) => editor.set({ id, name })}
            />
            {editor.field("name", "新修订名称")}
            <textarea
              className="code"
              style={{ height: "46vh" }}
              value={code}
              onChange={(e) => editor.update("code", e.target.value)}
            />
            {button(
              "保存新修订",
              async () => {
                const r = await post("evaluators", { name, code });
                await load();
                editor.set({ id: r.id, name: "" });
              },
              undefined,
              "primary",
              !name,
            )}
            {evalId !== "contains" &&
              removeButton(
                "删除修订",
                "evaluator/" + evalId,
                "删除此修订？冻结实验保留原评估器。",
                async () => {
                  await load();
                  editor.set({ id: "contains", name });
                },
                null,
              )}
          </>
        )}
        {page === "create" && (
          <>
            <h2>新建实验</h2>
            {field("name", "实验名称")}
            {chooser}
            <details>
              <summary>
                案例 · {opts.cases.length || cases.length} 个（不勾选时全部）
              </summary>
              {checks("cases", cases, (x) => x.input)}
            </details>
            {select("baseline", "基准", state.versions, undefined, versionName)}
            <h4>候选版本</h4>
            {checks(
              "candidates",
              state.versions.filter((v) => v.id !== opts.baseline),
              versionName,
            )}
            {candidates.map((v) => (
              <button
                key={v}
                onClick={async () => {
                  const base = byId(state.versions, opts.baseline);
                  const result = await post("harnesses/" + base.owner + "/git", {
                    action: "compare",
                    a: opts.baseline,
                    b: v,
                  });
                  setDifference(result.diff || "两版源码相同");
                }}
              >
                查看与 {versionName(byId(state.versions, v))} 的差异
              </button>
            ))}
            {difference && (
              <Modal wide title="候选版本差异" close={() => setDifference("")}>
                <pre>{difference}</pre>
              </Modal>
            )}
            <details>
              <summary>同时冻结工作区草稿</summary>
              {checks("drafts", state.harnesses)}
            </details>
            <div className="grid">
              {select("model", "主模型", state.models, "各版本默认")}
              {select("mode", "执行模式", {
                replay: "Replay · 单轮",
                rerun: "Rerun · 完整会话",
              })}
            </div>
            <h4>评估器</h4>
            {checks("evaluators", lab.evaluators)}
            <div className="grid">
              {select("judge", "允许评估器调用的模型", state.models, "不允许")}
              {select("tool_policy", "工具策略", {
                recorded: "匹配录制响应，否则拒绝",
                readonly: "只读沙箱文件",
              })}
              {fields(
                "number",
                { repeats: "重复次数", concurrency: "并发数", timeout: "每轮超时 / 秒" },
                { min: 1 },
              )}
            </div>
            <details>
              <summary>模型参数</summary>
              {json("params", "覆盖参数")}
            </details>
            <div className="panel row">
              计划 {count} 项 · 模型可能被多次调用并产生费用。
              <i />
              {button(
                "启动实验",
                () =>
                  start([ds, opts], async ({ id }) => {
                    const x = await post("experiments", {
                      ...opts,
                      dataset: ds,
                      client_request_id: id,
                    });
                    await load();
                    results(x.id);
                  }),
                <Play />,
                "primary",
                !count || starting || !!state.runtime.error,
              )}
            </div>
          </>
        )}
        {page === "results" && <Results key={res} id={res} lab={lab} update={load} />}
      </Page>
      {entry && (
        <Modal wide title="保存测试案例" close={() => create(null)}>
          {chooser}
          <label>
            输入与执行前快照 · 保存前检查历史、附件、记忆与工具录制，移除敏感内容。
            <textarea
              className="code"
              style={{ height: "23vh" }}
              value={entry.raw}
              onChange={(e) => create({ ...entry, raw: e.target.value })}
            />
          </label>
          {entryForm.field("expected", "期望包含的事实")}
          <CaseChecks rules={entry.rules} change={(v) => entryForm.update("rules", v)} />
          <div className="row">
            <i />
            <button className="primary" onClick={submit}>
              {entry.compare ? "保存并配置实验" : "保存案例"}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
