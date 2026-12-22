"""Short SQLite transactions. Large immutable values are content addressed."""

import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
import threading
import time
from contextlib import contextmanager
from pathlib import Path

from fastapi import HTTPException

ROOT = Path(os.getenv("DATA_ROOT", "/data"))
DATA_DIRS = ("objects", "traces", "cache", "snapshots", "tmp", "workspaces", "sessions")
for name in (*DATA_DIRS, "config"):
    (ROOT / name).mkdir(exist_ok=True, parents=True)
db = sqlite3.connect(
    ROOT / "harnesslab.db", check_same_thread=False, isolation_level=None
)
db.row_factory = sqlite3.Row
lock = threading.RLock()
db.executescript("""
PRAGMA foreign_keys=ON;
PRAGMA busy_timeout=5000;
PRAGMA journal_mode=WAL;
""")
for migration in sorted(Path("migrations").glob("*.sql")):
    version = int(migration.stem)
    if db.execute("pragma user_version").fetchone()[0] < version:
        db.executescript(
            f"BEGIN IMMEDIATE;\n{migration.read_text()}\nPRAGMA user_version={version};COMMIT;"
        )


@contextmanager
def tx():
    with lock:
        outer = not db.in_transaction
        if outer:
            db.execute("BEGIN IMMEDIATE")
        try:
            yield db
            if outer:
                db.commit()
        except BaseException:
            if outer:
                db.rollback()
            raise


def require(test, message, status=400):
    if not test:
        raise HTTPException(status, message)


def uid():
    return secrets.token_hex(12)


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"), allow_nan=False)


def digest(data):
    return hashlib.sha256(
        data if isinstance(data, bytes) else data.encode()
    ).hexdigest()


def check_space():
    require(
        shutil.disk_usage(ROOT).free > 128 * 1024**2, "磁盘不足，请备份并清理缓存", 507
    )


def atomic_write(path, data, *, private=False):
    tmp = path.with_name(uid()) if private else ROOT / "tmp" / uid()
    mode = 0o600 if private else 0o666
    fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data if isinstance(data, bytes) else data.encode())
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def blob(data, folder="objects"):
    buf = data if isinstance(data, bytes) else dump(data).encode()
    key = digest(buf)
    dest = ROOT / folder / key
    if not dest.exists():
        check_space()
        atomic_write(dest, buf)
    return key


def read(key, folder="objects"):
    require(
        re.fullmatch("[a-f0-9]{64}", key or "") and (ROOT / folder / key).is_file(),
        "快照或文件缺失，无法完整复现",
        409,
    )
    buf = (ROOT / folder / key).read_bytes()
    require(digest(buf) == key, "快照或文件校验失败，无法完整复现", 409)
    return buf


def load(key, folder="objects"):
    return json.loads(read(key, folder))


def rows(sql, args=()):
    with lock:
        return [dict(row) for row in db.execute(sql, args)]


def select_bodies(sql, args=()):
    return [json.loads(r["body"]) for r in rows(sql, args)]


def prior_request(kind, scope, key):
    require(isinstance(key, str) and 0 < len(key) <= 160, "请求 ID 无效")
    found = rows("select run from requests where scope=? and request=?", (scope, key))
    return get(kind, found[0]["run"]) if found else None


def remember_request(scope, request, record):
    db.execute("insert into requests values(?,?,?)", (scope, request, record["id"]))


def pick(obj, fields):
    """Project a record using a whitespace-separated allowlist."""
    return {k: obj[k] for k in fields.split() if k in obj}


def omit(obj, *fields):
    return {k: v for k, v in obj.items() if k not in fields}


def valid_endpoint(url):
    return isinstance(url, str) and re.fullmatch(r"https?://[^/?#@]+(?:/[^?#]*)?", url)


def snapshot(record, field="snapshot"):
    return load(record[field], "snapshots")


def strings(value):
    return isinstance(value, list) and all(isinstance(x, str) for x in value)


def find(kind, id):
    result = select_bodies("select body from records where kind=? and id=?", (kind, id))
    return result[0] if result else None


def get(kind, id):
    obj = find(kind, id)
    require(obj, f"{kind} 不存在", 404)
    return obj


def listing(kind, owner=None, limit=None, *, statuses=None):
    q = "select body from records where kind=?"
    args = [kind]
    if owner is not None:
        q += " and owner=?"
        args.append(owner)
    if statuses:
        q += " and status in (" + ",".join("?" for _ in statuses) + ")"
        args.extend(statuses)
    if limit is None:
        limit = -1 if statuses else 10000
    order = "asc" if statuses else "desc"
    return select_bodies(q + f" order by created {order} limit ?", (*args, limit))


def save(kind, obj=None, **changes):
    now = time.time()
    x = {"created": now, **(obj or {}), **changes, "updated": now}
    if "id" not in x:
        x["id"] = uid()
    with lock:
        db.execute(
            """insert into records values(:kind,:id,:owner,:status,:created,:body)
            on conflict(kind,id) do update set body=excluded.body,owner=excluded.owner,status=excluded.status""",
            dict(owner="", status="") | x | dict(kind=kind, body=dump(x)),
        )
    return x


def delete(kind, id):
    with lock:
        db.execute("delete from records where kind=? and id=?", (kind, id))


TAVILY_URL = "https://api.tavily.com/search"
TAVILY_KEY = ROOT / "config" / "tavily.key"


def settings():
    cfg = get("config", "settings")
    if cfg.get("search_provider", "custom") == "custom" and cfg.get("search"):
        cfg["search_provider"] = "custom"
    else:
        cfg.update(search_provider="tavily", search=TAVILY_URL)
    cfg["tavily_configured"] = TAVILY_KEY.is_file()
    return cfg


if not find("config", "settings"):
    save(
        "config",
        id="settings",
        installation=uid(),
        default_version="",
        model="fixture",
        aliases={"default": "fixture"},
        cpu=1,
        memory=384,
        pids=80,
        timeout=120,
        idle=600,
        output=1048576,
        attachment=20,
        parallel=1,
        policy="semi",
        rules={},
        tools=["read", "write", "python"],
        retention=0,
        cache_mb=512,
        developer=False,
        search="",
        mcp="",
        calls=12,
    )
    save(
        "model",
        id="fixture",
        name="测试模型",
        model="fixture",
        provider="fixture",
        tools=True,
        vision=True,
    )
    save(
        "project",
        id="home",
        name="默认项目",
        instructions="",
        memory={},
        assets=[],
        skills=[],
    )


def redact(data):
    if isinstance(data, dict):
        return {
            k: (
                "••••"
                if re.search(
                    r"(?i)^(api[_-]?key|authorization|password|token|secret|cookie)$", k
                )
                else redact(v)
            )
            for k, v in data.items()
        }
    if isinstance(data, list):
        return [redact(v) for v in data]
    if isinstance(data, str):
        if data.startswith("data:image/") and ";base64," in data:
            return {"image_digest": digest(data), "size": len(data), "redacted": True}
        return re.sub(
            r"(?i)(bearer\s+|sk-|(?:api[_-]?key|password|secret)\s*[=:]\s*)[^\s\"',]+",
            r"\1••••",
            data,
        )
    return data
