import hashlib
import json
import math
import re
import statistics
import time
from urllib.parse import quote

from .fingerprints import node, sdk_reference
from .grading import code_available, grade
from .transport import ServiceError, call_model, http_json, scrub


REMOTE_KINDS = {"webhook", "polling", "cctest", "bazaar"}
SOURCE_KINDS = REMOTE_KINDS | {"rule","modeltrace"}


def observation(ctx, profile, prompt, **kwargs):
    ctx.check()
    try:
        return call_model(profile,ctx.secret("profile",profile),prompt,**kwargs)
    except (ValueError,OSError,ServiceError,TypeError,AttributeError,IndexError) as error:
        return {"error":str(error),"text":""}


def score_sheet(ctx,rows):
    sheets=ctx.output.setdefault("sheets",[])
    spec=ctx.spec
    for bank in spec["banks"]:
        questions=[q for q in spec["questions"] if q["bankKey"]==bank["key"]]
        if not questions:
            continue
        prompt="\n\n".join([spec["instructions"][bank["key"]],"请作答以下试卷所列的题目。每题一行，格式为「题号 FINAL: 答案」。",
                            *("["+q["id"]+"]\n"+q["text"] for q in questions)])
        records=[{"bankKey":q["bankKey"],"id":q["id"]} for q in questions]
        sheet={"bankKey":bank["key"]}
        for side,p in ctx.arms():
            reply=observation(ctx,p,prompt,max_tokens=spec["maxTokens"])
            sheet[side]=reply
            answers={}
            for key,value in re.findall(r"(?im)^\s*\[?([\w-]+)\]?[ \t]+FINAL[ \t]*[:：][ \t]*(.*)$",reply["text"]):
                answers.setdefault(key.casefold(),[]).append(value.strip())
            for q,record in zip(questions,records):
                matches=answers.get(q["id"].casefold(),[])
                answer=matches[0] if len(matches)==1 else ""
                if reply.get("error"):
                    result={"status":"error","detail":reply["error"]}
                elif len(matches)>1:
                    result={"status":"unscored","detail":"同一题号返回多条答案。"}
                else:
                    result=grade(q,answer)
                record[side]={"text":answer,"grade":result}
        rows.extend(records)
        sheets.append(sheet)
        ctx.save()


def score_single(ctx,rows):
    sandbox=code_available() if any(q["kind"]=="编程" for q in ctx.spec["questions"]) else False
    for q in ctx.spec["questions"]:
        code=q["kind"]=="编程"
        if code and not sandbox:
            rows.append({"id":q["id"],"bankKey":q["bankKey"],"target":{"grade":{"status":"unscored","detail":"Docker 评测镜像未就绪。"}}})
            ctx.save()
            continue
        instructions=ctx.spec["instructions"].get(q["bankKey"],"")
        if code:
            prompt="Return only Python source code for the requested function.\n"+q["text"]
            if q["grader"]=="mbpp":
                prompt+="\nYour function is called as follows:\n"+q["tests"][0]
        else:
            prompt=(instructions+"\n\n" if instructions else "")+f"本次只作答所提供的单题 {q['id']}。只输出最终答案，不要解释。\n\n"+q["text"]
        row={"id":q["id"],"bankKey":q["bankKey"]}
        for side,profile in ctx.arms():
            reply=observation(ctx,profile,prompt,max_tokens=ctx.spec["maxTokens"])
            assessment=({"status":"error","detail":reply["error"]} if "error" in reply else grade(q,reply["text"]))
            row[side]={**reply,"grade":assessment}
        rows.append(row)
        ctx.save()


