import os
import json
import re
import queue
import threading
import time

from . import adapters, resources
from .catalog import CATALOG, meta, pack, select_rows
from .fingerprints import Fingerprints
from .store import config_id, key_setting
from .transport import ServiceError, scrub, valid_url


DEFAULT_SOURCES = [
    {"id":"cctest","name":"CCTest","kind":"cctest","url":"https://cctest.ai","requiresKey":True,"forwardKey":True},
    {"id":"bazaar","name":"BazaarLink Probe","kind":"bazaar","url":"https://bazaarlink.ai","forwardKey":True},
    {"id":"modeltrace","name":"ModelTrace","kind":"modeltrace","execution":"browser"},
]


def credential_targets(spec, stages):
    if spec.get("replayOf"):
        return []
    sources=[s for s in spec["sources"] if s["id"] in stages]
    local=any(s in adapters.DETECTORS for s in stages) or any(s["kind"]=="rule" for s in sources)
    remote=[s for s in sources if s["kind"] in adapters.REMOTE_KINDS]
    targets=[]
    if local or any(s["forwardKey"] for s in remote):
        targets.append(("profile",spec["profile"]))
    if local and spec.get("baseline"):
        targets.append(("profile",spec["baseline"]))
    return targets+[("source",s) for s in remote]


def run_keys(targets, supplied):
    if supplied is None:
        supplied={}
    if not isinstance(supplied,dict) or set(supplied)-{"profile","source"}:
        raise ValueError("任务凭据格式无效。")
    keys={}
    for kind in ("profile","source"):
        group=supplied.get(kind,{})
        expected={cfg["id"]:cfg for target_kind,cfg in targets if target_kind==kind}
        if not isinstance(group,dict) or set(group)-expected.keys():
            raise ValueError("凭据与所选检测项不一致，请刷新后重新选择。")
        for id,cfg in expected.items():
            entry=group.get(id)
            value=""
            if entry is not None:
                destination=[cfg.get("protocol") or cfg.get("kind"),cfg["url"],cfg.get("pollUrl","")]
                if (not isinstance(entry,dict) or entry.get("destination")!=destination or
                        (kind=="source" and entry.get("forwardKey") is not cfg["forwardKey"])):
                    raise ValueError("服务地址或密钥转发设置已变更，请刷新后确认接收方。")
                value=entry.get("key","")
                if not isinstance(value,str) or len(value)>16384 or "\r" in value or "\n" in value:
                    raise ValueError("API 密钥格式无效。")
            elif supplied:
                raise ValueError("连接或来源已变更，请刷新后重新确认。")
            if value:
                keys[kind,id]=value
            elif cfg.get("requiresKey"):
                raise ValueError("请先在本浏览器中填写「"+cfg["name"]+"」的 API 密钥。")
    return keys


class Cancelled(Exception):
    pass


def trace_result(entry,profile):
    expected=[profile["id"],profile["protocol"],profile["url"],profile["model"],profile["modernLimits"]]
    if not isinstance(entry,dict) or entry.get("profile")!=expected:
        raise ValueError("模型连接已变更或缺少浏览器采样，请重新执行 ModelTrace。")
    out=entry.get("result")
    if (not isinstance(out,dict) or out.get("state") not in ("done","partial","failed") or
            len(json.dumps(out))>160000 or set(out)-{"state","execution","started","ended","snapshot","bankHash","attempts","raw","verdict","error"}):
        raise ValueError("浏览器指纹结果无效。")
    if out["state"]!="failed" or "raw" in out:
        raw=out.get("raw")
        attempts=out.get("attempts")
        if (not re.fullmatch("[a-f0-9]{40}",str(out.get("snapshot"))) or not re.fullmatch("[a-f0-9]{64}",str(out.get("bankHash")))
            or not isinstance(raw,dict) or raw.get("decision") not in ("accept","reject","insufficient")
            or not isinstance(attempts,list) or not 1<=len(attempts)<=6 or not all(isinstance(a,dict) for a in attempts)
            or not isinstance(raw.get("api_test"),dict) or raw["api_test"].get("attempted")!=len(attempts)
            or raw.get("used_outputs")!=sum(a.get("valid") is True for a in attempts)
            or (out["state"]=="done")!=(raw["decision"] in ("accept","reject") and raw["used_outputs"]==3)):
            raise ValueError("浏览器指纹采样或版本无效。")
    return scrub({**out,"execution":"browser"})


