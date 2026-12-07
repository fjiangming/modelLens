import json
import re
import secrets
import sqlite3
import time
from contextlib import closing, contextmanager
from pathlib import Path

from demo.server import initialize
from .transport import PROTOCOLS, valid_url


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",",":"),allow_nan=False)


def config_id(value, prefix):
    if value is None or value=="":
        return prefix+secrets.token_hex(5)
    if not isinstance(value,str) or not re.fullmatch(r"[a-z0-9-]{1,64}",value):
        raise ValueError("无效的配置 ID。")
    return value


def browser_config(cfg):
    # Old snapshots contain references to server-side credentials, never import their values.
    config={k:v for k,v in cfg.items() if k not in ("env","secretId")}
    if cfg.get("env") or cfg.get("secretId"):
        config["requiresKey"]=True
    return config


def key_setting(payload, old):
    if any(k in payload for k in ("key","env","secretId","clearKey","credentials")):
        raise ValueError("请刷新工作台，在本浏览器中保存 API 密钥。配置接口仅接受连接信息。")
    required=payload.get("requiresKey",old.get("requiresKey",False))
    if not isinstance(required,bool):
        raise ValueError("密钥设置无效。")
    return required


class Store:
    def __init__(self, path):
        self.path=Path(path)
        initialize(self.path)
        with self.db() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE IF NOT EXISTS documents (kind TEXT,id TEXT,data TEXT NOT NULL,PRIMARY KEY(kind,id))")
            db.execute("CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY,state TEXT,created REAL,updated REAL,"
                       "target TEXT,cancel INTEGER DEFAULT 0,spec TEXT,results TEXT)")
            for kind,key,data in db.execute("SELECT kind,id,data FROM documents WHERE kind IN ('profile','source')").fetchall():
                cfg=json.loads(data)
                if "env" in cfg or "secretId" in cfg:
                    db.execute("UPDATE documents SET data=? WHERE kind=? AND id=?",(dump(browser_config(cfg)),kind,key))

    @contextmanager
    def db(self):
        with closing(sqlite3.connect(self.path,timeout=15)) as db, db:
            yield db

    def doc(self, kind, key):
        with self.db() as db:
            row=db.execute("SELECT data FROM documents WHERE kind=? AND id=?",(kind,key)).fetchone()
        return json.loads(row[0]) if row else None

    def docs(self, kind):
        with self.db() as db:
            return [json.loads(row[0]) for row in db.execute("SELECT data FROM documents WHERE kind=? ORDER BY rowid",(kind,))]

    def put(self, kind, key, value):
        with self.db() as db:
            db.execute("INSERT INTO documents VALUES (?,?,?) ON CONFLICT(kind,id) DO UPDATE SET data=excluded.data",
                       (kind,key,dump(value)))
        return value

    def delete(self, kind, key):
        with self.db() as db:
            db.execute("DELETE FROM documents WHERE kind=? AND id=?",(kind,key))

    def save_profile(self, value):
        key=config_id(value.get("id"),"ep-")
        old=self.doc("profile",key) or {}
        if value.get("protocol") not in PROTOCOLS:
            raise ValueError("未知模型协议。")
        cfg={"id":key,"name":str(value.get("name","")).strip(),"model":str(value.get("model","")).strip(),
             "url":valid_url(value.get("url")),"protocol":value["protocol"],"modernLimits":bool(value.get("modernLimits")),
             "trustedReference":value.get("trustedReference") is True,
             "timeout":int(value.get("timeout",90)),"requiresKey":key_setting(value,old)}
        if not cfg["name"] or not cfg["model"] or not 1<=cfg["timeout"]<=1200:
            raise ValueError("请填写连接名称、模型 ID 和有效超时。")
        return self.put("profile",key,cfg)

    def user_bank(self, key):
        with self.db() as db:
            row=db.execute("SELECT revision,draft FROM banks WHERE id=?",(key,)).fetchone()
        if not row:
            raise ValueError("找不到所选题库。")
        draft=json.loads(row[1])
        return {**draft,"key":key,"revision":row[0],"count":len(draft["items"])}

    def add_run(self, spec, completed=None):
        key="ML-"+secrets.token_hex(5).upper()
        stages={s:(completed or {}).get(s,{"state":"pending"}) for s in spec["stages"]}
        now=time.time()
        with self.db() as db:
            db.execute("INSERT INTO runs VALUES (?,?,?,?,?,0,?,?)",(key,"queued",now,now,spec["profile"]["name"],dump(spec),dump(stages)))
        return key

    def list_runs(self):
        with self.db() as db:
            return [dict(zip(("id","state","created","updated","target"),row)) for row in
                    db.execute("SELECT id,state,created,updated,target FROM runs ORDER BY created DESC")]

    def run(self,key):
        with self.db() as db:
            row=db.execute("SELECT state,created,updated,cancel,spec,results FROM runs WHERE id=?",(key,)).fetchone()
        if not row:
            raise ValueError("找不到检测报告。")
        spec=json.loads(row[4])
        if spec.get("version",1)<2:
            spec["profile"]=browser_config(spec["profile"])
            spec["baseline"]=browser_config(spec["baseline"]) if spec.get("baseline") else None
            spec["sources"]=[browser_config(src) for src in spec["sources"]]
        return dict(id=key,state=row[0],created=row[1],updated=row[2],cancel=bool(row[3]),spec=spec,results=json.loads(row[5]))

    def save_run(self,run):
        with self.db() as db:
            db.execute("UPDATE runs SET state=?,updated=?,results=? WHERE id=?",(run["state"],time.time(),dump(run["results"]),run["id"]))

    def cancel(self,key):
        with self.db() as db:
            db.execute("UPDATE runs SET cancel=1 WHERE id=? AND state IN ('queued','running','awaiting_keys')",(key,))

    def requeue_waiting(self,key):
        with self.db() as db:
            return db.execute("UPDATE runs SET state='queued',updated=? WHERE id=? AND state='awaiting_keys'",
                              (time.time(),key)).rowcount==1

    def cancelled(self,key):
        with self.db() as db:
            return bool(db.execute("SELECT cancel FROM runs WHERE id=?",(key,)).fetchone()[0])
