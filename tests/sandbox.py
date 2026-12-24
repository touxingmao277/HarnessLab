"""Run inside the QA container after restart, with a private tool store."""

import asyncio
import json
import os
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import docker
import httpx
from client import api, commit, create, send, state, wait

if not os.environ["DATA_ROOT"].startswith("/tmp/context-"):
    raise RuntimeError("Private DATA_ROOT required")
import gateway
import jobs
import resources
import runtime
import store
import tools
import workspace
from adapters import tool_call


async def filenames():
    for args in [
        {"filename": "/tmp/file"},
        {"filename": "../proof.txt"},
        {"filename": r"C:\proof.txt"},
        {"filename": "a", "name": "b"},
        {"filename": "a", "extra": True},
        {"file_path": "/x.txt"},
    ]:
        events = []
        job = SimpleNamespace(
            cfg={"policy": "auto", "rules": {}, "tools": ["write"]},
            r={"mode": "chat"},
            emit=lambda *event, events=events: events.append(event),
        )
        result = await tools.call(
            job,
            {"name": "write", "args": {**args, "content": "proof"}, "parent": None},
            "test",
            None,
        )
        assert result["executed"] is False
        assert [e[0] for e in events] == ["tool.requested", "tool.failed"]
    print("File alias rejection PASS")


async def tavily():
    with tempfile.TemporaryDirectory() as folder:
        key = Path(folder) / "test.key"
        key.write_text("test-credential")
        cfg = {"search_provider": "tavily", "search": "https://example.invalid"}

        def reply(req):
            assert (
                req.method == "POST" and str(req.url) == "https://api.tavily.com/search"
            )
            assert req.headers["Authorization"] == "Bearer test-credential"
            payload = json.loads(req.content)
            assert payload["max_results"] == 5 and payload["search_depth"] == "basic"
            if payload["query"] == "2026年英雄联盟全球总决赛的冠军是谁":
                assert payload["topic"] == "general"
            elif payload["query"] == "今天科技新闻":
                assert payload["topic"] == "news" and payload["time_range"] == "d"
            else:
                return httpx.Response(int(payload["query"]), text="test-credential")
            return httpx.Response(
                200,
                json={
                    "results": [
                        {
                            "title": "Article",
                            "url": "https://example.org/article",
                            "content": "Extract",
                            "published_date": "2026-12-20",
                        },
                        {"url": "javascript:alert(1)"},
                    ]
                },
            )

        client = httpx.AsyncClient
        with (
            patch.object(tools, "TAVILY_KEY", key),
            patch.object(
                httpx,
                "AsyncClient",
                lambda **kw: client(transport=httpx.MockTransport(reply), **kw),
            ),
        ):
            for q in ["2026年英雄联盟全球总决赛的冠军是谁", "今天科技新闻"]:
                res = await tools.search(cfg, q)
                assert (
                    len(res["results"]) == 1
                    and res["results"][0]["snippet"] == "Extract"
                )
                assert res["results"][0]["published_date"] == "2026-12-20"
            for status in ["401", "403", "429", "432", "500"]:
                try:
                    await tools.search(cfg, status)
                except store.HTTPException as e:
                    assert "Tavily" in str(e) and "test-credential" not in str(e)
                else:
                    raise AssertionError("error was ignored")
        print(
            "Tavily MockTransport PASS general, news, URL, dates, credentials, 401/403/429/432/500"
        )


async def check(empty, budget):
    requests = []

    async def chat(model, body, write, *args, **kwargs):
        requests.append(body)
        response = {"text": "", "tool_calls": [], "usage": {"output_tokens": 25}}
        if len(requests) > empty:
            if body["messages"][-1]["role"] == "tool":
                response["text"] = "done"
            else:
                params = store.dump({"name": "once.txt", "content": "hello"})
                response["tool_calls"] = [tool_call("one", "write", params)]
        return response

    resources.patch({"calls": budget})
    task = jobs.enqueue(
        {
            "session": jobs.session({})["id"],
            "input": "write",
            "client_request_id": store.uid(),
        }
    )
    with patch.object(gateway, "chat", chat):
        run = await jobs.execute(task["id"])
    success = empty == 1 and budget >= 3
    assert len(requests) == (3 if success else min(2, budget))
    assert run["usage"]["output_tokens"] == len(requests) * 25
    assert len(run["artifacts"]) == run["metrics"]["tool_executions"] == int(success)
    if len(requests) > 1:
        assert requests[1]["temperature"] == 0
    if success:
        assert run["text"] == "done" and run["status"] == "succeeded"
    else:
        assert run["status"] == "failed" and "未返回" in run["error"]