def reasoning(ctx):
    rows=ctx.output.setdefault("rows",[])
    if ctx.spec.get("answerMode")=="sheet":
        score_sheet(ctx,rows)
    else:
        score_single(ctx,rows)
    for side,_ in ctx.arms():
        values=[r.get(side,{}).get("grade",{}).get("status","unscored") for r in rows]
        received=sum(v in ("correct","wrong") for v in values)
        ctx.output[side+"Summary"]={"total":len(rows),"scored":received,"correct":values.count("correct"),
                                    "wrong":values.count("wrong"),"missing":values.count("missing"),
                                    "errors":values.count("error"),"unscored":values.count("unscored")}
        if received<len(rows):
            ctx.partial()


def cache(ctx):
    groups=ctx.output.setdefault("groups",{})
    for case in ("same","head","tail"):
        group=groups[case]={}
        for side,profile in ctx.arms():
            trials=group[side]={"rounds":[]}
            for i in range(ctx.spec["rounds"]):
                seed=f"{ctx.run['id']}|{case}|{side}|{i}"
                prefix=" ".join(hashlib.blake2s(f"{seed}|{j}".encode(),digest_size=5).hexdigest()
                                for j in range(ctx.spec["blocks"]))
                first="A "+prefix
                suffix="\nRespond with the word RED."
                warmed=observation(ctx,profile,"",prefix=first,suffix=suffix,max_tokens=32,stream=True)
                row={"round":i+1,"warmup":warmed}
                if "error" not in warmed:
                    row["read"]=observation(ctx,profile,"",prefix="B "+prefix if case=="head" else first,
                                            suffix=suffix.replace("RED","TAN") if case=="tail" else suffix,max_tokens=32,stream=True)
                trials["rounds"].append(row)
                ctx.save()
            reads=[r.get("read",{}) for r in trials["rounds"]]
            reported=[r for r in reads if r.get("cachedTokens") is not None]
            paired=[r for r in reported if r.get("inputTokens") is not None and r["inputTokens"]>0]
            ttfts=[r["ttftMs"] for r in reads if r.get("ttftMs") is not None]
            trials.update(reported=len(reported),hits=sum(r["cachedTokens"]>0 for r in reported),
                          readTokens=sum(r["cachedTokens"] for r in reported) if reported else None,
                          tokenRatio=sum(r["cachedTokens"] for r in paired)/sum(r["inputTokens"] for r in paired) if paired else None,
                          hitRatio=sum(r["cachedTokens"]>0 for r in reported)/len(reported) if reported else None,
                          medianTTFT=statistics.median(ttfts) if ttfts else None)
            if len(reported)!=ctx.spec["rounds"]:
                ctx.partial()


def rewrite(ctx):
    trials=ctx.output.setdefault("rounds",[])
    for i in range(ctx.spec["rounds"]):
        value=f"ML-{ctx.run['id'][-6:]}-{i+1}"
        variant=i%3
        if variant==0:
            expected=json.dumps({"label":value},separators=(",",":"))
            prompt="Return just this JSON object without markdown, a signature, or an explanation:\n"+expected
            label="JSON 格式"
        elif variant==1:
            expected="已登记 "+value
            prompt="仅原样返回以下一行中文回执，保留编号：\n"+expected
            label="中文固定回执"
        else:
            expected="BEGIN\n"+value+"\nEND"
            prompt="Copy the following three lines verbatim. Output only those lines:\n"+expected
            label="多行边界"
        trial={"expected":expected,"label":label}
        for side,p in ctx.arms():
            reply=observation(ctx,p,prompt,max_tokens=192)
            try:
                exact=(json.loads(reply["text"])=={"label":value} if variant==0 else reply["text"].strip()==expected)
            except ValueError:
                exact=False
            trial[side]={**reply,"matches":None if reply.get("error") else exact}
            if reply.get("error"):
                ctx.partial()
        trials.append(trial)
        ctx.save()
    usable=[r for r in trials if r["target"]["matches"] is not None]
    paired=[r for r in usable if r.get("baseline",{}).get("matches") is True]
    abnormal=sum(not r["target"]["matches"] for r in usable)
    diff=sum(not r["target"]["matches"] for r in paired)
    if not usable:
        verdict="证据不足"
    elif diff>=2:
        verdict="相对对照重复出现输出差异，疑似渠道改写"
    elif abnormal:
        verdict="观察到输出差异，原因待复核"
    else:
        verdict="本次样本符合要求"
    ctx.output.update(verdict=verdict,abnormal=abnormal,pairedDifferences=diff)


