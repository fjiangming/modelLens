import base64
import hashlib
import io
import json
import re
import subprocess
import tarfile
import tempfile
import threading
import time
from pathlib import Path

from .catalog import ASSETS
from .transport import opener
from . import resources, sdk


REGISTRY = "https://registry.npmjs.org/lmfpd-data/"
SEED_SRI = "sha512-YrawZwtoAPITC5yzEVXy1dFY97gjYk9rzLbzqF4YdDIK9QXRtqoZrvSpj0Q6VbVUmYe7fyNA5rw6OfFKnoDZDg=="


def node(payload,snapshot_id=None):
    root,manifest=resources.snapshot(snapshot_id)
    resources.verified(root,manifest,sdk.PREFIX+"index.mjs")
    return sdk.run(payload,root/sdk.PREFIX)


def sdk_reference(key=None):
    key=resources.active_key() if key is None else key
    root,manifest=resources.snapshot(key)
    version=json.loads(resources.verified(root,manifest,sdk.PREFIX+"package.json"))["version"]
    return {"sdk":"lmfpd-sdk@"+version,"sdkHash":manifest["files"][sdk.PREFIX+"index.mjs"],"sdkSnapshot":key}


def fetch(url, limit):
    with opener(url,redirects=True).open(url, timeout=18) as response:
        data=response.read(limit+1)
    if len(data)>limit:
        raise ValueError("上游数据超过文件大小限制。")
    return data


class Fingerprints:
    def __init__(self, store):
        self.store=store
        self.root=store.path.parent/"fingerprints"
        self.root.mkdir(exist_ok=True)
        self.lock=threading.RLock()

    def state(self):
        return self.store.doc("system","fingerprints") or {"current":"","previous":"","auto":True,"checked":0,"message":"","blocked":""}

    def versions(self):
        return sorted(self.store.docs("fp-version"),key=lambda x:x["builtAt"],reverse=True)

    def pin(self,version=None):
        current=self.state()["current"] if version is None else version
        ref=self.store.doc("fp-version",current) if current else None
        if ref:
            ref.update(sdk_reference())
        return ref

    def install(self, archive, sri):
        if "sha512-"+base64.b64encode(hashlib.sha512(archive).digest()).decode()!=sri:
            raise ValueError("npm 包完整性校验失败。")
        with tarfile.open(fileobj=io.BytesIO(archive),mode="r:gz") as tar:
            def read(name, limit):
                member=tar.getmember("package/"+name)
                if not member.isfile() or member.size>limit:
                    raise ValueError("指纹包布局异常。")
                return tar.extractfile(member).read()
            manifest=read("bundle.json",2_000_000)
            bundle=json.loads(manifest)
            if (bundle.get("schema"),bundle.get("detector_schema"))!=("lmfpd-data-v1","shared-detector-v2"):
                raise ValueError("当前 SDK 不支持上游指纹格式。")
            spec=bundle["files"]["shared_detector.bin"]
            digest=spec["sha256"]
            if not re.fullmatch("[a-f0-9]{64}",digest) or not 0 < spec["bytes"] <= 128_000_000:
                raise ValueError("指纹清单内容无效。")
            parts=spec["parts"]
            if not isinstance(parts,list) or not 1<=len(parts)<=64 or not all(isinstance(part,str) and re.fullmatch(r"[\w.-]+",part) for part in parts):
                raise ValueError("指纹分块清单无效。")
            chunks=[]
            size=0
            for part in parts:
                block=read("chunks/"+part,32_000_000)
                size+=len(block)
                if size>spec["bytes"]:
                    raise ValueError("指纹分块总长度无效。")
                chunks.append(block)
            compressed=b"".join(chunks)
        state=self.state()
        current=self.pin()
        snapshot=hashlib.sha256(manifest).hexdigest()
        if snapshot==state["current"]:
            return "当前版本已是上游版本。"
        if snapshot==state["blocked"]:
            return "上游仍为已回退版本，继续使用当前快照。"
        if current and bundle["built_at"]<current["builtAt"]:
            return "上游构建时间较早，继续使用当前快照。"
        with tempfile.TemporaryDirectory(dir=self.root) as tmp:
            folder=Path(tmp)/"data"
            folder.mkdir()
            (folder/"unified_bank.json").write_bytes(manifest)
            decoded=subprocess.run(["node","-e","const fs=require('node:fs'),z=require('node:zlib');process.stdout.write(z.zstdDecompressSync(fs.readFileSync(0),{maxOutputLength:128000000}))"],
                                   input=compressed,capture_output=True,timeout=45)
            if decoded.returncode or len(compressed)!=spec["bytes"] or hashlib.sha256(decoded.stdout).hexdigest()!=digest:
                raise ValueError("指纹分块长度或 SHA-256 不匹配。")
            (folder/"shared_detector.bin").write_bytes(decoded.stdout)
            sdk_key=resources.active_key()
            replay=node({"action":"validate","snapshot":str(folder),"holds":sdk.controls()+self.store.docs("fp-hold")},sdk_key)
            dest=self.root/snapshot
            if not dest.exists():
                folder.rename(dest)
        meta={"id":snapshot,"detectorHash":digest,"builtAt":bundle["built_at"],"models":[m["id"] for m in bundle["models"]],
              "controls":replay["controls"],**sdk_reference(sdk_key)}
        self.store.put("fp-version",snapshot,meta)
        self.store.put("system","fingerprints",{**state,"current":snapshot,"previous":state["current"],"blocked":""})
        return "已校验并启用新版参考库。"

    def update(self, seed=False):
        with self.lock:
            try:
                if seed:
                    message=self.install((ASSETS/"lmfpd-data.tgz").read_bytes(),SEED_SRI)
                else:
                    data=json.loads(fetch(REGISTRY+"latest",2_000_000))
                    state=self.state()
                    if state.get("release")==data["version"] and (self.pin() or {}).get("detectorHash"):
                        message="上游没有新发布，继续使用当前快照。"
                    else:
                        dist=data["dist"]
                        if not dist["tarball"].startswith(REGISTRY.replace("/lmfpd-data/","/lmfpd-data/-/")):
                            raise ValueError("上游发布地址无效。")
                        message=self.install(fetch(dist["tarball"],40_000_000),dist["integrity"])
                        self.store.put("system","fingerprints",{**self.state(),"release":data["version"]})
                ok=True
            except Exception as error:
                message=f"更新未通过，保留当前快照。{str(error)[:160]}"
                ok=False
            self.store.put("system","fingerprints",{**self.state(),"message":message,"ok":ok,"checked":time.time()})
            return self.state()

    def configure(self, action):
        with self.lock:
            state=self.state()
            if action=="rollback":
                if not state["previous"]:
                    raise ValueError("当前没有可回退的版本。")
                state.update(current=state["previous"],previous="",blocked=state["current"],message="已回退。")
            elif action in ("enable","disable"):
                state["auto"]=action=="enable"
            else:
                raise ValueError("未知指纹库操作。")
            self.store.put("system","fingerprints",state)
            return state

    def loop(self, stop):
        if not self.pin():
            self.update(seed=True)
        while not stop.is_set():
            state=self.state()
            first_check = not state.get("release") and state.get("ok",False)
            if state["auto"] and (first_check or time.time()-state["checked"]>21600):
                self.update()
            stop.wait(60)
