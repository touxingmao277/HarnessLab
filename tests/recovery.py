import json
import os
import sys
import urllib.request as http
from pathlib import Path

from client import (
    api,
    base,
    experiment,
    send,
    until,
    wait,
)

f = Path(os.environ["QA_DIR"]) / "base.json"
state = api("state")
if sys.argv[1] == "before":
    s = api("sessions", {"policy": "auto"})
    first = wait(
        send(s, '/tool write {"name":"backup.txt","content":"persistent-content"}')
    )
    asset = first["artifacts"][0]["id"]
    assert api("assets/" + asset + "/preview")["text"] == "persistent-content"
    assert api("storage")["bytes"]["cache"] > 0
    ds = api("datasets", {"name": "恢复验收"})
    case = api("runs/" + first["id"] + "/case")
    c = api(
        "datasets/" + ds["id"] + "/import",
        {"text": json.dumps([case]), "confirm": True},
    )
    assert len(c["valid"]) == 1
    origin = api("harnesses/default")
    api("settings", {"cache_mb": 93}, "PATCH")
    x = send(s, "/timeout")
    until(x, "model.started")
    assert api("runs/" + x["id"])["status"] == "running"
    state = api("state")
    lab = api("lab")
    ex = next(x for x in lab["experiments"] if x["status"] == "completed")
    f.write_text(
        json.dumps(
            {
                "run": x["id"],
                "session": s["id"],
                "first": first["id"],
                "asset": asset,
                "version": api("versions/" + s["version"]),
                "dataset": ds["id"],
                "case": api("datasets/" + ds["id"] + "/cases")[0],
                "head": origin["history"][0],
                "config": api("export"),
                "first_message": api("sessions/" + s["id"] + "/messages")[1]["content"],
                "counts": [len(state[k]) for k in ("versions", "projects", "sessions")],
                "install": state["settings"]["installation"],
                "experiment": ex["id"],
                "summary": api("experiments/" + ex["id"])["summary"],
                "sha": api("harnesses/default")["digest"],
            }
        )
    )
    print("before", x["id"])
else:
    old = json.loads(f.read_text())
    assert old["install"] == state["settings"]["installation"]
    assert old["counts"] == [
        len(state[k]) for k in ("versions", "projects", "sessions")
    ]
    assert old["sha"] == api("harnesses/default")["digest"]
    assert api("runs/" + old["run"])["status"] == "interrupted"
    interrupted = api("runs/" + old["run"])
    assert (
        interrupted["usage"]["calls"] == 1
        and interrupted["usage"]["input_tokens"] is None
    ), interrupted
    assert not state["runtime"]["containers"]
    assert old["summary"] == api("experiments/" + old["experiment"])["summary"]
    assert "credential" not in json.dumps(api("export"))
    assert api("export") == old["config"] and state["settings"]["cache_mb"] == 93
    assert api("harnesses/default")["history"][0] == old["head"]
    assert api("versions/" + old["version"]["id"]) == old["version"]
    assert api("datasets/" + old["dataset"] + "/cases") == [old["case"]]
    msgs = api("sessions/" + old["session"] + "/messages")
    assert (
        len(msgs) == 4
        and msgs[1]["content"] == old["first_message"]
        and msgs[-1]["status"] == "interrupted"
    )
    assert http.urlopen(base + "assets/" + old["asset"]).read() == b"persistent-content"
    assert len(api("runs/" + old["first"] + "/trace")) > 3
    assert api("assets/" + old["asset"] + "/preview")["text"] == "persistent-content"
    assert api("storage")["bytes"]["cache"] > 0
    assert api("storage/clean", {})["bytes"]["cache"] == 0
    assert api("assets/" + old["asset"] + "/preview")["text"] == "persistent-content"
    assert (
        api("runs/" + old["first"] + "/case")["recordings"] == old["case"]["recordings"]
    )
    if sys.argv[1] == "restore":
        resumed = wait(send({"id": old["session"]}, "你好"))
        assert (
            resumed["version"] == old["version"]["id"]
            and resumed["status"] == "succeeded"
        )

        ex = experiment(dataset=old["dataset"], baseline=old["version"]["id"])
        assert ex["items"][0]["status"] == "succeeded"
        assert (
            api("runs/" + ex["items"][0]["runs"][0])["tool_log"][0]["action"]
            == "recorded"
        )
    assert api("runs/" + old["run"] + "/input")["input"] == "/timeout"
    print("Recovery PASS", sys.argv[1], old["install"], old["counts"])
