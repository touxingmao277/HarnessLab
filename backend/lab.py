import asyncio
import json
import math
import time
from pathlib import Path

import gateway
import jobs
import metrics
import runtime
from fastapi import APIRouter
from store import (
    blob,
    digest,
    dump,
    find,
    get,
    listing,
    load,
    pick,
    prior_request,
    read,
    redact,
    remember_request,
    require,
    save,
    select_bodies,
    settings,
    snapshot,
    strings,
    tx,
    uid,
)

router = APIRouter(prefix="/api")
running = {}
cancelled = set()
RULE = Path(__file__).with_name("assertions.py").read_text(encoding="utf-8")


def seed():
    if not find("dataset", "inbox"):
        save("dataset", id="inbox", name="对话收藏", revision=0)
    builtin = find("evaluator", "contains")
    if not builtin or builtin["code"] != RULE:
        save(
            "evaluator",
            builtin,
            id="contains",
            name="内置断言 · 回答、工具与记忆",
            code=RULE,
            digest=digest(RULE),
        )


@router.get("/lab")
def index():
    return dict(
        datasets=listing("dataset"),
        evaluators=listing("evaluator"),
        experiments=listing("experiment", limit=100),
    )


@router.post("/datasets")
def dataset(d: dict):
    return save("dataset", name=d["name"], revision=0)


@router.post("/evaluators")
def evaluator(d: dict):
    require(len(d["code"]) < 200000, "评估器过大")
    return save("evaluator", name=d["name"], code=d["code"], digest=digest(d["code"]))


@router.get("/datasets/{id}/cases")
def cases(id: str):
    return [{**snapshot(x, "ref"), **x} for x in listing("case", id)]


def historical(id):
    snap = snapshot(get("run", id))
    history, session, project = snap["history"], snap["session"], snap["project"]
    first = next((m["run"] for m in history if m.get("run")), None)
    origin = snapshot(get("run", first)) if first else snap
    initial = jobs.memory_state(origin)
    initial["files"] = origin["project"].get("assets", [])
    metadata = dict(source_run_id=id, tags=[])
    if session.get("partial_history"):
        initial["memory"] = {}
        metadata["partial"] = True
    if session.get("parent"):
        initial["state"] = {}
    for m in jobs.visible_turns(history, session):
        m["recordings"] = jobs.recordings(m["run"])
        m["lookup"] = get("run", m["run"]).get("lookup")
    return dict(
        pick(snap, "input history attachments files"),
        **jobs.memory_state(snap),
        lookup=snap.get("lookup"),
        instructions=project.get("instructions", ""),
        skills=project.get("skills", []),
        initial=initial,
        recordings=jobs.recordings(id),
        metadata=metadata,
        expected={},
    )


@router.get("/runs/{id}/case")
def preview(id: str):
    case = historical(id)
    safe = redact(case)
    if case != safe:
        safe["metadata"]["partial"] = True
    return safe


def parts(item):
    yield item
    yield from item["history"]
    if "initial" in item:
        yield item["initial"]


def attachments(item):
    for part in parts(item):
        for key in ("files", "attachments", "assets"):
            if key in part:
                yield part, key


def resource_id(asset):
    return asset["id"] if isinstance(asset, dict) else asset


def valid_recording(value):
    match value:
        case {"name": str(), "args": dict(), "result": _}:
            return True
    return False


