import asyncio
import difflib
import json
import os
import re
import secrets
import shutil
from contextlib import suppress

import gateway
import jobs
import runtime
import workspace as w
from fastapi import APIRouter
from store import (
    atomic_write,
    digest,
    dump,
    find,
    get,
    listing,
    prior_request,
    remember_request,
    require,
    save,
    settings,
    snapshot,
    tx,
    uid,
)

router = APIRouter(prefix="/api")
terminals = {}


def diff(old, new):
    return "".join(
        line
        for k in sorted(old.keys() | new.keys())
        for line in difflib.unified_diff(
            old.get(k, "").splitlines(True),
            new.get(k, "").splitlines(True),
            "a/" + k,
            "b/" + k,
        )
    )


def info(h):
    repo = get("harness", h)
    files = w.tree(h)
    return dict(
        repo=repo,
        path=os.getenv("HOST_DATA_PATH", "./data").rstrip("/\\") + "/workspaces/" + h,
        files=files,
        hashes={k: digest(v) for k, v in files.items()},
        digest=digest(dump(files)),
        dirs=[
            p.relative_to(w.directory(h)).as_posix()
            for p in w.directory(h).rglob("*")
            if p.is_dir()
            and w.safe(p.relative_to(w.directory(h)).as_posix())
            and not p.is_symlink()
        ],
        status=w.git(h, "status", "--porcelain", "-uall"),
        branch=w.git(h, "branch", "--show-current"),
        branches=w.git(h, "branch", "--format=%(refname:short)").splitlines(),
        history=w.git(h, "log", "-40", "--format=%H %s").splitlines(),
        diff=w.git(h, "diff", "--no-ext-diff", "--no-textconv", "HEAD", "--")[:200000],
    )


@router.get("/harnesses/{h}")
def workspace(h: str):
    with w.workspace_lock:
        return info(h)


@router.get("/versions/{id}")
def frozen(id: str):
    v = get("version", id)
    return dict(**v, files=snapshot(v))


@router.post("/harnesses")
def create(d: dict):
    if d.get("commit"):
        h = get("harness", d["harness"])["id"]
        sha = d["commit"]
        require(re.fullmatch("[a-f0-9]{40,64}", sha), "请提供完整 Git SHA")
        files = w.committed_files(h, sha)
    elif d.get("version"):
        files = frozen(d["version"])["files"]
    elif d.get("template"):
        files = w.template(d["template"])
    elif d.get("copy"):
        files = w.tree(get("harness", d["copy"])["id"])
    else:
        files = d["files"]
    require(
        "harness.yaml" in files and len(dump(files)) < 8388608,
        "请导入包含 harness.yaml 的 UTF-8 源码项目（8 MiB 内）",
    )
    image = get("version", d["version"])["image"] if d.get("version") else runtime.image
    return w.create(d["name"], files, image or runtime.IMAGE)


def dest(h, rel):
    root = w.directory(h)
    require(
        w.safe(rel) and not root.is_symlink() and (root / rel).resolve() == root / rel,
        "路径无效或包含链接",
    )
    return root / rel


@router.post("/harnesses/{h}/files")
def change(h: str, d: dict):
    with w.workspace_lock:
        get("harness", h)
        path = dest(h, d["path"])
        if path.is_dir():
            require(d.get("tree") == digest(dump(w.tree(h))), "目录已变更", 409)
            require(
                all(
                    not p.is_symlink()
                    and w.safe(p.relative_to(w.directory(h)).as_posix())
                    for p in path.rglob("*")
                ),
                "目录含未展示文件，请在外部编辑器中处理",
                409,
            )
        else:
            require(
                (digest(path.read_text()) if path.exists() else None)
                == d.get("expected"),
                "文件已变更，请比较差异后重载或另存",
                409,
            )
        match d["action"]:
            case "rename":
                to = dest(h, d["to"])
                require(not to.exists(), "目标已存在", 409)
                to.parent.mkdir(parents=True, exist_ok=True)
                path.rename(to)
            case "delete":
                if path.is_dir():
                    shutil.rmtree(path)
                else:
                    path.unlink()
            case "mkdir":
                path.mkdir(parents=True)
            case "write":
                require(len(d["content"]) < 8000000, "文件过大")
                path.parent.mkdir(parents=True, exist_ok=True)
                atomic_write(path, d["content"])
            case _:
                require(False, "操作无效")
        return info(h)


def packages(files):
    deps = files.get("requirements.txt", "")
    return deps, [
        x.strip()
        for x in deps.splitlines()
        if x.strip() and not x.lstrip().startswith("#")
    ]


def environment_key(deps):
    return digest(runtime.image + "sdk1" + deps)


def image_for(h):
    deps, names = packages(w.tree(h))
    if not names:
        return runtime.image
    env = find("environment", environment_key(deps))
    require(env, "依赖已变更，请显式构建环境", 409)
    return env["image"]


