"""HarnessLab SDK v1. Runs inside the runner only."""

import asyncio
import contextvars
import json
import os
import sys
import time
import uuid
from contextlib import contextmanager
from types import SimpleNamespace

span = contextvars.ContextVar("span", default=None)


def unique():
    return uuid.uuid4().hex


class Channel:
    def __init__(self):
        self.out = os.fdopen(os.dup(1), "w", encoding="utf8")
        os.dup2(2, 1)
        self.pending = {}
        self.start = json.loads(sys.stdin.buffer.readline())
        self.run = self.start["run_id"]

    def send(self, kind, payload, request_id=None):
        print(
            json.dumps(
                dict(
                    protocol_version=1,
                    kind=kind,
                    run_id=self.run,
                    request_id=request_id or unique(),
                    payload=payload,
                ),
                ensure_ascii=False,
                allow_nan=False,
            ),
            file=self.out,
            flush=True,
        )

    async def listen(self):
        reader = asyncio.StreamReader(limit=8388608)
        await asyncio.get_running_loop().connect_read_pipe(
            lambda: asyncio.StreamReaderProtocol(reader), sys.stdin.buffer
        )
        while line := await reader.readline():
            frame = json.loads(line)
            if frame["kind"] == "cancel":
                self.task.cancel()
                return
            future = self.pending.get(frame["request_id"])
            if future and not future.done():
                if frame["kind"] == "error":
                    future.set_exception(RuntimeError(frame["payload"]))
                else:
                    future.set_result(frame["payload"])

    async def call(self, op, **kw):
        rid = unique()
        self.pending[rid] = asyncio.get_running_loop().create_future()
        try:
            self.send("request", dict(op=op, parent=span.get(), **kw), rid)
            return await self.pending[rid]
        finally:
            self.pending.pop(rid, None)


class Model:
    def __init__(self, ch, alias):
        self.ch, self.alias = ch, alias

    async def chat(self, messages, stream=False, **params):
        value = await self.ch.call(
            "model", alias=self.alias, messages=messages, stream=stream, params=params
        )
        return Reply(**value)


class Reply(SimpleNamespace):
    pass


class Models:
    def __init__(self, ch):
        self.ch = ch

    def __getitem__(self, alias):
        return Model(self.ch, alias)


class Context:
    def __init__(self, ch, p):
        self._ch = ch
        self.input = p.get("input", "")
        self.attachments = p.get("attachments", [])
        self.project = SimpleNamespace(**p.get("project", {}))
        self.session = SimpleNamespace(**p.get("session", {}))
        self.skills = p.get("skills", [])
        self.models = Models(ch)
        self.llm = self.models[None]
        self.history = SimpleNamespace(
            get=lambda limit=None: ch.call("history", limit=limit)
        )
        self.tools = SimpleNamespace(
            list=lambda: ch.call("tools"),
            call=lambda name, params=None, **kw: ch.call(
                "tool", name=name, args=params or kw
            ),
        )
        self.memory = SimpleNamespace(
            search=lambda query="", scope="session": ch.call(
                "search", scope=scope, query=query
            ),
            write=lambda key, value, scope="session": ch.call(
                "memory", scope=scope, key=key, value=value
            ),
        )
        self.files = SimpleNamespace(
            list=lambda: ch.call("files"),
            read=lambda name: ch.call("file", name=name),
            write=lambda name, content: ch.call("artifact", name=name, content=content),
        )
        self.metrics = SimpleNamespace(
            record=lambda key, value, unit=None: self.emit(
                "metric.recorded", dict(key=key, value=value, unit=unit)
            )
        )
        self.events = SimpleNamespace(emit=self.emit)
        self.log = lambda message, **fields: self.emit(
            "log", dict(message=message, **fields)
        )

    def emit(self, name, data=None, **kw):
        self._ch.send(
            "event",
            dict(
                type=name, payload=data if data is not None else kw, parent=span.get()
            ),
        )

    @contextmanager
    def trace(self, name):
        key = unique()
        start = time.monotonic()
        self.emit("span.started", dict(name=name, span_id=key))
        token = span.set(key)
        try:
            yield
        finally:
            span.reset(token)
            self.emit(
                "span.ended",
                dict(
                    name=name,
                    span_id=key,
                    duration_ms=round((time.monotonic() - start) * 1000),
                    status="failed" if sys.exc_info()[0] else "ok",
                ),
            )
