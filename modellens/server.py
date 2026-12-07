import argparse
import json
import re
import secrets
import sqlite3
import threading
import time
from contextlib import closing
from http.cookies import SimpleCookie
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from demo import server as library
from .catalog import ASSETS, CATALOG, meta, pack
from .engine import Engine
from .fingerprints import sdk_reference
from .store import Store
from .transport import scrub
from . import resources


WEB=Path(__file__).parent/"web"
BASE_STYLE=(library.WEB/"index.html").read_text("utf8").partition("<style>")[2].partition("</style>")[0]


def query(path):
    return {k:v[0] for k,v in parse_qs(urlsplit(path).query).items()}


class Handler(library.Handler):
    def run_request(self, method):
        if not self.server.public_only:
            try:
                local_host = urlsplit("//"+self.headers.get("Host","")).hostname in {"127.0.0.1","localhost","::1"}
            except ValueError:
                local_host = False
            forwarded = any(name in self.headers for name in ("Forwarded","X-Forwarded-For","X-Forwarded-Host","CF-Connecting-IP"))
            if not local_host or forwarded or self.client_address[0] not in {"127.0.0.1","::1"}:
                return self.respond(403,{"error":"个人工作台仅允许本机直接访问。"})
        return super().run_request(method)

    def is_owner(self):
        cookies=SimpleCookie()
        cookies.load(self.headers.get("Cookie",""))
        token=cookies.get("modellens_owner")
        return not self.server.public_only and token is not None and secrets.compare_digest(token.value,self.server.token)

    @property
    def engine(self):
        return self.server.engine

    def public_pack(self,key,download):
        settings=self.engine.store.doc("publication",key)
        if not settings or not settings["visible"]:
            return self.respond(404,library.public_html("尚未公开","<h1>题库尚未公开</h1>"),"text/html; charset=utf-8")
        bank=pack(key)
        page=max(0,int(query(self.path).get("page",0)))
        items=bank["items"] if download else bank["items"][page*30:(page+1)*30]
        data=library.public_copy({**bank,"items":items},bank["revision"][:10],settings["answers"])
        html=library.public_page(data,"pack-"+key,download)
        attribution=f'<p>{library.escape(bank["author"])} · {library.escape(bank["license"])} · {bank["count"]} 道题 · <a href="{library.escape(bank["url"])}">原始题库与署名</a></p>'
        notice_path=next((p for p in (ASSETS/(key+"-LICENSE"),ASSETS/(key+"-README.md")) if p.is_file()),None)
        if notice_path:
            notice=notice_path.read_text("utf8")
            attribution+="<details><summary>来源与许可</summary><pre>"+library.escape(notice)+"</pre></details>"
        nav=""
        if not download:
            for n,label in [(page-1,"上一页"),(page+1,"下一页")]:
                if 0<=n and n*30<bank["count"]:
                    nav+=f'<a href="/p/pack-{key}?page={n}">{label}</a> '
        html=html.replace("<h2>题目目录",attribution+nav+"<h2>题目目录")
        headers={"Content-Disposition":f'attachment; filename="{key}-public.html"'} if download else {}
        return self.respond(200,html,"text/html; charset=utf-8",headers)

    def read(self,route,db):
        store=self.engine.store
        if route=="/healthz":
            return self.respond(200,{"service":"ModelLens","version":1,"mode":"public" if self.server.public_only else "workbench"})
        pub=re.fullmatch(r"/p/pack-([a-z0-9-]+)(/download)?",route)
        if pub and pub[1] in CATALOG:
            return self.public_pack(pub[1],bool(pub[2]))
        if route=="/public" or (self.server.public_only and route=="/"):
            rows=db.execute("SELECT id,public FROM banks WHERE public IS NOT NULL ORDER BY changed DESC")
            links=[(i,json.loads(v)["title"],len(json.loads(v)["items"])) for i,v in rows]
            for key in CATALOG:
                if (store.doc("publication",key) or {}).get("visible"):
                    b=pack(key)
                    links.append(("pack-"+key,b["title"],b["count"]))
            cards="".join(f'<a class="catalog" href="/p/{i}"><b>{library.escape(t)}</b><span>{n} 道题</span></a>' for i,t,n in links)
            return self.respond(200,library.public_html("公开题库","<h1>公开题库</h1>"+cards),"text/html; charset=utf-8")
        if self.server.public_only or route.startswith("/p/"):
            return super().read(route,db)
        if route=="/":
            cookie=f"modellens_owner={self.server.token}; Path=/; HttpOnly; SameSite=Strict"
            return self.respond(200,(WEB/"index.html").read_bytes(),"text/html; charset=utf-8",{
                "Set-Cookie":cookie,"Content-Security-Policy":"script-src 'self'; worker-src 'self'; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"})
        if route in {"/trace-client/"+name for name in ("model.js","modeltrace.js","privacy.js","worker-call.js")}:
            return self.respond(200,(resources.ROOT/"cloud/browser"/route.split("/")[-1]).read_bytes(),"text/javascript; charset=utf-8")
        if route.startswith("/modeltrace/"):
            root,manifest=resources.snapshot()
            if route=="/modeltrace/version.json":
                return self.respond(200,{"commit":manifest["traceCommit"],"bankHash":manifest["files"][resources.TRACE+"unified_bank.json"]})
            match=re.fullmatch(r"/modeltrace/([a-f0-9]{40})/(worker\.js|challenge-browser\.js|fingerprint-core\.js|unified_bank\.json)",route)
            if not match or match[1]!=manifest["traceCommit"]:
                return self.respond(404,{"error":"快照已更新，请重新载入。"})
            if match[2]=="worker.js":
                return self.respond(200,(resources.ROOT/"cloud/browser/trace-worker.js").read_bytes(),"text/javascript",
                    {"Content-Security-Policy":"default-src 'none'; script-src 'self'; connect-src 'none'; worker-src 'none'"})
            data=resources.verified(root,manifest,resources.TRACE+match[2])
            return self.respond(200,data,"application/json" if match[2].endswith(".json") else "text/javascript")
        if route in ("/base.css","/app.css","/app.js","/evidence.js","/provider-reports.js","/credentials.js"):
            content=BASE_STYLE if route=="/base.css" else (WEB/route[1:]).read_bytes()
            return self.respond(200,content,("text/css" if route.endswith(".css") else "text/javascript")+"; charset=utf-8")
        if not self.is_owner():
            return super().read(route,db)
        if route=="/api/workspace":
            resource_id=resources.active_key()
            _,manifest=resources.snapshot(resource_id)
            return self.respond(200,{"profiles":store.docs("profile"),"sources":self.engine.sources(),"runs":store.list_runs(),
                            "fingerprint":self.engine.fp.state(),"versions":self.engine.fp.versions(),
                            "resources":{**(store.doc("system","resource-check") or {}),"traceCommit":manifest["traceCommit"],
                                         **sdk_reference(resource_id)},
                            "catalog":[{**meta(pack(k)),"published":bool(pub.get("visible")),"answersVisible":bool(pub.get("answers"))}
                                       for k in CATALOG for pub in [store.doc("publication",k) or {}]]})
        match=re.fullmatch(r"/api/packs/([a-z0-9-]+)",route)
        if match and match[1] in CATALOG:
            b=pack(match[1])
            arg=query(self.path)
            needle=arg.get("q","").casefold()
            rows=[x for x in b["items"] if needle in x["id"].casefold() or needle in x["text"].casefold()]
            start=max(0,int(arg.get("offset",0)))
            return self.respond(200,{**meta(b),"total":len(rows),"items":rows[start:start+30]})
        match=re.fullmatch(r"/api/runs/(ML-[A-F0-9]+)(/export)?",route)
        if match:
            r=store.run(match[1])
            r["imports"]=store.doc("imports",r["id"]) or []
            return self.respond(200,r,headers={"Content-Disposition":f'attachment; filename="{r["id"]}.json"'} if match[2] else None)
        return super().read(route,db)

    def write(self,route,db,p):
        store=self.engine.store
        if route=="/api/profiles":
            return self.respond(200,store.save_profile(p))
        if route=="/api/sources":
            return self.respond(200,self.engine.source(p))
        if route=="/api/runs":
            return self.respond(201,self.engine.enqueue(p))
        if route=="/api/fingerprint":
            if p.get("action")=="check":
                if not self.server.fp_check.acquire(False):
                    return self.respond(202,{"status":"checking"})
                def check():
                    try:
                        resources.check(store)
                        self.engine.fp.update()
                    finally:
                        self.server.fp_check.release()
                threading.Thread(target=check,daemon=True).start()
                return self.respond(202,{"status":"checking"})
            return self.respond(200,self.engine.fp.configure(p.get("action")))
        match=re.fullmatch(r"/api/(profiles|sources)/([a-z0-9-]+)/delete",route)
        if match:
            store.delete("profile" if match[1]=="profiles" else "source",match[2])
            return self.respond(200,{"deleted":True})
        match=re.fullmatch(r"/api/packs/([a-z0-9-]+)/publish",route)
        if match and match[1] in CATALOG:
            return self.respond(200,store.put("publication",match[1],{"visible":p.get("visible") is True,"answers":p.get("answers") is True}))
        match=re.fullmatch(r"/api/runs/(ML-[A-F0-9]+)/(cancel|attach|rescore|resume)",route)
        if match:
            key,action=match.groups()
            store.run(key)
            if action=="rescore":
                return self.respond(201,self.engine.replay(key,p.get("version","")))
            if action=="cancel":
                self.engine.cancel(key)
                return self.respond(200,{"cancel":True})
            if action=="resume":
                return self.respond(200,self.engine.resume(key,p))
            name=str(p.get("name","")).strip()
            url=str(p.get("url","")).strip()
            if not name or (url and (urlsplit(url).scheme not in ("https","http") or not urlsplit(url).hostname)):
                raise ValueError("请填写来源名称和有效的原报告链接。")
            if not (p.get("raw") is not None or url or p.get("verdict")):
                raise ValueError("请提供判词、原始 JSON 或原报告链接。")
            item=scrub({"name":name,"url":url,"raw":p.get("raw"),"verdict":str(p.get("verdict","")),"time":time.time()})
            with store.db() as tx:
                tx.execute("BEGIN IMMEDIATE")
                row=tx.execute("SELECT data FROM documents WHERE kind='imports' AND id=?",(key,)).fetchone()
                prior=json.loads(row[0]) if row else []
                tx.execute("INSERT OR REPLACE INTO documents VALUES ('imports',?,?)",(key,library.dump([*prior,item])))
            return self.respond(200,{"attached":True})
        return super().write(route,db,p)


