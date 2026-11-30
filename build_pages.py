"""Build the mobile garden for deployment to a static project site."""

import html
import hashlib
import json
import os
import re
from pathlib import Path
import shutil
import tempfile
from urllib.parse import urlsplit

from server import HOME_ART, STORE


ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
OUTPUT = ROOT / "_site"
PAGE_SIZE = 24
ASSETS = (
    "app.js",
    "clay3d.html",
    "clay3d.js",
    "clay-volume.js",
    "flower-card.js",
    "specimen.js",
    "studio.css",
    "style.css",
    "home-water.css",
    "home-water.js",
    "garden-cloud.js",
    "garden-config.js",
    "vendor/cloudbase.esm.js",
    "vendor/cloudbase.LICENSE.txt",
    "art/clay-meadow.jpg",
    *HOME_ART,
    "vendor/three.LICENSE.txt",
    "vendor/three.module.min.js",
)


def cloud_settings():
    values = {}
    env_file = ROOT / ".env.local"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            if line.strip() and not line.lstrip().startswith("#") and "=" in line:
                key, value = line.split("=", 1)
                values[key.strip()] = value.strip().strip("\"'")
    values.update(os.environ)
    if values.get("GARDEN_CLOUD_ENABLED") != "1":
        return None
    required = ["VITE_CLOUDBASE_ENV_ID", "VITE_PUBLISHABLE_KEY"]
    if any(not values.get(key) for key in required):
        raise ValueError("云端模式缺少环境 ID 或公开访问密钥，请配置 .env.local。")
    # Only the publishable (anon) key is allowed in the static browser bundle.
    try:
        import base64
        token = values["VITE_PUBLISHABLE_KEY"].split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(token + "=" * (-len(token) % 4)))
        if claims.get("role") != "anon":
            raise ValueError("请使用 Publishable Key，禁止打包服务端密钥。")
    except (IndexError, KeyError, json.JSONDecodeError) as error:
        raise ValueError("公开访问密钥格式无效。") from error
    return {"env": values["VITE_CLOUDBASE_ENV_ID"],
            "region": values.get("VITE_CLOUDBASE_REGION", "ap-shanghai"),
            "accessKey": values["VITE_PUBLISHABLE_KEY"]}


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


def build(destination, backend, cloud=None):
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

    (destination / "static" / "garden-config.js").write_text(
        "// Generated public CloudBase settings. No server credentials.\n"
        + "export const cloudConfig = " + json.dumps(cloud, ensure_ascii=False) + ";\n",
        encoding="utf-8",
    )

    catalog = destination / "catalog"
    catalog.mkdir()
    pages = max(1, (len(STORE.works) + PAGE_SIZE - 1) // PAGE_SIZE)
    for page in range(1, pages + 1):
        data = STORE.page_json(page, PAGE_SIZE, use_cache=False)
        (catalog / f"{page}.json").write_bytes(data)

    # A new release must not mix cached studio/gallery modules with newer ones.
    digest = hashlib.sha256()
    for path in sorted(destination.rglob("*")):
        if path.is_file() and path.suffix in (".html", ".css", ".js"):
            digest.update(str(path.relative_to(destination)).encode())
            digest.update(path.read_bytes())
    revision = digest.hexdigest()[:12]
    for path in destination.rglob("*.html"):
        text = path.read_text(encoding="utf-8")
        text = re.sub(r'((?:src|href)=["\'])([^"\'?]+\.(?:js|css))(?:\?[^"\']*)?(["\'])',
                      lambda m: m[1] + m[2] + "?v=" + revision + m[3], text)
        path.write_text(text, encoding="utf-8")
    for path in (destination / "static").glob("*.js"):
        text = path.read_text(encoding="utf-8")
        text = re.sub(r'((?:from\s*|import\s*\(\s*)["\'])(\.[^"\'?]+\.js)(?:\?[^"\']*)?(["\'])',
                      lambda m: m[1] + m[2] + "?v=" + revision + m[3], text)
        path.write_text(text, encoding="utf-8")


def main():
    try:
        backend = api_base()
        cloud = cloud_settings()
    except ValueError as error:
        raise SystemExit(str(error)) from None
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".pages-build-") as staging:
        site = Path(staging) / "_site"
        site.mkdir()
        build(site, backend, cloud)
        if OUTPUT.exists():
            shutil.rmtree(OUTPUT)
        site.rename(OUTPUT)
    print(f"已生成 {OUTPUT.name}/，含 {len(STORE.works)} 件广场示例作品。")


if __name__ == "__main__":
    main()
