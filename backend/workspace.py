import os
import re
import subprocess
import threading
from pathlib import Path

import yaml
from store import ROOT, blob, digest, find, get, require, save, settings, uid

BASE = ROOT / "workspaces"
workspace_lock = threading.RLock()


def safe(name):
    return (
        isinstance(name, str)
        and 0 < len(name) < 300
        and not re.search(r"[:\\\x00-\x1f]", name)
        and all(
            p.lower()
            not in (
                "",
                ".",
                "..",
                ".git",
                "__pycache__",
                "node_modules",
                ".venv",
                ".cache",
                "config.key",
                "credentials.json",
                "id_rsa",
                "id_ed25519",
                "secrets.json",
                ".netrc",
            )
            and not p.endswith((" ", "."))
            and not p.lower().startswith((".env", ".git/"))
            and not p.lower().endswith((".pyc", ".pem", ".key"))
            for p in name.split("/")
        )
    )


def directory(h):
    require(re.fullmatch("[a-zA-Z0-9_-]+", h), "目录 ID 无效")
    return BASE / h


def git(h, *args, raw=False):
    proc = subprocess.run(
        [
            "git",
            "-c",
            "safe.directory=" + str(directory(h)),
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "user.name=HarnessLab",
            "-c",
            "user.email=local@localhost",
            "-c",
            "core.quotePath=false",
            *args,
        ],
        cwd=directory(h),
        capture_output=True,
        timeout=20,
        env={
            "PATH": os.environ["PATH"],
            "GIT_CONFIG_NOSYSTEM": "1",
            "HOME": "/nonexistent",
            "GIT_TERMINAL_PROMPT": "0",
        },
    )
    require(
        proc.returncode == 0,
        proc.stderr.decode(errors="replace")[:1000]
        or proc.stdout.decode(errors="replace")[:1000],
        409,
    )
    return (
        proc.stdout.decode()
        if raw
        else proc.stdout.decode(errors="replace").rstrip("\n")
    )


def tree(h):
    root = directory(h)
    result = {}
    size = 0
    for base, dirs, files in os.walk(root):
        dirs[:] = [d for d in dirs if safe(d) and not (Path(base) / d).is_symlink()]
        for name in files:
            path = Path(base) / name
            rel = path.relative_to(root).as_posix()
            if safe(rel) and not path.is_symlink() and path.is_file():
                size += path.stat().st_size
                require(size <= 8388608, "源码超过 8 MiB")
                result[rel] = path.read_text(encoding="utf-8")
    return dict(sorted(result.items()))


def committed_files(h, sha):
    paths = git(h, "ls-tree", "-r", "-z", "--name-only", sha).split("\x00")
    return {
        path: git(h, "show", sha + ":" + path, raw=True) for path in paths if safe(path)
    }


def version(h, image, draft=False):
    with workspace_lock:
        repo = get("harness", h)
        files = tree(h)
        sha = git(h, "rev-parse", "HEAD")
        if not draft:
            # Read the commit itself. The editable tree can change between disk reads.
            committed = {
                k: v.replace("\r\n", "\n") for k, v in committed_files(h, sha).items()
            }
            require(files == committed, "请先保存并提交工作树", 409)
        meta = yaml.safe_load(files.get("harness.yaml", "")) or {}
        require(
            isinstance(meta, dict)
            and str(meta.get("sdk")) == "1"
            and re.fullmatch(r"\w+(\.\w+)*:\w+", meta.get("entry", "")),
            "请检查 harness.yaml 入口和 SDK 版本",
        )
        snap = blob(files, "snapshots")
        key = digest(h + sha + image + snap + str(draft))[:24]
        return find("version", key) or save(
            "version",
            id=key,
            owner=h,
            name=repo["name"],
            sha=sha,
            snapshot=snap,
            image=image,
            manifest=meta,
            draft=draft,
            sdk="1",
            message=git(h, "log", "-1", "--format=%s"),
        )


def create(name, files, image, h=None):
    h = h or uid()
    dest = directory(h)
    dest.mkdir(exist_ok=True)
    for rel, body in files.items():
        require(safe(rel), "无效源码路径")
        path = dest / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        if not path.exists():
            path.write_text(body, encoding="utf-8")
    git(h, "init", "-b", "main")
    git(h, "add", "-f", "--", *tree(h).keys())
    git(h, "commit", "--allow-empty", "-m", "初始工作区")
    repo = save("harness", id=h, name=name, published="")
    if "harness.yaml" in files:
        v = version(h, image)
        return save("harness", repo, initial=v["id"])
    return repo


def template(name):
    require(name in ("blank", "default", "minimal"), "未知模板")
    root = Path("templates") / name
    return {
        p.relative_to(root).as_posix(): p.read_text()
        for p in root.rglob("*")
        if p.is_file()
    }


def seed(image):
    for h in ("minimal", "default", "blank"):
        if not find("harness", h) and (Path("templates") / h).exists():
            repo = create(h.capitalize(), template(h), image, h)
            if h != "blank":
                save("harness", repo, published=repo["initial"])
                if not settings()["default_version"] or (
                    h == "default"
                    and settings()["default_version"]
                    == get("harness", "minimal")["initial"]
                ):
                    save("config", settings(), default_version=repo["initial"])
