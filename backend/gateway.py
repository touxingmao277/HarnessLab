import asyncio
import os
import re

import httpx
from adapters import complete, tool_call, wire_body
from store import (
    ROOT,
    atomic_write,
    dump,
    get,
    listing,
    omit,
    pick,
    require,
    save,
    settings,
    uid,
    valid_endpoint,
)


def freeze(model="", cfg=None):
    cfg = cfg or settings()
    bundle = dict(
        default=model or cfg["model"],
        aliases=cfg["aliases"],
        models={m["id"]: m for m in listing("model")},
    )
    for name in [*cfg["aliases"], None]:
        resolve(bundle, name)
    return bundle


def resolve(bundle, alias):
    name = alias or bundle["default"]
    seen = set()
    while name in bundle["aliases"]:
        require(name not in seen, "模型别名循环引用")
        seen.add(name)
        name = bundle["aliases"][name]
    require(name in bundle["models"], "模型或别名不存在，请检查设置")
    return bundle["models"][name]


def secret(m):
    if m.get("env"):
        key = os.getenv("HARNESSLAB_MODEL_KEY", "")
        require(key, "未设置 HARNESSLAB_MODEL_KEY，请检查模型配置")
        return key
    if m.get("credential"):
        path = ROOT / "config" / m["credential"]
        require(path.is_file(), "该模型凭据已移除，请重新选择连接")
        return path.read_text()
    return ""


def public(m):
    masked = "••••••" if m.get("credential") or m.get("env") else ""
    return dict(omit(m, "credential"), masked=masked)


def revoke(ref):
    if ref and re.fullmatch("[a-f0-9]{24}", ref):
        (ROOT / "config" / ref).unlink(missing_ok=True)


def configure(d: dict):
    m = get("model", d["id"]) if d.get("id") else {"id": uid()}
    require(m["id"] != "fixture", "内置测试模型不可修改")
    require(
        d.get("provider") in ("openai", "local", "custom", "claude", "gemini")
        and d.get("model")
        and d.get("name"),
        "请填写名称、协议和模型 ID",
    )
    for key in ("input_price", "output_price"):
        require(
            d.get(key) is None or type(d[key]) in (int, float) and d[key] >= 0,
            "费率无效",
        )
    require(valid_endpoint(d["url"]), "请填写有效的 Base URL")
    previous = m.get("credential")
    require(
        not (d.get("key") and (d.get("clear") or d.get("env"))), "请仅选择一种凭据来源"
    )
    if d.get("key"):
        ref = uid()
        atomic_write(ROOT / "config" / ref, d["key"], private=True)
        m["credential"] = ref
    elif d.get("clear"):
        m.pop("credential", None)
    else:
        require(
            not m.get("credential") or m["url"] == d["url"],
            "地址变更请重新输入凭据或明确清除",
        )
    fields = pick(
        d,
        "url name model tools vision stream_usage env input_price output_price currency provider",
    )
    result = public(save("model", m, **fields))
    if previous and previous != m.get("credential"):
        revoke(previous)
    return result


async def fixture(body, write):
    messages = body["messages"]
    last = messages[-1]
    text = str(last.get("content", ""))
    calls = []
    if text == "/timeout":
        await asyncio.sleep(600)
    if last["role"] == "tool":
        answer = "工具结果 · " + text
    elif text.startswith("/tool ") and body.get("tools"):
        _, name, args = text.split(" ", 2)
        calls = [tool_call("tool_" + uid(), name, args)]
        answer = ""
    elif "代号" in text and ("什么" in text or "？" in text):
        answer = "青松" if "青松" in dump(messages) else "没有找到项目代号。"
    elif text == "你好":
        answer = "你好！我是 HarnessLab 的测试模型。"
    else:
        answer = "测试回复 · " + text[:1024]
    for i in range(0, len(answer), 4):
        await asyncio.sleep(0.4 if text.startswith("/slow") else 0.045)
        write(answer[i : i + 4])
        if text == "/disconnect":
            raise ConnectionError("测试连接中断")
    return dict(
        text=answer,
        tool_calls=calls,
        finish_reason="tool_calls" if calls else "stop",
        usage_source="unknown" if text == "/unknown" else "estimated",
        estimate_method="fixture_characters",
        usage={}
        if text == "/unknown"
        else dict(input_tokens=len(dump(messages)), output_tokens=len(answer)),
    )


async def chat(m, body, write, timeout=120, *, wire=None):
    require(not body.get("tools") or m.get("tools"), "该模型未启用工具能力")
    require(
        m.get("vision")
        or not any(
            isinstance(x.get("content"), list)
            and any(a.get("type") == "image_url" for a in x["content"])
            for x in body["messages"]
        ),
        "该模型不支持图片",
    )
    body["model"] = m["model"]
    if m["provider"] == "fixture":
        return await fixture(body, write)
    try:
        if wire is None:
            wire = wire_body(m, body)
        return await complete(m, wire, body["stream"], write, secret(m), timeout)
    except httpx.ReadTimeout as exc:
        raise RuntimeError(
            "等待模型响应超时，请检查模型加载、可用内存和运行时限"
        ) from exc
