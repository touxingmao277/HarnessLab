async def run(ctx):
    # 只发送本轮输入。需要多轮历史和工具选择时使用 Default。
    messages = [{"role": "user", "content": ctx.input}]
    return await ctx.llm.chat(messages, stream=True)
