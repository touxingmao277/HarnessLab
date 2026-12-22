import json
import os
import re
import shutil
import time

import assets
import gateway
import jobs
import tools
from fastapi import APIRouter, UploadFile
from fastapi.responses import FileResponse
from store import (
    DATA_DIRS,
    ROOT,
    TAVILY_KEY,
    TAVILY_URL,
    atomic_write,
    check_space,
    db,
    delete,
    dump,
    find,
    get,
    listing,
    pick,
    redact,
    require,
    rows,
    save,
    settings,
    snapshot,
    strings,
    tx,
    valid_endpoint,
)

router = APIRouter(prefix="/api")


@router.post("/projects")
def project(d: dict):
    return save(
        "project", name=d["name"], memory={}, instructions="", skills=[], assets=[]
    )


def validate_permissions(data, inherit=True):
    require(
        (inherit and not data.get("policy"))
        or data.get("policy") in ("manual", "semi", "auto", "custom"),
        "权限模式无效",
    )
    rules = data.get("rules", {})
    require(
        isinstance(rules, dict)
        and all(v in ("allow", "deny", "ask") for v in rules.values()),
        "工具规则必须是 ask、deny 或 allow",
    )


@router.patch("/records/{kind}/{id}")
def update(kind: str, id: str, d: dict):
    allowed = {
        "session": "title policy model memory",
        "project": "name instructions skills model policy memory rules version",
        "harness": "name",
        "dataset": "name",
    }
    require(kind in allowed, "类型无效")
    if d.get("version"):
        require(not get("version", d["version"])["draft"], "项目不能使用未提交的草稿")
    validate_permissions(d)
    if d.get("model"):
        gateway.freeze(d["model"])
    require(isinstance(d.get("memory", {}), dict), "记忆需要一个 JSON 对象")
    require(strings(d.get("skills", [])), "技能需要字符串数组")
    with tx():
        return save(kind, get(kind, id), **pick(d, allowed[kind]))


@router.delete("/records/{kind}/{id}")
def remove(kind: str, id: str):
    require(
        kind
        in ("project", "session", "harness", "model", "case", "dataset", "evaluator"),
        "类型无效",
    )
    with tx():
        obj = get(kind, id)
        protected = {
            "home",
            "minimal",
            "default",
            "blank",
            "fixture",
            "contains",
            "inbox",
        }
        require(id not in protected, "内置内容不允许删除")
        if kind == "model":
            refs = (listing(k) for k in ("project", "session", "version"))
            used = id in dump(settings()) or any(
                id in dump(records) for records in refs
            )
            require(not used, "请先移除别名和默认模型引用", 409)
        if kind == "harness":
            versions = {v["id"] for v in listing("version", id)}
            if settings()["default_version"] in versions:
                save(
                    "config",
                    settings(),
                    default_version=get("harness", "default")["initial"],
                )
            for project in listing("project"):
                if project.get("version") in versions:
                    save("project", project, version="")
            save("archived", obj)
        if kind == "dataset":
            for case in listing("case", id):
                delete("case", case["id"])
        sessions = listing("session", id) if kind == "project" else []
        if kind == "session":
            sessions.append(obj)
        for s in sessions:
            jobs.ensure_idle(s["id"], "请先停止任务")
            db.execute("delete from messages where session=?", (s["id"],))
            delete("session", s["id"])
        if kind == "case":
            ds = get("dataset", obj["owner"])
            save("dataset", ds, revision=ds["revision"] + 1)
        if kind != "session":
            delete(kind, id)
    if kind == "model":
        gateway.revoke(obj.get("credential"))
    return {"ok": True}


def validate_endpoints(cfg):
    for k in ("mcp", "search"):
        if k == "mcp" and cfg[k].startswith("stdio:"):
            argv = json.loads(cfg[k][6:])
            require(strings(argv) and argv, "请输入有效的容器命令数组")
            continue
        require(
            not cfg[k] or valid_endpoint(cfg[k]), "外部工具地址不允许包含凭据和查询参数"
        )


