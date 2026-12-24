const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { LAB_URL: url, DATA_PATH: root, QA_DIR } = process.env;
const real = process.env.LIVE_OLLAMA === "1";
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(QA_DIR, /^\.\/\.cache\/tests\/[a-f0-9]{8}$/);
assert.equal(root, QA_DIR + (real ? "/real" : "/base"));

async function scenario(browser, check) {
  const context = await browser.newContext({
    viewport: { width: 1550, height: 940 },
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors = [];
  page.setDefaultTimeout(real ? 90000 : 18000);
  page.on("pageerror", (e) => {
    if (check !== editor || !/Failed to fetch/.test(e.message)) errors.push(e.message);
  });
  page.on("dialog", async (d) => {
    errors.push("native " + d.type());
    await d.dismiss();
  });
  const btn = (name, scope = page) =>
    scope.getByRole("button", { name, exact: true }).first();
  const shot = (name) =>
    page.screenshot({
      path: path.join(QA_DIR, (real ? "real-" : "base-") + name + ".png"),
    });
  let token;
  async function api(path, data, method = data ? "POST" : "GET") {
    const res = await page.request.fetch(url + "/api/" + path, {
      method,
      data,
      headers: { "X-Local-Token": token || "" },
    });
    assert.ok(res.ok(), await res.text());
    return res.json();
  }

  try {
    assert.equal((await api("storage")).directory, root);
    const state = await api("state");
    token = state.token;
    if (real)
      assert(
        state.models.some(
          (m) =>
            m.id === state.settings.model &&
            m.provider === "local" &&
            m.model === "qwen2.5:1.5b",
        ),
      );
    await check({ page, context, btn, shot, api, state, errors });
    assert.deepEqual(errors, []);
  } catch (error) {
    await shot(check.name + "-error").catch(() => {});
    console.error(check.name, errors);
    throw error;
  } finally {
    await context.close();
  }
}

async function chat({ page, btn: button, shot, errors: logs }) {
  const requests = [];
  page.on("response", (r) => {
    if (r.status() >= 400) logs.push(r.status() + " " + r.url());
  });
  page.on("request", (r) => requests.push(r.url()));
  await page.goto(url);
  await page.getByText("今天想探索什么？").waitFor();
  await shot("chat");
  assert(!requests.some((x) => /Editor-|Terminal-|editor.worker/.test(x)));
  const box = page.locator(".page:visible .composer textarea");
  await box.fill("/slow 页面恢复与重新连接");
  await box.press("Enter");
  await button("停止").waitFor();
  await page.reload();
  await page
    .locator(".answer .markdown")
    .getByText("测试回复 · /slow 页面恢复与重新连接", { exact: true })
    .waitFor();
  if (!(await button("Trace").count())) await button("开发者模式").click();
  await button("Trace").click();
  await page.getByText("执行步骤").waitFor();
  await shot("trace");
  const trace = page.locator(".trace article");
  const sameTrace = await trace.innerText();
  const ids = async () =>
    (await (await page.request.get(url + "/api/health")).json()).containers
      .map((c) => c.id)
      .sort();
  const before = await ids();
  for (const title of ["Studio", "Lab", "Chat"]) {
    await button(title, page.locator("nav")).click();
    if (title === "Studio")
      await page.locator(".editor .monaco-editor").first().waitFor();
    assert.equal(await trace.innerText(), sameTrace);
  }
  assert.deepEqual(await ids(), before);
  console.log("A12/A24 shared trace and lazy runner PASS");
  await page.locator(".trace header button").last().click();
  await button("加入测试集").click();
  await page.getByLabel("期望包含的事实").fill("测试回复");
  const dialog = page.getByRole("dialog");
  const raw = dialog.locator("textarea.code");
  const snapshot = JSON.parse(await raw.inputValue());
  snapshot.memory = { seats: 50 };
  await raw.fill(JSON.stringify(snapshot));
  await button("添加断言", dialog).click();
  await dialog.getByLabel("调用来源").selectOption("recorded");
  await dialog.getByLabel("调用状态").selectOption("failed");
  assert.equal(await dialog.getByLabel("调用来源").inputValue(), "recorded");
  assert.equal(await dialog.getByLabel("调用状态").inputValue(), "failed");
  await dialog.getByLabel("断言类型").selectOption("session");
  await dialog.getByLabel("键名").fill("seats");
  await dialog.getByLabel("期望值").fill("50");
  await button("保存案例").click();
  await button("用于实验").click();
  await button("启动实验").click();
  await page.locator("td").getByText("通过", { exact: true }).first().waitFor();
  await shot("lab");
  await page.locator("td").getByText("通过", { exact: true }).first().click();
  await dialog.getByText(/会话记忆 · seats · 符合预期/).waitFor();
  await button("关闭", dialog).click();
  await button("Studio", page.locator("nav")).click();
  await page.locator(".editor .monaco-editor").first().waitFor();
  await page.getByRole("button", { name: "harness.yaml", exact: true }).first().click();
  await page.locator(".tabs").getByText("harness.yaml").waitFor();
  await shot("studio");
  await button("终端").click();
  await page.locator(".xterm").waitFor();
  await button("终端").click();
  await button("设置").click();
  await page.getByText("模型连接", { exact: true }).last().waitFor();
  await shot("settings");
  await button("Chat", page.locator("nav")).click();
  await page.setViewportSize({ width: 390, height: 820 });
  await button("打开菜单 · 项目与会话").click();
  await page.getByPlaceholder("搜索项目、会话或消息").fill("重新连接");
  await page
    .locator(".page:visible .history button")
    .filter({ hasText: "页面恢复" })
    .first()
    .waitFor();
  await button("收起菜单 · 项目与会话").click();
  assert.equal(await page.locator(".page:visible > aside").isVisible(), false);
  await shot("mobile");

  console.log("Browser PASS", requests.length);
}

async function editor({ page, context, btn, api, shot }) {
  const h = await api("harnesses", {
    name: "草稿恢复" + Date.now(),
    template: "minimal",
  });
  assert(/^[a-f0-9]{24}$/.test(h.id));
  const source = path.join(root, "workspaces", h.id, "main.py");
  const before = fs.readFileSync(source, "utf8");
  await page.goto(url);
  const input = page.locator(".composer textarea");
  await input.fill('/tool write {"name":"blocked.txt","content":"test"}');
  await input.press("Enter");
  await btn("拒绝").click();
  await page.locator(".answer .markdown").getByText(/deny/).waitFor();
  await btn("停止").waitFor({ state: "hidden" });
  const session = (await api("state")).sessions[0];
  const rows = await api("sessions/" + session.id + "/messages");
  assert.equal(rows.length, 2);
  assert.equal(rows[1].assets.length, 0);
  const open = async () => {
    await btn("Studio", page.locator("nav")).click();
    await page.locator(".editor .monaco-editor").first().waitFor();
  };
  await open();
  await page.locator(".studioSide select").first().selectOption(h.id);
  await page.getByText(root + "/workspaces/" + h.id, { exact: true }).waitFor();
  const editor = page.locator(".editor .monaco-editor").first();
  await editor.click();
  const code = "async def run(ctx): return 'offline-buffer'";
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(code);
  await page
    .locator(".tabs")
    .getByText(/main.py ●/)
    .waitFor();
  await btn("终端").click();
  await page.locator(".xterm").waitFor();
  await btn("终端").click();
  await page.locator(".xterm").waitFor({ state: "hidden" });
  await page
    .locator(".tabs")
    .getByText(/main.py ●/)
    .waitFor();
  assert.equal(fs.readFileSync(source, "utf8"), before);
  await editor.click();
  await editor
    .getByText(/offline-buffer/)
    .first()
    .waitFor();
  console.log("A10 PASS terminal toggle preserved unsaved draft");
  await context.setOffline(true);
  await page.keyboard.press("Control+s");
  await page
    .locator(".toast")
    .getByText(/fetch|network/i)
    .waitFor();
  await context.setOffline(false);
  assert.equal(fs.readFileSync(source, "utf8"), before);
  await page.reload();
  await open();
  await page
    .locator(".tabs")
    .getByText(/main.py ●/)
    .waitFor();
  const external = "async def run(ctx): return 'editor-on-disk'";
  fs.writeFileSync(source, external, "utf8");
  await editor.click();
  await page.keyboard.press("Control+s");
  await btn("另存草稿").waitFor();
  await page.locator("[role=dialog] .monaco-diff-editor").waitFor();
  await shot("conflict");
  await btn("另存草稿").click();
  await page.locator(".actionDropdown input").fill("saved-draft.py");
  await page.locator(".actionDropdown .primary").click();
  await page.getByText("已保存到工作区").waitFor();
  const files = (await api("harnesses/" + h.id)).files;
  assert.equal(files["main.py"], external);
  assert.equal(files["saved-draft.py"], code);

  console.log(
    "A06 A07 A08 PASS browser approval denial, offline reload, external edit, Monaco conflict, Save As",
    h.id,
  );
}

async function archived({ page: p, api, shot }) {
  const h = await api("harnesses", { name: "应当消失", template: "default" });
  const s = await api("sessions", { version: h.initial });
  await api("records/harness/" + h.id, undefined, "DELETE");
  const state = await api("state");
  assert(!state.versions.some((v) => v.owner === h.id));
  assert(state.sessions.some((x) => x.id === s.id && x.version === h.initial));
  console.log("Archived picker PASS, existing session preserved");
  await p.goto(url);
  const picker = p.locator('.composer select[title="Harness 与版本"]');
  await picker.waitFor();
  const options = await picker.locator("option").allTextContents();
  assert(!options.includes("应当消失"));
  assert.equal(options.length, state.harnesses.length);
  await picker.click();
  await shot("versions");
  await p.keyboard.press("Escape");
  await picker.selectOption({ label: "Default" });
}

async function preferences({ page, api, btn, state, shot }) {
  const ui = page.locator(".page:visible");
  async function save(name) {
    const response = page.waitForResponse(
      (r) => r.url().endsWith("/settings") && r.request().method() === "PATCH",
    );
    await btn(name).click();
    const result = await response;
    assert(result.ok(), await result.text());
    return result.json();
  }
  try {
    await page.goto(url);
    await btn("设置").click();
    await btn("填入本机 Ollama 示例").click();
    assert.equal(
      await ui.getByLabel("模型 ID", { exact: true }).inputValue(),
      "qwen2.5:1.5b",
    );
    await btn("运行环境").click();
    const timeout = state.settings.timeout === 96 ? 95 : 96;
    await ui.getByLabel("运行超时（秒）").fill(String(timeout));
    await btn("存储与备份").click();
    await ui.locator(".storageStats").waitFor();
    await ui.getByLabel("缓存上限（MiB）").fill("91");
    const saved = await save("保存存储设置");
    assert.equal(saved.cache_mb, 91);
    assert.equal(saved.timeout, state.settings.timeout);
    await btn("运行环境").click();
    assert.equal((await save("保存运行设置")).timeout, timeout);
    await btn("通用").click();
    await ui.getByLabel("默认展开开发者指标").click();
    assert.equal((await save("保存设置")).developer, !state.settings.developer);
    await btn("工具与 MCP").click();
    await ui.getByLabel("默认权限").selectOption("manual");
    assert.equal((await save("保存工具权限")).policy, "manual");
    await btn("查询有效策略").click();
    await ui.locator(".policyRows").waitFor();
    await page.locator("nav button[title=Lab]").click();
    await btn("测试集").click();
    const cases = ui.locator(".caseImport");
    const file = page.waitForEvent("filechooser");
    await btn("选择文件", cases).click();
    const sample = "导入断言-" + Date.now();
    const row = { input: sample, expected: { checks: [{ tool: "*", count: 0 }] } };
    await (
      await file
    ).setFiles({
      name: "assertions.jsonl",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(row) + "\ninvalid"),
    });
    await cases.getByText("已读取 assertions.jsonl").waitFor();
    await btn("校验预览").click();
    await cases.getByText(/第 2 行/).waitFor();
    await shot("cases-preview");
    await btn("确认导入有效项").click();
    await ui.locator("summary").filter({ hasText: sample }).waitFor();
    await btn("清空", cases).click();
    assert.equal(await cases.locator("textarea").inputValue(), "");
    console.log("Settings scope and Lab JSONL file picker PASS");
  } finally {
    await api("settings", state.settings, "PATCH");
  }
}

async function menus({ page: p, api, btn, shot, state }) {
  let s = state;
  try {
    const relay =
      s.models.find((x) => x.name === "aly-qwen-plus") ||
      (await api("models", {
        provider: "custom",
        url: "http://127.0.0.1:9999/v1",
        name: "aly-qwen-plus",
        model: "test-only",
        tools: true,
      }));
    await api(
      "settings",
      { model: relay.id, clear_tavily: true, tools: ["read", "write", "python", "mcp"] },
      "PATCH",
    );
    await api("sessions", { title: "临时菜单检查", model: relay.id });
    await p.goto(url);
    await btn("临时菜单检查").click();
    const sel = p.locator('.page:visible select[title="主模型"]');
    assert.equal(await sel.inputValue(), "");
    assert.match(await sel.locator("option:checked").textContent(), /^aly-qwen-plus$/);
    assert.equal(await p.getByText("仅本次覆盖模型").count(), 0);
    await sel.click();
    assert(
      await sel.evaluate(
        (e) => e.matches(":open") && getComputedStyle(e).appearance === "base-select",
      ),
    );
    await shot("dropdown");
    await p.keyboard.press("Escape");
    await sel.selectOption("fixture");
    await p.getByText("仅本次覆盖模型").waitFor();
    await sel.selectOption("");
    await p.getByText("仅本次覆盖模型").waitFor({ state: "hidden" });
    console.log("Model override PASS");
    const menu = p.locator(".actionDropdown");
    const more = p.locator(".history .line.selected [title=管理会话]");
    await more.click();
    await menu.waitFor();
    assert((await menu.boundingBox()).width <= 155);
    await shot("menu");
    await btn("重命名", menu).click();
    await menu.locator("input").fill("");
    await btn("保存", menu).click();
    assert(await menu.isVisible());
    await menu.locator("input").fill("已改名");
    await menu.locator("input").press("Enter");
    await btn("已改名").waitFor();
    await more.click();
    await btn("删除会话", menu).click();
    await btn("取消", menu).click();
    await btn("已改名").waitFor();
    await more.click();
    await btn("删除会话", menu).click();
    await btn("确认删除", menu).click();
    await btn("已改名").waitFor({ state: "hidden" });
    console.log("Rename, blank, cancel and delete PASS");
    await btn("联网搜索").click();
    await p.getByText(/请在设置.*Tavily/).waitFor();
    await btn("设置").click();
    await btn("工具与 MCP").click();
    const field = p.getByLabel("Tavily API Key", { exact: true });
    assert.equal(await field.getAttribute("type"), "password");
    const secret = "tvly-test-ui-only";
    await field.fill(secret);
    async function save() {
      const [r] = await Promise.all([
        p.waitForResponse(
          (r) => r.url().endsWith("/settings") && r.request().method() === "PATCH",
        ),
        btn("保存搜索设置").click(),
      ]);
      assert.ok(r.ok());
      assert(!(await r.text()).includes(secret));
    }
    await save();
    await p.getByText(/已配置，保存时/).waitFor();
    assert.equal(await field.inputValue(), "");
    await save();
    s = await api("state");
    assert(s.settings.tavily_configured && s.settings.tools.includes("search"));
    assert(!JSON.stringify([s, await api("export")]).includes(secret));
    await shot("tavily");
    await btn("Chat").click();
    await btn("联网搜索").click();
    const box = p.locator(".page:visible .composer textarea");
    const q = "2026年英雄联盟全球总决赛的冠军是谁";
    await box.fill(q);
    await box.press("Enter");
    await btn("拒绝").waitFor();
    const req = JSON.parse(await p.locator(".feed .panel pre").textContent());
    assert.equal(req.args.query, q);
    assert.equal(req.target, "https://api.tavily.com/search");
    await btn("拒绝").click();
    await btn("停止").waitFor({ state: "hidden" });
    await btn("设置").click();
    await p.getByText("保存时移除密钥并停用").click();
    await save();
    assert(!(await api("state")).settings.tavily_configured);

    console.log("Tavily settings, approval, export, clear PASS");
  } finally {
    await api("settings", { ...state.settings, clear_tavily: true }, "PATCH");
  }
}

async function mcp({ page, btn, api: get, state }) {
  const patch = (data) => get("settings", data, "PATCH");
  assert(!state.settings.mcp || state.settings.mcp.startsWith("stdio:"));
  try {
    await patch({
      model: real ? state.settings.model : "fixture",
      mcp: "",
      tools: [],
      policy: "semi",
    });
    const script =
      'import sys,json\nfor l in sys.stdin:\n m=json.loads(l)\n if "id" not in m:continue\n r={"tools":[{"name":"example_lookup","description":"Echo","inputSchema":{"type":"object","properties":{"query":{"type":"string"}}}}]} if m["method"]=="tools/list" else {"structuredContent":{"answer":m.get("params",{}).get("arguments",{}).get("query","")}}\n print(json.dumps({"id":m["id"],"jsonrpc":"2.0","result":r}),flush=True)';
    await page.goto(url);
    await btn("设置").click();
    await btn("工具与 MCP").click();
    const ui = page.locator(".page:visible");
    assert(!(await ui.innerText()).includes("Microsoft"));
    await ui.locator(".mcpImport input[type=file]").setInputFiles({
      name: "tools.json",
      mimeType: "application/json",
      buffer: Buffer.from(
        JSON.stringify({
          mcpServers: {
            invalid: { url: "https://example.invalid/mcp" },
            demo: { command: "python", args: ["-u", "-c", script] },
          },
        }),
      ),
    });
    await ui.locator('[title="选择导入的服务"]').selectOption("demo");
    await btn("导入并发现工具").click();
    await ui.locator("summary").filter({ hasText: "example_lookup" }).waitFor();
    console.log("MCP JSON import PASS");
    await btn("Chat").click();
    await btn("新对话").click();
    await ui.locator('[title="指定 MCP 工具"]').selectOption("mcp_example_lookup");
    const input = ui.locator(".composer textarea");
    await input.fill("my-import-proof");
    await input.press("Enter");
    await btn("允许本次").click();
    await btn("停止").waitFor({ state: "hidden" });
    if (!real)
      assert(
        (await ui.locator(".answer .markdown").innerText()).includes("my-import-proof"),
      );
    const st = await get("state");
    const msgs = await get("sessions/" + st.sessions[0].id + "/messages");
    const r = await get("runs/" + msgs.at(-1).run);
    assert.equal(r.tool_log[0].status, "completed");
    assert.equal(r.tool_log[0].name, "mcp_example_lookup");
    if (real) {
      assert.equal(r.status, "succeeded");
      assert.equal(r.models[0].connection, state.settings.model);
      const trace = await get("runs/" + r.id + "/trace");
      const output = trace.find((e) => e.type === "tool.completed").payload.result;
      assert.equal(output.structuredContent.answer, "my-import-proof");
      assert(
        JSON.stringify(
          trace.find((e) => e.type === "model.started").payload.request,
        ).includes("my-import-proof"),
      );
      assert(r.text.trim());
    }
    console.log("MCP stdio call PASS", r.id);
    await btn("设置").click();
    await btn("移除服务").click();
    await btn("确认删除").click();
    await ui.getByText(/尚未导入服务/).waitFor();
    assert.equal((await get("state")).settings.mcp_tools.length, 0);
    await btn("Chat").click();
    assert.equal(await ui.locator('[title="指定 MCP 工具"]').count(), 0);
    console.log("MCP removal PASS");
  } finally {
    await patch(state.settings);
  }
}

async function journey({ page, shot: screenshot, api, state }) {
  const missing = real ? /^(未知|unknown)[。.]?$/i : "没有找到项目代号。";
  const name = "松林-" + Date.now().toString().slice(-6);
  const popup = page.locator(".actionDropdown");
  async function enter(value) {
    await popup.locator("input").fill(value);
    await popup.getByRole("button", { name: "保存" }).click();
  }
  const ui = page.locator(".page:visible");
  const btn = (name, scope = ui) =>
    scope.getByRole("button", { name, exact: true }).last();
  const tab = (name) => btn(name, page.locator("nav")).click();
  const send = async (msg, n) => {
    const input = ui.locator("textarea").last();
    await input.fill(msg);
    await input.press("Enter");
    await ui.locator(".answer").nth(n).getByText("Trace", { exact: true }).waitFor();
    await btn("停止").waitFor({ state: "hidden" });
  };

  if (real) assert.deepEqual(state.settings.tools, []);
  try {
    await page.goto(url);
    await ui.getByText("今天想探索什么？").waitFor();
    if (!state.settings.developer) await btn("开发者模式").click();
    for (const [n, text] of (real
      ? [
          "项目代号是青松。请只回复收到。",
          "1+1等于几？只回复数字。",
          "2+2等于几？只回复数字。",
          "回顾对话，项目代号是什么？只输出代号。若此前只有数学题，只输出未知。",
        ]
      : ["项目代号是青松", "今天晴朗", "写一首短诗", "项目代号是什么？"]
    ).entries())
      await send(text, n);
    assert.equal(
      (await ui.locator(".answer .markdown").last().innerText()).trim(),
      "青松",
    );
    await btn("Studio").click();
    await btn("关闭").click();
    await btn("从原版复制").click();
    await enter(name);
    await ui
      .locator(".studioSide select")
      .first()
      .locator("option:checked")
      .filter({ hasText: name })
      .waitFor({ state: "attached" });
    const editor = ui.locator(".monaco-editor").first();
    await editor.click();
    const code =
      "async def run(ctx): return await ctx.llm.chat([*await ctx.history.get(limit=4), dict(role='user',content=ctx.input)]" +
      (real ? ", temperature=0)" : ")");
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(code);
    await ui
      .locator(".tabs")
      .getByText(/main.py ●/)
      .waitFor();
    await page.keyboard.press("Control+s");
    await page.getByText("已保存到工作区").waitFor();
    await send(real ? "只输出1+1的计算结果。" : "测试草稿", 0);
    assert.match(
      await ui.locator(".answer .markdown").last().innerText(),
      real ? /2/ : /测试草稿/,
    );
    await btn("Replay").click();
    await popup.getByText("确认继续").click();
    await ui.getByText(missing, { exact: true }).waitFor();
    await ui.locator(".studioSide").getByRole("button", { name: /main/ }).first().click();
    await btn("提交为候选").click();
    await enter("最近两轮");
    await ui.getByText("最近两轮", { exact: true }).waitFor();
    await tab("Chat");
    await btn("Lab").click();
    await page.getByLabel("期望包含的事实").fill("青松");
    await btn("添加断言").click();
    await page.getByLabel("工具名", { exact: true }).fill("*");
    await page.getByLabel("调用次数", { exact: true }).fill("0");
    await btn("保存并配置实验").click();
    await ui.locator("label.check").filter({ hasText: name }).first().click();
    await ui.getByText(/计划 2 项/).waitFor();
    if (real) {
      // Compare history selection with the same low-variance decoding on both versions.
      await ui.getByText("模型参数", { exact: true }).click();
      await ui.getByLabel("覆盖参数").fill('{"temperature":0}');
    }
    await btn("启动实验").click();
    await ui.locator("td em").getByText("质量回退", { exact: true }).waitFor();
    if (real) {
      const get = api;
      const latest = (await get("lab")).experiments[0];
      const result = await get("experiments/" + latest.id);
      assert.equal(result.params.temperature, 0);
      for (const item of result.items) {
        const events = await get("runs/" + item.runs[0] + "/trace");
        const request = events.find((e) => e.type === "model.started").payload.request;
        assert.equal(request.temperature, 0);
        assert.equal(
          JSON.stringify(request.messages).includes("青松"),
          item.version === result.versions[0],
        );
      }
      console.log("A25 PASS verified model inputs, history selection and sampling");
    }
    await screenshot("journey");
    await ui.locator("td em").filter({ hasText: "质量回退" }).click();
    await ui
      .locator("[role=dialog]")
      .getByText(/工具 \* · 0 次/)
      .first()
      .waitFor();
    await ui.locator("[role=dialog]").getByText(missing, { exact: true }).waitFor();
    const failed = ui
      .locator("[role=dialog] .panel")
      .filter({ has: page.getByText(missing, { exact: true }) });
    await btn("Studio", failed).click();
    await ui
      .locator("[role=dialog]")
      .getByText(/来源快照/)
      .waitFor();
    assert.match(await ui.locator("[role=dialog]").innerText(), /limit=4/);
    await btn("关闭").click();
    await editor.click();
    await page.keyboard.press("Control+a");
    await page.keyboard.insertText(code.replace("limit=4", ""));
    await ui
      .locator(".tabs")
      .getByText(/main.py ●/)
      .waitFor();
    await page.keyboard.press("Control+s");
    await ui
      .locator(".tabs")
      .getByText(/main.py ●/)
      .waitFor({ state: "hidden" });
    await btn("Replay").click();
    await popup.getByText("确认继续").click();
    await ui
      .locator(".replay .answer .markdown")
      .getByText("青松", { exact: true })
      .waitFor();
    await btn("提交为候选").click();
    await enter("保留早期事实");
    await ui.getByText("保留早期事实", { exact: true }).waitFor();
    await tab("Lab");
    await btn("新建实验").click();
    const candidate = (msg) =>
      ui.locator("label.check").filter({ hasText: name }).filter({ hasText: msg });
    await candidate("最近两轮").click();
    await candidate("保留早期事实").click();
    await ui.getByText(/计划 2 项/).waitFor();
    await btn("启动实验").click();
    await ui.getByText(/已完成 2 \/ 2/).waitFor();
    const rows = ui.locator("table").first().locator("tbody tr");
    assert.equal(await rows.count(), 2);
    assert.match(await rows.last().innerText(), /保留早期事实/);
    assert.match(await rows.last().innerText(), /1 \/ 1 \/ 1/);
    assert.equal(
      await ui.locator("td em").getByText("质量回退", { exact: true }).count(),
      0,
    );
    await screenshot("repaired");
    await tab("Studio");
    await ui
      .locator(".version")
      .filter({ hasText: "保留早期事实" })
      .getByText("发布 / 回退")
      .click();
    await popup.getByText("设为全局默认").click();
    await page.getByText("验证通过，已切换指针").waitFor();
    await tab("Chat");
    const current = () =>
      ui.locator('select[title="Harness 与版本"] option:checked').textContent();
    assert.match(await current(), /Default/);
    await ui.locator("aside button.new").click();
    await ui.getByText("今天想探索什么？").waitFor();
    assert.match(await current(), new RegExp(name));
    await send("新会话验证", 0);
    const live = await api("state");
    const version = live.versions.find((x) => x.id === live.settings.default_version);
    assert.equal(version.message, "保留早期事实");
    assert.equal(live.sessions[0].version, version.id);
    console.log("A25 fixed and retested", version.sha);

    console.log("A25 PASS", name);
  } finally {
    const current = await api("state");
    const h = current.harnesses.find((h) => h.id === "default");
    if (current.settings.default_version !== h.published)
      await api("harnesses/default/publish", {
        version: h.published,
        expected: h.published,
        scope: "global",
      });
  }
}

async function importFolder({ page, btn, api: get }) {
  await page.goto(url);
  await page.locator("nav button[title=Studio]").click();
  const title = "目录验收" + Date.now();
  const save = async (name) => {
    const input = page.locator(".actionDropdown input");
    await input.fill(name);
    await input.press("Enter");
  };
  await btn("项目管理").click();
  await page.locator("input[webkitdirectory]").setInputFiles("templates/blank");
  await save(title);
  const selector = page.locator(".studioSide select").first();

  await page
    .locator(".studioSide select option:checked")
    .filter({ hasText: title })
    .waitFor({ state: "attached" });
  const id = await selector.inputValue();
  const tree = await get("harnesses/" + id);
  assert.deepEqual(Object.keys(tree.files).sort(), [
    "harness.yaml",
    "main.py",
    "requirements.txt",
  ]);
  for (const file of Object.keys(tree.files)) {
    const original = fs.readFileSync("templates/blank/" + file);
    assert.deepEqual(fs.readFileSync(root + "/workspaces/" + id + "/" + file), original);
    assert.equal(tree.files[file], original.toString().replace(/\r\n/g, "\n"));
  }
  await btn("项目管理").click();
  await btn("重命名").click();
  await save(title + "改");
  await page
    .locator(".studioSide select option:checked")
    .filter({ hasText: title + "改" })
    .waitFor({ state: "attached" });
  await btn("移除").click();
  await btn("确认删除").click();
  await page.locator(".modal").waitFor({ state: "hidden" });
  await page.reload();
  await page.locator(".composer").waitFor();
  assert(!(await get("state")).harnesses.some((x) => x.id === id));
  assert(!(await get("state")).versions.some((x) => x.owner === id));
  console.log("Workspace import, rename and removal PASS");
}

async function layout({ page, api: post, shot, errors }) {
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(r.status() + " " + r.url().split("?")[0]);
  });

  await page.goto(url);
  await page.locator(".composer").waitFor();
  for (const width of [1440, 960, 390]) {
    await page.setViewportSize({ width, height: 840 });
    for (const name of ["Chat", "Settings", "Lab", "Studio", "Chat"]) {
      await page.locator("nav button[title=" + name + "]").click();
      const panel = page.locator(".page:visible");
      await panel
        .locator(
          { Chat: ".composer", Studio: ".editorBox", Lab: "h2", Settings: "h2" }[name],
        )
        .first()
        .waitFor({ state: "visible" });
      const sizes = await page.evaluate(() => {
        const rect = (q) => document.querySelector(q)?.getBoundingClientRect();
        return {
          screen: document.body.scrollWidth,
          mobile: rect(".mobile-menu").width,
          composer: rect(".page:not([hidden]) .composer")?.width,
          editor: rect(".page:not([hidden]) .editorBox")?.width,
          side: rect(".page:not([hidden]) > aside").width,
          accent: getComputedStyle(document.documentElement).getPropertyValue(
            "--tw-color-accent",
          ),
        };
      });
      console.log(width, name, JSON.stringify(sizes));
      assert.equal(sizes.screen, width);
      assert(sizes.accent);
      assert.equal(sizes.mobile > 0, width < 701);
      assert.equal(sizes.side > 0, width >= 701);
      if (name === "Chat") {
        assert(sizes.composer > 250);
        await shot("layout-" + width);
      }
      if (width === 390) {
        await page.locator(".mobile-menu").click();
        await panel.locator(":scope > aside").waitFor();
        await page.locator(".mobile-menu").click();
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 840 });
  const left = await post("datasets", { name: "慢数据集" }),
    right = await post("datasets", { name: "快数据集" });
  for (const ds of [left, right])
    await post("datasets/" + ds.id + "/import", {
      text: JSON.stringify({ input: ds.name + "样本" }),
      confirm: true,
    });
  await page.reload();
  await page.locator("nav button[title=Lab]").click();
  await page.getByRole("button", { name: "测试集", exact: true }).click();
  const selector = page.locator(".page:visible article select").first();
  let release;
  const hold = new Promise((r) => (release = r));

  const casesUrl = "**/api/datasets/" + left.id + "/cases";
  await page.route(casesUrl, async (route) => {
    const response = await route.fetch();
    await hold;
    await route.fulfill({ response });
  });
  await Promise.all([page.waitForRequest(casesUrl), selector.selectOption(left.id)]);
  await selector.selectOption(right.id);
  const active = page
    .locator(".page:visible summary")
    .filter({ hasText: "快数据集样本" });
  await active.waitFor();
  const done = page.waitForResponse(casesUrl);
  release();
  await done;
  await page.waitForTimeout(300);
  assert(await active.isVisible());
  assert.equal(
    await page
      .locator(".page:visible summary")
      .filter({ hasText: "慢数据集样本" })
      .count(),
    0,
  );
  console.log("Actual dataset response order reversed PASS");
}

async function main() {
  const browser = await chromium.launch({
    channel: process.env.BROWSER_CHANNEL || "msedge",
  });
  try {
    const checks = real
      ? [journey, mcp]
      : [chat, editor, journey, archived, menus, importFolder, preferences, layout];
    for (const check of checks) await scenario(browser, check);
  } finally {
    await browser.close();
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
