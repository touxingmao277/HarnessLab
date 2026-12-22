"""Native wire formats. Translate only the messages chosen by the Harness."""

import json
import re
from urllib.parse import quote

import httpx
from store import dump, omit, require, uid


def convert(body, claude):
    messages = []
    system = []
    names = {}
    for m in body["messages"]:
        content = m.get("content") or ""
        if m["role"] == "system":
            require(isinstance(content, str), "系统指令必须是文本")
            system.append(content)
            continue
        parts = []
        if m["role"] == "tool":
            key = m["tool_call_id"]
            parts.append(
                dict(type="tool_result", tool_use_id=key, content=content)
                if claude
                else dict(
                    functionResponse=dict(name=names[key], response={"result": content})
                )
            )
        else:
            if isinstance(content, str):
                content = [dict(type="text", text=content)]
            for block in content:
                if block["type"] == "text":
                    if block["text"]:
                        parts.append(block if claude else {"text": block["text"]})
                else:
                    match = re.fullmatch(
                        r"data:(image/[-\w+]+);base64,(.+)", block["image_url"]["url"]
                    )
                    require(match, "原生适配器只接受数据图片")
                    mime, data = match.groups()
                    parts.append(
                        dict(
                            type="image",
                            source=dict(type="base64", media_type=mime, data=data),
                        )
                        if claude
                        else dict(inlineData=dict(mimeType=mime, data=data))
                    )
            for call in m.get("tool_calls", []):
                fn = call["function"]
                names[call["id"]] = fn["name"]
                args = json.loads(fn["arguments"])
                parts.append(
                    dict(type="tool_use", id=call["id"], name=fn["name"], input=args)
                    if claude
                    else dict(functionCall=dict(name=fn["name"], args=args))
                )
        role = "user"
        if m["role"] == "assistant":
            role = "assistant" if claude else "model"
        field = "content" if claude else "parts"
        if messages and messages[-1]["role"] == role:
            messages[-1][field].extend(parts)
        else:
            messages.append({"role": role, field: parts})
    params = omit(body, "messages", "tools", "model", "stream")
    tools = [x["function"] for x in body.get("tools", [])]
    if claude:
        params.setdefault("max_tokens", 4096)
        payload = dict(
            params, model=body["model"], stream=body["stream"], messages=messages
        )
        if system:
            payload["system"] = "\n".join(system)
        if tools:
            payload["tools"] = [
                dict(
                    name=t["name"],
                    description=t.get("description", ""),
                    input_schema=t["parameters"],
                )
                for t in tools
            ]
    else:
        mapping = {
            "max_tokens": "maxOutputTokens",
            "top_p": "topP",
            "stop": "stopSequences",
            "top_k": "topK",
        }
        payload = dict(
            contents=messages,
            generationConfig={mapping.get(k, k): v for k, v in params.items()},
        )
        if system:
            payload["systemInstruction"] = dict(parts=[dict(text="\n".join(system))])
        if tools:
            payload["tools"] = [dict(functionDeclarations=tools)]
    return payload


async def response_parts(response, stream, *, stop_at_done=True):
    if not stream:
        yield json.loads(await response.aread())
        return
    async for line in response.aiter_lines():
        if line.startswith("data:"):
            data = line[5:].strip()
            if data != "[DONE]":
                yield json.loads(data)
            elif stop_at_done:
                return


class TemporaryError(RuntimeError):
    pass


def wire_body(model, body):
    if model["provider"] in ("claude", "gemini"):
        return convert(body, model["provider"] == "claude")
    return body


def endpoint(m, key, stream):
    url = m["url"].rstrip("/")
    if m["provider"] == "claude":
        return url + "/messages", {"x-api-key": key, "anthropic-version": "2023-06-01"}
    if m["provider"] == "gemini":
        method = "streamGenerateContent?alt=sse" if stream else "generateContent"
        return f"{url}/models/{quote(m['model'], safe='')}:{method}", {
            "x-goog-api-key": key
        }
    return url + "/chat/completions", {"Authorization": "Bearer " + key} if key else {}


