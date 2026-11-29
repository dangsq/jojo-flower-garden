"""Build the mobile garden for deployment to a static project site."""

import html
import os
from pathlib import Path
import shutil
import tempfile
from urllib.parse import urlsplit

from server import STORE


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
OUTPUT = ROOT / "_site"
PAGE_SIZE = 24
ASSETS = (
    "app.js",
    "clay3d.html",
    "clay3d.js",
    "specimen.js",
    "studio.css",
    "style.css",
    "art/clay-meadow.jpg",
    "art/home/riverbank.webp",
    "art/home/duck.webp",
    "art/home/calla.webp",
    "art/home/pinwheel.webp",
    "vendor/three.LICENSE.txt",
    "vendor/three.module.min.js",
)


def api_base():
    value = os.environ.get("GARDEN_API_BASE", "").strip()
    if not value:
        return ""
    message = "GARDEN_API_BASE 应为 HTTPS 服务地址，可带路径前缀，不可含凭据、查询参数或锚点。"
    try:
        url = urlsplit(value)
        # Accessing port also validates its syntax and range.
        port = url.port
        valid = url.scheme == "https" and url.hostname and (port is None or port > 0)
    except ValueError:
        raise ValueError(message) from None
    if (not valid or url.username is not None or url.password is not None
            or any(c in value for c in "?#\\") or any(c.isspace() or ord(c) < 32 for c in value)):
        raise ValueError(message)
    return value.rstrip("/")


def build(destination, backend):
    home = (STATIC / "index.html").read_text(encoding="utf-8")
    home = home.replace('href="./square"', 'href="./square.html"')
    (destination / "index.html").write_text(home, encoding="utf-8")

    square = (STATIC / "square.html").read_text(encoding="utf-8")
    meta = f'<meta name="garden-pages" content="{html.escape(backend, quote=True)}">'
    square = square.replace("</head>", f"  {meta}\n</head>", 1)
    (destination / "square.html").write_text(square, encoding="utf-8")

    for asset in ASSETS:
        target = destination / "static" / asset
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(STATIC / asset, target)

    catalog = destination / "catalog"
    catalog.mkdir()
    pages = max(1, (len(STORE.works) + PAGE_SIZE - 1) // PAGE_SIZE)
    for page in range(1, pages + 1):
        data = STORE.page_json(page, PAGE_SIZE, use_cache=False)
        (catalog / f"{page}.json").write_bytes(data)


def main():
    try:
        backend = api_base()
    except ValueError as error:
        raise SystemExit(str(error)) from None
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".pages-build-") as staging:
        site = Path(staging) / "_site"
        site.mkdir()
        build(site, backend)
        if OUTPUT.exists():
            shutil.rmtree(OUTPUT)
        site.rename(OUTPUT)
    print(f"已生成 {OUTPUT.name}/，含 {len(STORE.works)} 件广场示例作品。")


if __name__ == "__main__":
    main()
