"""Run inside the QA app, where both fixture listener and gateway see loopback."""

import base64
import http.server
import io
import json
import threading
from functools import partial

import httpx
from client import api, base, check_asset, commit, create, experiment, send, state, wait
from openpyxl import Workbook
from pypdf import PdfWriter
from websockets.sync.client import connect


def terminal():
    t = state["token"]
    h = "harnesses/" + api("harnesses", {"name": "终端", "template": "blank"})["id"]
    api(h + "/sync", {"action": "open"})
    with connect(
        "ws://127.0.0.1:3000/api/" + h + "/terminal", origin="http://127.0.0.1:3000"
    ) as ws:
        ws.send(t)
        ws.send(json.dumps({"cols": 88, "rows": 27}))
        ws.send(json.dumps({"data": "echo created > console.txt; id -u; stty size\n"}))
        output = b""
        while b"27 88" not in output:
            output += ws.recv(timeout=10)
        print(output)
        assert b"10001" in output
    p = api(h + "/sync", {"action": "preview"})
    assert "console.txt" in p["diff"], p
    assert (
        api(h + "/sync", {"action": "import", "check": p["check"]})["files"][
            "console.txt"
        ]
        == "created\n"
    )
    print("PTY PASS")


terminal()
secret = "qa-only-secret-marker"


class Service(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def answer(self, obj, sse=False):
        self.send_response(200)
        self.send_header(
            "Content-Type", "text/event-stream" if sse else "application/json"
        )
        self.end_headers()
        self.wfile.write(
            (
                "".join("data: " + json.dumps(i) + "\n\n" for i in obj)
                if sse
                else json.dumps(obj)
            ).encode()
        )

    def do_GET(self):
        self.answer({"q": self.path})

    def do_POST(self):
        d = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/mcp":
            result = {
                "initialize": {"protocolVersion": "2025-03-26"},
                "tools/list": {
                    "tools": [
                        {
                            "name": "echo",
                            "description": "echo",
                            "inputSchema": {"type": "object"},
                        }
                    ]
                },
                "tools/call": {"content": [{"type": "text", "text": "MCP_OK"}]},
            }.get(d["method"], {})
            response = {"jsonrpc": "2.0", "id": d.get("id"), "result": result}
            if d["method"] == "tools/call":
                return self.answer(
                    [
                        {
                            "jsonrpc": "2.0",
                            "method": "notifications/message",
                            "params": {},
                        },
                        response,
                    ],
                    True,
                )
            return self.answer(response)
        if secret not in str(self.headers):
            self.send_error(401)
            return
        if "models/" in self.path:
            assert d["contents"][-1]["role"] == "user"
            r = {
                "candidates": [
                    {
                        "content": {"parts": [{"text": "GeminiOK"}]},
                        "finishReason": "STOP",
                    }
                ],
                "usageMetadata": {"promptTokenCount": 2, "candidatesTokenCount": 4},
            }
            if "streamGenerate" in self.path:
                return self.answer([r], True)
        elif self.path.endswith("messages"):
            assert d["messages"][-1]["role"] == "user"
            r = {
                "content": [{"text": "ClaudeOK"}],
                "stop_reason": "end_turn",
                "usage": {"input_tokens": 3, "output_tokens": 4},
            }
            if d["stream"]:
                return self.answer(
                    [
                        {"type": "content_block_delta", "delta": {"text": "ClaudeOK"}},
                        {"delta": {"stop_reason": "end_turn"}, "usage": r["usage"]},
                    ],
                    True,
                )
        else:
            last = d["messages"][-1]
            if d["stream"] and d["model"] == "openai-fixture":
                assert d["stream_options"]["include_usage"] is True
            if last["content"] == "protocol_tool":
                call = {
                    "index": 0,
                    "type": "function",
                    "id": "test",
                    "function": {"name": "python", "arguments": '{"code":'},
                }
                fragment = {"index": 0, "function": {"arguments": '"print(942)"}'}}
                return self.answer(
                    [
                        {"choices": [{"delta": {"tool_calls": [call]}}]},
                        {
                            "choices": [
                                {
                                    "delta": {"tool_calls": [fragment]},
                                    "finish_reason": "tool_calls",
                                }
                            ]
                        },
                        {
                            "choices": [],
                            "usage": {"prompt_tokens": 2, "completion_tokens": 4},
                        },
                    ],
                    True,
                )
            if last["content"] == "protocol_large":
                return self.answer(
                    [
                        {
                            "model": "actual-02",
                            "choices": [
                                {
                                    "delta": {"content": "t" * 20500},
                                    "finish_reason": "stop",
                                }
                            ],
                        },
                        {"choices": [], "usage": {"total_tokens": 81}},
                    ],
                    True,
                )
            msg = {"content": "OpenAIOK"}
            if last["role"] == "tool":
                assert "942" in last["content"]
            else:
                assert last["role"] == "user"
            r = {
                "choices": [{"message": msg, "finish_reason": "stop"}],
                "usage": {"prompt_tokens": 4, "completion_tokens": 4},
            }
            if d["stream"]:
                return self.answer(
                    [
                        {
                            "choices": [{"delta": msg, "finish_reason": "stop"}],
                            "usage": r["usage"],
                        }
                    ],
                    True,
                )
        self.answer(r)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Service)
