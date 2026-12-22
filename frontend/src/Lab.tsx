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
} from "lucide-react";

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
      {d?.runs.map((r, i) => (
        <div key={r.id}>
          <div className="row">
            <small>第 {i + 1} 轮</small>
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
  useEffect(() => {
    if (example)
      Promise.all([api("runs/" + example.id + "/case"), api("runs/" + example.id)]).then(
        ([x, r]) => {
          create({ raw: pretty(x), compare: example.compare, expected: "" });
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
    if (entry.expected) x.expected = { contains: entry.expected };
    const result = await ingest(true, JSON.stringify([x]));
    if (result.errors.length) throw Error(pretty(result.errors));
    create(null);
    update("cases", [result.valid[0].id]);
    go(entry.compare ? "create" : "cases");
    notify("已冻结案例，可用于对比");
  }
  function updateImport(text: string) {
    edit(text);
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
            {chooser}
            {button(
              "手动添加",
              () =>
                create({
                  raw: pretty({ input: "你好", history: [], metadata: { tags: [] } }),
                  expected: "",
                }),
              undefined,
              "outline",
            )}
            {button("用于实验", () => go("create"))}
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
            <div className="panel">
              <b>批量导入</b>
              <label>
                JSON 数组或 JSONL
                <FileInput
                  accept=".json,.jsonl"
                  onFiles={async ([file]) => updateImport(await file.text())}
                />
              </label>
              <textarea
                className="code"
                placeholder='{"input":"你好"}'
                value={raw}
                onChange={(e) => updateImport(e.target.value)}
              />
              {button("校验预览", () => ingest(false), undefined, "outline")}
              {preview && (
                <>
                  <span>
                    有效 {preview.valid.length} · 错误 {preview.errors.length}
                  </span>
                  {!preview.confirm &&
                    button("确认导入有效项", () => ingest(true), undefined, "primary")}
                  <pre>
                    {pretty([
                      ...preview.errors,
                      ...preview.valid.map((x) => ({
                        line: x.line,
                        input: x.input,
                        id: x.external,
                      })),
                    ])}
                  </pre>
                </>
              )}
            </div>
            {cases.map((x) => (
              <details key={x.id}>
                <summary>
                  {x.external} · {x.input} {x.metadata?.partial ? " · 部分复现" : ""}
                </summary>
                <pre>{pretty(x)}</pre>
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
          <p>
            以下内容来自执行前快照。可编辑历史、附件、记忆、工具录制和标签，移除敏感内容后会标记部分复现。
          </p>
          <textarea
            className="code"
            style={{ height: "42vh" }}
            value={entry.raw}
            onChange={(e) => create({ ...entry, raw: e.target.value })}
          />
          {entryForm.field("expected", "期望包含的事实")}
          <button className="primary" onClick={submit}>
            {entry.compare ? "保存并配置实验" : "保存案例"}
          </button>
        </Modal>
      )}
    </>
  );
}