@router.post("/harnesses/{h}/build")
def build(h: str):
    get("harness", h)
    deps, names = packages(w.tree(h))
    require(
        all(re.fullmatch(r"[\w.-]+==[\w.+-]+", x) for x in names),
        "请使用 package==version 格式锁定依赖",
    )
    if not names:
        return dict(image=runtime.image, log="未声明额外依赖，使用当前基础运行环境")
    key = environment_key(deps)
    tag = "harnesslab-deps:" + key
    if env := find("environment", key):
        if (
            runtime.client.images.list(filters={"reference": tag})
            and runtime.client.images.get(tag).id == env["image"]
        ):
            return env
    dockerfile = f"""FROM harnesslab-pinned:{runtime.image.split(":")[1]}
USER root
COPY requirements.txt /opt/requirements.txt
RUN pip install --no-cache-dir -r /opt/requirements.txt
USER lab
"""
    data = runtime.package({"Dockerfile": dockerfile, "requirements.txt": deps})
    try:
        img, logs = runtime.client.images.build(
            fileobj=data, custom_context=True, tag=tag, rm=True, forcerm=True
        )
    except Exception as exc:
        raise ValueError(str(getattr(exc, "build_log", exc))[-3000:])
    return save("environment", id=key, image=img.id, log=str(list(logs))[-3000:])


@router.post("/harnesses/{h}/git")
def git(h: str, d: dict):
    with w.workspace_lock:
        get("harness", h)
        match d["action"]:
            case "commit":
                w.git(h, "add", "-u", "--", ".")
                if files := w.tree(h):
                    w.git(h, "add", "-f", "--", *files)
                w.git(h, "commit", "-m", d["message"])
            case "branch" | "switch":
                require(re.fullmatch(r"[\w][\w./-]*", d["branch"]), "分支名不合法")
                require(
                    not w.git(h, "status", "--porcelain", "-uall"),
                    "工作树有变更，请先提交",
                    409,
                )
                w.git(
                    h,
                    "switch",
                    *(["-c"] if d["action"] == "branch" else []),
                    d["branch"],
                )
                return info(h)
            case "snapshot":
                pass
            case "compare":
                a = get("version", d["a"])
                b = get("version", d["b"])
                return dict(diff=diff(snapshot(a), snapshot(b)))
            case _:
                require(False, "无效 Git 操作")
        return w.version(h, image_for(h))


def draft(h):
    with w.workspace_lock:
        return w.version(h, image_for(h), True)


@router.post("/harnesses/{h}/test")
async def test(h: str, d: dict):
    get("harness", h)

    v = await asyncio.to_thread(draft, h)
    with tx():
        if d.get("source"):
            scope = "replay:" + h
            if prior := prior_request("run", scope, d["client_request_id"]):
                return prior
            s = jobs.session(dict(version=v["id"], title="Replay"), "studio")
        else:
            s = session(h)
        previous = get("version", s["version"])["manifest"]
        if previous.get("state_schema") != v["manifest"].get("state_schema"):
            s["state"] = {}
        save("session", s, version=v["id"])
        r = jobs.enqueue(dict(d, session=s["id"]), studio=True)
        if d.get("source"):
            remember_request(scope, d["client_request_id"], r)
        return r


@router.get("/harnesses/{h}/session")
def session(h: str):
    get("harness", h)
    with tx():
        sid = "studio-" + h
        return find("session", sid) or jobs.session(
            {"title": "Test Chat"}, "studio", session_id=sid
        )


# Terminal works on an explicitly synchronized copy. Use the container's isolated Python to
# read text only. No archive returned by user code is unpacked on the host.
SCAN = """import os, json, pathlib
root=pathlib.Path.cwd()
out={}
size=0
for base,dirs,files in os.walk(root):
    for name in files:
        p=pathlib.Path(base)/name
        if p.is_file() and not p.is_symlink() and '__pycache__' not in p.parts:
            size+=p.stat().st_size
            if size>8388608: raise ValueError('8 MiB limit')
            out[p.relative_to(root).as_posix()]=p.read_text()
print(json.dumps(out,ensure_ascii=False))
"""


def scan(c, folder):
    result = c.exec_run(["python", "-I", "-c", SCAN], workdir="/work/" + folder)
    require(result.exit_code == 0, "终端仅可导回 UTF-8 文本，且合计不超过 8 MiB")
    files = json.loads(result.output)
    require(
        all(w.safe(k) and isinstance(v, str) for k, v in files.items()),
        "终端含受限路径",
    )
    return files


