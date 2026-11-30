#!/usr/bin/env python3
"""
本地投票/花园原型：5 件初始作品、分页 API、投票、SSE 实时推送。
只用 Python 标准库，方便在本机直接跑。
"""
import json
import os
import queue
import random
import resource
import select
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

PORT = int(os.environ.get("PORT", "8765"))
N_WORKS = int(os.environ.get("N_WORKS", "5"))
PAGE_SIZE = int(os.environ.get("PAGE_SIZE", "100"))
ROOT = os.path.dirname(os.path.abspath(__file__))
STATIC = os.path.join(ROOT, "static")
HOME_ART = {
    "art/home/riverbank.webp": "image/webp",
    "art/home/duck.webp": "image/webp",
    "art/home/calla.webp": "image/webp",
    "art/home/pinwheel.webp": "image/webp",
    "art/home/pinwheel-far.webp": "image/webp",
    "art/home/wheel-hubs.webp": "image/webp",
    "art/home/folded-pinwheel.webp": "image/webp",
    "art/home/water-mask.png": "image/png",
}
STATIC_ROUTES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/square": ("square.html", "text/html; charset=utf-8"),
    "/static/app.js": ("app.js", "application/javascript; charset=utf-8"),
    "/static/style.css": ("style.css", "text/css; charset=utf-8"),
    "/static/home-water.css": ("home-water.css", "text/css; charset=utf-8"),
    "/static/home-water.js": ("home-water.js", "application/javascript; charset=utf-8"),
    "/static/garden-cloud.js": ("garden-cloud.js", "application/javascript; charset=utf-8"),
    "/static/garden-config.js": ("garden-config.js", "application/javascript; charset=utf-8"),
    "/static/vendor/cloudbase.esm.js": ("vendor/cloudbase.esm.js", "application/javascript; charset=utf-8"),
    "/static/clay3d.html": ("clay3d.html", "text/html; charset=utf-8"),
    "/static/clay3d.js": ("clay3d.js", "application/javascript; charset=utf-8"),
    "/static/clay-volume.js": ("clay-volume.js", "application/javascript; charset=utf-8"),
    "/static/flower-card.js": ("flower-card.js", "application/javascript; charset=utf-8"),
    "/static/clay3d.css": ("clay3d.css", "text/css; charset=utf-8"),
    "/static/specimen.js": ("specimen.js", "application/javascript; charset=utf-8"),
    "/static/studio.css": ("studio.css", "text/css; charset=utf-8"),
    "/static/art/clay-meadow.jpg": ("art/clay-meadow.jpg", "image/jpeg"),
    "/static/art/poppy-studio.jpg": ("art/poppy-studio.jpg", "image/jpeg"),
    "/static/art/paper-grain.png": ("art/paper-grain.png", "image/png"),
    **{f"/static/{asset}": (asset, mime) for asset, mime in HOME_ART.items()},
    "/static/vendor/three.module.min.js": ("vendor/three.module.min.js", "application/javascript; charset=utf-8"),
    "/static/clay3d-screenshot.png": ("../clay3d-screenshot.png", "image/png"),
}

PALETTES = [
    ["#F6B6C8", "#F08BA8", "#FBD3DE", "#C95D7A", "#FFE4EC", "#E86A92"],
    ["#F7C873", "#F2A65A", "#FFE0A3", "#C97B3C", "#FFF1D0", "#E88B4A"],
    ["#A8D5BA", "#74B98A", "#D7EEDD", "#4F8A63", "#EAF7EF", "#5FA877"],
    ["#B8C9F2", "#8FA8E8", "#DCE5FB", "#5F79C7", "#EEF3FF", "#7D97DD"],
    ["#E3C7F0", "#C79BE0", "#F2E4F8", "#8E5DB0", "#F8F0FC", "#A974C9"],
    ["#F2B8B5", "#E88A86", "#FBE0DE", "#B85B57", "#FFF0EF", "#D97571"],
]


def make_works(n=N_WORKS):
    rng = random.Random(42)
    works = []
    for i in range(n):
        petal_count = rng.randint(5, 8)
        petals = []
        for j in range(petal_count):
            petals.append({
                "a": round(360 / petal_count * j + rng.uniform(-8, 8), 1),
                "l": rng.randint(28, 46),
                "w": rng.randint(12, 24),
                "c": rng.randint(0, 5),
            })
        works.append({
            "id": i + 1,
            "name": "小花%04d" % (i + 1),
            "palette": rng.randint(0, len(PALETTES) - 1),
            "petals": petals,
            "center": {"c": rng.randint(0, 5), "s": rng.randint(8, 14)},
            "leaves": [
                {"a": rng.randint(20, 70), "s": rng.randint(10, 18)}
                for _ in range(rng.randint(1, 2))
            ],
            "votes": 0,
            "createdAt": 1760000000 + i,
        })
    return works


