import argparse
import html
import json
import re
import secrets
import sqlite3
import sys
from contextlib import closing
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

if __package__:
    from .bank_format import markdown, parse_markdown, parse_txt, validate
else:
    from bank_format import markdown, parse_markdown, parse_txt, validate


ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
BUILTIN = "starter"
USER_BANK = "reasoning-18"
SEEDS = {key: parse_markdown((ROOT / "banks" / f"{key}.md").read_text("utf-8"))[0]
         for key in (USER_BANK, BUILTIN)}
ASSETS = {"studio.css", "library.js", "reports.js", "vendor/lucide.min.js"}


def stamp():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def dump(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":"))


def public_copy(draft, revision, show_answers):
    fields = ("id", "kind", "text", "answer") if show_answers else ("id", "kind", "text")
    return {"title": draft["title"], "instructions": draft["instructions"], "revision": revision,
            "time": stamp(), "answersVisible": show_answers,
            "items": [{k: row[k] for k in fields} for row in draft["items"]]}


def initialize(path):
    path.parent.mkdir(exist_ok=True, parents=True)
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("CREATE TABLE IF NOT EXISTS banks (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, "
                   "draft TEXT NOT NULL, public TEXT, changed TEXT NOT NULL)")
        for key, bank in SEEDS.items():
            published = dump(public_copy(bank, 1, False)) if key == BUILTIN else None
            db.execute("INSERT OR IGNORE INTO banks VALUES (?,?,?,?,?)",
                       (key, 1, dump(bank), published, stamp()))


def bank_view(row):
    key, rev, draft, published, changed = row
    info = json.loads(published) if published else {}
    return {**json.loads(draft), "key": key, "revision": rev, "builtIn": key == BUILTIN,
            "changed": changed, "published": info.get("revision"), "answersVisible": info.get("answersVisible", False)}


def checked_draft(value):
    if not isinstance(value, dict) or not isinstance(value.get("items"), list):
        raise ValueError("需要提供题库和题目列表。")
    def field(obj, key):
        if not isinstance(obj, dict) or not isinstance(obj.get(key), str):
            raise ValueError("题号、题干、答案与作答说明都需要是文本。")
        return obj[key]
    bank = {"title": field(value, "title").strip(), "instructions": field(value, "instructions").strip("\n"),
            "items": [{"id": field(item, "id").strip().lower(), "text": field(item, "text").strip("\n"),
                       "answer": field(item, "answer").strip()} for item in value["items"]]}
    issues = [issue for issue in validate(bank) if issue != "没有识别到题目。"]
    if issues:
        raise ValueError(" ".join(issues))
    return bank


def escape(value):
    return html.escape(str(value), quote=True)


def public_html(title, body):
    style = (WEB / "public.css").read_text("utf-8")
    return (f'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" '
            f'content="width=device-width,initial-scale=1"><title>{escape(title)} · ModelLens</title>'
            f'<style>{style}</style><header><strong>ModelLens</strong><span>公开题库</span></header>'
            f'<main>{body}</main></html>')


def display_question(text):
    marker = re.search(r"^A[)）.][ \t]", text, re.M)
    if marker:
        choices = re.findall(r"^([A-H])[)）.][ \t]+(.*?)(?=^[A-H][)）.][ \t]|\Z)",
                             text[marker.start():], re.M | re.S)
        if len(choices) > 1:
            options = "".join(f"<li><b>{letter}</b><span>{escape(value.strip())}</span></li>"
                              for letter, value in choices)
            return f'<pre class="prompt">{escape(text[:marker.start()].rstrip())}</pre><ol>{options}</ol>'
    return f'<pre class="prompt">{escape(text)}</pre>'