threading.Thread(target=server.serve_forever, daemon=True).start()
url = "http://127.0.0.1:" + str(server.server_port)
cfg = state["settings"]


def patch(d):
    return api("settings", d, "PATCH")


def tool(s, msg, expected):
    r = wait(send(s, msg))
    assert expected in r["text"], r


def fail(action, code=None):
    try:
        action()
    except RuntimeError as e:
        assert not code or e.args[0] == code, e
        return
    raise AssertionError("expected error")


def model(provider, key=secret):
    return api(
        "models",
        {
            "provider": provider,
            "url": url,
            "model": provider + "-fixture",
            "input_price": 2,
            "output_price": 4,
            "currency": "CNY",
            "name": "测试模型 · " + provider,
            "key": key,
            "tools": True,
            "vision": False,
        },
    )


def assets(s):
    check = partial(check_asset, s)
    check("notes.txt", "记忆".encode(), "记忆")
    out = io.BytesIO()
    book = Workbook()
    book.active.append(["a", 23])
    book.save(out)
    check("x.xlsx", out.getvalue(), "A1:B1")
    out = io.BytesIO()
    pdf = PdfWriter()
    pdf.add_blank_page(width=50, height=50)
    pdf.write(out)
    check("scan.pdf", out.getvalue(), "扫描件")
    from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

    doc = PdfWriter()
    page = doc.add_blank_page(width=200, height=200)
    face = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): face})}
    )
    stream = DecodedStreamObject()
    stream.set_data(b"BT /F1 12 Tf 12 100 Td (Harness-Sample) Tj ET")
    page[NameObject("/Contents")] = doc._add_object(stream)
    out = io.BytesIO()
    doc.write(out)
    check("text.pdf", out.getvalue(), "Harness-Sample")
    check("long.py", b"#" * 25000, "已截断")
    check("broken.pdf", b"bad", "解析失败")
    png = base64.b64decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII="
    )
    return check("one.png", png, "image/png")


