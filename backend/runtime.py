"""Own all Docker operations. No host paths or credentials enter a job."""

import asyncio
import io
import json
import socket
import struct
import tarfile
import threading
import time
from contextlib import asynccontextmanager, suppress

import docker
from store import digest, dump, require, settings
from workspace import safe

LABEL = "harnesslab.installation"
IMAGE = "harnesslab-runner:local"
MAX_FRAME = 8388608
client, image, error = None, "", ""
pool = {}
guard = threading.RLock()


def clear_owned():
    if client:
        for container in client.containers.list(
            all=True, filters={"label": LABEL + "=" + settings()["installation"]}
        ):
            with suppress(docker.errors.NotFound):
                container.remove(force=True)
        pool.clear()


def connect():
    global client, image, error
    try:
        client = docker.from_env(timeout=12)
        clear_owned()
        runner = client.images.get(IMAGE)
        image = runner.id
        runner.tag("harnesslab-pinned", image.split(":")[-1])
        error = ""
    except Exception as exc:
        error = f"Docker 不可用，请启动引擎并重建 runner-init 后重启应用。{exc}"


def status():
    with guard:
        return dict(
            image=image,
            error=error,
            containers=[
                dict(key=k, id=v["c"].short_id, active=v["active"])
                for k, v in pool.items()
            ],
        )


def discard(key):
    with guard:
        obj = pool.pop(key, None)
    if obj:
        with suppress(docker.errors.NotFound):
            obj["c"].remove(force=True)


def reap():
    with guard:
        for key, x in list(pool.items()):
            if not x["active"] and time.monotonic() - x["last"] > x["idle"]:
                discard(key)


def acquire(role, owner, img, cfg):
    require(client and img and not error, error or "缺少镜像", 503)
    limits = [cfg[k] for k in ("cpu", "memory", "pids")]
    key = f"{role}.{owner}.{digest(img + str(limits))[:12]}"
    with guard:
        if key in pool:
            pool[key]["active"] += 1
            return key, pool[key]["c"]
    require(img.startswith("sha256:"), "镜像未锁定，请重建环境", 409)
    client.images.get(img)
    c = client.containers.create(
        img,
        ["sleep", "infinity"],
        detach=True,
        user="10001:10001",
        network_mode="none",
        read_only=True,
        cap_drop=["ALL"],
        security_opt=["no-new-privileges"],
        mem_limit=f"{cfg['memory']}m",
        nano_cpus=int(cfg["cpu"] * 1e9),
        pids_limit=cfg["pids"],
        init=True,
        tmpfs={
            "/tmp": "rw,nosuid,size=64m",
            "/work": "rw,nosuid,size=128m,uid=10001,gid=10001,mode=0700",
        },
        labels={
            LABEL: cfg["installation"],
            "harnesslab.role": role,
            "harnesslab.owner": owner,
            "harnesslab.expires": str(int(time.time() + cfg["idle"] + cfg["timeout"])),
        },
    )
    try:
        c.start()
    except Exception:
        c.remove(force=True)
        raise
    with guard:
        if key in pool:
            c.remove(force=True)
            pool[key]["active"] += 1
            return key, pool[key]["c"]
        pool[key] = dict(c=c, active=1, idle=cfg["idle"], last=time.monotonic())
    return key, c


def release(key, remove=False):
    with guard:
        if key in pool:
            pool[key]["active"] -= 1
            pool[key]["last"] = time.monotonic()
            if remove and not pool[key]["active"]:
                discard(key)


def release_job(key, c, rid, reuse):
    # A shared Studio container can outlive the run. Only remove our own directory.
    if reuse:
        with suppress(Exception):
            c.exec_run(
                [
                    "python",
                    "-I",
                    "-c",
                    "import shutil,sys;shutil.rmtree(sys.argv[1])",
                    "/work/" + rid,
                ]
            )
    release(key, not reuse)


def python(container, rid, code):
    require(len(code) < 64000, "脚本过长")
    cmd = ["timeout", "-k", "1", "12", "python", "-I", "-c", code]
    api = client.api
    key = api.exec_create(container.id, cmd, workdir="/work/" + rid)["Id"]
    buf = bytearray()
    for chunk in api.exec_start(key, stream=True):
        buf.extend(chunk[: 64001 - len(buf)])
    rc = api.exec_inspect(key)["ExitCode"]
    result = dict(
        stdout=buf[:64000].decode(errors="replace"),
        truncated=len(buf) > 64000,
        exit_code=rc,
    )
    if rc != 0:
        result["error"] = "Python 执行超时" if rc in (124, 137) else "Python 执行失败"
    return result


def package(files, folder=""):
    data = io.BytesIO()
    with tarfile.open(fileobj=data, mode="w") as archive:
        for rel, body in files.items():
            require(safe(rel), "无效文件路径")
            b = body.encode() if isinstance(body, str) else body
            entry = tarfile.TarInfo(f"{folder}/{rel}" if folder else rel)
            entry.size = len(b)
            entry.uid = entry.gid = 10001 if folder else 0
            archive.addfile(entry, io.BytesIO(b))
    data.seek(0)
    return data


def open_stream(c, argv, *, workdir=None, tty=False, timeout=None):
    ex = client.api.exec_create(c.id, argv, stdin=True, tty=tty, workdir=workdir)
    sock = client.api.exec_start(ex["Id"], tty=tty, socket=True)
    stream = getattr(sock, "_sock", sock)
    stream.settimeout(timeout)
    return ex["Id"], sock, stream