def performance(ctx):
    for side,profile in ctx.arms():
        samples=ctx.output.setdefault(side,{"samples":[]})["samples"]
        for i in range(ctx.spec["rounds"]):
            prompt=f"Reply with just the word READY. Measurement {ctx.run['id']} {i+1}."
            sample=observation(ctx,profile,prompt,max_tokens=32,stream=True)
            samples.append(sample)
            ctx.save()
        usable=[x for x in samples if not x.get("error")]
        ttft=[x["ttftMs"] for x in usable if x["ttftMs"] is not None]
        latency=sorted(x["latencyMs"] for x in usable)
        ctx.output[side].update(successful=len(usable),requested=len(samples),streamed=len(ttft),
                                medianTTFT=statistics.median(ttft) if ttft else None,
                                p50=statistics.median(latency) if latency else None,
                                p95=latency[math.ceil(.95*len(latency))-1] if latency else None)
        if len(usable)<len(samples) or len(ttft)<len(samples):
            ctx.partial()


def fingerprint(ctx):
    ref=ctx.spec.get("fingerprint")
    if not ref:
        raise ValueError("启动任务时尚无可用的指纹库快照。")
    replay_id=ctx.spec.get("replayOf")
    prior=ctx.store.run(replay_id)["results"]["fingerprint"] if replay_id else None
    sdk_snapshot=ref.get("sdkSnapshot","seed")
    challenges=[] if prior else node({"action":"challenges"},sdk_snapshot)
    ctx.output.update(snapshot=ref["id"],detectorHash=ref.get("detectorHash"),builtAt=ref["builtAt"],**sdk_reference(sdk_snapshot))
    for side,p in ctx.arms():
        samples=list(prior.get(side,{}).get("samples",[])) if prior else []
        for c in challenges:
            reply=observation(ctx,p,c["prompt"],max_tokens=4096)
            samples.append({**reply,"prompt":c["prompt"],"expectedCount":c["expected_count"]})
        outputs=[{"text":s["text"],"expected_count":s["expectedCount"]} for s in samples if not s.get("error")]
        analysis=node({"action":"score","snapshot":str(ctx.engine.fp.root/ref["id"]),"outputs":scrub(outputs,ctx.sensitive)},sdk_snapshot)
        model=p["model"]
        norm=lambda v: v.casefold().replace(".","-").replace("_","-")
        covered=norm(model) in {norm(v) for v in ref["models"]}
        ctx.output[side]={"samples":samples,"analysis":analysis,"covered":covered,
                          "verdict":("暂无该版本参考" if not covered else "样本不足" if analysis["decision"]!="scored" else "库内候选，供复核")}
        if analysis["decision"]!="scored":
            ctx.partial()
        if not prior and side=="baseline" and p.get("trustedReference") and analysis.get("decision")=="scored" and norm(model)==norm(analysis["prediction"]):
            ctx.store.put("fp-hold",model,{"model":analysis["prediction"],"outputs":scrub(outputs,ctx.sensitive)})
        ctx.save()


def rule(ctx,source):
    for side,p in ctx.arms():
        reply=observation(ctx,p,source["prompt"],max_tokens=ctx.spec["maxTokens"])
        v=reply["text"].strip()
        if source["mode"]=="json":
            try:
                obj=json.loads(v)
                for part in source["field"].split("."):
                    obj=obj[part]
                v=obj if isinstance(obj,str) else json.dumps(obj,ensure_ascii=False,separators=(",",":"))
            except (KeyError,TypeError,ValueError):
                v=None
        ok=source["expected"] in v if source["mode"]=="contains" and v is not None else v==source["expected"]
        ctx.output[side]={**reply,"observed":v,"pass":None if reply.get("error") else ok}
        if reply.get("error"):
            ctx.partial()