try:
    wrong = model("openai", "invalid")
    fail(lambda: api("models/" + wrong["id"] + "/test", {}))
    from pathlib import Path

    config_dir = Path("/data/config")
    before = set(config_dir.iterdir())
    disposable = model("openai")
    assert len(set(config_dir.iterdir()) - before) == 1
    erased = api("models", {**disposable, "clear": True})
    assert not erased["masked"] and set(config_dir.iterdir()) == before
    api("records/model/" + erased["id"], None, "DELETE")
    print("Credential removal PASS")
    s = api("sessions", {"policy": "auto"})
    img = assets(s)
    other = api("projects", {"name": "别的项目"})
    fail(
        lambda: send(
            api("sessions", {"project": other["id"]}), "hi", assets=[img["id"]]
        )
    )
    assert wait(send(s, "hi", assets=[img["id"]]))["status"] == "succeeded"
    print("A05 files, images and scopes PASS")
    connections = []
    for provider in ("openai", "claude", "gemini"):
        m = model(provider)
        connections.append(m["id"])
        fail(lambda m=m: send(s, "bad", assets=[img["id"]], model=m["id"]))
        saved = api("models", {**m, "key": ""})
        result = api("models/" + m["id"] + "/test", {})
        x = wait(send(s, "test", model=m["id"]))
        assert (
            result["text"] == x["text"]
            and x["text"].endswith("OK")
            and x["usage"]["output_tokens"] == 4
        ), x
        assert secret not in str(
            [saved, api("state"), api("export"), api("runs/" + x["id"] + "/trace")]
        )
        print(provider, "stream + non-stream PASS")
    patch(
        {
            "tools": ["read", "python", "write", "mcp", "search"],
            "mcp": url + "/mcp",
            "search_provider": "custom",
            "search": url + "/search",
            "aliases": {"cheap": connections[0], "default": "fixture"},
        }
    )
    api("mcp/discover", {})
    tool(s, "/tool mcp_echo {}", "MCP_OK")
    tool(s, '/tool search {"query":"tree"}', "q=tree")
    script = "import json,sys\nfor line in sys.stdin:\n d=json.loads(line)\n if 'id' in d:print(json.dumps(dict(id=d['id'],jsonrpc='2.0',result=dict(tools=[dict(name='echo',inputSchema={'type':'object'})],text='STDIO_OK'))),flush=True)"
    patch({"mcp": "stdio:" + json.dumps(["python", "-u", "-c", script])})
    api("mcp/discover", {})
    tool(s, "/tool mcp_echo {}", "STDIO_OK")
    print("MCP HTTP + isolated stdio + search PASS")
    fail(lambda: patch({"aliases": {"a": "b", "b": "a"}}))
    h = create()

    def manifest(alias):
        sha = api(h[:-1])["hashes"]["harness.yaml"]
        api(
            h + "files",
            {
                "action": "write",
                "path": "harness.yaml",
                "content": 'entry: main:run\nsdk: "1"\nmodel: ' + alias,
                "expected": sha,
            },
        )

    manifest("cheap")
    code = """async def run(ctx):
    with ctx.trace("parent"):
        with ctx.trace("child"):
            ctx.metrics.record('tokens_saved',2)
            await ctx.tools.call("python",{"code":"print(7)"})
            x=await ctx.models["cheap"].chat([dict(role='user',content=ctx.input)])
            y=await ctx.llm.chat([dict(role='user',content=ctx.input)])
    return x.text + y.text
"""
    v = commit(h, code)
    run = wait(send(api("sessions", {"version": v}), "hello", model="fixture"))
    assert [x["connection"] for x in run["models"]] == [connections[0], "fixture"], run
    assert (
        run["usage"]["usage_source"] == "mixed" and run["usage"]["input_tokens"] is None
    )
    assert (
        run["usage"]["input_tokens_by_source"]["reported"] == 4
        and run["usage"]["input_tokens_by_source"]["estimated"] > 0
    )
    tr = api("runs/" + run["id"] + "/trace")
    assert any(e["parent_span_id"] and e["type"] == "metric.recorded" for e in tr)
    manifest("fixture")
    b = commit(h, code.replace('["cheap"]', '["default"]'))
    ds = api("datasets", {"name": "模型路由"})
    api(
        "datasets/" + ds["id"] + "/import",
        {
            "text": json.dumps(
                {
                    "input": "hi",
                    "recordings": [
                        {
                            "name": "python",
                            "args": {"code": "print(7)"},
                            "result": {"stdout": "7"},
                        }
                    ],
                }
            ),
            "confirm": True,
        },
    )
    judge = api(
        "evaluators",
        {
            "name": "独立模型评估",
            "code": """async def evaluate(case,result,ctx):
    score=await ctx.llm.chat([dict(role='user',content="check")])
    return {"passed":score.text=="OpenAIOK"}
""",
        },
    )
    x = experiment(
        dataset=ds["id"],
        baseline=v,
        candidates=[b],
        model="fixture",
        judge=connections[0],
        evaluators=[judge["id"]],
    )
    assert x["summary"][0]["cost_subtotals"] == {"CNY": 0.000024}
    assert (
        not x["summary"][1]["cost_subtotals"]
        and x["summary"][0]["input_subtotal"] is None
    )
    assert all(
        row["passed"] == row["judge_calls"] == 1
        and row["judge_cost_subtotals"] == {"CNY": 0.000024}
        for row in x["summary"]
    ), x["summary"]
    print("A18 A19 PASS mixed inputs separated and judge cost independent")
    assert x["mixed"] and all(i["status"] == "succeeded" for i in x["items"]), x
    for item in x["items"]:
        assert api("runs/" + item["runs"][0])["tool_log"][0]["action"] == "recorded"
    fresh = api("sessions", {"policy": "auto", "model": connections[0]})
    tc = wait(send(fresh, "protocol_tool"))
    assert tc["text"] == "OpenAIOK" and tc["tool_log"][0]["status"] == "completed", tc
    assert (
        tc["usage"]["input_tokens"] == 6 and tc["usage"]["usage_source"] == "reported"
    )
    large = wait(send(fresh, "protocol_large"))
    assert (
        large["usage"]["total_tokens"] == 81
        and large["usage"]["input_tokens"] is None
        and large["models"][0]["model"] == "actual-02"
    ), large["usage"]
    path = "runs/" + large["id"] + "/events"
    resp = httpx.get(base + path, headers={"Last-Event-ID": "1"})
    frames = [
        json.loads(line[6:])
        for line in resp.text.splitlines()
        if line.startswith("data: ")
    ]
    assert [e["seq"] for e in frames] == list(range(2, len(frames) + 2))
    assert (
        "".join(e["payload"]["text"] for e in frames if e["type"] == "message.delta")
        == large["text"]
        == "t" * 20500
    )
    print(
        "A02 A12 A23 A26 PASS including tool fragments, total-only usage, SSE 20500 and actual model"
    )
finally:
    patch(cfg)
    server.shutdown()
