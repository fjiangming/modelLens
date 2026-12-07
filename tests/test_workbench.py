import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from fixture import credential, peer
from modellens.engine import Engine
from modellens.server import create
from modellens.store import Store
from modellens.transport import call_model


class Workbench(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.db=Path(self.tmp.name)/"bench.sqlite3"
        self.upstream,self.url=peer()
        self.http=create(self.db,port=0,workers=False)
        threading.Thread(target=self.http.serve_forever,daemon=True).start()
        self.base="http://127.0.0.1:"+str(self.http.server_port)
        self.engine=self.http.engine
        self.store=self.engine.store
        with urlopen(self.base) as r:
            self.cookie=r.headers["Set-Cookie"].split(";")[0]

    def tearDown(self):
        self.engine.shutdown()
        for s in (self.http,self.upstream):
            s.shutdown()
            s.server_close()
        self.tmp.cleanup()

    def api(self,path,payload=None,cookie=True):
        hdr={"Content-Type":"application/json"}
        if cookie:
            hdr["Cookie"]=self.cookie
        with urlopen(Request(self.base+path,data=None if payload is None else json.dumps(payload).encode(),headers=hdr)) as res:
            return json.load(res) if "application/json" in res.headers["Content-Type"] else res.read().decode()

    def profile(self, model="test", protocol="chat"):
        return self.api("/api/profiles",{"name":model,"model":model,"protocol":protocol,"url":self.url})["id"]

    def test_private_workbench_requires_direct_loopback(self):
        with self.assertRaises(ValueError):
            create(self.db,port=0,host="0.0.0.0",workers=False)
        for path in ("/", "/api/workspace"):
            request = Request(self.base+path,headers={"Forwarded":"for=192.0.2.1","Cookie":self.cookie})
            with self.assertRaises(HTTPError) as error:
                urlopen(request)
            self.assertEqual(error.exception.code,403)

    def run_job(self,spec):
        key=self.api("/api/runs",spec)["id"]
        self.engine.execute(key)
        return self.api("/api/runs/"+key)

    def test_wire_protocols(self):
        for protocol in ("chat","messages","responses"):
            cfg={"protocol":protocol,"model":"test","url":self.url}
            for stream in (False,True):
                v=call_model(cfg,"token","42",stream=stream)
                self.assertEqual(v["text"],"42")
                self.assertEqual((v["inputTokens"],v["cachedTokens"],v["outputTokens"]),(18,12,1))
                self.assertEqual(v["ttftMs"] is not None,stream)

    def test_full_report_export_and_permissions(self):
        p=self.profile("rewrite-test")
        control=self.profile("control","responses")
        draft={"title":"fixture bank","instructions":"","items":[{"id":"q1","text":"6 x 7?","answer":"42"}]}
        bank=self.api("/api/banks",{"draft":draft})
        src=self.api("/api/sources",{"kind":"webhook","name":"fixture webhook","url":self.url+"/aggregate","forwardKey":False})
        fail=self.api("/api/sources",{"kind":"webhook","name":"broken fixture","url":self.url+"/broken"})
        rule=self.api("/api/sources",{"kind":"rule","name":"exact fixture","prompt":"6 x 7?","mode":"equals","expected":"42"})
        stages=[fail["id"],"reasoning","cache","rewrite",rule["id"],src["id"],"performance"]
        r=self.run_job({"profile":p,"baseline":control,"stages":stages,"banks":[bank["key"]],"rounds":3,"blocks":4,
                        "consent":[src["id"],fail["id"]]})
        self.assertEqual(r["state"],"partial")
        out=r["results"]
        self.assertEqual(out[fail["id"]]["state"],"failed")
        self.assertTrue(out[rule["id"]]["target"]["pass"])
        self.assertEqual(out["reasoning"]["targetSummary"]["correct"],1)
        self.assertEqual(out["reasoning"]["rows"][0]["baseline"]["grade"]["status"],"correct")
        groups=out["cache"]["groups"]
        self.assertEqual([groups[x]["target"]["hits"] for x in ("same","head","tail")],[3,0,3])
        self.assertEqual(groups["head"]["target"]["reported"],3)
        self.assertEqual(out["rewrite"]["pairedDifferences"],2)
        self.assertEqual(out["performance"]["target"]["streamed"],3)
        self.assertNotIn("apiKey",out[src["id"]]["raw"]["received"])
        self.assertNotIn("fixture-test-key",json.dumps(r))
        self.assertEqual(out[src["id"]]["raw"]["headers"],"[已隐藏]")
        self.api("/api/runs/"+r["id"]+"/attach",{"name":"手动","raw":{"apiKey":"123"},"url":"https://example.org/report"})
        exported=self.api("/api/runs/"+r["id"]+"/export")
        self.assertEqual(exported["imports"][0]["raw"]["apiKey"],"[已隐藏]")
        self.assertEqual(Store(self.db).run(r["id"])["results"],r["results"])
        with self.assertRaises(HTTPError) as err:
            self.api("/api/runs/"+r["id"],cookie=False)
        self.assertEqual(err.exception.code,403)

    def test_retired_source_is_excluded_from_new_runs_and_cannot_resume_submissions(self):
        profile=self.store.doc("profile",self.profile())
        sources=self.api("/api/workspace")["sources"]
        self.assertNotIn("evalscope",[s["kind"] for s in sources])
        retired={"id":"custom-old-eval","name":"EvalScope","kind":"evalscope","url":self.url,"forwardKey":True,"requiresKey":True}
        self.store.put("source",retired["id"],retired)
        self.assertNotIn(retired,self.api("/api/workspace")["sources"])
        with self.assertRaises(HTTPError):
            self.api("/api/sources",retired)
        with self.assertRaises(HTTPError):
            self.api("/api/runs",{"profile":profile["id"],"stages":[retired["id"]],"consent":[retired["id"]]})
        key=self.store.add_run({"version":2,"profile":profile,"sources":[retired],"stages":[retired["id"]]})
        self.engine.execute(key)
        out=self.store.run(key)["results"][retired["id"]]
        self.assertEqual(out["state"],"failed")
        self.assertIn("停用",out["error"])
        self.assertFalse(self.upstream.calls)

    def test_remote_polling_and_recovery(self):
        for kind in ("bazaar","cctest"):
            src=self.api("/api/sources",{"kind":kind,"name":kind,"url":self.url})
            p=self.profile(kind,"messages" if kind=="cctest" else "chat")
            spec={"profile":p,"stages":[src["id"]]}
            with self.assertRaises(HTTPError):
                self.api("/api/runs",spec)
            spec["consent"]=[src["id"]]
            if kind=="cctest":
                spec["credentials"]={"profile":{p:credential(self.store.doc("profile",p),"fixture-target")},
                                     "source":{src["id"]:credential(src,"fixture-platform")}}
            r=self.run_job(spec)
            self.assertEqual(r["state"],"done")
            self.assertIn("raw",r["results"][src["id"]])
            if kind!="bazaar":
                continue
            task=self.store.run(r["id"])
            task["state"]="running"
            out=task["results"][src["id"]]
            out.update(state="running",submittedAt=time.time(),remoteId="fixture-bazaar")
            self.store.save_run(task)
            self.upstream.calls.clear()
            self.engine.execute(task["id"])
            self.assertEqual([m for m,_,_ in self.upstream.calls],["GET"])

    def test_modeltrace_receipts_and_retired_queued_sources(self):
        pid=self.profile()
        profile=self.store.doc("profile",pid)
        trace=self.store.doc("source","modeltrace")
        self.assertEqual(trace.get("execution"),"browser")
        self.assertNotIn("url",trace)
        spec={"profile":pid,"stages":["modeltrace"]}
        with self.assertRaises(HTTPError):
            self.api("/api/runs",spec)
        bound=[pid,profile["protocol"],profile["url"],profile["model"],profile["modernLimits"]]
        receipt={"profile":bound,"result":{"state":"partial","execution":"browser","snapshot":"a"*40,"bankHash":"b"*64,
            "attempts":[{"expected":320,"parsed":1,"valid":False}]*6,
            "raw":{"decision":"insufficient","used_outputs":0,"api_test":{"attempted":6,"received":0},"results":[]}}}
        spec["browserResults"]={"modeltrace":receipt}
        with self.assertRaises(HTTPError):
            self.api("/api/runs",{**spec,"credentials":{"profile":{pid:credential(profile,"fixture-leak")}}})
        r=self.run_job({**spec,"stages":["modeltrace","performance"],"rounds":1})
        self.assertEqual(r["results"]["modeltrace"]["state"],"partial")
        self.assertEqual(len(self.upstream.calls),1)
        old={**trace,"execution":"remote","url":self.url,"forwardKey":True,"requiresKey":True}
        key=self.store.add_run({"version":2,"profile":profile,"sources":[old],"stages":["modeltrace"]})
        self.engine.execute(key)
        self.assertEqual(self.store.run(key)["results"]["modeltrace"]["state"],"failed")
        self.assertEqual(len(self.upstream.calls),1)

    def test_whole_bank_answer_key_pairing(self):
        p=self.profile()
        draft={"title":"试卷","instructions":"","items":[{"id":k,"text":text,"answer":"42"} for k,text in (("a","6 x 7?"),("b","84 / 2?"))]}
        bank=self.api("/api/banks",{"draft":draft})
        r=self.run_job({"profile":p,"banks":[bank["key"]],"stages":["reasoning"],"answerMode":"sheet","limit":2})
        self.assertEqual(r["results"]["reasoning"]["targetSummary"]["correct"],2)
        self.assertEqual(len(self.upstream.calls),1)

    def test_custom_polling_source(self):
        source=self.api("/api/sources",{"kind":"polling","name":"external worker","url":self.url+"/jobs","pollUrl":self.url+"/jobs/{id}",
              "idField":"data.task","statusField":"data.stage","verdictField":"data.assessment","doneStates":"ready"})
        r=self.run_job({"profile":self.profile(),"stages":[source["id"]],"consent":[source["id"]]})
        out=r["results"][source["id"]]
        self.assertEqual((out["state"],out["verdict"],out["remoteId"]),("done","fixture-verdict","fixture-7"))

    def test_missing_cache_cancel_and_interrupted_submit(self):
        p=self.profile("usage-missing")
        r=self.run_job({"profile":p,"stages":["cache"],"rounds":1,"blocks":1})
        g=r["results"]["cache"]["groups"]["same"]["target"]
        self.assertEqual((g["reported"],g["readTokens"],g["hitRatio"]),(0,None,None))
        self.assertEqual(r["state"],"partial")
        key=self.api("/api/runs",{"profile":p,"stages":["cache"]})["id"]
        self.api("/api/runs/"+key+"/cancel",{})
        self.engine.execute(key)
        self.assertEqual(self.store.run(key)["state"],"cancelled")
        task=self.store.run(key)
        task["state"]="running"
        task["results"]["cache"]={"state":"running","submittedAt":time.time()}
        self.store.save_run(task)
        self.upstream.calls.clear()
        self.engine.execute(key)
        self.assertEqual(self.store.run(key)["results"]["cache"]["state"],"interrupted")
        self.assertEqual(len(self.upstream.calls),0)

    def test_public_catalog_and_snapshot(self):
        self.api("/api/packs/gsm8k/publish",{"visible":True,"answers":False})
        page=self.api("/p/pack-gsm8k",cookie=False)
        self.assertEqual(page.count('class="entry"'),30)
        self.assertNotIn('class="answer"',page)
        self.assertIn("?page=1",page)
        self.assertIn("GSM8K",self.api("/public",cookie=False))
        self.api("/api/packs/gsm8k/publish",{"visible":True,"answers":True})
        self.assertIn('class="answer"',self.api("/p/pack-gsm8k?page=1",cookie=False))
        self.api("/api/packs/gsm8k/publish",{"visible":False})
        with self.assertRaises(HTTPError):
            self.api("/p/pack-gsm8k",cookie=False)

    def test_worker_owns_queue_and_recovers(self):
        p=self.profile()
        key=self.api("/api/runs",{"profile":p,"stages":["rewrite"],"rounds":1})["id"]
        self.engine.start(updates=False)
        other=Engine(self.store)
        with self.assertRaises(ValueError):
            other.start(updates=False)
        deadline=time.monotonic()+5
        while time.monotonic()<deadline and self.store.run(key)["state"]!="done":
            time.sleep(.02)
        self.assertEqual(self.store.run(key)["state"],"done")

    def test_scoped_run_keys_and_redaction(self):
        p=self.api("/api/profiles",{"id":"same","name":"target","model":"test","protocol":"chat","url":self.url,"requiresKey":True})
        baseline=self.api("/api/profiles",{"name":"baseline","model":"test","protocol":"messages","url":self.url,"requiresKey":True})
        src=self.api("/api/sources",{"id":"same","kind":"webhook","name":"echo","url":self.url+"/credential-echo",
                                    "requiresKey":True,"forwardKey":True})
        spec={"profile":p["id"],"baseline":baseline["id"],"stages":["performance",src["id"]],"rounds":1,"consent":[src["id"]]}
        with self.assertRaises(HTTPError):
            self.api("/api/runs",spec)
        with self.assertRaises(HTTPError):
            self.api("/api/profiles",{**p,"key":"fixture-test-key"})
        credentials={"profile":{p["id"]:credential(p,"fixture-target-A"),baseline["id"]:credential(baseline,"fixture-baseline")},
                     "source":{src["id"]:credential(src,"fixture-platform")}}
        with self.assertRaises(HTTPError):
            self.api("/api/runs",{**spec,"credentials":credentials,"consent":[]})
        for change in ({"destination":["webhook",self.url+"/other",""]},{"forwardKey":False}):
            stale={**credentials,"source":{src["id"]:{**credentials["source"][src["id"]],**change}}}
            with self.assertRaises(HTTPError):
                self.api("/api/runs",{**spec,"credentials":stale})
        first=self.api("/api/runs",{**spec,"credentials":credentials})["id"]
        credentials["profile"][p["id"]]["key"]="fixture-target-B"
        second=self.api("/api/runs",{**spec,"credentials":credentials})["id"]
        for key,target in ((first,"fixture-target-A"),(second,"fixture-target-B")):
            self.engine.execute(key)
            self.assertEqual(self.upstream.auth[-3:],[("/v1/chat/completions","Bearer "+target,None),
                             ("/v1/messages",None,"fixture-baseline"),("/credential-echo","Bearer fixture-platform",None)])
            self.assertEqual(self.upstream.calls[-1][2]["apiKey"],target)
            raw=self.api("/api/runs/"+key+"/export")["results"]["same"]["raw"]
            self.assertEqual(raw,{"note":"Bearer [已隐藏]","target":"[已隐藏]","fields":{"Bearer [已隐藏]":"echo"}})
        with self.store.db() as db:
            persisted=" ".join(db.iterdump())
        for value in ("fixture-target-A","fixture-target-B","fixture-platform","fixture-baseline"):
            self.assertNotIn(value,persisted)
        self.assertNotIn("fixture-target",json.dumps(self.api("/api/workspace")))

        src=self.api("/api/sources",{**src,"forwardKey":False})
        only_source={**spec,"stages":[src["id"]],"credentials":{"source":{src["id"]:credential(src,"fixture-platform")}}}
        self.assertEqual(self.run_job(only_source)["state"],"done")
        self.assertNotIn("apiKey",self.upstream.calls[-1][2])
        with self.assertRaises(HTTPError):
            self.api("/api/runs",{**only_source,"credentials":{**only_source["credentials"],"profile":credentials["profile"]}})

    def test_legacy_config_and_credentialled_recovery(self):
        profile=self.store.doc("profile",self.profile())
        self.store.put("profile",profile["id"],{**profile,"env":"OLD_ENV","secretId":"old-reference"})
        store=Store(self.db)
        migrated=store.doc("profile",profile["id"])
        self.assertTrue(migrated["requiresKey"])
        self.assertNotIn("env",migrated)
        self.assertNotIn("secretId",migrated)
        src=self.api("/api/sources",{"kind":"polling","name":"jobs","url":self.url+"/jobs","pollUrl":self.url+"/jobs/{id}",
                     "idField":"data.task","statusField":"data.stage","doneStates":"ready","requiresKey":True})
        credentials={"source":{src["id"]:credential(src,"fixture-platform")}}
        key=self.api("/api/runs",{"profile":profile["id"],"stages":[src["id"]],"consent":[src["id"]],"credentials":credentials})["id"]
        task=store.run(key)
        task["state"]="running"
        task["results"][src["id"]].update(state="running",remoteId="fixture-7",submittedAt=time.time())
        store.save_run(task)
        restarted=Engine(store)
        restarted.execute(key)
        self.assertEqual(store.run(key)["state"],"awaiting_keys")
        self.assertFalse(self.upstream.calls)
        with self.assertRaises(ValueError):
            restarted.resume(key,{})
        restarted.resume(key,{"credentials":credentials})
        with self.assertRaises(ValueError):
            restarted.resume(key,{"credentials":credentials})
        restarted.execute(key)
        self.assertEqual(store.run(key)["state"],"done")
        self.assertEqual(self.upstream.auth,[("/jobs/fixture-7","Bearer fixture-platform",None)])