@router.post("/harnesses/{h}/sync")
def sync(h: str, d: dict):
    get("harness", h)
    key, c = runtime.acquire("studio", h, image_for(h), settings())
    try:
        with w.workspace_lock:
            files = w.tree(h)
            previous = terminals.get(h)
            same = previous and previous["id"] == c.id
            remote = scan(c, previous["folder"]) if same else {}
            change = diff(files, remote)
            check = digest(dump([files, remote]))
            if d["action"] == "preview":
                require(same, "开发容器已回收，请重新打开终端")
                return dict(diff=change, check=check, dirty=previous["base"] != remote)
            if d["action"] == "open" and same:
                return dict(folder=previous["folder"], dirty=files != remote)
            if same:
                require(d.get("check") == check, "请先查看最新差异", 409)
            if d["action"] == "import":
                require(same and remote, "开发副本缺失")
                for name in files.keys() - remote.keys():
                    dest(h, name).unlink()
                for name, body in remote.items():
                    path = dest(h, name)
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_text(body)
                previous["base"] = remote
                return info(h)
            folder = "dev-" + uid()
            runtime.upload(c, files, folder)
            terminals[h] = dict(folder=folder, id=c.id, base=files)
            return dict(folder=folder, dirty=False)
    finally:
        runtime.release(key)


async def terminal(ws, h, token, allowed):
    await ws.accept()
    if not allowed(ws.headers) or not secrets.compare_digest(
        await asyncio.wait_for(ws.receive_text(), 5), token
    ):
        await ws.close(1008)
        return
    get("harness", h)
    key, c = await asyncio.to_thread(
        runtime.acquire, "studio", h, await asyncio.to_thread(image_for, h), settings()
    )
    sock = None
    try:
        folder = terminals[h]
        require(folder["id"] == c.id, "开发容器已回收，请重新连接")
        ex, sock, s = await asyncio.to_thread(
            runtime.open_stream,
            c,
            ["/bin/sh", "-i"],
            tty=True,
            workdir="/work/" + folder["folder"],
        )

        async def read_output():
            while data := await asyncio.to_thread(s.recv, 8192):
                await ws.send_bytes(data)

        async def read_input():
            while True:
                msg = await ws.receive_json()
                if "data" in msg:
                    await asyncio.to_thread(s.sendall, msg["data"].encode())
                if "cols" in msg:
                    await asyncio.to_thread(
                        runtime.client.api.exec_resize,
                        ex,
                        height=int(msg["rows"]),
                        width=int(msg["cols"]),
                    )

        tasks = [asyncio.create_task(fn()) for fn in (read_output, read_input)]
        await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    finally:
        if sock:
            runtime.close_stream(sock, shutdown=True)
        runtime.release(key)
        with suppress(RuntimeError):
            await ws.close()


@router.post("/harnesses/{h}/publish")
async def publish(h: str, d: dict):
    repo = get("harness", h)
    v = get("version", d["version"])
    require(
        v["owner"] == h and not v["draft"] and v["sdk"] == "1",
        "只能发布当前项目的候选提交",
    )
    require(d.get("expected") == repo["published"], "版本已被其他操作更新", 409)
    files = snapshot(v)
    if packages(files)[1]:
        require(
            any(e["image"] == v["image"] for e in listing("environment")),
            "请先重建依赖环境并记录 HEAD",
        )
    scope = d.get("scope", "harness")
    require(scope in ("harness", "project", "global"), "发布范围错误")
    cfg = settings()
    default = None
    if scope == "global":
        default = ("config", "settings", "default_version")
    elif scope == "project":
        default = ("project", d["project"], "version")
    before = None
    if default:
        kind, target, field = default
        before = get(kind, target).get(field)
    rid = uid()

    bundle = gateway.freeze(v["manifest"].get("model"), cfg)

    async def smoke(a, key, c):
        match a["op"]:
            case "model":
                gateway.resolve(bundle, a.get("alias"))
                return await gateway.fixture(
                    dict(messages=a["messages"]), lambda text: None
                )
            case "history" | "tools" | "files":
                return []
            case "search" | "file" | "artifact" | "memory":
                return {}
            case "tool":
                return dict(error="发布自检不执行工具")
            case _:
                raise ValueError("未知 SDK 操作")

    try:
        cfg["timeout"] = min(cfg["timeout"], 20)
        payload = dict(
            entry=v["manifest"]["entry"],
            input="你好",
            session=dict(id=rid, title="自检", state={}),
            project=dict(name="自检", instructions=""),
        )
        result = await runtime.run_once(
            "smoke", rid, v["image"], cfg, files, payload, smoke, 20
        )
        require(isinstance(result["text"], str), "返回值不合法")
    except Exception as exc:
        require(False, "发布验证失败，原指针保持不变。" + str(exc)[:4096], 409)
    with tx():
        current = get("harness", h)
        require(current["published"] == d["expected"], "版本已变更", 409)
        if default:
            record = get(kind, target)
            require(
                record.get(field) == before,
                "全局默认已变更" if scope == "global" else "项目默认已变更",
                409,
            )
            save(kind, record, **{field: v["id"]})
        save("harness", current, published=v["id"])
        return save(
            "release",
            owner=h,
            version=v["id"],
            previous=d["expected"],
            scope=scope,
            prior_default=before,
            smoke_provider="fixture",
            project=d.get("project"),
        )