def validate_checks(case, mode=None):
    expected = case.get("expected", {})
    checks = expected.get("checks", [])
    require(
        isinstance(checks, list) and len(checks) <= 100,
        "expected.checks 应为最多 100 条断言的数组",
    )
    last = len(case["history"]) // 2 + 1
    for index, rule in enumerate(checks, 1):
        prefix = f"断言 {index}："
        require(isinstance(rule, dict), prefix + "需要对象")
        turn = rule.get("turn", last)
        require(type(turn) is int and 1 <= turn <= last, prefix + f"轮次范围 1–{last}")
        require(mode != "replay" or turn == last, prefix + "检查历史轮次需要 Rerun")
        if "tool" in rule:
            allowed = {"tool", "args", "count", "action", "status"}
            name, count = rule["tool"], rule.get("count", 1)
            require(isinstance(name, str) and name.strip(), prefix + "缺少工具名")
            require(type(count) is int and count >= 0, prefix + "次数应为非负整数")
            require(
                count or not ({"args", "status", "action"} & rule.keys()),
                prefix + "禁止调用时不能指定参数、状态或来源",
            )
            require(
                isinstance(rule.get("args", {}), dict), prefix + "args 应为参数对象"
            )
            require(
                rule.get("status", "completed") in ("completed", "failed", "denied"),
                prefix + "无效状态",
            )
            require(
                rule.get("action", "recorded") in ("recorded", "allow", "reused"),
                prefix + "无效来源",
            )
        elif "equals" in rule:
            allowed = {"equals"}
            require(isinstance(rule["equals"], str), prefix + "equals 应为文本")
        else:
            allowed = {"scope", "key", "value"}
            require(
                rule.get("scope") in ("session", "project", "state"),
                prefix + "请选择记忆或状态范围",
            )
            require(
                isinstance(rule.get("key"), str)
                and rule["key"].strip()
                and "value" in rule,
                prefix + "需要键和期望值",
            )
            require(
                redact({rule["key"]: None})[rule["key"]] is None,
                prefix + "不能比较敏感字段",
            )
        require(rule.keys() <= allowed | {"turn"}, prefix + "存在不支持的字段")
        require(
            redact(rule) == rule and "••••" not in dump(rule),
            prefix + "请勿使用敏感值或脱敏占位符",
        )
    return checks


def normalize(item):
    require(isinstance(item, dict), "每条必须为 JSON 对象")
    reserved = {"owner", "ref", "external", "source", "updated", "created"}
    require(reserved.isdisjoint(item), "包含保留字段")
    require(
        item.get("schema_version", 1) == 1
        and item.get("mode", "replay") in ("replay", "rerun"),
        "不支持的模式或格式版本",
    )
    dump(item)
    state_fields = ("memory", "project_memory", "state")
    for field in (*state_fields, "metadata", "initial", "expected"):
        require(isinstance(item.get(field, {}), dict), field + " 应为对象")
    initial = item.get("initial", {})
    for field in state_fields:
        require(isinstance(initial.get(field, {}), dict), "初始记忆和状态应为对象")
    require(strings(item.get("skills", [])), "技能应为字符串数组")
    require(isinstance(item.get("instructions", ""), str), "指令应为文本")
    if "messages" in item:
        require(
            "history" not in item and "input" not in item and "attachments" not in item,
            "messages 与 history/input 冲突",
        )
        msgs = item.pop("messages")
        require(msgs and msgs[-1]["role"] == "user", "需以用户消息结尾")
        item.update(
            history=msgs[:-1],
            input=msgs[-1]["content"],
            attachments=msgs[-1].get("assets", []),
        )
    require(
        isinstance(item.get("input"), str)
        and (item["input"].strip() or item.get("attachments")),
        "缺少输入",
    )
    hist = item.setdefault("history", [])
    require(isinstance(hist, list) and len(hist) % 2 == 0, "历史需按用户和助手成对排列")
    for i, m in enumerate(hist):
        require(
            m["role"] == ("assistant" if i % 2 else "user")
            and isinstance(m["content"], str),
            "历史角色顺序错误",
        )
    for step in parts(item):
        rec = step.get("recordings", [])
        require(
            isinstance(rec, list) and all(map(valid_recording, rec)),
            "工具录制需要名称、参数对象和结果",
        )
    source = item.get("metadata", {}).get("source_run_id")
    if not source:
        for m in hist:
            m.pop("run", None)
    else:
        orig = historical(source)
        if orig["metadata"].get("partial"):
            item["metadata"]["partial"] = True

        def missing(before, after, key):
            return set(map(resource_id, before.get(key, []))) - set(
                map(resource_id, after.get(key, []))
            )

        removed = missing(orig, item, "attachments") | missing(orig, item, "files")
        by_turn = {(m.get("run"), m["role"]): m for m in reversed(hist)}
        for m in orig["history"]:
            other = by_turn.get((m.get("run"), m["role"]), {})
            removed.update(missing(m, other, "assets"))
        if removed:
            for section in parts(item):
                section.pop("recordings", None)
            for section, key in attachments(item):
                section[key] = [
                    f for f in section[key] if resource_id(f) not in removed
                ]
        if any(
            item.get(k) != v
            for k, v in orig.items()
            if k not in ("expected", "metadata")
        ):
            item["metadata"]["partial"] = True

    item.setdefault("expected", {})
    validate_checks(item)
    item.setdefault("files", [])
    item.setdefault("attachments", [])
    if "initial" in item:
        initial.setdefault("files", [])
    for m in hist:
        m.setdefault("assets", [])
    for part, key in attachments(item):
        values = part[key]
        require(isinstance(values, list), "文件必须是数组")
        part[key] = []
        for f in values:
            asset = find("asset", resource_id(f))
            require(asset, "缺少附件")
            read(asset["digest"])
            part[key].append(asset)
    item["schema_version"] = 1
    external = str(item.pop("id", "") or digest(json.dumps(item, sort_keys=True))[:16])
    require(len(external) <= 120, "ID 过长")
    return external, item