def upload(c, files, folder):
    data = package(files, folder)
    # Docker Desktop rejects put_archive on read-only rootfs even with nested tmpfs.
    cmd = "import sys,tarfile;tarfile.open(fileobj=sys.stdin.buffer,mode='r|').extractall('/work',filter='data');print('ok')"
    _, sock, s = open_stream(c, ["python", "-I", "-c", cmd], timeout=15)
    try:
        s.sendall(data.getvalue())
        s.shutdown(socket.SHUT_WR)
        response = b""
        while chunk := s.recv(8192):
            response += chunk
        require(response.endswith(b"ok\n"), "传输快照失败 " + str(response[-500:]))
    finally:
        close_stream(sock)


def start(c, files, rid):
    upload(c, files, rid)
    return open_stream(
        c, ["python", "-u", "/opt/runner/start.py"], workdir="/work/" + rid
    )


def frames(s):
    stream = s.makefile("rb")
    buf = b""
    while header := stream.read(8):
        channel, length = struct.unpack(">BxxxI", header)
        if length > MAX_FRAME:
            raise ValueError("Docker 帧过大")
        data = stream.read(length)
        if channel == 2:
            yield ("stderr", data.decode(errors="replace"))
            continue
        buf += data
        while b"\n" in buf:
            line, buf = buf.split(b"\n", 1)
            if len(line) > MAX_FRAME:
                raise ValueError("SDK 帧过大")
            yield ("frame", json.loads(line))
        if len(buf) > MAX_FRAME:
            raise ValueError("SDK 帧过大")
    raise RuntimeError("Docker 通道断开")


async def run(c, rid, files, payload, handle, emit):
    _, sock, s = await asyncio.to_thread(start, c, files, rid)
    tasks, seen = set(), set()
    mutex = asyncio.Lock()

    async def send(kind, data, key):
        frame = dict(
            kind=kind, protocol_version=1, request_id=key, run_id=rid, payload=data
        )
        b = (dump(frame) + "\n").encode()
        require(len(b) <= MAX_FRAME, "响应过大")
        async with mutex:
            await asyncio.to_thread(s.sendall, b)

    async def reply(key, args):
        try:
            value = await handle(args, key, c)
            await send("result", value, key)
        except Exception as exc:
            await send("error", str(exc)[:4096], key)

    try:
        await send("start", payload, rid)
        it = frames(s)
        while True:
            kind, frame = await asyncio.to_thread(next, it)
            if kind == "stderr":
                emit("log", {"text": frame})
                continue
            require(
                frame["protocol_version"] == 1 and frame["run_id"] == rid,
                "协议或 Run ID 错误",
            )
            data = frame["payload"]
            match frame["kind"]:
                case "done":
                    return data
                case "error":
                    raise RuntimeError(data)
                case "event":
                    name = data["type"]
                    if name not in (
                        "span.started",
                        "span.ended",
                        "metric.recorded",
                        "log",
                        "progress",
                    ):
                        name = "custom." + name
                    emit(name, data["payload"], parent=data.get("parent"))
                case "request":
                    require(len(tasks) < 32, "SDK 并发超限")
                    request = frame["request_id"]
                    require(
                        isinstance(request, str)
                        and request
                        and request not in seen
                        and len(request) <= 128,
                        "SDK 请求 ID 无效或重复",
                    )
                    seen.add(request)
                    task = asyncio.create_task(reply(request, data))
                    tasks.add(task)
                    task.add_done_callback(tasks.discard)
                case _:
                    raise ValueError("非法协议帧")
    except asyncio.CancelledError:
        with suppress(Exception):
            await asyncio.wait_for(send("cancel", {}, rid), 0.3)
        raise
    finally:
        for task in tasks:
            task.cancel()
        close_stream(sock, shutdown=True)
        await asyncio.gather(*tasks, return_exceptions=True)


async def lease(role, owner, img, cfg):
    creating = asyncio.create_task(asyncio.to_thread(acquire, role, owner, img, cfg))
    try:
        return await asyncio.shield(creating)
    except asyncio.CancelledError:
        key, _ = await creating
        await asyncio.to_thread(release, key, True)
        raise


@asynccontextmanager
async def isolated(role, owner, image, cfg):
    """Single-use runner. Never put an evaluator, release check or MCP process back in the idle pool."""
    key, container = await lease(role, owner, image, cfg)
    try:
        yield container
    finally:
        await asyncio.to_thread(release, key, True)


def close_stream(sock, shutdown=False):
    if shutdown:
        with suppress(OSError):
            getattr(sock, "_sock", sock).shutdown(socket.SHUT_RDWR)
    # docker-py keeps the HTTP response alive on the hijacked socket.
    response = getattr(sock, "_response", None)
    if response is not None:
        original = getattr(response.raw, "_original_response", None)
        if original is not None and not original.closed:
            original.close()
        response.close()
    sock.close()


async def run_once(role, rid, image, cfg, files, payload, handler, timeout):
    async with isolated(role, rid, image, cfg) as c:
        async with asyncio.timeout(min(cfg["timeout"], timeout)):
            return await run(c, rid, files, payload, handler, lambda *a, **k: None)
