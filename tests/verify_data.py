"""Read-only cross-check of a stopped acceptance database and its restored copy."""

import hashlib
import json
import re
import sqlite3
import sys
from collections import Counter
from pathlib import Path


def verify(root):
    db = sqlite3.connect(
        (root / "harnesslab.db").resolve().as_uri() + "?mode=ro&immutable=1", uri=True
    )
    assert db.execute("pragma integrity_check").fetchone() == ("ok",)

    def records(kind):
        return {
            key: json.loads(body)
            for key, body in db.execute(
                "select id,body from records where kind=? order by created", (kind,)
            )
        }

    def read(folder, digest):
        body = (root / folder / digest).read_bytes()
        assert hashlib.sha256(body).hexdigest() == digest, (folder, digest)
        return body

    runs, versions = records("run"), records("version")
    for v in versions.values():
        assert v["image"].startswith("sha256:") and v["sdk"] == "1"
        assert "harness.yaml" in json.loads(read("snapshots", v["snapshot"]))
    for a in records("asset").values():
        assert len(read("objects", a["digest"])) == a["size"]
    for case in records("case").values():
        read("snapshots", case["ref"])
    statuses = Counter()
    last = {
        "run." + s
        for s in ("completed", "failed", "cancelled", "interrupted", "timed_out")
    }
    events = 0
    for rid, run in runs.items():
        assert (
            run["version"] in versions
            and run["image"] == versions[run["version"]]["image"]
        )
        read("snapshots", run["snapshot"])
        for key in ("config", "bundle"):
            read("objects", run[key])
        terminals = []
        for expected, (seq, body) in enumerate(
            db.execute("select seq,body from events where run=? order by seq", (rid,)),
            1,
        ):
            e = json.loads(body)
            assert seq == expected == e["seq"] and e["run_id"] == rid
            if seq == 1:
                assert e["type"] == "run.queued"
            assert not terminals, (rid, seq, "event after terminal")
            if e["type"] in last:
                terminals.append(e["type"])
            if e.get("external_payload"):
                body = read("traces", e["payload"]["ref"]).decode()
            assert "qa-only-secret-marker" not in body
            events += 1
        assert terminals == [
            "run." + ("completed" if run["status"] == "succeeded" else run["status"])
        ], rid
        statuses[run["status"]] += 1
    for s in records("session"):
        rows = db.execute(
            "select ordinal,role,run,content,status from messages where session=? order by ordinal",
            (s,),
        ).fetchall()
        assert len(rows) % 2 == 0
        for n, (index, role, rid, content, status) in enumerate(rows):
            assert index == n and status == runs[rid]["status"]
            if n % 2 == 1:
                assert (
                    role == "assistant"
                    and rid == rows[n - 1][2]
                    and content == runs[rid]["text"]
                )
            else:
                assert role == "user"
    exs = records("experiment")
    items = records("item")
    for ex in exs.values():
        read("snapshots", ex["ref"])
        logical = {}
        for item in items.values():
            if item["owner"] != ex["id"]:
                continue
            assert item["attempt"] == logical.get(item["logical"], 0) + 1
            logical[item["logical"]] = item["attempt"]
            assert all(runs[r]["owner"] == item["id"] for r in item["runs"])
        assert len(logical) == ex["planned"] and ex["peak"] <= ex["concurrency"]
    print(
        root.name,
        "DB PASS",
        len(runs),
        "runs",
        events,
        "events",
        len(versions),
        "versions incl drafts",
        len(exs),
        "experiments",
        dict(statuses),
    )
    db.close()
    return runs, exs, items, versions


if __name__ == "__main__":
    root = Path(sys.argv[1])
    assert re.fullmatch(r"\.cache/tests/[a-f0-9]{8}/(base|real)", root.as_posix())
    originals = verify(root)
    restored = verify(root.with_name(root.name + "-restore"))
    if root.name == "real":
        models = Counter(m["model"] for r in restored[0].values() for m in r["models"])
        print("Model records", dict(models))
        assert "fixture" not in models
        assert {"qwen2.5:1.5b", "qwen2.5:0.5b"} <= models.keys()
    for before, after in zip(originals, restored):
        assert all(after[key] == record for key, record in before.items())
    assert (
        len(restored[0]) == len(originals[0]) + 2
        and len(restored[1]) == len(originals[1]) + 1
    )
    print(
        "Restore PASS all original runs, experiments, attempts and versions unchanged. Two new runs, one new experiment."
    )