def ingest(id, text, confirm):
    ds = get("dataset", id)
    valid = []
    errors = []
    seen = {x["external"] for x in listing("case", id)}
    try:
        parsed = json.loads(text)
        values = enumerate(parsed, 1) if isinstance(parsed, list) else [(1, text)]
    except json.JSONDecodeError as e:
        if text.lstrip().startswith("["):
            return dict(valid=[], errors=[dict(line=e.lineno, error=str(e))])
        values = [
            (i, line) for i, line in enumerate(text.splitlines(), 1) if line.strip()
        ]
    for line, x in values:
        try:
            external, item = normalize(json.loads(x) if isinstance(x, str) else x)
            require(external not in seen, "重复 ID " + external, 409)
            seen.add(external)
            valid.append(
                dict(external=external, line=line, input=item["input"], item=item)
            )
        except Exception as e:
            errors.append(dict(line=line, error=str(e)))
    if confirm and valid:
        for x in valid:
            ref = blob(x["item"], "snapshots")
            obj = save(
                "case",
                owner=id,
                ref=ref,
                external=x["external"],
                source=x["item"].get("metadata", {}).get("source_run_id"),
            )
            x["id"] = obj["id"]
        save("dataset", ds, revision=ds["revision"] + 1)
    return dict(valid=valid, errors=errors)


@router.post("/datasets/{id}/import")
def upload(id: str, d: dict):
    with tx():
        return ingest(id, d["text"], d.get("confirm") is True)