class Store:
    def __init__(self, works):
        self.works = works
        self.by_id = {w["id"]: w for w in works}
        self.votes = set()
        self.lock = threading.Lock()
        self.subscribers = []
        self.page_cache = {}
        self.started = time.time()
        self.vote_count = 0

    def _page_payload(self, page, size):
        total = len(self.works)
        pages = (total + size - 1) // size
        page = max(1, min(page, pages))
        start = (page - 1) * size
        items = self.works[start:start + size]
        return {
            "page": page,
            "size": size,
            "total": total,
            "pages": pages,
            "items": items,
        }

    def page_json(self, page, size, use_cache=True):
        key = (page, size)
        if use_cache:
            with self.lock:
                cached = self.page_cache.get(key)
            if cached is not None:
                return cached
        body = json.dumps(
            self._page_payload(page, size),
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8")
        if use_cache:
            with self.lock:
                self.page_cache[key] = body
        return body

    def work_json(self, work_id):
        w = self.by_id.get(work_id)
        if w is None:
            return None
        return json.dumps(w, ensure_ascii=False, separators=(",", ":")).encode("utf-8")

    def vote(self, work_id, voter_id):
        key = (work_id, voter_id)
        with self.lock:
            if key in self.votes:
                return False, self.by_id[work_id]["votes"], True
            self.votes.add(key)
            self.by_id[work_id]["votes"] += 1
            self.vote_count += 1
            # 投票会改变列表/详情，清掉分页缓存
            self.page_cache.clear()
            event = {
                "workId": work_id,
                "votes": self.by_id[work_id]["votes"],
                "voterId": voter_id,
                "ts": int(time.time() * 1000),
            }
            subs = list(self.subscribers)
        for q in subs:
            try:
                q.put_nowait(event)
            except queue.Full:
                pass
        return True, event["votes"], False

    def subscribe(self):
        q = queue.Queue(maxsize=1000)
        with self.lock:
            self.subscribers.append(q)
        return q

    def unsubscribe(self, q):
        with self.lock:
            try:
                self.subscribers.remove(q)
            except ValueError:
                pass

    def stats(self):
        with self.lock:
            return {
                "works": len(self.works),
                "votes": self.vote_count,
                "subscribers": len(self.subscribers),
                "uptime": round(time.time() - self.started, 1),
                "cache_pages": len(self.page_cache),
                "threads": threading.active_count(),
                "rss_mb": round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / (1024 * 1024 if sys.platform == "darwin" else 1024), 1),
            }


STORE = Store(make_works())


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "VoteBench/1.0"

    def log_message(self, fmt, *args):
        # 压测时别刷屏
        if os.environ.get("VERBOSE"):
            super().log_message(fmt, *args)

    def _common_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _send_json(self, payload, status=200):
        if not isinstance(payload, bytes):
            payload = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Connection", "close" if self.close_connection else "keep-alive")
        self._common_headers()
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError, OSError):
            self.close_connection = True

    def _send_file(self, path, content_type, cache="no-cache"):
        try:
            with open(path, "rb") as f:
                body = f.read()
        except FileNotFoundError:
            self._send_json({"error": "not found"}, 404)
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("Connection", "close" if self.close_connection else "keep-alive")
        self._common_headers()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError, OSError):
            self.close_connection = True

    def do_OPTIONS(self):
        self.send_response(204)
        self._common_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path in STATIC_ROUTES:
            filename, content_type = STATIC_ROUTES[path]
            self._send_file(os.path.join(STATIC, filename), content_type)
            return
        if path == "/api/health":
            self._send_json(STORE.stats())
            return
        if path == "/api/works":
            try:
                page = int(qs.get("page", ["1"])[0])
                size = int(qs.get("size", [str(PAGE_SIZE)])[0])
            except ValueError:
                self._send_json({"error": "bad page/size"}, 400)
                return
            size = max(1, min(size, 100))
            use_cache = qs.get("nocache", ["0"])[0] not in ("1", "true")
            body = STORE.page_json(page, size, use_cache=use_cache)
            self._send_json(body)
            return
        if path.startswith("/api/works/"):
            try:
                work_id = int(path.rsplit("/", 1)[1])
            except ValueError:
                self._send_json({"error": "bad id"}, 400)
                return
            body = STORE.work_json(work_id)
            if body is None:
                self._send_json({"error": "not found"}, 404)
            else:
                self._send_json(body)
            return
        if path == "/api/stream":
            self._stream()
            return

        self._send_json({"error": "not found"}, 404)

    def _stream(self):
        q = STORE.subscribe()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.send_header("X-Accel-Buffering", "no")
        self._common_headers()
        self.end_headers()
        try:
            self.wfile.write(b": connected\n\n")
            self.wfile.flush()
            while True:
                # 检测客户端是否已断开（FIN/RST），避免线程和订阅者泄漏
                try:
                    r, _, _ = select.select([self.connection], [], [], 0)
                    if r and self.connection.recv(1, socket.MSG_PEEK) == b"":
                        break
                except (OSError, ValueError):
                    break
                try:
                    event = q.get(timeout=2)
                    data = json.dumps(event, ensure_ascii=False, separators=(",", ":"))
                    self.wfile.write(("event: vote\ndata: %s\n\n" % data).encode("utf-8"))
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            STORE.unsubscribe(q)

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path != "/api/vote":
            self._send_json({"error": "not found"}, 404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            data = json.loads(body.decode("utf-8"))
            work_id = int(data["workId"])
            voter_id = str(data["voterId"])[:64]
        except Exception:
            self._send_json({"error": "bad request"}, 400)
            return
        if work_id not in STORE.by_id:
            self._send_json({"error": "work not found"}, 404)
            return
        ok, votes, duplicate = STORE.vote(work_id, voter_id)
        self._send_json({"ok": ok, "duplicate": duplicate, "votes": votes})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 2048

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if isinstance(exc, (BrokenPipeError, ConnectionResetError, OSError)):
            return
        super().handle_error(request, client_address)


if __name__ == "__main__":
    server = Server(("127.0.0.1", PORT), Handler)
    print("serving on http://127.0.0.1:%d  works=%d" % (PORT, N_WORKS), flush=True)
    server.serve_forever()
