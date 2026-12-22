import asyncio
import importlib
import inspect
import os
import sys
import traceback

from harness_sdk import Channel, Context, Reply


async def execute(ch):
    p = ch.start["payload"]
    sys.path.insert(0, os.getcwd())
    module, entry = p["entry"].split(":")
    fn = getattr(importlib.import_module(module), entry)
    ctx = Context(ch, p)
    if p.get("evaluation"):
        args = [p["case"], p["result"]]
        value = (
            fn(*args, ctx) if len(inspect.signature(fn).parameters) == 3 else fn(*args)
        )
        return await value if inspect.isawaitable(value) else value
    if not inspect.iscoroutinefunction(fn):
        raise TypeError("入口必须为 async def run(ctx)")
    result = await fn(ctx)
    if isinstance(result, Reply):
        result = result.text
    if isinstance(result, str):
        result = {"text": result}
    if not isinstance(result, dict) or not isinstance(result.get("text"), str):
        raise TypeError("请返回字符串、模型回复或含 text 的字典")
    result["state"] = getattr(ctx.session, "state", {})
    return result


async def main():
    ch = Channel()
    ch.task = asyncio.create_task(execute(ch))
    task = asyncio.create_task(ch.listen())
    try:
        ch.send("done", await ch.task)
    except Exception:
        ch.send("error", traceback.format_exc())
    finally:
        task.cancel()


asyncio.run(main())