@router.post("/experiments")
def experiment(d: dict):
    require(not runtime.error, runtime.error, 503)
    cfg = settings()
    dataset = get("dataset", d["dataset"])
    scope = "experiment:" + dataset["id"]
    request = d.get("client_request_id") or uid()
    if prior := prior_request("experiment", scope, request):
        return prior
    if d.get("tool_policy") == "recorded_or_deny":
        d["tool_policy"] = "recorded"
    require(
        d.get("mode", "replay") in ("replay", "rerun")
        and d.get("tool_policy", "recorded") in ("recorded", "readonly"),
        "执行模式或工具策略无效",
    )
    selected = [
        x
        for x in listing("case", dataset["id"])
        if not d.get("cases") or x["id"] in d["cases"]
    ]
    require(
        not d.get("cases") or {x["id"] for x in selected} == set(d["cases"]),
        "所选案例不在当前数据集中",
    )
    needs_checks = False
    for record in selected:
        case = snapshot(record, "ref")
        if validate_checks(case, d.get("mode", "replay")):
            needs_checks = True
        for part, key in attachments(case):
            for f in part[key]:
                read(f["digest"])
    import studio

    versions = [d["baseline"], *d.get("candidates", [])]
    versions.extend(studio.draft(h)["id"] for h in d.get("drafts", []))
    versions = list(dict.fromkeys(versions))  # identical draft snapshots run once
    repeats = int(d.get("repeats", 1))
    concur = int(d.get("concurrency", 1))
    count = len(selected) * len(versions) * repeats
    require(
        0 < count <= 5000 and 1 <= concur <= cfg["parallel"],
        "请选择非空案例，计划 ≤5000，并发不得超过设置上限",
    )
    cfg["timeout"] = min(cfg["timeout"], max(1, int(d.get("timeout", cfg["timeout"]))))
    cfg["tool_policy"] = d.get("tool_policy", "recorded")
    cfg["params"] = d.get("params", {})
    require(isinstance(cfg["params"], dict), "模型参数必须为对象")
    require(
        not {"messages", "model", "stream"} & cfg["params"].keys(),
        "不可覆盖输入、模型和流模式",
    )
    bundles = {}
    for vid in versions:
        v = get("version", vid)
        read(v["snapshot"], "snapshots")
        bundle = gateway.freeze(d.get("model") or v["manifest"].get("model"), cfg)
        if d.get("judge"):
            gateway.resolve(bundle, d["judge"])
        bundles[vid] = blob(bundle)
    ids = d.get("evaluators", ["contains"] if needs_checks else [])
    require(
        not needs_checks or "contains" in ids,
        "所选案例配置了断言，请勾选内置断言评估器",
    )
    evaluators = [get("evaluator", k) for k in ids]
    frozen = dict(
        dataset=dataset,
        cases=selected,
        bundles=bundles,
        config=cfg,
        evaluators=evaluators,
        judge=d.get("judge"),
        image=runtime.image,
    )
    with tx():
        require(
            get("dataset", dataset["id"])["revision"] == dataset["revision"],
            "数据集在配置期间有变更，请重新检查",
            409,
        )
        if prior := prior_request("experiment", scope, request):
            return prior
        ex = save(
            "experiment",
            name=d.get("name") or dataset["name"],
            owner=dataset["id"],
            versions=versions,
            ref=blob(frozen, "snapshots"),
            mode=d.get("mode", "replay"),
            planned=count,
            status="queued",
            concurrency=concur,
            peak=0,
        )
        remember_request(scope, request, ex)
        for index, case in enumerate(selected):
            base = dict(
                owner=ex["id"],
                case=case["id"],
                name=case["external"],
                input_ref=case["ref"],
            )
            for rep in range(repeats):
                offset = (index * repeats + rep) % len(versions)
                for vid in versions[offset:] + versions[:offset]:
                    queue_item(dict(base, version=vid, repeat=rep + 1, logical=uid()))
        return ex


def queue_item(item):
    identity = pick(item, "owner case name input_ref version repeat logical")
    save("item", identity, runs=[], status="queued", attempt=item.get("attempt", 0) + 1)


def initial(case, item, rerun):
    env = case.get("initial", case) if rerun else case
    session = dict(id=item["id"], title=item["name"], state={}, memory={})
    session.update(pick(env, "state memory"))
    project = dict(
        name="Lab", memory=env.get("project_memory", {}), skills=[], instructions=""
    )
    project.update(pick(case, "instructions skills"))
    return dict(
        history=[] if rerun else case["history"],
        files=env.get("files", []).copy(),
        session=session,
        project=project,
    )


