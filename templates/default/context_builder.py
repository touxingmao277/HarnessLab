async def build(ctx):
    with ctx.trace("选择上下文"):
        history = await ctx.history.get()
        memory = [await ctx.memory.search(scope=s) for s in ("project", "session")]
        system = "\n".join(
            filter(
                None,
                [ctx.project.instructions, *ctx.skills, *[str(x) for x in memory if x]],
            )
        )
        messages = [{"role": "system", "content": system}] if system else []
        text = ctx.input
        images = []
        for asset in ctx.attachments:
            data = await ctx.files.read(asset["id"])
            if data.get("image"):
                images.append(
                    {"type": "image_url", "image_url": {"url": data["image"]}}
                )
            else:
                text += "\n" + asset["name"] + "\n" + data["text"]
        # 按整轮裁剪历史，保留原会话，字符计数不冒充模型 Token。
        budget = 32000 - len(text) - len(system)
        if budget < 0:
            raise ValueError("输入和文件超过 32000 字符，请缩短内容")
        ctx.metrics.record("before", len(str(history)), "chars")
        while history and len(str(history)) > budget:
            history = history[2:]
        ctx.metrics.record("after", len(str(history)), "chars")
        content = [{"type": "text", "text": text}, *images] if images else text
        return [*messages, *history, {"role": "user", "content": content}]
