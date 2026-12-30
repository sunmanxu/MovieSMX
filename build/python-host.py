#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
MovieSMX Python 片源宿主：在独立子进程里运行 TVBox / 影视仓 type=3 的 Python Spider。
协议：stdin 每行一个 JSON 请求 {id, action, params, ext}；协议响应写到原始 stdout 的副本，
脚本自己的 print 全部重定向到 stderr，不会污染协议。
"""
import importlib.util
import json
import os
import sys
import threading
import traceback
import types
from urllib.parse import parse_qs, urlparse

# 协议通道先保存一份原始 stdout，再把 fd 1 / sys.stdout 重定向到 stderr
_proto_fd = os.dup(1)
_proto = os.fdopen(_proto_fd, "w", encoding="utf-8", buffering=1)
try:
    os.dup2(2, 1)
except Exception:
    pass
sys.stdout = sys.stderr
try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


def _json_default(obj):
    if isinstance(obj, (bytes, bytearray)):
        return bytes(obj).decode("utf-8", "replace")
    try:
        return str(obj)
    except Exception:
        return None


def emit(obj):
    try:
        _proto.write(json.dumps(obj, ensure_ascii=False, default=_json_default) + "\n")
        _proto.flush()
    except Exception:
        pass


PROXY_PORT = 0


class HostSpider:
    """TVBox base.spider.Spider 的最小兼容实现。"""

    siteKey = ""

    def __init__(self, *args, **kwargs):
        pass

    def init(self, extend=""):
        pass

    def getProxyUrl(self):
        return ""

    def getName(self):
        return "MovieSMX"

    def getDependence(self):
        return []

    def isVideoFormat(self, url):
        u = str(url or "").lower()
        return any(k in u for k in (".m3u8", ".mp4", ".flv", ".mkv", ".ts"))

    def log(self, *args, **kwargs):
        try:
            print(*args, file=sys.stderr)
        except Exception:
            pass

    def fetch(self, url, headers=None, timeout=15, **kwargs):
        import requests

        return requests.get(url, headers=headers or {}, timeout=timeout, **kwargs)

    def manualVideoCheck(self):
        return False

    def homeContent(self, filter=False):
        return {"class": [], "list": []}

    def homeVideoContent(self):
        return {"list": []}

    def categoryContent(self, tid, pg="1", filter=False, extend=""):
        return {"list": [], "page": int(pg or 1), "pagecount": 1, "limit": 0, "total": 0}

    def detailContent(self, ids):
        return {"list": []}

    def searchContent(self, key, quick=False, pg="1"):
        return {"list": [], "page": 1, "pagecount": 1, "limit": 0, "total": 0}

    def playerContent(self, flag, id, vipFlags=None):
        return {"parse": 0, "playUrl": "", "url": "", "header": ""}

    def localProxy(self, param=None):
        return None


def install_base_module():
    base = types.ModuleType("base")
    base.__path__ = []
    spider_mod = types.ModuleType("base.spider")
    spider_mod.Spider = HostSpider
    base.spider = spider_mod
    sys.modules["base"] = base
    sys.modules["base.spider"] = spider_mod


def start_proxy_server(get_spider, get_module):
    global PROXY_PORT
    try:
        import http.server as hs
        import socketserver as ss

        class Handler(hs.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def _handle(self):
                try:
                    parsed = urlparse(self.path)
                    if not parsed.path.startswith("/pyproxy"):
                        self.send_response(404)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    params = {}
                    for k, vals in parse_qs(parsed.query, keep_blank_values=True).items():
                        params[k] = vals[-1] if vals else ""
                    spider = get_spider()
                    fn = getattr(spider, "localProxy", None) if spider is not None else None
                    if not callable(fn):
                        fn = getattr(get_module(), "localProxy", None)
                    result = fn(params) if callable(fn) else None
                    if not isinstance(result, (list, tuple)) or len(result) < 3:
                        self.send_response(404)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    code = int(result[0] or 200)
                    ctype = str(result[1] or "application/octet-stream")
                    body = result[2]
                    headers = result[3] if len(result) > 3 and isinstance(result[3], dict) else {}
                    if isinstance(body, str):
                        body = body.encode("utf-8")
                    elif body is None:
                        body = b""
                    elif not isinstance(body, (bytes, bytearray)):
                        body = str(body).encode("utf-8")
                    body = bytes(body)
                    self.send_response(code)
                    self.send_header("Content-Type", ctype)
                    lower = {str(k).lower(): str(v) for k, v in headers.items()}
                    if "content-length" not in lower:
                        self.send_header("Content-Length", str(len(body)))
                    for k, v in headers.items():
                        self.send_header(str(k), str(v))
                    if "access-control-allow-origin" not in lower:
                        self.send_header("Access-Control-Allow-Origin", "*")
                    self.end_headers()
                    if self.command != "HEAD":
                        self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass
                except Exception:
                    traceback.print_exc()
                    try:
                        self.send_response(502)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                    except Exception:
                        pass

            def do_GET(self):
                self._handle()

            def do_HEAD(self):
                self._handle()

        class Server(ss.ThreadingMixIn, hs.HTTPServer):
            daemon_threads = True
            allow_reuse_address = True

            def handle_error(self, request, client_address):
                pass

        srv = Server(("127.0.0.1", 0), Handler)
        PROXY_PORT = srv.server_address[1]
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.3}, daemon=True).start()
    except Exception:
        traceback.print_exc()
        PROXY_PORT = 0


def load_spider_module(script_path):
    script_dir = os.path.dirname(os.path.abspath(script_path))
    if script_dir and script_dir not in sys.path:
        sys.path.insert(0, script_dir)
    install_base_module()
    mod_name = "moviesmx_spider"
    spec = importlib.util.spec_from_file_location(mod_name, script_path)
    if spec is None or spec.loader is None:
        raise RuntimeError("无法加载 Python 脚本：%s" % script_path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[mod_name] = module
    spec.loader.exec_module(module)
    return module


def make_spider(module):
    cls = getattr(module, "Spider", None)
    if isinstance(cls, type):
        inst = cls()
        # 给脚本一个本机代理入口，TVBox 的 localProxy 能力就能正常走
        if PROXY_PORT:
            base = "http://127.0.0.1:%d/pyproxy/playlist.m3u8?do=py" % PROXY_PORT
            try:
                inst.getProxyUrl = lambda: base
            except Exception:
                pass
            try:
                inst.siteKey = "smx"
            except Exception:
                pass
        return inst
    return None


def call_method(spider, module, name, args):
    fn = getattr(spider, name, None) if spider is not None else None
    if not callable(fn):
        fn = getattr(module, name, None)
    if not callable(fn):
        raise RuntimeError("脚本没有实现 %s" % name)
    return fn(*args)


def main():
    script_path = sys.argv[1] if len(sys.argv) > 1 else ""
    if not script_path or not os.path.isfile(script_path):
        emit({"type": "fatal", "error": "找不到 Python 片源脚本"})
        return
    module = None
    spider = None
    initialized = False
    state_lock = threading.Lock()
    try:
        module = load_spider_module(script_path)
        start_proxy_server(lambda: spider, lambda: module)
        spider = make_spider(module)
        emit({"type": "boot", "port": PROXY_PORT})
    except Exception as e:
        traceback.print_exc()
        emit({"type": "fatal", "error": str(e) or e.__class__.__name__})
        return

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req_id = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            action = str(req.get("action") or "")
            params = req.get("params") or {}
            ext = req.get("ext") or ""
            with state_lock:
                if not initialized:
                    init_fn = None
                    if spider is not None and callable(getattr(spider, "init", None)):
                        init_fn = spider.init
                    elif callable(getattr(module, "init", None)):
                        init_fn = module.init
                    if init_fn is not None:
                        init_fn(ext)
                    initialized = True

                if action == "home":
                    data = call_method(spider, module, "homeContent", [bool(params.get("filter", False))])
                elif action == "category":
                    data = call_method(
                        spider,
                        module,
                        "categoryContent",
                        [
                            params.get("tid", ""),
                            str(params.get("pg", 1)),
                            bool(params.get("filter", False)),
                            params.get("extend", ""),
                        ],
                    )
                elif action == "search":
                    page = params.get("pg", 1)
                    try:
                        data = call_method(
                            spider,
                            module,
                            "searchContent",
                            [str(params.get("wd", "")), bool(params.get("quick", True)), str(page)],
                        )
                    except TypeError:
                        data = call_method(
                            spider,
                            module,
                            "searchContent",
                            [str(params.get("wd", "")), bool(params.get("quick", True))],
                        )
                elif action == "detail":
                    vid = params.get("id", "")
                    data = call_method(spider, module, "detailContent", [[vid]])
                elif action == "play":
                    flags = params.get("flags", "")
                    if not isinstance(flags, str):
                        flags = ""
                    data = call_method(
                        spider, module, "playerContent", [str(params.get("flag", "")), str(params.get("id", "")), flags]
                    )
                else:
                    raise RuntimeError("不支持的 Python 脚本动作：%s" % action)
            emit({"id": req_id, "ok": True, "data": data})
        except Exception as e:
            traceback.print_exc()
            emit({"id": req_id, "ok": False, "error": str(e) or e.__class__.__name__})


if __name__ == "__main__":
    main()