def validate(v):
    require(
        isinstance(v, dict) and (v.get("passed") is None or type(v["passed"]) is bool),
        "passed 应为布尔或 null",
    )
    metrics = v.get("metrics", {})
    require(
        isinstance(metrics, dict)
        and all(
            isinstance(k, str) and k.strip() and type(value) in (int, float)
            for k, value in metrics.items()
        ),
        "metrics 必须是具名的数值对象",
    )
    for value in [v.get("score", 0), *metrics.values()]:
        require(
            value is None or type(value) in (int, float) and math.isfinite(value),
            "评分必须是有限数",
        )
    require(isinstance(v.get("reason", ""), str), "reason 应为字符串")
    if "checks" in v:
        require(
            isinstance(v["checks"], list)
            and all(
                isinstance(c, dict)
                and type(c.get("turn")) is int
                and type(c.get("passed")) is bool
                and isinstance(c.get("label"), str)
                and isinstance(c.get("reason"), str)
                for c in v["checks"]
            ),
            "逐项结果需要轮次、名称、布尔判定和说明",
        )
    return v


def observed_step(run, turn):
    # Each terminal event includes the original arguments. Do not count requests twice
    # or infer execution from the recordings that were available to the harness.
    tools = []
    for event in jobs.events_of(
        run["id"], "tool.completed", "tool.failed", "tool.denied"
    ):
        data = jobs.payload(event)
        require("args" in data and "name" in data, f"第 {turn} 轮工具记录不完整")
        tools.append(
            dict(
                name=data["name"],
                args=data["args"],
                action=data.get("action"),
                status=event["type"].split(".")[1],
                seq=event["seq"],
            )
        )
    require(
        len(tools) == run["metrics"]["tool_requests"], f"第 {turn} 轮工具记录不完整"
    )
    state = redact(load(run["next_state"]))
    return dict(
        turn=turn,
        text=run["text"],
        tools=tools,
        session=state["memory"],
        project=state["project_memory"],
        state=state["state"],
    )


def first_turn(item, case):
    return len(case["history"]) // 2 + 1 if len(item["runs"]) == 1 else 1


async def score(item, evaluator, frozen, case):
    start = time.monotonic()
    cfg = frozen["config"]
    eid = uid()
    cost = []

    async def handler(a, req, c):
        require(
            a["op"] == "model" and frozen.get("judge") and len(cost) < 3,
            "未批准评估模型",
        )
        m = gateway.resolve(load(frozen["bundles"][item["version"]]), frozen["judge"])
        stats = dict(model=m["model"], connection=m["id"], usage_source="unknown")
        cost.append(stats)
        r = await gateway.chat(
            m, dict(messages=a["messages"], stream=False), lambda _: None
        )
        jobs.account(stats, r, m)
        return r

    try:
        runs = [get("run", x) for x in item["runs"]]
        result = dict(
            text=item["text"],
            turns=[r["text"] for r in runs],
            status="succeeded",
            metrics={
                **item["usage"],
                "duration_ms": item["duration_ms"],
                "turns": [r["metrics"] for r in runs],
            },
            artifacts=[a for r in runs for a in r["artifacts"]],
        )
        if evaluator["id"] != "contains" or case.get("expected", {}).get("checks"):
            first = first_turn(item, case)
            result["steps"] = [observed_step(r, i) for i, r in enumerate(runs, first)]
        payload = dict(
            entry="scorer:evaluate", case=case, result=result, evaluation=True
        )
        out = await runtime.run_once(
            "evaluation",
            eid,
            frozen["image"],
            cfg,
            {"scorer.py": evaluator["code"]},
            payload,
            handler,
            30,
        )
        value = validate(redact(out))
    except Exception as exc:
        value = dict(evaluation_error=redact(str(exc) or "评估器超时"))
    return save(
        "evaluation",
        id=eid,
        owner=item["id"],
        evaluator=evaluator["digest"],
        value=value,
        usage=cost,
        duration_ms=jobs.elapsed(start),
    )


