import argparse
import io
import json
import os
import sys
import time
import urllib.request as http
from pathlib import Path
from uuid import uuid4

from client import (
    api,
    assert409,
    base,
    check_asset,
    commit,
    create,
    experiment,
    import_cases,
    project,
    publish,
    regrade,
    send,
    state,
    test,
    trace,
    until,
    upload,
    wait,
    write,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
from metrics import compare


def check_metrics():
    def x(n, i, p):
        return {
            "id": i,
            "case": i,
            "repeat": 1,
            "status": "succeeded",
            "usage": {"input_tokens": n},
            "passed": p,
        }

    r = compare(
        [x(100, 0, True), x(200, 1, True), x(None, 2, None)],
        [x(60, 0, True), x(150, 1, False), x(300, 2, None)],
    )
    assert (r["saving"], r["points"], r["paired"]) == (30, -50, 2), r
    print("A18 PASS")


def chat_stream():
    assert api("health")["ok"]
    assert b"HarnessLab" in http.urlopen(base[:-4]).read()
    s = api("sessions", {})
    r = send(s, "你好")
    events = [
        json.loads(line[6:])
        for line in http.urlopen(base + "runs/" + r["id"] + "/events")
        if line.startswith(b"data: ")
    ]
    events_trace = trace(r)
    x = wait(r)
    assert x["status"] == "succeeded" and "你好" in x["text"]
    assert (
        "".join(i["payload"]["text"] for i in events if i["type"] == "message.delta")
        == x["text"]
    )
    assert any(
        i["type"] == "model.started"
        and i["payload"]["request"]["messages"][-1]["content"] == "你好"
        for i in events_trace
    )
    assert len(api("sessions/" + s["id"] + "/messages")) == 2
    print("M1 PASS")


def approvals():
    assert (
        len(
            [
                h
                for h in state["harnesses"]
                if h["id"] in ("minimal", "default", "blank")
            ]
        )
        == 3
    )
    s = api("sessions", {"policy": "manual"})

    def tool(allow):
        r = send(s, '/tool write {"name":"x.txt","content":"hello"}')
        approval = until(r, "approval.required")["payload"]
        path = "approvals/" + approval["id"]
        api(path, {"approve": allow})
        assert409(lambda: api(path, {"approve": True}))
        x = wait(r)
        assert x["status"] == "succeeded" and bool(x["artifacts"]) == allow, x
        assert x["usage"]["calls"] == 2
        if allow:
            assert (
                http.urlopen(base + "assets/" + x["artifacts"][0]["id"]).read()
                == b"hello"
            )
        return x

    tool(False)
    tool(True)
    assert len(api("sessions/" + s["id"] + "/messages")) == 4
    print("M2 PASS", s["id"])


def studio():
    h = create()
    s = api("sessions", {})
    running = send(s, "/slow 1234567890")
    old = api(h[:-1])["hashes"]["main.py"]
    write(h, "async def run(ctx)\n  return 'bad'")
    x = test(h)
    assert "SyntaxError" in x["error"] and "line 1" in x["error"]
    assert wait(running)["status"] == "succeeded"
    try:
        api(
            h + "files",
            {"action": "write", "path": "main.py", "content": "lost", "expected": old},
        )
        assert False
    except RuntimeError as e:
        assert e.args[0] == 409
    write(h, "async def run(ctx):\n  return '固定文本'")
    new = test(h, running["id"])
    assert new["text"] == "固定文本" and new["usage"]["calls"] == 0, new
    v = api(h + "git", {"action": "commit", "message": "fixed"})
    assert api("versions/" + v["id"])["files"]["main.py"].endswith("'固定文本'")
    history = api(h[:-1])["history"]
    assert isinstance(history, list) and history[0].startswith(v["sha"])
    copy = api(
        "harnesses",
        {"name": "历史副本", "harness": v["owner"], "commit": history[-1].split()[0]},
    )
    assert "llm.chat" in api("harnesses/" + copy["id"])["files"]["main.py"]
    print("M3 PASS", h, v["id"])


def lab():
    check_metrics()
    a = api("state")["settings"]["default_version"]
    s = api("sessions", {"version": a})
    for msg in ["我的项目代号是青松", "一加一", "二加二", "项目代号是什么？"]:
        x = wait(send(s, msg))
        assert x["status"] == "succeeded", x
    assert x["text"] == "青松", x
    case = api("runs/" + x["id"] + "/case")
    case.update(id="long", expected={"contains": "青松"})
    ds, imp = import_cases(case, "单变量验证", "你好", "你好")
    wait(send(s, "future"))
    assert "future" not in str(api("datasets/" + ds["id"] + "/cases"))
    h = create()
    b = commit(
        h,
        "async def run(ctx):\n    return await ctx.llm.chat([*await ctx.history.get(limit=4),dict(role='user',content=ctx.input)])",
    )
    opts = {
        "dataset": ds["id"],
        "baseline": a,
        "candidates": [b],
        "evaluators": ["contains"],
        "concurrency": 1,
        "repeats": 2,
    }
    r = experiment(**opts)
    assert r["peak"] == 1 and len(r["items"]) == 8
    assert r["summary"][0]["passed"] == 4 and r["summary"][1]["passed"] == 2, r["items"]
    assert len(r["summary"][1]["comparison"]["regressions"]) == 2
    regrade(r)
    c = commit(h, "async def run(ctx):\n    return 'A'+str(await ctx.history.get())")
    d = commit(h, "async def run(ctx):\n    return 'B'+str(await ctx.history.get())")
    r = experiment(
        dataset=ds["id"],
        baseline=c,
        candidates=[d],
        cases=[imp["valid"][0]["id"]],
        mode="rerun",
    )
    for i in r["items"]:
        assert len(i["runs"]) == 4
        runs = api("items/" + i["id"])["runs"]
        code = "A" if i["version"] == c else "B"
        assert code + "[]" in runs[1]["text"] and runs[0]["text"] == code + "[]", runs
    print("M4 PASS")


def publishing():
    a = api("state")["settings"]["default_version"]
    s = api("sessions", {})
    h = create()
    b = commit(h, "async def run(ctx):\n    return '新版'")
    broken = commit(h, "async def run(ctx)  ???")
    first = send(s, "/slow 1234567890")
    time.sleep(0.75)
    publish(h, b)
    assert wait(first)["version"] == a
    assert api("sessions", {})["version"] == b
    assert409(lambda: publish(h, broken, b))
    assert api("state")["settings"]["default_version"] == b
    assert409(lambda: publish(h, b))
    branch = api("sessions/" + s["id"] + "/branch", {"version": b})
    assert wait(send(branch, "hi"))["text"] == "新版"
    assert len(api("sessions/" + s["id"] + "/messages")) == 2
    assert409(
        lambda: api("sessions/" + s["id"] + "/branch", {"version": b, "private": True})
    )
    orig = api("harnesses/default")["repo"]
    publish("harnesses/default/", a, orig["published"])
    assert api("sessions", {})["version"] == a
    d = {
        "input": "/slow 12345678901234567890",
        "session": s["id"],
        "client_request_id": "once",
    }
    r = api("runs", d)
    assert api("runs", d)["id"] == r["id"]
    until(r, "message.delta")
    path = "runs/" + r["id"]
    api(path + "/cancel", {})
    x = wait(r)
    assert x["status"] == "cancelled" and x["text"], x
    partial = api(path + "/trace?after=2")
    time.sleep(0.5)
    assert partial == api(path + "/trace?after=2") and partial[0]["seq"] == 3
    assert wait(send(s, "你好"))["status"] == "succeeded"
    print("M5 PASS", s["id"], b)


def scopes():
    a, b = project("project-alpha"), project("project-beta")
    for s, k, unwanted in [
        (a, "project-alpha", "project-beta"),
        (b, "project-beta", "project-alpha"),
    ]:
        r = wait(send(s, '/tool read {"name":"shared.txt"}'))
        tr = trace(r)
        assert (
            k in r["text"]
            and k + " instructions" in str(tr)
            and unwanted not in str(tr)
        ), r
    r = wait(send(a, '/tool write {"name":"no.txt","content":"no"}', policy="custom"))
    assert "deny" in r["text"] and not r["artifacts"]
    r = wait(send(a, '/tool python {"code":"print(77)"}', policy="custom"))
    assert "77" in r["text"], r
    orig = api("sessions/" + a["id"] + "/messages")
    s = api(
        "sessions/" + a["id"] + "/branch",
        {
            "ordinal": 1,
            "history": True,
            "tools": False,
            "files": False,
            "summary": "branch note",
        },
    )
    inherited = api("sessions/" + s["id"] + "/messages")
    assert [m["content"] for m in inherited] == [m["content"] for m in orig[:2]]
    assert all(not m["assets"] for m in inherited)
    branch_run = wait(send(s, "hi"))
    assert branch_run["status"] == "succeeded"
    fork = api("runs/" + branch_run["id"] + "/case")
    assert "recordings" not in fork["history"][0]
    assert "branch note" in fork["instructions"]
    assert api("sessions/" + a["id"] + "/messages") == orig
    h = create()
    copy = api("harnesses", {"name": "复制", "copy": h.split("/")[1]})
    imported = api(
        "harnesses", {"name": "导入", "files": api("harnesses/" + copy["id"])["files"]}
    )
    api("records/harness/" + imported["id"], {"name": "改名"}, "PATCH")
    assert api("harnesses/" + imported["id"])["repo"]["name"] == "改名"
    api(h + "git", {"action": "branch", "branch": "feature"})
    old = api(h[:-1])
    path = Path(os.environ["DATA_PATH"]) / "workspaces" / old["repo"]["id"] / "main.py"
    path.write_text("async def run(ctx):\n    return 'IDE'\n", encoding="utf-8")
    try:
        api(
            h + "files",
            {
                "action": "write",
                "path": "main.py",
                "content": "bad",
                "expected": old["hashes"]["main.py"],
            },
        )
        assert False
    except RuntimeError as e:
        assert e.args[0] == 409
    assert "IDE" in api(h[:-1])["diff"]
    api(h + "git", {"action": "commit", "message": "External"})
    api(h + "git", {"action": "switch", "branch": "main"})
    assert "IDE" not in api(h[:-1])["files"]["main.py"]
    r = wait(
        send(
            api("sessions", {"version": old["repo"]["initial"], "project": a["owner"]}),
            "only-this",
        )
    )
    tr = trace(r)
    req = next(e["payload"]["request"] for e in tr if e["type"] == "model.started")
    assert req["messages"] == [{"role": "user", "content": "only-this"}]
    r = wait(send(b, "/disconnect"))
    assert r["status"] == "failed" and r["text"], r
    print("A04 A06 A07 A08 A11 PASS")


def regression():
    def rejects(fn):
        try:
            fn()
        except RuntimeError as e:
            assert e.args[0] in (400, 409, 404), e
            return
        raise AssertionError("expected explicit rejection")

    state = api("state")
    home = next(p for p in state["projects"] if p["id"] == "home")
    h = create()
    try:
        api(
            "records/project/home",
            {"instructions": "formal only", "memory": {"formal": "secret-project"}},
            "PATCH",
        )
        write(
            h,
            """async def run(ctx):
    before=await ctx.memory.search(scope='project')
    await ctx.memory.write('studio','local',scope='project')
    return str((ctx.project.instructions, before))
""",
        )
        x, y = test(h), test(h)
        assert (
            x["text"] == "('', {})"
            and "local" in y["text"]
            and "formal" not in y["text"]
        ), (x, y)
        assert next(p for p in api("state")["projects"] if p["id"] == "home")[
            "memory"
        ] == {"formal": "secret-project"}
        assert api(h + "sync", {"action": "open"})["folder"]
        assert (
            len([c for c in api("health")["containers"] if h.split("/")[1] in str(c)])
            == 1
        )
    finally:
        api("records/project/home", home, "PATCH")

    s = api("sessions", {"policy": "auto"})
    r = wait(send(s, "你好"))
    assert (
        r["usage"]["usage_source"] == "estimated"
        and r["models"][0]["estimate_method"] == "fixture_characters"
    )
    request = {"input": "", "client_request_id": "same-replay", "source": r["id"]}
    replay = api(h + "test", request)
    assert (
        api(h + "test", request)["id"] == replay["id"]
        and wait(replay)["status"] == "succeeded"
    )
    assert len(api("sessions/" + s["id"] + "/messages")) == 2
    bad = wait(send(s, '/tool python {"code":"raise ValueError(123)"}'))
    assert bad["tool_log"][0]["status"] == "failed" and "exit_code" in bad["text"], bad
    unknown = wait(send(s, "/unknown"))
    assert unknown["usage"]["input_tokens"] is None and unknown["usage"]["known"] == 0
    print(
        "Audit PASS studio privacy, memory, container reuse, replay identity, failed tools, unknown and estimated usage"
    )

    s = api("sessions", {})
    f = upload(s, "kept.txt", b"frozen marker")
    source = wait(send(s, "one", assets=[f["id"]]))
    case = api("runs/" + source["id"] + "/case")
    case["attachments"] = []
    ds = api("datasets", {"name": "审查回归"})
    route = "datasets/" + ds["id"] + "/import"
    record = {"text": json.dumps(case, indent=2), "confirm": True}
    result = api(route, record)
    assert len(result["valid"]) == 1, result
    saved = api("datasets/" + ds["id"] + "/cases")[0]
    assert (
        saved["metadata"]["partial"]
        and not saved["files"]
        and f["id"] not in str(saved)
    )
    badrows = [
        {"input": "bad", "ref": "collision"},
        {"input": "bad", "schema_version": 0},
        {"input": "bad", "recordings": [{}]},
        {"input": "bad", "attachments": ["missing"]},
        {"input": "bad", "history": [{"role": "assistant", "content": "x"}]},
        {"input": "bad", "messages": [{"role": "user", "content": "x"}]},
    ]
    invalid = api(route, {"text": json.dumps(badrows), "confirm": True})
    assert not invalid["valid"] and [x["line"] for x in invalid["errors"]] == list(
        range(1, 7)
    ), invalid
    malformed = [
        {"tool": "read", "count": -1},
        {"turn": 2, "equals": "x"},
        {"scope": "session", "key": "seats"},
        {"tool": "write", "args": []},
        {"tool": "read", "count": 0, "status": "completed"},
        {"scope": "project", "key": "x", "value": 1, "typo": True},
    ]
    invalid = api(
        route,
        {
            "text": json.dumps(
                [
                    {"input": "test", "expected": {"checks": [rule]}}
                    for rule in malformed
                ]
            )
        },
    )
    assert len(invalid["errors"]) == len(malformed) and not invalid["valid"], invalid
    v = commit(
        h,
        """async def run(ctx):
    items=await ctx.files.list()
    memory=await ctx.memory.search()
    return str(([x['name'] for x in items],memory,await ctx.history.get()))
""",
    )
    manual = {
        "input": "next",
        "memory": {"start": "initial"},
        "history": [
            {"role": "user", "content": "before", "assets": [f["id"]]},
            {"role": "assistant", "content": "OLD ANSWER"},
        ],
    }
    mid = api(route, {"text": json.dumps(manual), "confirm": True})["valid"][0]["id"]
    opts = {
        "dataset": ds["id"],
        "baseline": v,
        "cases": [mid],
        "mode": "rerun",
        "client_request_id": "dedup",
    }
    r = experiment(**opts)
    assert api("experiments", opts)["id"] == r["id"]
    runs = api("items/" + r["items"][0]["id"])["runs"]
    assert len(runs) == 2 and all(
        "kept.txt" in u["text"]
        and "initial" in u["text"]
        and "OLD ANSWER" not in u["text"]
        for u in runs
    ), runs
    snap = api("runs/" + runs[-1]["id"] + "/input")
    assert (
        snap["history"][0]["assets"][0]["id"] == f["id"]
        and snap["history"][0]["run"] == runs[0]["id"]
    )
    rejects(
        lambda: api(
            "experiments", {"dataset": ds["id"], "baseline": v, "cases": ["missing"]}
        )
    )
    rejects(
        lambda: api("experiments", {"dataset": ds["id"], "baseline": v, "mode": "bad"})
    )
    api("records/session/" + s["id"], None, "DELETE")
    assert api("assets/" + f["id"] + "/preview")["text"] == "frozen marker"
    usage = api("storage")
    assert usage["bytes"]["cache"] > 0 and usage["directory"] == os.environ["DATA_PATH"]
    assert api("storage/clean", {})["bytes"]["cache"] == 0
    assert api("assets/" + f["id"] + "/preview")["text"] == "frozen marker"
    print(
        "Audit PASS partial snapshot, six invalid samples, Rerun assets and memory, dedup, non-empty cache, independent data"
    )

    v = commit(
        h,
        """async def run(ctx):
    return str(await ctx.tools.call('write', {'name':'never.txt','content':'test'}))
""",
    )
    rec = {
        "name": "write",
        "args": {"content": "test", "name": "never.txt"},
        "result": {"value": "recorded result"},
    }
    items = [
        {
            "input": "ok",
            "recordings": [rec],
            "memory": {"n": 1},
            "expected": {
                "checks": [
                    {"tool": "write", "args": rec["args"]},
                    {"scope": "session", "key": "n", "value": True},
                    {"scope": "session", "key": "missing", "value": None},
                    {"tool": "read", "count": 0},
                ]
            },
        },
        {"input": "unmatched", "recordings": [{**rec, "args": {"name": "different"}}]},
    ]
    batch = api(route, {"text": json.dumps(items), "confirm": True})
    result = experiment(
        dataset=ds["id"], baseline=v, cases=[x["id"] for x in batch["valid"]]
    )
    assert result["summary"][0]["counts"] == {"succeeded": 1, "failed": 1}, result
    for i in result["items"]:
        x = api("runs/" + i["runs"][0])
        assert not x["artifacts"] and x["metrics"]["tool_executions"] == 0
        if i["status"] == "failed":
            assert "未" in x["error"] or "没有匹配" in x["error"]
        else:
            assert "recorded result" in x["text"]
            checks = i["scores"][0]["value"]["checks"]
            assert [c["passed"] for c in checks] == [True, False, False, True], checks
            assert i["passed"] is False and not i["evaluation_error"]
            ev = api(
                "evaluators",
                {
                    "name": "验证逐轮证据",
                    "code": """def evaluate(case, result):
    step = result["steps"][0]
    return {"passed": step["session"]["n"] == 1 and step["tools"][0]["action"] == "recorded"}
""",
                },
            )
            res = api("items/" + i["id"] + "/score", {"evaluator": ev["id"]})
            assert res["scores"][-1]["value"]["passed"] and res["passed"] is False
    print("Audit PASS matched recording and hard failure on mismatch, zero writes")

    # Prove integrity verification by temporarily changing only this QA upload.
    object_file = Path(os.environ["DATA_PATH"]) / "objects" / f["digest"]
    original = object_file.read_bytes()
    assert original == b"frozen marker"
    try:
        object_file.write_bytes(b"changed content")
        rejects(
            lambda: api(
                "experiments", {"dataset": ds["id"], "baseline": v, "cases": [mid]}
            )
        )
    finally:
        object_file.write_bytes(original)
    assert api("assets/" + f["id"] + "/preview")["text"] == "frozen marker"

    s = api("sessions", {"policy": "manual"})
    r = send(s, '/tool write {"name":"cancel.txt","content":"no"}')
    a = until(r, "approval.required")["payload"]
    api("runs/" + r["id"] + "/cancel", {})
    cancelled = wait(r)
    assert cancelled["status"] == "cancelled" and not cancelled["artifacts"]
    rejects(lambda: api("approvals/" + a["id"], {"approve": True}))
    assert any(e["type"] == "tool.denied" for e in trace(r))

    ev = api(
        "evaluators",
        {
            "name": "延时评分",
            "code": "def evaluate(case,result):\n    import time\n    time.sleep(10)\n    return {'passed':True}",
        },
    )
    v = commit(h, "async def run(ctx): return 'ok'")
    ex = experiment(
        dataset=ds["id"], baseline=v, cases=[mid], evaluators=[ev["id"]], timeout=2
    )
    i = ex["items"][0]
    assert i["text"] == "ok" and i["status"] == "succeeded" and i["evaluation_error"], i
    assert "超时" in str(i["scores"])
    fixed = api("items/" + i["id"] + "/score", {"passed": True, "reason": "手工复核"})
    assert (
        fixed["passed"] and not fixed["evaluation_error"] and fixed["runs"] == i["runs"]
    )
    print(
        "Audit PASS digest mismatch rejected, approval revoked on cancellation, evaluation timeout and independent review"
    )


def check_file(s, filename, data, expected):
    f = check_asset(s, filename, data, expected, full_text=True)
    r = wait(send(s, "总结附件", assets=[f["id"]]))
    assert r["status"] == "succeeded" and expected in r["text"], r
    print(
        "A05 PASS",
        filename,
        len(data),
        "bytes, exact download, preview and model input",
        r["id"],
    )


def office():
    from docx import Document
    from pptx import Presentation

    s = api("sessions", {"model": "fixture"})
    doc = Document()
    doc.add_heading("季度资料", level=1)
    doc.add_table(rows=1, cols=1).cell(0, 0).text = "松林表格样本"
    f = io.BytesIO()
    doc.save(f)
    check_file(s, "document.docx", f.getvalue(), "松林表格样本")
    deck = Presentation()
    for title in ["首页", "松林演示文稿第二页"]:
        slide = deck.slides.add_slide(deck.slide_layouts[0])
        slide.shapes.title.text = title
    f = io.BytesIO()
    deck.save(f)
    check_file(s, "deck.pptx", f.getvalue(), "松林演示文稿第二页")


def dependencies():
    h = create()
    code = """import asyncio, importlib.util
async def run(ctx):
    await asyncio.sleep(4)
    if importlib.util.find_spec('idna') is None:
        return 'base'
    import idna
    return idna.__version__
"""
    base = commit(h, code)
    file = "requirements.txt"

    def change(lock):
        info = api(h[:-1])
        api(
            h + "files",
            {
                "action": "write",
                "path": file,
                "expected": info["hashes"][file],
                "content": lock,
            },
        )

    change("idna==3.11\n")
    built = api(h + "build", {})
    assert api(h + "build", {})["image"] == built["image"]
    candidate = api(h + "git", {"action": "commit", "message": "pin idna"})["id"]
    ds = api("datasets", {"name": "镜像隔离"})
    api(
        "datasets/" + ds["id"] + "/import", {"text": '{"input":"lab"}', "confirm": True}
    )
    r = send(api("sessions", {"version": base}), "chat")
    t = api(h + "test", {"input": "studio", "client_request_id": uuid4().hex})
    x = experiment(dataset=ds["id"], baseline=candidate)
    a, b, c = wait(r), wait(t), api("runs/" + x["items"][0]["runs"][0])
    assert [k["text"] for k in (a, b, c)] == ["base", "3.11", "3.11"]
    assert a["image"] != b["image"] == c["image"] == built["image"]
    assert max(k["started"] for k in (a, b, c)) < min(k["ended"] for k in (a, b, c))
    ids = [
        next(e["payload"]["container"] for e in trace(k) if e["type"] == "run.started")
        for k in (a, b, c)
    ]
    assert len(set(ids)) == 3
    print(
        "A21 PASS simultaneous base / idna 3.11 / idna 3.11",
        [x[:12] for x in ids],
        built["image"],
    )

    change("not-locked\n")
    try:
        api(h + "build", {})
        raise AssertionError("Unlocked dependency accepted")
    except RuntimeError as exc:
        assert exc.args[0] == 400
    change("idna==3.11\n")
    assert test(h)["text"] == "3.11"
    print("Pinned dependency PASS", built["image"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--dependencies", action="store_true")
    args = parser.parse_args()
    chat_stream()
    approvals()
    studio()
    lab()
    publishing()
    scopes()
    regression()
    office()
    if args.dependencies:
        dependencies()