@router.patch("/settings")
@tx()
def patch(d: dict):
    cfg = settings()
    old_mcp = cfg["mcp"]
    fixed = {"installation", "default_version", "mcp_tools", "tavily_configured"}
    cfg.update({k: d[k] for k in d.keys() & cfg.keys() - fixed})
    validate_permissions(cfg, inherit=False)
    for k, low, high in (
        ("cpu", 0.1, 16),
        ("memory", 96, 8192),
        ("pids", 16, 512),
        ("timeout", 1, 3600),
        ("idle", 2, 86400),
        ("output", 4096, 4194304),
        ("parallel", 1, 8),
        ("attachment", 1, 100),
        ("calls", 1, 100),
        ("cache_mb", 0, 65536),
        ("retention", 0, 3650),
    ):
        require(
            isinstance(cfg[k], int if k != "cpu" else (int, float))
            and low <= cfg[k] <= high,
            f"{k} 取值应在 {low} 到 {high}",
        )
    require(cfg["search_provider"] in ("custom", "tavily"), "未知搜索协议")
    if cfg["search_provider"] == "tavily":
        cfg["search"] = TAVILY_URL
    validate_endpoints(cfg)
    require(
        isinstance(cfg["aliases"], dict) and isinstance(cfg["tools"], list),
        "别名、规则或工具配置格式有误",
    )
    require(
        all(isinstance(v, str) for v in cfg["aliases"].values())
        and all(not find("model", k) for k in cfg["aliases"]),
        "别名不能与连接 ID 重名",
    )
    if cfg["mcp"] != old_mcp:
        cfg["mcp_tools"] = []
    gateway.freeze(cfg=cfg)
    key = (d.get("tavily_key") or "").strip()
    if key:
        require(
            not d.get("clear_tavily")
            and key.isascii()
            and key.isprintable()
            and " " not in key
            and len(key) <= 512,
            "请检查 Tavily 密钥格式",
        )
        atomic_write(TAVILY_KEY, key, private=True)
    elif d.get("clear_tavily"):
        TAVILY_KEY.unlink(missing_ok=True)
    cfg.pop("tavily_configured", None)
    save("config", cfg)
    return settings()


@router.post("/mcp/discover")
async def discover(d: dict | None = None):
    cfg = settings()
    target = (d or {}).get("mcp", cfg["mcp"])
    require(isinstance(target, str) and target.strip(), "请先导入 MCP 服务")
    validate_endpoints(dict(cfg, mcp=target))
    try:
        result = await tools.mcp(target, "tools/list", {})
    except Exception as exc:
        raise ValueError(
            "MCP 发现失败，请检查服务地址和网络连接。 " + str(exc)
        ) from exc
    items = result.get("tools") if isinstance(result, dict) else None
    require(isinstance(items, list) and items, "服务没有返回可用工具，原配置已保留")
    schemas = []
    for tool in items:
        match tool:
            case {"name": str(name), "inputSchema": dict(params)} if re.fullmatch(
                r"[\w.-]+", name
            ):
                schemas.append(
                    tools.schema("mcp_" + name, tool.get("description", ""), params)
                )
            case _:
                require(False, "工具名称或参数定义无效")
    with tx():
        current = settings()
        require(current["mcp"] == cfg["mcp"], "发现期间服务地址有变更，请重新发现", 409)
        if d and "mcp" in d:
            current["mcp"] = target
            if "mcp" not in current["tools"]:
                current["tools"].append("mcp")
        save("config", current, mcp_tools=schemas)
    return schemas


@router.get("/tools")
def registered():
    cfg = settings()
    return [
        dict(
            **x,
            decision=tools.policy(cfg, x["function"]["name"]),
            **tools.describe(x["function"]["name"]),
        )
        for x in tools.schemas(cfg)
    ]


@router.post("/assets")
def upload(owner: str, file: UploadFile, attach: bool = False):
    p = find("project", owner)
    require(p or find("session", owner), "附件归属不存在")
    check_space()
    obj = assets.make(
        owner, file.filename, file.file.read(settings()["attachment"] * 1048576 + 1)
    )
    if p and attach:
        with tx():
            p = get("project", owner)
            save("project", p, assets=p["assets"] + [obj])
    return obj


@router.delete("/projects/{id}/files/{asset}")
def unlink(id: str, asset: str):
    p = get("project", id)
    return save("project", p, assets=[a for a in p["assets"] if a["id"] != asset])


@router.get("/assets/{id}/preview")
def preview(id: str):
    return assets.extract(get("asset", id), False)


@router.get("/assets/{id}")
def download(id: str):
    a = get("asset", id)
    return FileResponse(
        ROOT / "objects" / a["digest"],
        filename=a["name"],
        media_type=a.get("image") or "application/octet-stream",
        content_disposition_type="inline" if a.get("image") else "attachment",
    )


@router.post("/approvals/{id}")
def approve(id: str, d: dict):
    return tools.resolve(id, d.get("approve"))


@router.get("/runs/{id}/payload/{seq}")
def body(id: str, seq: int):
    items = jobs.trace(id, seq - 1, 1)
    require(items and items[0]["seq"] == seq, "事件不存在", 404)
    return jobs.payload(items[0])