def public_page(bank, key, download=False):
    counts = {}
    for q in bank["items"]:
        counts[q["kind"]] = counts.get(q["kind"], 0) + 1
    tags = " ".join(f'<span class="type">{escape(name)} {count}</span>' for name, count in counts.items())
    actions = ("" if download else f'<nav><a href="/public">全部公开题库</a>'
               f'<a href="/p/{key}/download" download>下载公开页</a></nav>')
    sections = []
    for q in bank["items"]:
        answer = (f'<details class="answer"><summary>参考答案</summary><pre>{escape(q["answer"])}</pre></details>'
                  if bank["answersVisible"] else "")
        preview = " ".join(q["text"].split())[:125]
        sections.append(f'<details class="entry"><summary><code>{escape(q["id"])}</code>'
                        f'<span>{escape(preview)}</span><small>{escape(q["kind"])}</small></summary>'
                        f'{display_question(q["text"])}{answer}</details>')
    policy = "含参考答案" if bank["answersVisible"] else "仅展示题目"
    rules = (f'<details class="rules"><summary>统一作答说明</summary><pre>{escape(bank["instructions"])}</pre></details>'
             if bank["instructions"] else "")
    body = (f'{actions}<h1>{escape(bank["title"])}</h1><p>公开版 v{bank["revision"]} · '
            f'{len(bank["items"])} 道题 · {policy}</p><div>{tags}</div>{rules}<h2>题目目录</h2>'
            + "".join(sections))
    return public_html(bank["title"], body)


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, data, content_type="application/json; charset=utf-8", headers=None):
        if isinstance(data, (dict, list)):
            data = dump(data)
        if isinstance(data, str):
            data = data.encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(data)

    def is_owner(self):
        if self.server.public_only:
            return False
        cookie = SimpleCookie()
        cookie.load(self.headers.get("Cookie", ""))
        return "lens_demo" in cookie and secrets.compare_digest(cookie["lens_demo"].value, self.server.token)

    def run_request(self, method):
        route = urlsplit(self.path).path
        try:
            with closing(sqlite3.connect(self.server.database, timeout=8)) as db, db:
                if method == "GET":
                    return self.read(route, db)
                if not self.is_owner():
                    return self.respond(403, {"error": "此操作需要本机管理工作区。"})
                origin = self.headers.get("Origin")
                if origin and urlsplit(origin).netloc != self.headers.get("Host"):
                    return self.respond(403, {"error": "来源不匹配。"})
                if self.headers.get_content_type() != "application/json":
                    return self.respond(415, {"error": "需要 JSON 请求。"})
                size = int(self.headers.get("Content-Length", "0"))
                if size < 1 or size > 16 * 1024 * 1024:
                    return self.respond(413, {"error": "单次请求应在 16 MiB 以内。"})
                payload = json.loads(self.rfile.read(size))
                if not isinstance(payload, dict):
                    raise ValueError("请求需要一个 JSON 对象。")
                return self.write(route, db, payload)
        except (ValueError, UnicodeError) as error:
            return self.respond(400, {"error": str(error)})
        except (TypeError, OverflowError):
            return self.respond(400, {"error": "请求字段类型或数值范围无效。"})
        except sqlite3.Error:
            return self.respond(503, {"error": "题库暂时无法读写，请重试。"})

    def do_GET(self):
        self.run_request("GET")

    def do_POST(self):
        self.run_request("POST")

    def read(self, route, db):
        if route == "/healthz":
            return self.respond(200, {"service": "modellens-demo", "version": 2})
        if route == "/public" or (self.server.public_only and route == "/"):
            rows = db.execute("SELECT id,public FROM banks WHERE public IS NOT NULL ORDER BY changed DESC")
            cards = []
            for key, raw in rows:
                bank = json.loads(raw)
                cards.append(f'<a class="catalog" href="/p/{key}"><b>{escape(bank["title"])}</b>'
                             f'<span>v{bank["revision"]} · {len(bank["items"])} 道题</span></a>')
            return self.respond(200, public_html("公开题库", "<h1>公开题库</h1>" + "".join(cards)),
                                "text/html; charset=utf-8")
        public = re.fullmatch(r"/p/([a-z0-9-]+)(/download)?", route)
        if public:
            row = db.execute("SELECT public FROM banks WHERE id=?", (public[1],)).fetchone()
            if not row or not row[0]:
                return self.respond(404, public_html("未公开", "<h1>题库尚未公开</h1>"), "text/html; charset=utf-8")
            download = bool(public[2])
            headers = {"Content-Disposition": f'attachment; filename="{public[1]}-public.html"'} if download else {}
            return self.respond(200, public_page(json.loads(row[0]), public[1], download), "text/html; charset=utf-8", headers)
        if self.server.public_only:
            return self.respond(404, {"error": "未找到公开页面。"})
        if route == "/":
            host = urlsplit("//" + self.headers.get("Host", "")).hostname
            if host not in {"127.0.0.1", "localhost", "::1"}:
                return self.respond(403, {"error": "管理工作区仅在本机开放。"})
            cookie = f"lens_demo={self.server.token}; Path=/; HttpOnly; SameSite=Strict"
            return self.respond(200, (WEB / "index.html").read_bytes(), "text/html; charset=utf-8", {"Set-Cookie": cookie})
        if route.removeprefix("/") in ASSETS:
            file = WEB / route[1:]
            mime = "text/javascript" if file.suffix == ".js" else "text/css"
            return self.respond(200, file.read_bytes(), mime + "; charset=utf-8")
        if not self.is_owner():
            return self.respond(403, {"error": "需要打开本机管理工作区。"})
        if route == "/api/library":
            rows = db.execute("SELECT * FROM banks ORDER BY rowid")
            return self.respond(200, {"banks": [bank_view(row) for row in rows], "sample": SEEDS[USER_BANK]})
        match = re.fullmatch(r"/api/banks/([a-z0-9-]+)/markdown", route)
        if match:
            row = db.execute("SELECT draft FROM banks WHERE id=?", (match[1],)).fetchone()
            if row:
                return self.respond(200, markdown(json.loads(row[0])), "text/markdown; charset=utf-8",
                                    {"Content-Disposition": f'attachment; filename="{match[1]}.md"'})
        return self.respond(404, {"error": "未找到记录。"})

    def write(self, route, db, payload):
        if route == "/api/preview":
            if payload.get("format") == "txt":
                bank, errors = parse_txt(str(payload.get("title", "")), str(payload.get("questions", "")),
                                         str(payload.get("answers", "")))
            else:
                bank, errors = parse_markdown(str(payload.get("markdown", "")))
            return self.respond(200, {"bank": bank, "errors": errors})
        if route == "/api/banks":
            bank = checked_draft(payload.get("draft"))
            key = "bank-" + secrets.token_hex(5)
            db.execute("INSERT INTO banks VALUES (?,?,?,?,?)", (key, 1, dump(bank), None, stamp()))
        else:
            match = re.fullmatch(r"/api/banks/([a-z0-9-]+)/(save|publish|unpublish)", route)
            if not match:
                return self.respond(404, {"error": "无此操作。"})
            key, action = match.groups()
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM banks WHERE id=?", (key,)).fetchone()
            if not row:
                return self.respond(404, {"error": "题库不存在。"})
            if row[1] != payload.get("revision"):
                return self.respond(409, {"error": "另一窗口已更新此题库。请刷新页面核对最新版本。"})
            if action == "save":
                bank = checked_draft(payload.get("draft"))
                db.execute("UPDATE banks SET revision=revision+1,draft=?,changed=? WHERE id=?", (dump(bank), stamp(), key))
            else:
                if action == "publish" and not json.loads(row[2])["items"]:
                    raise ValueError("请先添加题目，再公开题库。")
                pub = (dump(public_copy(json.loads(row[2]), row[1], payload.get("showAnswers") is True))
                       if action == "publish" else None)
                db.execute("UPDATE banks SET public=?,changed=? WHERE id=?", (pub, stamp(), key))
        db.commit()
        saved = db.execute("SELECT * FROM banks WHERE id=?", (key,)).fetchone()
        self.respond(200, bank_view(saved))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8741)
    parser.add_argument("--db", type=Path, default=ROOT / ".state" / "demo.sqlite3")
    parser.add_argument("--public-only", action="store_true")
    parser.add_argument("--public-bind", default="127.0.0.1", help="Listening address for the read-only site")
    args = parser.parse_args()
    if not args.public_only and args.public_bind != "127.0.0.1":
        parser.error("--public-bind is available with --public-only")
    initialize(args.db)
    address = args.public_bind if args.public_only else "127.0.0.1"
    server = ThreadingHTTPServer((address, args.port), Handler)
    server.database, server.public_only, server.token = args.db, args.public_only, secrets.token_hex(24)
    print(f"ModelLens Demo http://{address}:{server.server_port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        sys.exit(0)
