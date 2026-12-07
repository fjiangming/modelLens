import ast
import json
import os
import re
import secrets
import shutil
import subprocess
import unicodedata
from fractions import Fraction

from .grader_resource import grader


def final_answer(text, qid):
    text = unicodedata.normalize("NFKC", text).strip()
    found = re.findall(r"(?im)^(?:(?:\["+re.escape(qid)+r"\]|"+re.escape(qid)+r")\s+)?(?:FINAL|最终答案|答案)\s*:\s*(.+?)\s*$", text)
    return found[-1] if found else text


def extracted_code(text):
    blocks = re.findall(r"\x60{3}(?:python3?|py)?[ \t]*\n(.*?)\x60{3}", text, re.S|re.I)
    return blocks[-1].strip("\n") if blocks else text.strip("\n")


def code_available():
    if not shutil.which("docker"):
        return False
    try:
        check = subprocess.run(["docker","image","inspect",image_name()],capture_output=True,timeout=5)
        return check.returncode == 0
    except (OSError,subprocess.TimeoutExpired):
        return False


def image_name():
    return os.environ.get("MODELLENS_PYTHON_IMAGE","python:3.12-alpine")


def grade_code(q, text):
    program = extracted_code(text)
    if q.get("entry") and not re.search(r"(?m)^def\s+"+re.escape(q["entry"])+r"\s*\(",program):
        program = q["text"]+program
    try:
        ast.parse(program)
    except SyntaxError as error:
        return {"status":"wrong","detail":"Python 语法错误，行 "+str(error.lineno),"passed":0,"total":len(q["tests"])}
    outcomes = []
    for n, case in enumerate(q["tests"],1):
        name = "modellens-"+secrets.token_hex(10)
        marker = secrets.token_hex(20)
        driver = ("import sys\nscope={}\nexec(compile(sys.stdin.read(),'<submission>','exec'),scope)\n"
                  +f"exec({(q['setup']+chr(10)+case)!r},scope)\nprint({marker!r})")
        cmd = ["docker","run","--rm","--name",name,"--network","none","--cap-drop=ALL","--read-only","--user","65534:65534",
               "--security-opt","no-new-privileges","--pids-limit","32","--memory","128m","--cpus","0.5","-i",
               "--log-driver","none",image_name(),"python","-I","-S","-c",driver]
        try:
            # Suppress arbitrary output from the candidate; only the grader writes the final marker.
            driver = driver.replace("scope={}", "import os\nsaved=os.dup(1)\nnull=os.open(os.devnull,os.O_WRONLY)\nos.dup2(null,1)\nos.dup2(null,2)\nscope={}")
            cmd[-1] = driver.replace(f"print({marker!r})", f"os.write(saved,{marker.encode()!r})")
            p = subprocess.run(cmd,input=program.encode(),capture_output=True,timeout=12)
            if p.returncode == 125:
                return {"status":"unscored","detail":"Docker 沙箱启动失败。"}
            ok = p.returncode == 0 and p.stdout == marker.encode()
            outcomes.append({"case":n,"passed":ok,"result":"通过" if ok else "断言失败或运行错误"})
        except subprocess.TimeoutExpired:
            subprocess.run(["docker","rm","-f",name],capture_output=True,timeout=8)
            outcomes.append({"case":n,"passed":False,"result":"超时"})
    count = sum(x["passed"] for x in outcomes)
    return {"status":"correct" if count==len(outcomes) else "wrong","passed":count,"total":len(outcomes),"cases":outcomes}


def grade(q, answer):
    if not answer.strip():
        return {"status":"missing"}
    if q["kind"] == "编程":
        return grade_code(q,answer)
    actual = final_answer(answer,q["id"]).strip()
    expected = q["answer"].strip()
    if q.get("grader") == "bbeh":
        correct = grader(q.get("graderSnapshot","seed"))(actual,expected)
    elif q["kind"] == "数值":
        def number(v):
            v = re.sub(r"(?<=\d),(?=\d{3}(?:\D|$))","",v)
            if not re.fullmatch(r"[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:/\d+)?",v) or len(v)>128:
                return None
            try:
                return Fraction(v)
            except (ZeroDivisionError,ValueError):
                return None
        correct = number(actual) is not None and number(actual)==number(expected)
    elif q["kind"] in ("有序答案","选择"):
        def normalize(v):
            return ",".join(x.strip().casefold() for x in v.strip("<>()[] \t").replace("，",",").split(","))
        correct = normalize(actual)==normalize(expected)
    else:
        correct = actual.casefold()==expected.casefold()
    return {"status":"correct" if correct else "wrong","extracted":actual}
