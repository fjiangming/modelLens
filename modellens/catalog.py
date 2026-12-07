import gzip
import csv
import io
import hashlib
import json
import random
import re
from functools import lru_cache
from pathlib import Path
from . import resources


ASSETS = Path(__file__).parent / "assets"
CATALOG = {
    "gsm8k": ("GSM8K", "数学", "OpenAI", "MIT", "https://github.com/openai/grade-school-math", "gsm8k/test.jsonl", "test"),
    "bbeh": ("BBEH Mini", "逻辑推理", "Google DeepMind", "CC BY 4.0", "https://github.com/google-deepmind/bbeh", "bbeh.json", "mini"),
    "mbpp": ("MBPP", "Python 编程", "Google Research", "CC BY 4.0", "https://huggingface.co/datasets/google-research-datasets/mbpp", "mbpp.jsonl", "test"),
    "humaneval": ("HumanEval", "Python 编程", "OpenAI", "MIT", "https://github.com/openai/human-eval", "humaneval.jsonl.gz", "test"),
    "mgsm-zh": ("MGSM 中文", "中文数学", "Google Research", "CC BY 4.0", "https://github.com/google-research/url-nlp/tree/main/mgsm", "mgsm-zh.tsv", "zh / test"),
}


def pack(key):
    return cached_pack(key,resources.active_key())


@lru_cache(maxsize=24)
def cached_pack(key,snapshot_id):
    root,manifest=resources.snapshot(snapshot_id)
    return parse_pack(key,root,manifest,snapshot_id)


def parse_pack(key,root,manifest,snapshot_id="seed"):
    title, category, author, license_id, url, file, split = CATALOG[key]
    resource="modellens/assets/"+file
    raw=resources.verified(root,manifest,resource)
    digest=manifest["files"][resource]
    if key == "humaneval":
        with gzip.GzipFile(fileobj=io.BytesIO(raw)) as gz:
            raw=gz.read(16_000_001)
        if len(raw)>16_000_000:
            raise ValueError("HumanEval 解压后过大。")
    if key == "mgsm-zh":
        data = csv.reader(io.StringIO(raw.decode("utf8")),delimiter="\t")
    elif key == "bbeh":
        data = json.loads(raw)["examples"]
    else:
        data = [json.loads(line) for line in raw.splitlines() if line.strip()]
    rows = []
    for i, x in enumerate(data):
        if key == "gsm8k":
            q = {"id":f"gsm-{i:04}","text":x["question"],"answer":x["answer"].rsplit("####",1)[1].strip(),"kind":"数值"}
        elif key == "mgsm-zh":
            q = {"id":f"mgsm-zh-{i:03}","text":x[0],"answer":x[1].strip(),"kind":"数值"}
        elif key == "bbeh":
            q = {"id":f"bbeh-{i:03}","text":x["input"],"answer":str(x["target"]),"kind":"推理"}
        elif key == "mbpp":
            if not 11 <= x["task_id"] <= 510:
                continue
            q = {"id":f"mbpp-{x['task_id']}","text":x["text"],"answer":x["code"],"kind":"编程",
                 "tests":x["test_list"],"setup":x["test_setup_code"],"entry":""}
        else:
            q = {"id":x["task_id"].replace("/","-"),"text":x["prompt"],"answer":x["canonical_solution"],"kind":"编程",
                 "tests":[x["test"]+"\ncheck("+x["entry_point"]+")"],"setup":"","entry":x["entry_point"]}
        q["grader"] = key
        if key=="bbeh":
            q.update(graderSnapshot=snapshot_id,graderHash=manifest["files"][resources.GRADER])
        rows.append(q)
    return {"key":key,"title":title,"category":category,"author":author,"license":license_id,"url":url,"split":split,
            "revision":digest,"count":len(rows),"items":rows,"instructions":""}


def meta(bank):
    return {k:v for k,v in bank.items() if k not in ("items","instructions")}


def select_rows(banks, size, seed):
    pool, seen = [], set()
    for b in banks:
        for row in b["items"]:
            digest = hashlib.sha256(" ".join(row["text"].split()).casefold().encode()).digest()
            if digest not in seen:
                seen.add(digest)
                pool.append({**row,"bankKey":b["key"],"bankTitle":b["title"],"bankRevision":b["revision"]})
    if not pool:
        raise ValueError("选中的题库为空。")
    return random.Random(seed).sample(pool, min(size,len(pool)))
