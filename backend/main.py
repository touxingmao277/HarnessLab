import asyncio
import contextlib
import re
import secrets

import gateway
import jobs
import lab
import resources
import runtime
import studio
import workspace
from fastapi import FastAPI, HTTPException, Request, WebSocket
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from store import dump, get, listing, omit, redact, rows, save, settings, uid

token = secrets.token_urlsafe(32)


@contextlib.asynccontextmanager
async def lifespan(app):
    await asyncio.to_thread(runtime.connect)
    await asyncio.to_thread(workspace.seed, runtime.image or runtime.IMAGE)
    for approval in listing("approval", statuses=["pending"]):
        save("approval", approval, status="expired")
    for run in listing("run", statuses=jobs.ACTIVE):
        jobs.interrupt(run["id"])
    lab.seed()
    for item in listing("item", statuses=["running", "evaluating"]):
        lab.interrupt_item(item, "interrupted")
        lab.conclude(item["owner"])
    workers = [asyncio.create_task(jobs.worker()) for _ in range(3)] + [
        asyncio.create_task(jobs.cleanup()),
        asyncio.create_task(lab.scheduler()),
    ]
    yield
    workers.extend(list(lab.running.values()))
    for task in workers:
        task.cancel()
    await asyncio.gather(*workers, return_exceptions=True)
    await asyncio.to_thread(runtime.clear_owned)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None)


def allowed(headers):
    host = headers.get("host", "")
    return (
        re.fullmatch(r"(localhost|127\.0\.0\.1)(:\d+)?", host)
        and headers.get("origin", "http://" + host) == "http://" + host
    )


def problem(code, message):
    return JSONResponse(
        dict(
            code=code,
            message=redact(message),
            request_id=uid(),
            retryable=code >= 500,
            details={},
        ),
        status_code=code,
    )


@app.middleware("http")
async def local(request, call_next):
    if not allowed(request.headers) or (
        request.method != "GET"
        and not secrets.compare_digest(request.headers.get("x-local-token", ""), token)
    ):
        return problem(403, "请从 localhost 页面刷新重试")
    try:
        r = await call_next(request)
    except Exception as exc:
        return problem(400, str(exc) or type(exc).__name__)
    r.headers.update(
        {
            "X-Content-Type-Options": "nosniff",
            "Cross-Origin-Resource-Policy": "same-origin",
            "X-Frame-Options": "DENY",
            "Cache-Control": "no-store",
        }
    )
    return r


@app.exception_handler(HTTPException)
async def http_error(req, e):
    return problem(e.status_code, e.detail)


@app.exception_handler(RequestValidationError)
async def validation(req, e):
    return problem(422, "输入字段不符合要求")


@app.get("/api/health")
def health():
    return dict(ok=not runtime.error, **runtime.status())


@app.get("/api/state")
def state():
    harnesses = listing("harness")
    active = {h["id"]: h["name"] for h in harnesses}
    return dict(
        token=token,
        settings=settings(),
        runtime=runtime.status(),
        models=[gateway.public(m) for m in listing("model")],
        projects=listing("project"),
        sessions=[
            omit(s, "assets", "state", "excluded_tools")
            for s in listing("session")
            if s["mode"] == "chat"
        ],
        versions=[
            dict(v, name=active[v["owner"]])
            for v in listing("version")
            if not v["draft"] and v["owner"] in active
        ],
        harnesses=harnesses,
    )


app.post("/api/models")(gateway.configure)
app.get("/api/sessions/{id}/messages")(jobs.messages)
app.get("/api/runs/{id}/trace")(jobs.trace)


@app.post("/api/models/{id}/test")
async def test(id: str):
    return await gateway.chat(
        get("model", id),
        dict(messages=[dict(role="user", content="你好")], stream=False),
        lambda t: None,
        settings()["timeout"],
    )


@app.post("/api/sessions")
def create(d: dict):
    return jobs.session(d)


@app.get("/api/search")
def search(q: str):
    if not q.strip():
        return []
    hits = rows(
        """select distinct m.session from messages m join records s on s.kind='session' and m.session=s.id
                  where instr(lower(m.content),lower(?))>0 and json_extract(s.body,'$.mode')='chat' """,
        (q.strip(),),
    )
    return [x["session"] for x in hits]


@app.post("/api/runs", status_code=202)
async def run(d: dict):
    return jobs.enqueue(d)


@app.get("/api/runs/{id}")
def details(id: str):
    return get("run", id)


@app.post("/api/runs/{id}/cancel")
async def cancel(id: str):
    return jobs.cancel(id)


STREAM_PAYLOADS = {
    "message.delta",
    "tool.requested",
    "approval.required",
    "tool.completed",
    "tool.denied",
    "tool.failed",
    "approval.resolved",
    "error",
}


@app.get("/api/runs/{id}/events")
async def events(request: Request, id: str, after: int = 0):
    async def stream(seq):
        while True:
            r = get("run", id)
            items = jobs.trace(id, seq)
            for item in items:
                seq = item["seq"]
                item["payload"] = (
                    jobs.payload(item) if item["type"] in STREAM_PAYLOADS else {}
                )
                yield f"id: {seq}\ndata: {dump(item)}\n\n"
            if len(items) < 100:
                if r["status"] not in jobs.ACTIVE:
                    return
                await asyncio.sleep(0.09)

    return StreamingResponse(
        stream(max(after, int(request.headers.get("last-event-id", "0")))),
        media_type="text/event-stream",
    )


app.include_router(studio.router)
app.include_router(lab.router)


@app.websocket("/api/harnesses/{h}/terminal")
async def shell(ws: WebSocket, h: str):
    await studio.terminal(ws, h, token, allowed)


app.include_router(resources.router)
app.mount("/", StaticFiles(directory="static", html=True), name="static")