async def evaluate(item, frozen, case):
    scores = [await score(item, ev, frozen, case) for ev in frozen["evaluators"]]
    values = [x["value"].get("passed") for x in scores]
    return save(
        "item",
        item,
        status="succeeded",
        error="",
        scores=scores,
        review=None,
        passed=all(values) if values and None not in values else None,
        evaluation_error=any("evaluation_error" in x["value"] for x in scores),
    )


async def execute_item(item):
    key = item["id"]
    ex = get("experiment", item["owner"])
    try:
        frozen = snapshot(ex, "ref")
        case = snapshot(item, "input_ref")
        rerun = ex["mode"] == "rerun"
        snap = initial(case, item, rerun)
        inputs = [m for m in case["history"] if m["role"] == "user"] if rerun else []
        inputs.append(
            dict(case, content=case["input"], assets=case.get("attachments", []))
        )
        models, durations = [], 0
        version = get("version", item["version"])
        bundle_ref = frozen["bundles"][item["version"]]
        config_ref = blob(frozen["config"])
        for turn, m in enumerate(inputs, 1):
            if key in cancelled:
                raise asyncio.CancelledError()
            snap.update(
                input=m["content"],
                lookup=m.get("lookup"),
                attachments=m.get("assets", []),
                recordings=m.get("recordings", []),
            )
            snap["files"] += [a for a in snap["attachments"] if a not in snap["files"]]
            r = jobs.newrun(
                "lab",
                key,
                version,
                snap,
                bundle_ref,
                config_ref,
                case.get("metadata", {}).get("source_run_id"),
                turn=turn,
            )
            item = save("item", item, runs=item["runs"] + [r["id"]])
            r = await asyncio.create_task(
                jobs.execute(r["id"], retain=turn < len(inputs))
            )
            models += r["models"]
            durations += r["duration_ms"]
            item.update(
                text=r["text"],
                models=models,
                duration_ms=durations,
                usage=jobs.total(models),
            )
            if r["status"] != "succeeded":
                save("item", item, status=r["status"], error=r["error"])
                return
            if turn == len(inputs):
                break
            user = dict(
                role="user",
                content=m["content"],
                assets=snap["attachments"],
                run=r["id"],
            )
            user["recordings"] = jobs.recordings(r["id"])
            answer = dict(
                role="assistant", content=r["text"], assets=r["artifacts"], run=r["id"]
            )
            snap["history"].extend((user, answer))
            snap["files"] += r["artifacts"]
            if r.get("next_state"):
                state = load(r["next_state"])
                snap["session"].update(state=state["state"], memory=state["memory"])
                snap["project"]["memory"] = state["project_memory"]
        item = save("item", item, status="evaluating")
        await evaluate(item, frozen, case)
    except asyncio.CancelledError:
        interrupt_item(get("item", key), "cancelled")
    except Exception as exc:
        save("item", get("item", key), status="failed", error=redact(str(exc)))
    finally:
        cancelled.discard(key)
        for k in list(runtime.pool):
            if k.startswith("lab." + key + "."):
                await asyncio.to_thread(runtime.discard, k)
        running.pop(key, None)
        conclude(ex["id"])


def interrupt_item(item, status):
    if item["status"] != "evaluating":
        return save("item", item, status=status)
    reason = "评分已取消" if status == "cancelled" else "评分中断"
    return save(
        "item",
        item,
        status="succeeded",
        evaluation_error=True,
        passed=None,
        error=reason + "，可单独重评",
    )


def current(id):
    # Keep all attempts for inspection, but only the latest per logical item is scored.
    return select_bodies(
        """select body from (
            select body, created, row_number() over (
                partition by json_extract(body,'$.logical') order by created desc, rowid desc
            ) as rank from records where kind='item' and owner=?
        ) where rank=1 order by created""",
        (id,),
    )


