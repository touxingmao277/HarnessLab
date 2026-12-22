import json

from context_builder import build


def tool_content(name, result):
    # 结构化结果优先。任意服务的字段名均可保留，完整原文见 Trace。
    if name.startswith("mcp_") and isinstance(result, dict) and not result.get("isError"):
        result = result.get("structuredContent") or result
        text = json.dumps(result, ensure_ascii=False)
        if len(text) > 6000:
            return json.dumps({"truncated": True, "preview": text[:6000]}, ensure_ascii=False)
    return json.dumps(result, ensure_ascii=False)


async def run(ctx):
    with ctx.trace("单 Agent"):
        messages = await build(ctx)
        tools = await ctx.tools.list()
        for step in range(6):
            with ctx.trace(f"第 {step + 1} 步"):
                response = await ctx.llm.chat(
                    messages, stream=True, **({"tools": tools} if tools else {})
                )
                if not response.tool_calls:
                    return response
                # 一次模型响应和所有工具结果共同进入下一次请求。
                messages.append(
                    dict(
                        role="assistant",
                        content=response.text,
                        tool_calls=response.tool_calls,
                    )
                )
                for call in response.tool_calls:
                    fn = call["function"]
                    result = await ctx.tools.call(
                        fn["name"], json.loads(fn["arguments"])
                    )
                    messages.append(
                        dict(
                            role="tool",
                            tool_call_id=call["id"],
                            content=tool_content(fn["name"], result),
                        )
                    )
                if len(json.dumps(messages, ensure_ascii=False)) > 64000:
                    raise ValueError("工具上下文超过预算，请缩小工具结果")
    raise RuntimeError("工具循环超过 6 步")