@router.get("/runs/{id}/input")
def before(id: str):
    return redact(snapshot(get("run", id)))


@router.post("/sessions/{id}/branch")
def branch(id: str, d: dict):
    with tx():
        parent = get("session", id)
        require(parent["mode"] == "chat", "请选择正式会话")
        version = d.get("version") or parent["version"]
        old = get("version", parent["version"])
        new = get("version", version)
        require(not new["draft"], "草稿不可锁定到正式会话")
        schema = new["manifest"].get("state_schema")
        if d.get("private"):
            require(
                schema and schema == old["manifest"].get("state_schema"),
                "私有状态 schema 不兼容",
                409,
            )
        all_rows = rows(
            "select run,status from messages where session=? order by ordinal", (id,)
        )
        stop = d.get("ordinal", len(all_rows) - 1)
        require(-1 <= stop < len(all_rows) and stop % 2 == 1, "分支位置需要是完整轮次")
        state = parent
        if stop + 1 < len(all_rows):
            state = snapshot(get("run", all_rows[stop + 1]["run"]))["session"]
        s = jobs.session(
            dict(
                parent,
                project=parent["owner"],
                version=version,
                title=parent["title"] + " · 分支",
            )
        )
        excluded = set(parent.get("excluded_tools", []))
        if d.get("history", True):
            for m in all_rows[: stop + 1]:
                require(m["status"] not in jobs.ACTIVE, "请等待本轮结束")
                if not d.get("tools", True):
                    excluded.add(m["run"])
            db.execute(
                """insert into messages
                   select ?, ordinal, run, role, content, case when ? then assets else '[]' end, status
                   from messages where session=? and ordinal<=?""",
                (s["id"], bool(d.get("files", True)), id, stop),
            )
        return save(
            "session",
            s,
            parent=id,
            fork=stop,
            excluded_tools=sorted(excluded),
            summary=d.get("summary", parent.get("summary", "")),
            partial_history=bool(
                parent.get("partial_history")
                or not all(
                    d.get(k, True) for k in ("files", "history", "tools", "memory")
                )
            ),
            assets=state.get("assets", []) if d.get("files", True) else [],
            memory=state.get("memory", {}) if d.get("memory", True) else {},
            state=state.get("state", {}) if d.get("private") else {},
        )


def usage():
    return {
        k: sum(
            p.stat().st_size
            for p in (ROOT / k).rglob("*")
            if not p.is_symlink() and p.is_file()
        )
        for k in DATA_DIRS
    }


@router.get("/storage")
def storage():
    return dict(
        directory=os.getenv("HOST_DATA_PATH", "./data"),
        bytes=usage(),
        free_bytes=shutil.disk_usage(ROOT).free,
        database_bytes=(ROOT / "harnesslab.db").stat().st_size,
    )


def compact(force=False):
    cfg = settings()
    files = sorted(
        (p for p in (ROOT / "cache").glob("*") if p.is_file() and not p.is_symlink()),
        key=lambda x: x.stat().st_mtime,
        reverse=True,
    )
    total = 0
    for p in files:
        total += p.stat().st_size
        if force or total > cfg["cache_mb"] * 1048576:
            p.unlink(missing_ok=True)
    if cfg["retention"]:
        cutoff = time.time() - cfg["retention"] * 86400
        for x in rows(
            """select e.run,e.seq,e.body from events e join records r on r.kind='run' and e.run=r.id
            where r.created<? and r.status not in ('queued','running','waiting_approval')
            and json_extract(e.body,'$.storage')='traces' and json_extract(e.body,'$.payload.ref') is not null
            and json_extract(e.body,'$.type')!='tool.completed' limit 200""",
            (cutoff,),
        ):
            obj = json.loads(x["body"])
            key = obj["payload"]["ref"]
            obj["payload"] = {"expired": True, "digest": key}
            obj["external_payload"] = False
            with tx():
                db.execute(
                    "update events set body=? where run=? and seq=?",
                    (dump(obj), x["run"], x["seq"]),
                )
                if re.fullmatch("[a-f0-9]{64}", key) and not rows(
                    "select 1 from events where json_extract(body,'$.payload.ref')=? limit 1",
                    (key,),
                ):
                    (ROOT / "traces" / key).unlink(missing_ok=True)


@router.post("/storage/clean")
def clean():
    compact(True)
    return storage()


@router.get("/export")
def export():
    cfg = settings()
    if cfg["mcp"].startswith("stdio:"):
        cfg["mcp"] = "[本地命令不导出]"
    return redact(
        dict(settings=cfg, models=[gateway.public(x) for x in listing("model")])
    )