def conclude(id):
    if listing("item", id, limit=1, statuses=["queued", "running", "evaluating"]):
        return
    cancelled = any(i["status"] == "cancelled" for i in current(id))
    save(
        "experiment",
        get("experiment", id),
        status="cancelled" if cancelled else "completed",
    )


async def scheduler():
    while True:
        await asyncio.sleep(0.12)
        if not jobs.pending.empty() or len(running) >= settings()["parallel"]:
            continue
        for ex in listing("experiment", statuses=["queued", "running"]):
            n = sum(task.get_name() == ex["id"] for task in running.values())
            if n >= ex["concurrency"]:
                continue
            with tx():
                queue = listing("item", ex["id"], limit=1, statuses=["queued"])
                if not queue:
                    if not n:
                        conclude(ex["id"])
                    continue
                item = save("item", queue[0], status="running", started=time.time())
                save("experiment", ex, status="running", peak=max(n + 1, ex["peak"]))
            running[item["id"]] = asyncio.create_task(execute_item(item), name=ex["id"])
            break


@router.get("/experiments/{id}")
def results(id: str):
    ex = get("experiment", id)
    items = current(id)
    summary = metrics.aggregate(items, ex["versions"])
    frozen = snapshot(ex, "ref")
    plan = {
        v: gateway.public(gateway.resolve(load(bundle), None))
        for v, bundle in frozen["bundles"].items()
    }
    return dict(
        **ex,
        items=items,
        summary=summary,
        mixed=len({tuple(x["mapping"]) for x in summary}) > 1
        or len({m["id"] for m in plan.values()}) > 1,
        plan=plan,
        dataset_revision=frozen["dataset"]["revision"],
        tool_policy=frozen["config"]["tool_policy"],
        params=redact(frozen["config"]["params"]),
        versions_info=[get("version", x) for x in ex["versions"]],
    )


@router.post("/experiments/{id}/cancel")
async def stop(id: str):
    for item in current(id):
        key = item["id"]
        if key in running:
            cancelled.add(key)
            running[key].cancel()
        elif item["status"] == "queued":
            save("item", item, status="cancelled")
    conclude(id)
    return get("experiment", id)


@router.post("/experiments/{id}/retry")
async def retry(id: str):
    ex = get("experiment", id)
    require(ex["status"] not in ("queued", "running"), "实验未结束")
    with tx():
        failed = [
            i
            for i in current(id)
            if i["status"] in ("failed", "timed_out", "cancelled", "interrupted")
        ]
        for item in failed:
            queue_item(item)
        if failed:
            save("experiment", ex, status="queued")
    return dict(count=len(failed))


@router.get("/items/{id}")
def inspect(id: str):
    x = get("item", id)
    return dict(
        first_turn=first_turn(x, snapshot(x, "input_ref"))
        if x["status"] == "succeeded"
        else 1,
        runs=[get("run", k) for k in x["runs"]],
        scores=listing("evaluation", id),
        attempts=select_bodies(
            """select body from records where kind='item' and owner=?
            and json_extract(body,'$.logical')=? order by created desc""",
            (x["owner"], x["logical"]),
        ),
    )


@router.post("/items/{id}/score")
async def rescore(id: str, d: dict):
    item = get("item", id)
    require(item["status"] == "succeeded", "只能重评成功回答")
    if type(d.get("passed")) is bool:
        save("evaluation", owner=id, evaluator="manual", value=validate(d))
        return save("item", item, passed=d["passed"], review=d, evaluation_error=False)
    f = snapshot(get("experiment", item["owner"]), "ref")
    case = snapshot(item, "input_ref")
    if d.get("evaluator"):
        f["evaluators"] = [get("evaluator", d["evaluator"])]
        if case.get("expected", {}).get("checks") and d["evaluator"] != "contains":
            f["evaluators"].insert(0, get("evaluator", "contains"))
    return await evaluate(item, f, case)
