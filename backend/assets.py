import base64
import io
import json
import re
import zipfile
from contextlib import suppress
from pathlib import Path

from defusedxml import ElementTree as ET
from store import ROOT, atomic_write, blob, digest, dump, read, require, save, settings


def make(owner, name, data, run=None):
    require(0 < len(data) <= settings()["attachment"] * 1048576, "空文件或超过上传上限")
    require(len(name) < 240 and not re.search(r"[/\\\x00-\x1f]", name), "文件名不合法")
    image = next(
        (
            mime
            for magic, mime in [
                (b"\x89PNG\r\n", "image/png"),
                (b"\xff\xd8\xff", "image/jpeg"),
                (b"GIF8", "image/gif"),
                (b"RIFF", "image/webp"),
            ]
            if data.startswith(magic)
        ),
        None,
    )
    return save(
        "asset",
        owner=owner,
        name=name,
        digest=blob(data),
        size=len(data),
        run=run,
        image=image,
    )


def lines(name, buf):
    ext = Path(name).suffix.lower()
    if ext == ".pdf":
        from pypdf import PdfReader

        pdf = PdfReader(io.BytesIO(buf))
        for i, page in enumerate(pdf.pages):
            text = page.extract_text()
            yield f"第 {i + 1} 页\n{text or '未提取到文字，可能是扫描件'}\n"
    elif ext in (".docx", ".pptx", ".xlsx"):
        with zipfile.ZipFile(io.BytesIO(buf)) as archive:
            require(
                sum(x.file_size for x in archive.infolist()) < 60000000, "解压后过大"
            )
            if ext == ".xlsx":
                from openpyxl import load_workbook

                book = load_workbook(io.BytesIO(buf), read_only=True, data_only=True)
                for sheet in book:
                    yield f"{sheet.title} · {sheet.calculate_dimension(force=True)}\n"
                    for row in sheet.iter_rows(values_only=True):
                        yield "\t".join("" if x is None else str(x) for x in row) + "\n"
                book.close()
            else:
                names = (
                    ["word/document.xml"]
                    if ext == ".docx"
                    else sorted(
                        (
                            n
                            for n in archive.namelist()
                            if re.fullmatch(r"ppt/slides/slide\d+.xml", n)
                        ),
                        key=lambda n: int(re.search(r"\d+", n)[0]),
                    )
                )
                for n in names:
                    yield n + "\n"
                    for node in ET.fromstring(archive.read(n)).iter():
                        if node.tag.endswith("}t"):
                            yield (node.text or "") + " "
                    yield "\n"
    else:
        yield buf.decode("utf-8-sig")


def extract(a, image=True):
    data = read(a["digest"])
    if a.get("image"):
        require(len(data) < 5000000 or not image, "图片过大，请压缩到 5 MB 内")
        return dict(
            image="data:" + a["image"] + ";base64," + base64.b64encode(data).decode()
            if image
            else a["image"]
        )
    path = (
        ROOT
        / "cache"
        / digest("extract.v1:" + a["digest"] + Path(a["name"]).suffix.lower())
    )
    try:
        cached = json.loads(path.read_bytes())
        if isinstance(cached.get("text"), str):
            return cached
    except (OSError, ValueError, AttributeError):
        pass
    value = parse_text(a["name"], data)
    if not value.get("error") and settings()["cache_mb"]:
        with suppress(OSError):
            atomic_write(path, dump(value))
    return value


def parse_text(name, data):
    text = ""
    try:
        for line in lines(name, data):
            text += line
            if len(text) > 24000:
                return dict(text=text[:24000] + "\n[已截断]", truncated=True)
        return dict(text=text or "[无文字]", truncated=False)
    except Exception as exc:
        return dict(text="[解析失败] " + str(exc), error=True)