async def search_history():
    model = gateway.configure(
        {
            "provider": "local",
            "model": "qwen2.5:1.5b",
            "name": "Local",
            "url": "http://host.docker.internal:11434/v1",
            "tools": True,
        }
    )
    resources.patch(
        {
            "model": model["id"],
            "tools": ["search"],
            "tavily_key": "test-no-network",
            "policy": "auto",
        }
    )
    topic = "英雄联盟s16的冠军是那只战队"
    calls = []

    async def search(cfg, query):
        calls.append(query)
        return {
            "provider": "tavily",
            "query": query,
            "results": [
                {
                    "title": "测试赛事资料",
                    "url": "https://example.org/test",
                    "snippet": "英雄联盟 S16 全球总决赛的冠军是星河队，总决赛 FMVP 为选手蓝松。",
                }
            ],
        }

    session = jobs.session({})

    async def run(q, explicit=True):
        lookup = {"name": "search", "args": {"query": q}} if explicit else None
        r = jobs.enqueue(
            {
                "session": session["id"],
                "input": q,
                "lookup": lookup,
                "client_request_id": store.uid(),
            }
        )
        out = await jobs.execute(r["id"])
        assert out["status"] == "succeeded", out["error"]
        print(
            out["id"],
            q,
            out["text"][:90],
            out["metrics"]["tool_executions"],
            flush=True,
        )
        return out

    # Keep local decoding reproducible while exercising the real model and prompt.
    def settings():
        return {**store.settings(), "params": {"temperature": 0}}

    with (
        patch.object(tools, "search", search),
        patch.object(jobs, "settings", settings),
    ):
        await run(topic)
        second = await run("谁是fmvp", False)
        start = next(
            jobs.payload(e)["request"]
            for e in jobs.trace(second["id"])
            if e["type"] == "model.started"
        )
        assert start["temperature"] == 0
        assert "蓝松" in start["messages"][-1]["content"] and not start.get("tools")
        assert len(calls) == 1 and second["metrics"]["tool_executions"] == 0
        third = await run("谁是fmvp")
        assert (
            third["tool_log"][0]["action"] == "reused"
            and third["metrics"]["tool_executions"] == 0
        )
        assert len(calls) == 1
        assert "蓝松" in second["text"] and "蓝松" in third["text"]
        await run("决赛比分呢")
        assert calls == [topic, topic + " — 决赛比分呢"], calls
        assert not tools.search_context([], "谁是fmvp")
        assert not tools.search_context(
            store.load(second["snapshot"], "snapshots")["history"], "杭州旅游攻略"
        )
        hidden = jobs.snapshot(
            dict(
                session, excluded_tools=[m["run"] for m in jobs.messages(session["id"])]
            ),
            {"input": "谁是fmvp"},
            store.get("project", "home"),
        )
        assert not tools.search_context(hidden["history"], "谁是fmvp")
        print("PASS context carryover, reuse, enriched query, isolation")


async def tool_checks():
    await filenames()
    await tavily()
    runtime.connect()
    try:
        workspace.seed(runtime.image)
        await search_history()
        model = gateway.configure(
            {
                "name": "QA",
                "provider": "local",
                "model": "qa",
                "url": "http://localhost",
                "tools": True,
            }
        )
        resources.patch({"model": model["id"], "policy": "auto", "tools": ["write"]})
        await check(1, 3)
        await check(2, 3)
        await check(1, 1)
        print(
            "PASS empty tool retry, usage, single write, budget and persistent failure"
        )
    finally:
        runtime.clear_owned()


