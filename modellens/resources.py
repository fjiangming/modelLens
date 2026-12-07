"""Content-addressed external detection assets, shared by the workbench and site build."""
import argparse
import hashlib
import json
import math
import os
import re
import subprocess
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from urllib.request import Request
from xml.etree import ElementTree
from .transport import opener
from . import cctest_reference, sdk

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / ".modellens/resources"
SEED = ROOT / "resources/seed.json"
TRACE = "modellens/assets/modeltrace/"
PRICES = "cloud/data/model-prices.json"
BAZAAR = "cloud/data/bazaar-estimate.json"
CCTEST = "cloud/data/cctest-estimate.json"
GRADER = "modellens/assets/bbeh_evaluate.py"
REPOS = {
    "xqy2006/ModelTrace": {
        "static/challenge-browser.js": TRACE+"challenge-browser.js",
        "static/fingerprint-core.js": TRACE+"fingerprint-core.js",
        "static/data/unified_bank.json": TRACE+"unified_bank.json", "LICENSE": TRACE+"LICENSE"},
    "openai/grade-school-math": {"grade_school_math/data/test.jsonl": "modellens/assets/gsm8k/test.jsonl"},
    "google-research/url-nlp": {"mgsm/mgsm_zh.tsv": "modellens/assets/mgsm-zh.tsv"},
    "google-deepmind/bbeh": {"bbeh/mini/data.json": "modellens/assets/bbeh.json", "bbeh/evaluate.py": GRADER},
    "google-research/google-research": {"mbpp/mbpp.jsonl": "modellens/assets/mbpp.jsonl"},
    "openai/human-eval": {"data/HumanEval.jsonl.gz": "modellens/assets/humaneval.jsonl.gz"},
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def identity(manifest):
    return digest(json.dumps(manifest,sort_keys=True,separators=(",",":")).encode())


def pointer(cache=None):
    path=(cache or CACHE)/"current.json"
    return json.loads(path.read_bytes()) if path.exists() else {"active":"seed","previous":None}


def snapshot(key=None,cache=None):
    cache=cache or CACHE
    if key is None:
        key=active_key(cache)
    if key=="seed":
        return ROOT,json.loads(SEED.read_bytes())
    if not isinstance(key,str) or not re.fullmatch("[a-f0-9]{64}",key):
        raise ValueError("无效的资源版本。")
    path=cache/key
    manifest=json.loads((path/"manifest.json").read_bytes())
    if identity(manifest)!=key:
        raise ValueError("资源清单校验失败。")
    return path,manifest


def active_key(cache=None):
    state=pointer(cache)
    required=json.loads(SEED.read_bytes())["files"].keys()
    for key in (state["active"],state.get("previous")):
        if key=="seed":
            return key
        if key:
            _,manifest=snapshot(key,cache)
            if manifest.get("schema")==1 and manifest["files"].keys()==required:
                return key
    return "seed"


@contextmanager
def activation_lock(cache):
    # The workbench and CLI can publish to the same cache in separate processes.
    with (cache/"activation.lock").open("a+b") as lock:
        if os.name=="nt":
            import msvcrt
            lock.seek(0)
            msvcrt.locking(lock.fileno(),msvcrt.LK_LOCK,1)
        else:
            import fcntl
            fcntl.flock(lock,fcntl.LOCK_EX)
        yield


def verified(root,manifest,name):
    data=(root/name).read_bytes()
    if digest(data)!=manifest["files"][name]:
        raise ValueError("资源校验失败："+name)
    return data


def atomic_json(path,obj):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as tmp:
        tmp.write(json.dumps(obj,sort_keys=True).encode())
    os.replace(tmp.name,path)


def fetch_git_objects(repo,paths,stage,revision):
    # Sparse Git fetch pins every file in a detector to the same verified Git tree.
    with tempfile.TemporaryDirectory() as tmp:
        def git(*args):
            return subprocess.run(["git","-c","credential.helper=","-C",tmp,*args],check=True,timeout=90,
                env={**os.environ,"GIT_TERMINAL_PROMPT":"0"},stdout=subprocess.PIPE,stderr=subprocess.PIPE).stdout
        git("init","--bare","--quiet")
        git("remote","add","origin","https://github.com/"+repo+".git")
        git("config","remote.origin.promisor","true")
        git("config","remote.origin.partialclonefilter","tree:0")
        git("fetch","--quiet","--depth=1","--filter=tree:0","origin",revision)
        commit=git("rev-parse","FETCH_HEAD").decode().strip()
        if not re.fullmatch("[a-f0-9]{40}",commit):
            raise ValueError("无效的上游提交："+repo)
        for source,target in paths.items():
            oid=git("rev-parse",commit+":"+source).decode().strip()
            size=int(git("cat-file","-s",oid))
            if not 0<size<=16_000_000:
                raise ValueError("上游资源大小异常："+target)
            data=git("cat-file","blob",oid)
            if len(data)!=size or hashlib.sha1(b"blob "+str(size).encode()+b"\0"+data).hexdigest()!=oid:
                raise ValueError("Git 对象校验失败："+target)
            dest=stage/target
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(data)
        return commit


def download_repo(repo,paths,stage):
    feed="https://github.com/"+repo+"/commits/HEAD.atom"
    try:
        with opener(feed).open(feed,timeout=15) as response:
            tree=ElementTree.fromstring(response.read(512_000))
        revision=(tree.findtext("{*}entry/{*}id") or "").split("/")[-1]
    except (OSError,ElementTree.ParseError):
        revision=subprocess.run(["git","-c","credential.helper=","ls-remote","https://github.com/"+repo+".git","HEAD"],
            env={**os.environ,"GIT_TERMINAL_PROMPT":"0"},check=True,timeout=35,capture_output=True).stdout.split()[0].decode()
    if not re.fullmatch("[a-f0-9]{40}",revision):
        raise ValueError("无效的上游提交："+repo)
    _,old=snapshot()
    for source,target in paths.items():
        data=None
        for mirror in (False,True):
            url=(f"https://cdn.jsdelivr.net/gh/{repo}@{revision}/" if mirror else
                 f"https://raw.githubusercontent.com/{repo}/{revision}/")+source
            try:
                with opener(url).open(Request(url,headers={"User-Agent":"ModelLens-resource-check"}),timeout=18) as response:
                    candidate=response.read(16_000_001)
                if not 0<len(candidate)<=16_000_000:
                    raise ValueError("上游资源大小异常："+target)
                # A mirror can supply already verified bytes. Changes need the publisher or Git object verification.
                if not mirror or digest(candidate)==old["files"].get(target):
                    data=candidate
                    break
            except OSError:
                continue
        if data is None:
            return fetch_git_objects(repo,paths,stage,revision)
        dest=stage/target
        dest.parent.mkdir(parents=True,exist_ok=True)
        dest.write_bytes(data)
    return revision


def validate(root,manifest):
    from .catalog import CATALOG, parse_pack
    from .grader_resource import load_grader
    seed=json.loads(SEED.read_bytes())
    if (manifest.get("schema")!=1 or set(manifest["files"])!=set(seed["files"]) or
            not re.fullmatch("[a-f0-9]{40}",manifest["traceCommit"])):
        raise ValueError("资源清单缺少必需的文件或版本。")
    for name in seed["files"]:
        verified(root,manifest,name)
    cctest_reference.validate(json.loads((root/CCTEST).read_bytes()))
    grader=load_grader(verified(root,manifest,GRADER))
    if not grader("The answer is: (A).","a") or grader("B","A"):
        raise ValueError("BBEH 评分回归失败。")
    for key in CATALOG:
        pack=parse_pack(key,root,manifest)
        rows=pack["items"]
        if not rows or len(rows)!=len({r["id"] for r in rows}) or not all(
                isinstance(r["text"],str) and r["text"].strip() and r["answer"].strip() for r in rows):
            raise ValueError("题库结构无效："+key)
    if b"MIT License" not in (root/TRACE/"LICENSE").read_bytes():
        raise ValueError("ModelTrace 许可已变更。")
    subprocess.run(["node","--experimental-vm-modules",str(ROOT/"scripts/check-trace.mjs"),str(root/TRACE)],
                   check=True,timeout=60)
    sdk.validate(root/sdk.PREFIX,ROOT/"modellens/assets")


def bazaar_estimates(dest):
    medians={}
    for model in ("claude-sonnet-4-6","claude-opus-4-8"):
        url="https://bazaarlink.ai/api/probe/run-estimate?model="+model
        with opener(url).open(url,timeout=20) as response:
            result=json.loads(response.read(65536))
        est=result["estimate"]
        pair=[est["medianInputTokens"],est["medianOutputTokens"]]
        if result.get("model")!=model or not est.get("n",0)>0 or not all(
                type(n) in (float,int) and 0<n<50_000_000 for n in pair):
            raise ValueError("BazaarLink 缺少有效的公开用量统计。")
        medians[model]=[math.ceil(n) for n in pair]
    dest.write_bytes((json.dumps(medians,separators=(",",":"))+"\n").encode())


def refresh(cache=None,fetch_repo=download_repo,price_runner=None,estimate_runner=bazaar_estimates,
            sdk_runner=sdk.refresh,cctest_runner=cctest_reference.refresh,store=None):
    cache=cache or CACHE
    cache.mkdir(parents=True,exist_ok=True)
    previous=pointer(cache)
    old_key=active_key(cache)
    old_root,old=snapshot(old_key,cache)
    with tempfile.TemporaryDirectory(dir=cache,prefix="stage-") as tmp:
        stage=Path(tmp)/"candidate"
        stage.mkdir()
        with ThreadPoolExecutor(max_workers=4) as pool:
            jobs={repo:pool.submit(fetch_repo,repo,paths,stage) for repo,paths in REPOS.items()}
            commits={repo:job.result() for repo,job in jobs.items()}
        (stage/PRICES).parent.mkdir(parents=True,exist_ok=True)
        estimate_runner(stage/BAZAAR)
        cctest_runner(stage/CCTEST)
        sdk_runner(stage/sdk.PREFIX)
        if price_runner:
            price_runner(old_root/PRICES,stage/PRICES)
        else:
            subprocess.run(["node",str(ROOT/"scripts/refresh-prices.mjs"),str(old_root/PRICES),str(stage/PRICES)],
                           check=True,timeout=100)
        files={name:digest((stage/name).read_bytes()) for name in json.loads(SEED.read_bytes())["files"]}
        trace_changed=any(files[k]!=old["files"][k] for k in files if k.startswith(TRACE))
        manifest={"schema":1,"files":files,"traceCommit":commits["xqy2006/ModelTrace"] if trace_changed else old["traceCommit"]}
        validate(stage,manifest)
        if store is not None and files[sdk.PREFIX+"index.mjs"]!=old["files"].get(sdk.PREFIX+"index.mjs"):
            bank=(store.doc("system","fingerprints") or {}).get("current")
            if bank:
                sdk.run({"action":"validate","snapshot":str(store.path.parent/"fingerprints"/bank),
                         "holds":sdk.controls()+store.docs("fp-hold")},stage/sdk.PREFIX)
        key=identity(manifest)
        with activation_lock(cache):
            if previous!=pointer(cache):
                raise ValueError("资源版本在检查期间已变更，请重试。")
            if manifest==old and old_key==previous["active"]:
                return "所有外部资源均为当前版本。"
            if key==previous.get("blocked"):
                return "继续使用已回退的版本。"
            if (cache/key).exists():
                validate(*snapshot(key,cache))
            else:
                atomic_json(stage/"manifest.json",manifest)
                stage.rename(cache/key)
            atomic_json(cache/"current.json",{"active":key,"previous":old_key})
        return "已启用资源快照 "+key[:12]


def rollback(cache=None):
    cache=cache or CACHE
    current=pointer(cache)
    if not current.get("previous"):
        raise ValueError("没有可回退的资源版本。")
    target=current["previous"]
    try:
        validate(*snapshot(target,cache))
    except (OSError,ValueError,KeyError,TypeError,subprocess.SubprocessError):
        # An earlier application release may have stored a smaller set of files.
        target="seed"
        validate(*snapshot(target,cache))
    with activation_lock(cache):
        if current!=pointer(cache):
            raise ValueError("资源版本在回退期间已变更，请重试。")
        atomic_json(cache/"current.json",{"active":target,"previous":None,"blocked":current["active"]})
    return "已回退到 "+("内置快照" if target=="seed" else target[:12])


def check(store):
    try:
        status=refresh(store=store)
    except Exception as exc:
        status="上游检查未通过，继续使用现有版本。"+str(exc)[:220]
    store.put("system","resource-check",{"checked":time.time(),"message":status})


def loop(stop,store):
    while not stop.is_set():
        last=store.doc("system","resource-check") or {}
        if time.time()-last.get("checked",0)>=21600:
            check(store)
        stop.wait(60)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("command",choices=["refresh","verify","rollback","active"])
    args=parser.parse_args()
    if args.command=="refresh":
        print(refresh())
    elif args.command=="verify":
        validate(*snapshot())
        print("Verified external detection assets.")
    elif args.command=="rollback":
        print(rollback())
    else:
        print(active_key())