async def complete(m, wire, stream, write, key, timeout):
    url, headers = endpoint(m, key, stream)
    provider = m["provider"]
    native = provider in ("claude", "gemini")
    limits = 60 if native else httpx.Timeout(timeout, connect=min(timeout, 12))
    async with httpx.AsyncClient(timeout=limits, trust_env=False) as client:
        async with client.stream("POST", url, headers=headers, json=wire) as response:
            if not response.is_success:
                code = response.status_code
                if native:
                    raise RuntimeError(
                        f"{provider} HTTP {code}，请检查密钥、模型和地址"
                    )
                if code in (429, 502, 503, 504):
                    raise TemporaryError(f"模型 HTTP {code}")
                reason = (await response.aread()).decode(errors="replace")[:600]
                raise RuntimeError(
                    f"模型 HTTP {code} "
                    + (reason.replace(key, "••••") if key else reason)
                )
            parts = response_parts(response, stream, stop_at_done=not native)
            return await collect(provider, parts, stream, write, key)


def tool_call(id="", name="", arguments=""):
    return dict(type="function", id=id, function=dict(name=name, arguments=arguments))


async def collect(provider, parts, stream, write, key):
    calls, chunks, usage = {}, [], {}
    finish = actual = None
    native = provider in ("claude", "gemini")
    async for part in parts:
        if native:
            require("error" not in part, "模型端报告错误")
            actual = (
                part.get("modelVersion")
                or part.get("model")
                or part.get("message", {}).get("model")
                or actual
            )
        else:
            actual = part.get("model") or actual
            if part.get("error"):
                message = str(part["error"])
                raise RuntimeError(
                    (message.replace(key, "••••") if key else message)[:600]
                )
        if provider == "claude":
            message = part.get("message", {})
            usage.update(message.get("usage", {}))
            usage.update(part.get("usage", {}))
            delta = part.get("delta", {})
            finish = part.get("stop_reason") or delta.get("stop_reason") or finish
            blocks = part.get("content", []) or [part.get("content_block", delta)]
        elif provider == "gemini":
            if meta := part.get("usageMetadata"):
                usage = dict(
                    input_tokens=meta.get("promptTokenCount"),
                    output_tokens=meta.get("candidatesTokenCount"),
                    total_tokens=meta.get("totalTokenCount"),
                )
            choice = (part.get("candidates") or [{}])[0]
            finish = choice.get("finishReason") or finish
            blocks = choice.get("content", {}).get("parts", [])
        else:
            if meta := part.get("usage"):
                usage = meta
            if not part.get("choices"):
                continue
            choice = part["choices"][0]
            finish = choice.get("finish_reason") or finish
            delta = choice.get("delta") or choice.get("message", {})
            blocks = [{"text": delta.get("content")}]
            for i, tc in enumerate(delta.get("tool_calls", [])):
                target = calls.setdefault(tc.get("index", i), tool_call())
                target["id"] += tc.get("id") or ""
                for field in ("name", "arguments"):
                    target["function"][field] += (tc.get("function") or {}).get(
                        field
                    ) or ""
        for i, block in enumerate(blocks):
            if block.get("text") and not block.get("thought"):
                chunks.append(block["text"])
                write(block["text"])
            index = part.get("index", i)
            tc = block if block.get("type") == "tool_use" else block.get("functionCall")
            if tc:
                args = tc.get("input") or tc.get("args") or {}
                partial = stream and provider == "claude" and not args
                calls[index] = tool_call(
                    tc.get("id") or uid(), tc["name"], "" if partial else dump(args)
                )
            if "partial_json" in block:
                calls[index]["function"]["arguments"] += block["partial_json"]
    require(finish, "模型响应提前结束" if native else "模型响应提前断开")
    if native:
        for call in calls.values():
            if not call["function"]["arguments"]:
                call["function"]["arguments"] = "{}"
        if provider == "claude" and usage.get("input_tokens") is not None:
            usage["input_tokens"] += usage.get(
                "cache_creation_input_tokens", 0
            ) + usage.get("cache_read_input_tokens", 0)
    else:
        usage = dict(
            input_tokens=usage.get("prompt_tokens"),
            output_tokens=usage.get("completion_tokens"),
            total_tokens=usage.get("total_tokens"),
        )
    return dict(
        text="".join(chunks),
        model=actual,
        tool_calls=list(calls.values()),
        finish_reason=finish,
        usage=usage,
    )
