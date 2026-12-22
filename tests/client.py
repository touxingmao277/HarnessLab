import json
import os
import re
import time
import urllib.request as http
from uuid import uuid4

root = os.environ["DATA_PATH"]
url = os.environ["LAB_URL"]
if (
    not __debug__
    or not re.fullmatch(r"\./\.cache/tests/[a-f0-9]{8}/(base|real)(-restore)?", root)
    or not re.fullmatch(r"http://127\.0\.0\.1:\d+", url)
):
    raise RuntimeError("Use tests/accept.ps1 with a disposable Compose project")
base = url + "/api/"
token = ""


def api(path, data=None, method=None):
    global token
    req = http.Request(
        base + path,
        None if data is None else json.dumps(data).encode(),
        {"X-Local-Token": token, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with http.urlopen(req, timeout=90) as resp:
            obj = json.load(resp)
            if path == "state":
                token = obj["token"]
            return obj
    except http.HTTPError as e:
        raise RuntimeError(e.code, e.read().decode()) from e


def wait(r):
    for _ in range(600):
        x = api("runs/" + r["id"])
        if x["status"] not in ["queued", "running", "waiting_approval"]:
            return x
        time.sleep(0.1)
    raise TimeoutError()


def send(s, text, **opts):
    return api(
        "runs",
        dict(
            session=s["id"], input=text, client_request_id=str(time.time_ns()), **opts
        ),
    )


if api("storage")["directory"] != root:
    raise RuntimeError("Wrong data mount")
state = api("state")


def create():
    h = api("harnesses", {"name": "开发副本", "template": "minimal"})
    return "harnesses/" + h["id"] + "/"


def write(h, code):
    sha = api(h[:-1])["hashes"]["main.py"]
    return api(
        h + "files",
        {"action": "write", "path": "main.py", "content": code, "expected": sha},
    )


def test(h, source=""):
    return wait(
        api(
            h + "test",
            {
                "input": "hello",
                "client_request_id": str(time.time_ns()),
                "source": source,
            },
        )
    )


def experiment(**d):
    e = api("experiments", d)
    for _ in range(600):
        r = api("experiments/" + e["id"])
        if r["status"] in ("completed", "cancelled"):
            return r
        time.sleep(0.3)
    raise TimeoutError()


def commit(h, code):
    write(h, code)
    return api(h + "git", {"action": "commit", "message": code[:30]})["id"]


def publish(h, v, expected="", scope="global"):
    return api(h + "publish", {"version": v, "expected": expected, "scope": scope})


def assert409(fn):
    try:
        fn()
        assert False
    except RuntimeError as e:
        assert e.args[0] == 409, e


def trace(x):
    return api("runs/" + x["id"] + "/trace")


def until(r, event):
    for _ in range(600):
        for item in trace(r):
            if item["type"] == event:
                return item
        if api("runs/" + r["id"])["status"] not in (
            "running",
            "queued",
            "waiting_approval",
        ):
            break
        time.sleep(0.1)
    raise AssertionError((r["id"], event, api("runs/" + r["id"])["text"][:100]))


def upload(s, filename, data, attach=False):
    boundary = uuid4().hex
    raw = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\nContent-Type: application/octet-stream\r\n\r\n'.encode()
        + data
        + f"\r\n--{boundary}--\r\n".encode()
    )
    req = http.Request(
        base + "assets?owner=" + s["id"] + ("&attach=true" if attach else ""),
        raw,
        {
            "Content-Type": "multipart/form-data; boundary=" + boundary,
            "X-Local-Token": token,
        },
    )
    with http.urlopen(req) as resp:
        return json.load(resp)


def check_asset(session, filename, data, expected, *, full_text=False):
    asset = upload(session, filename, data)
    path = "assets/" + asset["id"]
    with http.urlopen(base + path) as response:
        assert response.read() == data, filename
    preview = api(path + "/preview")
    if full_text:
        assert expected in preview["text"] and not preview["truncated"], preview
    else:
        assert expected in str(preview), filename
    return asset


def project(mark):
    p = api("projects", {"name": mark})
    api(
        "records/project/" + p["id"],
        {
            "instructions": mark + " instructions",
            "memory": {"project": mark},
            "skills": [mark + " skill"],
            "rules": {"write": "deny", "python": "allow"},
        },
        "PATCH",
    )
    upload(p, "shared.txt", mark.encode(), attach=True)
    return api("sessions", {"project": p["id"], "policy": "semi"})


def import_cases(case, label, prompt, expected):
    ds = api("datasets", {"name": label})
    path = "datasets/" + ds["id"] + "/import"
    raw = json.dumps(case)
    second = json.dumps(
        {"id": "b", "input": prompt, "expected": {"contains": expected}}
    )
    imp = api(path, {"text": f"{raw}\ninvalid\n{raw}\n{second}", "confirm": True})
    assert len(imp["valid"]) == len(imp["errors"]) == 2, imp
    assert not api(path, {"text": "[" + raw + "]", "confirm": True})["valid"]
    return ds, imp


def regrade(r):
    bad = api(
        "evaluators",
        {
            "name": "broken",
            "code": "def evaluate(case,result): raise ValueError('评分失败')",
        },
    )
    i = r["items"][0]
    route = "items/" + i["id"] + "/score"
    assert api(route, {"evaluator": bad["id"]})["evaluation_error"]
    assert api(route, {"evaluator": "contains"})["runs"] == i["runs"]