class Context:
    def __init__(self,engine,run,stage,keys):
        self.engine,self.store,self.run,self.stage=engine,engine.store,run,stage
        self.spec,self.output=run["spec"],run["results"][stage]
        self.incomplete=False
        self.keys=keys
        self.sensitive=sorted(set(keys.values()),key=len,reverse=True)

    def secret(self,kind,cfg):
        return self.keys.get((kind,cfg["id"]),"")

    def check(self):
        if self.engine.stop.is_set() or self.store.cancelled(self.run["id"]):
            raise Cancelled()

    def sleep(self,seconds):
        end=time.monotonic()+seconds
        self.check()
        while time.monotonic()<end:
            self.engine.stop.wait(min(.5,max(0,end-time.monotonic())))
            self.check()

    def save(self):
        # Persist a redacted copy. Working references remain valid across checkpoints.
        self.store.save_run({**self.run,"results":scrub(self.run["results"],self.sensitive)})

    def partial(self):
        self.incomplete=True

    def arms(self):
        yield "target",self.spec["profile"]
        if self.spec.get("baseline"):
            yield "baseline",self.spec["baseline"]


class Engine:
    def __init__(self,store,initialize=True):
        self.store=store
        self.fp=Fingerprints(store)
        self.queue=queue.Queue()
        self._pending_keys={}
        self._dispatch=threading.Lock()
        self.stop=threading.Event()
        self.threads=[]
        self.worker_lock=None
        if initialize and not store.doc("system","sources-initialized"):
            for s in DEFAULT_SOURCES:
                if not store.doc("source",s["id"]):
                    store.put("source",s["id"],s)
            store.put("system","sources-initialized",True)
        if initialize:
            for src in store.docs("source"):
                if src.get("kind")=="modeltrace" and src.get("execution")!="browser":
                    store.put("source",src["id"],{k:src[k] for k in ("id","kind","name")}|{"execution":"browser"})

    def start(self,updates=True):
        # The OS releases this lock even when the process crashes.
        lock=open(str(self.store.path)+".worker","a+b")
        try:
            if os.name=="nt":
                import msvcrt
                lock.seek(0)
                msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:
            lock.close()
            raise ValueError("此数据库已经有一个检测执行器。") from None
        self.worker_lock=lock
        for r in reversed(self.store.list_runs()):
            if r["state"] in ("running","queued"):
                self.queue.put(r["id"])
        for fn in ([self.worker,lambda:self.fp.loop(self.stop),lambda:resources.loop(self.stop,self.store)] if updates else [self.worker]):
            t=threading.Thread(target=fn,daemon=True)
            t.start()
            self.threads.append(t)

    def shutdown(self):
        self.stop.set()
        with self._dispatch:
            self._pending_keys.clear()
        for thread in self.threads:
            thread.join(timeout=2)
        if self.worker_lock and not any(thread.is_alive() for thread in self.threads):
            self.worker_lock.close()
            self.worker_lock=None

    def sources(self):
        return [s for s in self.store.docs("source") if s["kind"] in adapters.SOURCE_KINDS]

    def source(self,p):
        key=config_id(p.get("id"),"source-")
        if key in adapters.DETECTORS:
            raise ValueError("此 ID 已用于系统检测项。")
        old=self.store.doc("source",key) or {}
        kind=old.get("kind") or p.get("kind")
        requires_key=key_setting(p,old)
        name=str(p.get("name","")).strip()
        if not name or not isinstance(kind,str) or kind not in adapters.SOURCE_KINDS:
            raise ValueError("请指定有效的名称和适配器。")
        if kind=="modeltrace":
            data={"execution":"browser"}
        elif kind=="rule":
            data={k:str(p.get(k,"")).strip() for k in ("prompt","expected","mode","field")}
            if not data["prompt"] or not data["expected"] or data["mode"] not in ("json","equals","contains") or (data["mode"]=="json" and not data["field"]):
                raise ValueError("请填写规则提示词、比较方式和预期值。")
        else:
            data={"url":valid_url(p.get("url")),"forwardKey":bool(p.get("forwardKey")) if kind in ("webhook","polling") else True,
                  "requiresKey":requires_key}
            if kind=="polling":
                template=valid_url(p.get("pollUrl"))
                if template.count("{id}")!=1 or "{id}" not in template.split("/",3)[-1] or template.split("/",3)[:3]!=data["url"].split("/",3)[:3]:
                    raise ValueError("轮询地址应与提交地址同源，并在路径中包含一个 {id}。")
                data.update(pollUrl=template,idField=str(p.get("idField") or "id").strip(),
                            statusField=str(p.get("statusField") or "status").strip(),
                            verdictField=str(p.get("verdictField") or "verdict").strip(),
                            doneStates=str(p.get("doneStates") or "done,completed,success").casefold(),
                            failedStates=str(p.get("failedStates") or "error,failed,cancelled").casefold())
        return self.store.put("source",key,dict(id=key,name=name,kind=kind,**data))

    def enqueue(self,p):
        profile=self.store.doc("profile",p.get("profile",""))
        baseline=self.store.doc("profile",p["baseline"]) if p.get("baseline") else None
        if not profile or (p.get("baseline") and not baseline):
            raise ValueError("请选择有效的待测连接和对照连接。")
        if baseline and baseline["id"]==profile["id"]:
            raise ValueError("对照和待测连接相同。")
        stages=p.get("stages")
        if not isinstance(stages,list) or not stages or not all(isinstance(s,str) for s in stages):
            raise ValueError("请选择检测项。")
        stages=list(dict.fromkeys(stages))
        selected=[]
        completed={}
        results=p.get("browserResults",{})
        if not isinstance(results,dict):
            raise ValueError("浏览器检测结果无效。")
        consent=p.get("consent") or []
        if not isinstance(consent,list) or not all(isinstance(v,str) for v in consent):
            raise ValueError("授权来源列表无效。")
        for s in stages:
            if s in adapters.DETECTORS:
                continue
            src=self.store.doc("source",s)
            if not src or src["kind"] not in adapters.SOURCE_KINDS:
                raise ValueError("未知检测来源。")
            if src["kind"] in adapters.REMOTE_KINDS and s not in consent:
                raise ValueError("请确认向所选服务提交本次任务。")
            if src["kind"]=="cctest" and profile["protocol"]!="messages":
                raise ValueError("CCTest 需要 Anthropic Messages 端点。")
            if src["kind"]=="modeltrace":
                completed[s]=trace_result(results.get(s),profile)
            selected.append(src)
        if set(results)!=set(completed):
            raise ValueError("浏览器结果与所选检测不一致。")
        limit=int(p.get("limit",5))
        seed=int(p.get("seed",42))
        rounds=int(p.get("rounds",3))
        blocks=int(p.get("blocks",1536))
        cap=int(p.get("maxTokens",1024))
        if not 1<=limit<=50000 or not 1<=rounds<=100 or not 1<=blocks<=32768 or not 1<=cap<=131072:
            raise ValueError("抽题数、轮次、缓存长度或输出上限无效。")
        banks=[]
        mode=p.get("answerMode","single")
        if mode not in ("single","sheet"):
            raise ValueError("未知作答方式。")
        if "reasoning" in stages:
            if not isinstance(p.get("banks"),list) or not all(isinstance(v,str) for v in p["banks"]):
                raise ValueError("请选择至少一个题库。")
            for key in dict.fromkeys(p.get("banks") or []):
                banks.append(pack(key) if key in CATALOG else self.store.user_bank(key))
            if mode=="sheet" and any(b["key"] in CATALOG for b in banks):
                raise ValueError("整卷作答用于工作区自建题库；公开基准使用逐题判分。")
        spec={"profile":profile,"baseline":baseline,"stages":stages,"sources":selected,"seed":seed,"rounds":rounds,
              "blocks":blocks,"maxTokens":cap,"limit":limit,"answerMode":mode,"version":2,
              "banks":[meta(b) for b in banks],"questions":select_rows(banks,limit,seed) if "reasoning" in stages else [],
              "instructions":{b["key"]:b["instructions"] for b in banks},"fingerprint":self.fp.pin() if "fingerprint" in stages else None}
        targets=credential_targets(spec,stages)
        keys=run_keys(targets,p.get("credentials"))
        for kind,cfg in targets:
            if (kind,cfg["id"]) in keys:
                cfg["requiresKey"]=True
        with self._dispatch:
            key=self.store.add_run(spec,scrub(completed,sorted(keys.values(),key=len,reverse=True)))
            self._pending_keys[key]=keys
            self.queue.put(key)
        return {"id":key}

    def resume(self,key,p):
        with self._dispatch:
            run=self.store.run(key)
            if run["state"]!="awaiting_keys":
                raise ValueError("此任务未在等待浏览器密钥。")
            remaining=[s for s,out in run["results"].items() if out["state"] in ("running","pending")]
            keys=run_keys(credential_targets(run["spec"],remaining),p.get("credentials"))
            if not self.store.requeue_waiting(key):
                raise ValueError("任务状态已变更，请刷新报告。")
            self._pending_keys[key]=keys
            self.queue.put(key)
        return {"id":key}

    def cancel(self,key):
        with self._dispatch:
            self.store.cancel(key)
            self._pending_keys.pop(key,None)
            if self.store.requeue_waiting(key):
                self.queue.put(key)

    def replay(self, key, version):
        previous=self.store.run(key)
        result=previous["results"].get("fingerprint",{})
        if not result.get("target",{}).get("samples"):
            raise ValueError("此任务没有可复核的指纹采样。")
        ref=self.fp.pin(version) if isinstance(version,str) and version else None
        if not ref:
            raise ValueError("所选快照不存在。")
        spec={**previous["spec"],"stages":["fingerprint"],"sources":[],"fingerprint":ref,"replayOf":key}
        run_id=self.store.add_run(spec)
        self.queue.put(run_id)
        return {"id":run_id}

    def worker(self):
        while not self.stop.is_set():
            try:
                key=self.queue.get(timeout=.5)
            except queue.Empty:
                continue
            try:
                self.execute(key)
            except Exception as e:
                run=self.store.run(key)
                run["state"]="failed"
                run["results"]["worker"]={"state":"failed","error":type(e).__name__}
                self.store.save_run(run)
            finally:
                self.queue.task_done()

    def execute(self,key):
        with self._dispatch:
            run=self.store.run(key)
            if run["state"] not in ("running","queued"):
                return
            keys=self._pending_keys.pop(key,{})
            for out in run["results"].values():
                if out["state"]=="running" and not out.get("remoteId"):
                    out.update(state="interrupted",ended=time.time(),error="上次执行中断，已保留样本，不再重复提交此项。")
            remaining=[s for s,out in run["results"].items() if out["state"] in ("running","pending")]
            targets=credential_targets(run["spec"],remaining)
            if not run["cancel"] and any(cfg.get("requiresKey") and (kind,cfg["id"]) not in keys for kind,cfg in targets):
                run["state"]="awaiting_keys"
                self.store.save_run(run)
                return
            run["state"]="running"
            self.store.save_run(run)
        for name,out in run["results"].items():
            if out["state"] not in ("running","pending"):
                continue
            ctx=Context(self,run,name,keys)
            try:
                ctx.check()
                out.update(state="running",started=out.get("started",time.time()))
                ctx.save()
                if name in adapters.DETECTORS:
                    adapters.DETECTORS[name](ctx)
                else:
                    source=next(s for s in ctx.spec["sources"] if s["id"]==name)
                    (adapters.rule if source["kind"]=="rule" else adapters.remote)(ctx,source)
                out["state"]="partial" if ctx.incomplete else "done"
            except Cancelled:
                if self.stop.is_set() and not self.store.cancelled(key):
                    ctx.save()
                    return
                out["state"]="cancelled"
            except Exception as e:
                out.update(state="failed",error=scrub(str(e),ctx.sensitive)[:400])
                if isinstance(e,ServiceError) and e.details:
                    out.update(raw=scrub(e.details,ctx.sensitive),httpStatus=e.status)
            out["ended"]=time.time()
            run["results"][name]=scrub(out,ctx.sensitive)
            ctx.save()
        results=[s["state"] for s in run["results"].values()]
        run["state"]=("cancelled" if self.store.cancelled(key) else "done" if all(s=="done" for s in results)
                      else "failed" if all(s in ("failed","interrupted") for s in results) else "partial")
        self.store.save_run(run)