def create(path,port=8740,host="127.0.0.1",public=False,workers=True):
    if not public and host not in {"127.0.0.1","localhost"}:
        raise ValueError("个人工作台仅允许监听本机回环地址。")
    server=ThreadingHTTPServer((host,port),Handler)
    store=Store(path)
    server.database,server.public_only,server.token=store.path,public,secrets.token_hex(32)
    server.fp_check=threading.Lock()
    server.engine=Engine(store,initialize=not public)
    if workers and not public:
        try:
            server.engine.start()
        except Exception:
            server.server_close()
            raise
    return server


def main():
    parser=argparse.ArgumentParser()
    root=Path(__file__).resolve().parents[1]
    parser.add_argument("--db",type=Path,default=root/".modellens"/"workspace.sqlite3")
    parser.add_argument("--port",type=int,default=8740)
    parser.add_argument("--public-only",action="store_true")
    parser.add_argument("--host",default="127.0.0.1")
    args=parser.parse_args()
    if args.host!="127.0.0.1" and not args.public_only:
        parser.error("局域网监听仅供 --public-only 使用。")
    if not args.db.exists() and args.db==parser.get_default("db"):
        old=root/"demo"/".state"/"demo.sqlite3"
        if old.is_file():
            args.db.parent.mkdir(parents=True,exist_ok=True)
            with closing(sqlite3.connect(old.as_uri()+"?mode=ro",uri=True)) as src,closing(sqlite3.connect(args.db)) as dest:
                src.backup(dest)
    server=create(args.db,args.port,args.host,args.public_only)
    print(f"ModelLens http://{args.host}:{server.server_port}/",flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.engine.shutdown()
        server.server_close()
