"""Select and check the npm Dubias runtime without installing packages into the workspace."""
import base64
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import tarfile
import tempfile
from pathlib import Path

from .http_client import open_public

PREFIX="resources/assets/dubias-sdk/"
FILES={"index.js":"index.mjs","package.json":"package.json","LICENSE":"LICENSE"}
BRIDGE=Path(__file__).with_name("fp_bridge.mjs").resolve()


def get(url,limit):
    with open_public(url,timeout=30) as response:
        data=response.read(limit+1)
    if len(data)>limit:
        raise ValueError("Dubias SDK 资源超过大小限制。")
    return data


def refresh(dest):
    meta=json.loads(get("https://registry.npmjs.org/lmfpd-sdk/latest",2_000_000))
    version=meta["version"]
    url="https://registry.npmjs.org/lmfpd-sdk/-/lmfpd-sdk-"+version+".tgz"
    if meta["name"]!="lmfpd-sdk" or not re.fullmatch(r"\d+\.\d+\.\d+",version) or meta["dist"]["tarball"]!=url:
        raise ValueError("Dubias SDK 发布信息无效。")
    archive=get(url,5_000_000)
    if "sha512-"+base64.b64encode(hashlib.sha512(archive).digest()).decode()!=meta["dist"]["integrity"]:
        raise ValueError("Dubias SDK 的 npm 完整性校验失败。")
    with gzip.GzipFile(fileobj=io.BytesIO(archive)) as gz:
        unpacked=gz.read(16_000_001)
    if len(unpacked)>16_000_000:
        raise ValueError("Dubias SDK 解压后过大。")
    dest.mkdir(parents=True,exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(unpacked),mode="r:") as tar:
        for name,target in FILES.items():
            member=tar.getmember("package/"+name)
            if not member.isfile() or not 0<member.size<4_000_000:
                raise ValueError("Dubias SDK 文件布局不兼容。")
            (dest/target).write_bytes(tar.extractfile(member).read())
    pkg=json.loads((dest/"package.json").read_bytes())
    if pkg.get("version")!=version or pkg.get("name")!=meta["name"] or pkg.get("license")!="MIT" or pkg.get("dependencies"):
        raise ValueError("Dubias SDK 包版本、依赖或许可已变更。")


def run(payload,folder):
    sdk=(folder/"index.mjs").resolve()
    cmd=["node","--permission","--no-addons","--allow-fs-read="+str(sdk),"--allow-fs-read="+str(BRIDGE)]
    if payload.get("snapshot"):
        cmd.append("--allow-fs-read="+str(Path(payload["snapshot"]).resolve()))
    env={k:v for k,v in os.environ.items() if k.lower() in {"path","systemroot","windir","temp","tmp","lang"}}
    result=subprocess.run([*cmd,str(BRIDGE),str(sdk)],input=json.dumps(payload),capture_output=True,
                          encoding="utf8",timeout=55,env=env)
    if result.returncode:
        raise ValueError("指纹 SDK 加载或样本校验失败。")
    return json.loads(result.stdout)


def controls():
    path=BRIDGE.parents[1]/"tests/modeltrace-controls.json"
    return [{"model":case["dubias"],"outputs":case["outputs"]} for case in json.loads(path.read_bytes())]


def validate(folder,assets):
    if len(run({"action":"challenges"},folder))!=3:
        raise ValueError("Dubias 挑战生成器不兼容。")
    with tempfile.TemporaryDirectory() as tmp, tarfile.open(assets/"lmfpd-data.tgz","r:gz") as tar:
        bank=Path(tmp)
        manifest=tar.extractfile("package/bundle.json").read()
        (bank/"unified_bank.json").write_bytes(manifest)
        spec=json.loads(manifest)["files"]["shared_detector.bin"]
        chunks=b"".join(tar.extractfile("package/chunks/"+p).read() for p in spec["parts"])
        data=subprocess.run(["node","-e","process.stdout.write(require('node:zlib').zstdDecompressSync(require('node:fs').readFileSync(0),{maxOutputLength:64000000}))"],
                            input=chunks,capture_output=True,check=True,timeout=45).stdout
        if hashlib.sha256(data).hexdigest()!=spec["sha256"]:
            raise ValueError("Dubias 回归数据校验失败。")
        (bank/"shared_detector.bin").write_bytes(data)
        run({"action":"validate","snapshot":str(bank),"holds":controls()},folder)
