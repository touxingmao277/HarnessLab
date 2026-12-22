from collections import Counter, defaultdict


def subtotals(calls, field, group="usage_source"):
    result = defaultdict(float if field == "cost" else int)
    for call in calls:
        if call.get(field) is not None:
            result[call.get(group, "unknown")] += call[field]
    return dict(result)


def total(calls):
    sources = Counter(c.get("usage_source", "unknown") for c in calls)
    result = dict(
        usage_source=next(iter(sources))
        if len(sources) == 1
        else ("mixed" if sources else "none"),
        estimated=sources["estimated"],
        calls=len(calls),
    )
    for key in ("input_tokens", "output_tokens", "total_tokens"):
        grouped = subtotals(calls, key)
        known = sum(c.get(key) is not None for c in calls)
        result[key + "_by_source"] = grouped
        result[key + "_known"] = known
        result[key + "_subtotal"] = (
            next(iter(grouped.values())) if len(grouped) == 1 else None
        )
        result[key] = (
            sum(grouped.values()) if known == len(calls) and len(grouped) <= 1 else None
        )
    result["known"] = result["input_tokens_known"]
    return result


def compare(a, b):
    def successful(items):
        for item in items:
            if item["status"] == "succeeded":
                yield (item["case"], item["repeat"]), item

    left = dict(successful(a))
    pairs = [(left[key], v) for key, v in successful(b) if key in left]
    known = [
        (x["usage"]["input_tokens"], y["usage"]["input_tokens"])
        for x, y in pairs
        if x["usage"]["input_tokens"] is not None
        and y["usage"]["input_tokens"] is not None
        and x["usage"].get("usage_source", "reported")
        == y["usage"].get("usage_source", "reported")
        and x["usage"].get("usage_source") not in ("mixed", "unknown")
    ]
    base = sum(x for x, y in known)
    value = sum(y for x, y in known)
    rated = [
        (x["passed"], y["passed"])
        for x, y in pairs
        if None not in (x.get("passed"), y.get("passed"))
    ]
    regressions = [
        y["id"]
        for x, y in pairs
        if x.get("passed") is True and y.get("passed") is False
    ]
    return dict(
        paired=len(known),
        base=base if known else None,
        value=value if known else None,
        delta=value - base if known else None,
        saving=round(100 * (base - value) / base, 4) if base else None,
        scored=len(rated),
        points=round(100 * sum(y - x for x, y in rated) / len(rated), 4)
        if rated
        else None,
        regressions=regressions,
    )


def aggregate(items, versions):
    result = []
    groups = defaultdict(list)
    for item in items:
        groups[item["version"]].append(item)
    for version in versions:
        group = groups[version]
        success = [x for x in group if x["status"] == "succeeded"]
        known = [x for x in success if x.get("passed") is not None]
        passed = sum(x["passed"] for x in known)
        calls = [m for x in group for m in x.get("models", [])]
        models = sorted({m["connection"] + ":" + m["model"] for m in calls})
        inputs = subtotals(calls, "input_tokens")
        mapping = {
            (m.get("role", ""), m.get("alias", ""), m["connection"], m["model"])
            for m in calls
        }
        judges = [
            m
            for x in group
            for score in x.get("scores", [])
            for m in score.get("usage", [])
        ]
        result.append(
            dict(
                version=version,
                planned=len(group),
                counts=dict(Counter(x["status"] for x in group)),
                passed=passed,
                scored=len(known),
                pass_rate=round(100 * passed / len(known), 4) if known else None,
                unscored=len(success) - len(known),
                models=models,
                cost_subtotals=subtotals(calls, "cost", "currency"),
                cost_known=sum(m.get("cost") is not None for m in calls),
                calls=len(calls),
                sources=dict(Counter(m.get("usage_source", "unknown") for m in calls)),
                mapping=sorted(mapping),
                input_subtotal=next(iter(inputs.values()))
                if len(inputs) == 1
                else None,
                input_by_source=inputs,
                judge_calls=len(judges),
                judge_cost_subtotals=subtotals(judges, "cost", "currency"),
                input_known=sum(m.get("input_tokens") is not None for m in calls),
                comparison=compare(groups[versions[0]], group),
            )
        )
    return result