def field_value(data,path):
    for key in path.split("."):
        if not isinstance(data,dict):
            return None
        data=data.get(key)
    return data


def remote(ctx,source):
    kind=source["kind"]
    if kind not in REMOTE_KINDS:
        raise ValueError("此检测来源已停用。")
    p=ctx.spec["profile"]
    auth=ctx.secret("source",source)
    headers={"Authorization":"Bearer "+auth} if auth else {}
    base=source["url"]
    output=ctx.output
    if not output.get("remoteId"):
        target_key=ctx.secret("profile",p) if source.get("forwardKey",True) else ""
        if kind=="cctest":
            url=base+"/api/v1/check"
            body={"url":p["url"],"apiKey":target_key,"model":p["model"],"checkTokenUsage":False,"attributionOnly":True}
        elif kind=="bazaar":
            url=base+"/api/probe/run"
            body={"baseUrl":p["url"],"apiKey":target_key,"modelId":p["model"],
                  "upstreamFormat":{"chat":"openai","responses":"openai-responses","messages":"anthropic"}[p["protocol"]]}
        else:
            url=base
            body={"baseUrl":p["url"],"model":p["model"]}
            if source.get("forwardKey"):
                body["apiKey"]=target_key
        output["submittedAt"]=time.time()
        ctx.save()
        raw=http_json(url,body,headers,timeout=60)
        if kind=="webhook":
            verdict=raw.get("verdict") or raw.get("status") or "已收到结果"
            output.update(raw=raw,verdict=scrub(str(verdict or "已收到结果"),ctx.sensitive)[:180],
                          url=raw.get("reportUrl") or raw.get("shareUrl") or output.get("url",""))
            if raw.get("success") is False or raw.get("status") in ("failed","error","stopped"):
                ctx.partial()
            return
        task=field_value(raw,source["idField"]) if kind=="polling" else raw.get("taskId" if kind=="cctest" else "runId")
        if not task:
            raise ValueError("供应方未返回任务 ID，请核对供应方任务记录。")
        output["remoteId"]=str(task)
        ctx.save()
    token=quote(output["remoteId"],safe="")
    url=(source["pollUrl"].replace("{id}",token) if kind=="polling"
         else base+("/api/v1/check/" if kind=="cctest" else "/api/probe/run/")+token)
    done={v.strip() for v in source.get("doneStates","done,completed,finished,success").split(",") if v.strip()}
    failed={v.strip() for v in source.get("failedStates","error,failed,cancelled,canceled,stopped").split(",") if v.strip()}
    wait=0
    while time.time()-output["submittedAt"]<1800:
        ctx.sleep(wait)
        try:
            raw=http_json(url,headers=headers,timeout=30)
        except ServiceError as error:
            if error.status in (None,429,500,502,503,504):
                wait=max(3,min(error.retry_after or 6,120))
                continue
            raise
        state=str(field_value(raw,source.get("statusField","status")) or "").casefold()
        output["remoteStatus"]=state
        ctx.save()
        if state in done|failed:
            identity=raw.get("identityAssessment") or {}
            if not isinstance(identity,dict):
                identity={}
            output.update(raw=raw,verdict=str(field_value(raw,source.get("verdictField","verdictKey")) or identity.get("verdict") or state),
                          url=raw.get("reportUrl") or raw.get("shareUrl") or "")
            if state in failed:
                ctx.partial()
            return
        wait=3
    raise ValueError("来源轮询超时，已保留第三方任务 ID。")


DETECTORS={"reasoning":reasoning,"cache":cache,"rewrite":rewrite,"fingerprint":fingerprint,"performance":performance}