client = docker.from_env()
cfg = state["settings"]
label = "harnesslab.installation=" + cfg["installation"]


def owned():
    # The idle reaper can remove a listed container before Docker inspects it.
    return client.containers.list(
        all=True, filters={"label": label}, ignore_removed=True
    )


def until(f, timeout=20):
    for _ in range(timeout * 10):
        if f():
            return
        time.sleep(0.1)
    raise TimeoutError([c.name for c in owned()])


def mib(c):
    mem = c.stats(stream=False, one_shot=True)["memory_stats"]
    return round(
        (mem.get("usage", 0) - mem.get("stats", {}).get("inactive_file", 0)) / 1024**2,
        2,
    )


app = client.containers.get(os.getenv("HOSTNAME"))


def isolation():
    api("settings", {"idle": 3, "timeout": 15}, "PATCH")
    h = create()
    code = """import asyncio, pathlib
async def run(ctx):
    p=pathlib.Path('/work/same.txt')
    p.write_text(ctx.input)
    await asyncio.sleep(3)
    return p.read_text()
"""
    v = commit(h, code)
    ds = api("datasets", {"name": "隔离"})
    api(
        "datasets/" + ds["id"] + "/import", {"text": '{"input":"lab"}', "confirm": True}
    )
    s = api("sessions", {"version": v})
    until(lambda: not owned())
    print("idle app MiB", mib(app))
    r = send(s, "chat")
    t = api(h + "test", {"input": "studio", "client_request_id": "test"})
    ex = api("experiments", {"dataset": ds["id"], "baseline": v, "repeats": 2})
    path = "experiments/" + ex["id"]
    until(lambda: len(owned()) >= 3)
    stats = {}
    for c in owned():
        host = c.attrs["HostConfig"]
        role = c.labels["harnesslab.role"]
        assert (
            host["NetworkMode"] == "none"
            and host["ReadonlyRootfs"]
            and not host["Privileged"]
        )
        assert (
            host["PidsLimit"] == cfg["pids"]
            and host["Memory"] == cfg["memory"] * 1024**2
            and host["NanoCpus"] == cfg["cpu"] * 10**9
        )
        assert c.attrs["Config"]["User"] == "10001:10001"
        assert all(x["Type"] == "tmpfs" for x in c.attrs["Mounts"])
        env = c.attrs["Config"]["Env"]
        print(role, "env names", [x.split("=", 1)[0] for x in env])
        image_env = c.image.attrs["Config"]["Env"]
        assert set(env) == set(image_env)
        assert all(
            "HARNESSLAB_MODEL_KEY" not in x
            and "API_KEY" not in x
            and "qa-only-secret-marker" not in x
            for x in env
        )
        stats[role] = [c.short_id, 0]
    assert set(stats) == {"chat", "studio", "lab"}, stats
    for _ in range(6):
        for c in owned():
            role = c.labels["harnesslab.role"]
            stats[role][1] = max(stats[role][1], mib(c))
        time.sleep(0.2)
    print("A21 A23 A24", stats, "app MiB", mib(app))
    api(path + "/cancel", {})
    until(lambda: api(path)["status"] == "cancelled")
    assert wait(r)["text"] == "chat" and wait(t)["text"] == "studio"
    assert api(path + "/retry", {})["count"] == 2
    until(lambda: api(path)["status"] == "completed")
    results = api(path)
    assert len(results["items"]) == 2 and all(
        i["attempt"] == 2 and i["text"] == "lab" for i in results["items"]
    ), results
    until(lambda: not owned())
    print("After batch", len(owned()), "app MiB", mib(app))
    x = wait(send(api("sessions", {}), "/unknown"))
    assert x["usage"]["input_tokens"] is None
    api("settings", {"timeout": 2}, "PATCH")
    x = wait(send(s, "timeout"))
    assert x["status"] == "timed_out", x
    until(lambda: not owned())
    print("PASS timeout, cleanup, retries")


if __name__ == "__main__":
    if os.environ["DATA_PATH"].endswith("/real"):
        asyncio.run(tool_checks())
    else:
        try:
            isolation()
        finally:
            api("settings", cfg, "PATCH")
