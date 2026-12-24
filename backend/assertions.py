"""Built-in Lab evaluator. This source is frozen and run in the scoring container."""

import json


def describe(value):
    text = json.dumps(value, ensure_ascii=False, sort_keys=True)
    return text if len(text) <= 120 else text[:119] + "…"


def same(actual, expected):
    # Python considers True == 1, but memory and tool arguments are typed JSON.
    return json.dumps(actual, sort_keys=True) == json.dumps(expected, sort_keys=True)


def check_tool(rule, tools):
    name = rule["tool"]
    calls = [c for c in tools if name == "*" or c["name"] == name]
    count = rule.get("count", 1)
    if len(calls) != count:
        return False, f"期望 {count} 次，实际 {len(calls)} 次"
    for n, call in enumerate(calls, 1):
        for key, label in (("status", "状态"), ("action", "来源"), ("args", "参数")):
            if key != "status" and key not in rule:
                continue
            wanted = rule.get(key, "completed")
            if not same(call[key], wanted):
                return False, (
                    f"第 {n} 次{label}期望 {describe(wanted)}，实际 {describe(call[key])}"
                )
    return True, f"{count} 次" + (
        "，录制回放" if calls and all(c["action"] == "recorded" for c in calls) else ""
    )


def evaluate(case, result):
    expected = case.get("expected", {})
    checks = []
    metrics = {}

    def record(turn, label, passed, reason):
        checks.append(dict(turn=turn, label=label, passed=passed, reason=reason))

    last = len(case.get("history", [])) // 2 + 1
    if keyword := expected.get("contains"):
        hit = keyword in result["text"]
        metrics["fact_retained"] = int(hit)
        record(last, "关键词", hit, "命中关键事实" if hit else "遗漏关键事实")
    steps = {s["turn"]: s for s in result.get("steps", [])}
    for rule in expected.get("checks", []):
        turn = rule.get("turn", last)
        step = steps[turn]
        if "tool" in rule:
            record(turn, "工具 " + rule["tool"], *check_tool(rule, step["tools"]))
            continue
        if "equals" in rule:
            label = "回答"
            actual, target = step["text"].strip(), rule["equals"]
        else:
            scope, key = rule["scope"], rule["key"]
            label = (
                {"session": "会话记忆", "project": "项目记忆", "state": "运行状态"}[
                    scope
                ]
                + " · "
                + key
            )
            if key not in step[scope]:
                record(turn, label, False, "未找到该键")
                continue
            actual, target = step[scope][key], rule["value"]
        ok = same(actual, target)
        record(
            turn,
            label,
            ok,
            "符合预期" if ok else f"期望 {describe(target)}，实际 {describe(actual)}",
        )
    if not checks:
        return {"passed": None, "reason": "未指定判据"}
    passed = sum(c["passed"] for c in checks)
    return dict(
        passed=passed == len(checks),
        score=passed / len(checks),
        reason=f"{passed}/{len(checks)} 项通过",
        metrics=metrics,
        checks=checks,
    )
