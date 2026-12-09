"""Exercise the public preview with synthetic keys and intercepted upstreams."""
import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


def token_range(locator):
    expect(locator).to_have_text(re.compile(r"^[0-9,]+ 至 [0-9,]+$"))
    return [int(value.replace(",", "")) for value in locator.text_content().split(" 至 ")]


def main(base, admin=None):
    if urlsplit(base).hostname not in {"127.0.0.1", "localhost"}:
        raise ValueError("Use a local Wrangler preview.")
    model_key = "fixture-model-private-294701"
    platform_key = "fixture-source-private-294702"
    shots = Path("artifacts/local-checks")
    shots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch()
        page = browser.new_page(viewport={"width": 1440, "height": 960}, locale="zh-CN")
        errors, requests, external = [], [], []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("request", lambda req: requests.append((req.url, req.method, req.headers, req.post_data)))
        model_url = "https://model.fixture.test/v1"
        provider = "https://bazaarlink.ai"
        testllm = "https://testllm.ai"
        metric = {"result":{"dataset_pretty_name":"Fixture Math","metrics":[{"identity":{"name":"accuracy"},"score":0.5}]}}
        retained = json.loads(Path("tests/modeltrace-controls.json").read_text("utf-8"))
        controls = retained[0]
        trace_calls = []
        trace_run = False
        fingerpoint_calls = []
        fingerpoint_run = False

        def respond(route):
            req = route.request
            headers = {"access-control-allow-origin": base, "access-control-allow-headers": "*",
                       "access-control-allow-methods": "POST, GET, OPTIONS"}
            if req.method == "OPTIONS":
                route.fulfill(status=204, headers=headers)
                return
            external.append((req.url, req.headers, req.post_data))
            if req.url.startswith(model_url):
                assert req.headers.get("authorization") == "Bearer " + model_key
                body = req.post_data_json
                assert platform_key not in req.post_data
                text = body["messages"][0]["content"]
                content = ("FINAL: 12" if "FINAL:" in text else "READY") + " " + model_key
                if trace_run:
                    content=controls["outputs"][len(trace_calls)%3]["text"]
                    trace_calls.append(req.url)
                if body["stream"]:
                    if fingerpoint_run:
                        # The first two rounds favor one candidate, the last round favors the requested model.
                        index = len(fingerpoint_calls)
                        assert index < 9 and body["model"] == controls["dubias"] and body["max_tokens"] == 4096
                        content = retained[1 if index < 6 else 0]["outputs"][index % 3]["text"]
                        fingerpoint_calls.append(req.url)
                    elif body["max_tokens"] == 4096:
                        assert body["model"] == "fixture-model"  # Mixed run, intentionally unscorable text.
                    else:
                        assert text.startswith("Return only READY.") and len(text) < 100
                    delta = json.dumps({"choices":[{"delta":{"content":content}}]})
                    route.fulfill(headers=headers, content_type="text/event-stream",
                                  body=": waiting\n\ndata: "+delta+"\n\ndata: [DONE]\n\n")
                    return
                data = {"choices": [{"message": {"content": content}}],
                        "usage": {"prompt_tokens": 100, "completion_tokens": 5, "prompt_tokens_details": {"cached_tokens": 0}}}
            elif req.url.startswith(provider):
                assert not {"authorization", "cookie", "x-api-key"}.intersection(req.headers)
                if req.method == "POST":
                    assert req.post_data_json == {"apiKey": model_key, "baseUrl": model_url, "modelId": "fixture-model",
                                                  "upstreamFormat": "openai"}
                    data = {"runId": "fixture-run"}
                else:
                    assert req.url.endswith("/fixture-run")
                    data = {"status": "done", "identityAssessment": {"verdict": "fixture verdict"}, "items": [],
                            "shareUrl": provider + "/report/fixture-run", "apiKey": "hidden-vendor-key",
                            "headers":{"authorization":platform_key}, model_key: "echoed field name"}
            elif req.url.startswith(testllm+"/"):
                assert not {"authorization", "cookie", "x-api-key"}.intersection(req.headers)
                if req.url == testllm+"/api/detect":
                    mode = req.post_data_json["mode"]
                    assert mode in {"standard","iq"}
                    assert req.method == "POST" and req.post_data_json == {
                        "protocol":"gpt","base_url":model_url,"api_key":model_key,"model":"fixture-model","mode":mode}
                    data = {"job_id":"fixture-"+mode}
                else:
                    assert req.method == "GET" and req.post_data is None
                    if req.url in [testllm+"/api/jobs/fixture-"+mode+"/events" for mode in ["standard","iq"]]:
                        route.fulfill(status=200, headers=headers, content_type="text/event-stream",
                                      body='data: {"step":"testing","progress":42}\n\ndata: {"step":"done","progress":100}\n\n')
                        return
                    mode = req.url.rsplit("fixture-", 1)[-1]
                    assert mode in {"standard","iq"} and req.url == testllm+"/api/reports/fixture-"+mode
                    data = {"mode":mode,"model":"fixture-model","verdict":"passed",
                            "engines":{"iq":{"level_label":"推理样本通过","duration":8}} if mode=="iq" else {"fingerprint":{"detectors":[]}},
                            "api_key":"hidden-vendor-key","echo":model_key}
            else:
                route.abort()
                target = urlsplit(req.url)
                raise AssertionError(f"Unexpected nonlocal request to {target.scheme}://{target.hostname}")
            route.fulfill(status=200, content_type="application/json", headers=headers, body=json.dumps(data))

        def isolate(route):
            if route.request.url.startswith(base + "/"):
                route.continue_()
            else:
                respond(route)

        page.route("**/*", isolate)
        page.goto(base)
        expect(page.locator("#start")).to_be_enabled()
        builtin = page.get_by_role("group", name="内置检测项", exact=True)
        fingerprints = page.get_by_role("group", name="模型指纹检测", exact=True)
        providers = page.get_by_role("group", name="第三方检测项", exact=True)
        expect(builtin.get_by_role("checkbox", name="题库作答", exact=True)).to_be_checked()
        expect(builtin.get_by_role("checkbox")).to_have_count(4)
        expect(fingerprints.get_by_role("checkbox")).to_have_count(2)
        expect(page.locator('[data-group="checks"]:enabled:not(:checked)')).to_have_count(0)
        expect(page.locator('[data-group="checks"]:disabled:checked')).to_have_count(0)
        expect(page.locator('[data-consent]:checked')).to_have_count(0)
        cctest = providers.get_by_role("checkbox", name="CCTest", exact=True)
        testllm_check = providers.get_by_role("checkbox", name="TestLLM", exact=True)
        expect(cctest).to_have_count(0)
        expect(page.get_by_text(re.compile("CCTest"))).to_have_count(0)
        expect(testllm_check).to_be_checked()
        modes = page.get_by_role("group", name="TestLLM 检测模式（可多选）", exact=True)
        standard = modes.get_by_role("checkbox", name="标准检测", exact=True)
        source_mode = modes.get_by_role("checkbox", name="来源检测", exact=True)
        iq = modes.get_by_role("checkbox", name="智商检测", exact=True)
        expect(standard).to_be_checked()
        expect(iq).not_to_be_checked()
        expect(source_mode).to_have_count(0)
        expect(page.locator("#token-bazaar")).to_have_count(0)
        expect(page.locator("#token-testllm")).to_have_count(0)
        expect(page.locator("#usage-total-label")).to_have_text("预计 token 消耗")
        expect(page.locator("#estimate input, #estimate select")).to_have_count(0)
        cost = page.locator("#usage-cost")
        basis = page.locator("#usage-basis")
        rates = page.locator("#usage-rates")
        expect(page.locator("#usage-cost-label")).to_have_text("参考模型扣费（USD）")
        expect(basis).to_contain_text("待选型号，暂按 gpt-4.1")
        dubias=fingerprints.get_by_role("checkbox",name="Dubias/Fingerpoint",exact=True)
        review_description = re.compile(r"^用 Dubias/Fingerpoint 指纹库进行 3 轮复核，每轮采样 3 次")
        expect(fingerprints.get_by_role("checkbox",name="Fingerpoint",exact=True)).to_have_count(0)
        trace_option=fingerprints.get_by_role("checkbox",name="ModelTrace",exact=True)
        expect(dubias).to_be_checked()
        expect(dubias).to_have_accessible_description(review_description)
        expect(page.locator('#dubias-modes, input[name="dubias-mode"]')).to_have_count(0)
        point_usage=page.locator('[data-usage="fingerprint"]')
        expect(point_usage).to_contain_text("共 9 次模型直连")
        expect(page.locator('[data-usage="fingerpoint"]')).to_have_count(0)
        dubias.uncheck()
        expect(point_usage).to_have_count(0)
        dubias.check()
        expect(point_usage).to_contain_text("共 9 次模型直连")
        expect(trace_option).to_be_checked()
        expect(trace_option).to_have_accessible_description(re.compile("浏览器直连"))
        expect(providers.get_by_role("checkbox", name="EvalScope", exact=True)).to_have_count(0)
        assert not any(urlsplit(row[0]).port == 9001 for row in requests)
        gsm8k = page.get_by_role("checkbox", name="GSM8K", exact=True)
        expect(gsm8k).to_be_checked()
        expect(gsm8k).to_have_accessible_description(re.compile("英文.*推理"))
        mgsm = page.get_by_role("checkbox", name="MGSM 中文", exact=True)
        expect(mgsm).to_have_accessible_description(re.compile("中文.*计算"))
        expect(mgsm).to_be_checked()
        for key, title, count in [("reasoning-18", "18 道推理题", 18), ("starter", "基础推理样题", 6)]:
            expect(page.get_by_role("checkbox", name=title, exact=True)).to_be_checked()
            response = page.request.get(base + "/data/" + key + ".json")
            assert response.ok
            pack = response.json()
            assert pack["title"] == title and len(pack["items"]) == count
            assert re.fullmatch(r"[a-f0-9]{64}", pack["revision"])
            sections = [f"## [{q['id']}]\n\n{q['text']}\n\n答案：{q['answer']}" for q in pack["items"]]
            source = Path(__file__).resolve().parents[1] / "cloud/banks" / (key + ".md")
            assert source.read_text(encoding="utf-8").endswith("\n\n".join(sections) + "\n")
        bank_usage = page.locator('[data-usage="reasoning"]')
        expect(bank_usage).to_contain_text("实际抽取 3 题")
        original_input = token_range(bank_usage.locator("td").first)
        original_output = token_range(bank_usage.locator("td").last)
        mgsm.uncheck()
        expect(bank_usage).to_contain_text("实际抽取 3 题")
        assert token_range(bank_usage.locator("td").first) != original_input
        assert token_range(bank_usage.locator("td").last) == original_output
        mgsm.check()
        expect(bank_usage).to_contain_text("实际抽取 3 题")
        assert token_range(bank_usage.locator("td").first) == original_input
        expect(page.locator("#limit")).to_have_accessible_description(re.compile("合并去重"))
        expect(page.locator("#seed")).to_have_accessible_description(re.compile("同一组题"))
        expect(page.locator("#rounds")).to_be_visible()
        expect(page.locator("#rounds")).to_have_value("10")
        expect(page.locator('[data-usage="cache"]')).to_contain_text("共 60 次")
        blocks = page.get_by_label("缓存前缀长度",exact=True)
        expect(blocks).to_have_value("768")
        daily_tokens = token_range(page.locator("#usage-input"))
        daily_cost = cost.inner_text()
        blocks.select_option("1536")
        expect(page.locator('[data-usage="cache"]')).to_contain_text("1,536 块前缀")
        assert token_range(page.locator("#usage-input")) == [v+d for v,d in zip(daily_tokens,(60*768*4,60*768*8))]
        expect(cost).not_to_have_text(daily_cost)
        blocks.select_option("768")
        expect(cost).to_have_text(daily_cost)
        expect(page.locator("#eval-fields, [data-usage=evalscope]")).to_have_count(0)
        expect(page.locator("#usage-total")).to_have_text(re.compile(r"^[0-9,]+ 至 [0-9,]+$"))
        expect(page.locator("#usage-credits")).to_have_text("0 次")
        expect(cost).to_contain_text(re.compile(r"\$"))
        page.locator("#model").fill("gpt-4o")
        expect(page.locator("#usage-cost-label")).to_have_text("预计模型扣费（USD）")
        expect(basis).to_have_text("gpt-4o 公开价")
        gpt_cost = cost.inner_text()
        same_tokens = page.locator("#usage-total").inner_text()
        page.locator("#model").fill("gpt-4o-mini")
        expect(basis).to_have_text("gpt-4o-mini 公开价")
        expect(cost).not_to_have_text(gpt_cost)
        expect(page.locator("#usage-total")).to_have_text(same_tokens)
        page.locator("#base").fill("https://openrouter.ai/api/v1")
        expect(rates).to_contain_text("models.dev / openrouter")
        page.locator("#model").fill("unlisted-fixture")
        expect(basis).to_contain_text("型号未收录，暂按 gpt-4.1")
        expect(page.locator("#usage-cost-label")).to_have_text("参考模型扣费（USD）")
        page.locator("#base").fill("")
        page.locator("#model").fill("gpt-4o-mini")
        baseline_input = token_range(page.locator("#usage-input"))
        baseline_output = token_range(page.locator("#usage-output"))
        baseline_cost = cost.inner_text()
        iq.check()
        iq_values = page.locator('[data-usage-mode="iq"] td')
        for column, field, before in [(0, "input", baseline_input), (1, "output", baseline_output)]:
            increment = token_range(iq_values.nth(column))
            assert token_range(page.locator("#usage-" + field)) == [a+b for a,b in zip(before, increment)]
        expect(cost).not_to_have_text(baseline_cost)
        iq.uncheck()
        expect(page.locator('[data-usage-mode="iq"]')).to_have_count(0)
        expect(cost).to_have_text(baseline_cost)
        page.screenshot(path=shots / "cloud-public-desktop.png")
        page.set_viewport_size({"width": 390, "height": 844})
        page.locator("#usage-detail > summary").click()
        page.locator("#usage-pricing > summary").click()
        expect(rates).to_be_visible()
        expect(rates).to_contain_text("gpt-4o-mini 每百万 token")
        expect(rates).to_contain_text("models.dev / openai")
        page.locator("#estimate").evaluate("el => el.scrollIntoView({ block: 'start' })")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.screenshot(path=shots / "cloud-usage-mobile.png")
        page.locator("#usage-pricing > summary").click()
        page.locator("#usage-detail > summary").click()
        page.locator("#test h1").scroll_into_view_if_needed()
        page.screenshot(path=shots / "cloud-public-mobile.png")
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        page.set_viewport_size({"width": 1440, "height": 960})
        page.locator("#rounds").fill("2")
        expect(page.locator('[data-usage="cache"]')).to_contain_text("共 12 次")
        page.locator("#rounds").fill("1")
        cache = page.locator('[data-group="checks"][value="cache"]')
        cache.uncheck()
        expect(blocks).to_be_hidden()
        expect(blocks).to_be_disabled()
        page.locator("#protocol").select_option("messages")
        expect(testllm_check).to_be_checked()
        source_mode.check()
        expect(source_mode).to_have_accessible_description(re.compile("Bedrock"))
        expect(page.locator("#testllm-task-count")).to_contain_text("2 个任务")
        page.locator("#protocol").select_option("chat")
        expect(source_mode).to_have_count(0)
        expect(page.locator('[data-usage-mode="source"]')).to_have_count(0)
        expect(standard).to_be_checked()
        expect(page.locator("#testllm-task-count")).to_contain_text("1 个任务")
        page.locator("#protocol").select_option("messages")
        expect(source_mode).to_be_checked()
        page.locator("#protocol").select_option("responses")
        expect(testllm_check).to_be_disabled()
        expect(testllm_check).not_to_be_checked()
        expect(page.locator('[data-usage="testllm"]')).to_have_count(0)
        expect(trace_option).to_be_enabled()
        expect(page.locator("#usage-credits")).to_have_text("0 次")
        expect(cache).not_to_be_checked()
        for option in page.locator('[data-group="checks"]').all():
            if option.is_checked():
                option.uncheck()
        expect(page.locator("#start")).to_be_disabled()
        expect(page.locator("#usage-total")).to_have_text("0")
        expect(page.locator("#usage-cost")).to_have_text(re.compile(r"0"))
        assert not external
        expect(page.locator('input[type="file"]')).to_have_count(0)
        expect(page.get_by_role("button", name=re.compile("导入"), include_hidden=True)).to_have_count(0)
        legacy = {"id":"WEB-legacy","state":"done","created":1,"updated":1,
                  "spec":{"profile":{"name":"历史报告","protocol":"手动导入","model":"外部报告","url":""},
                          "stages":[],"sources":[],"banks":[],"seed":42},
                  "results":{},"imports":[{"name":"result.json","time":1,"raw":metric}]}
        archived = {**legacy,"id":"WEB-old-eval","imports":[],
                    "spec":{**legacy["spec"],"profile":{**legacy["spec"]["profile"],"name":"往期基准评测"},
                            "stages":["evalscope"],"sources":[{"id":"evalscope","kind":"evalscope","name":"EvalScope","url":"https://old.test"}]},
                    "results":{"evalscope":{"state":"done","raw":metric,"verdict":"completed"}}}
        page.evaluate("runs => localStorage.setItem('modellens.public.reports.v1', JSON.stringify(runs))", [legacy,archived])
        page.reload()
        page.get_by_role("link", name="我的报告").click()
        page.get_by_role("button", name="历史报告", exact=True).click()
        expect(page.locator("#report .provider-verdict")).to_have_text("Fixture Math · accuracy · 50%")
        expect(page.locator("#report .provider-toggle")).to_contain_text("手动附加")
        page.get_by_role("button", name="往期基准评测", exact=True).click()
        expect(page.locator('[data-evidence="source-evalscope"] .provider-verdict')).to_have_text("Fixture Math · accuracy · 50%")
        expect(page.locator('[data-act="attach"]')).to_have_count(0)
        assert not external
        page.get_by_role("link", name="公开题库").click()
        page.get_by_role("button", name="查看题目").first.click()
        expect(page.locator("#entries-gsm8k details")).to_have_count(20)
        for key, count in [("reasoning-18",18), ("starter",6)]:
            page.locator(f'button[data-bank="{key}"]').click()
            expect(page.locator(f"#entries-{key} details")).to_have_count(count)
        page.get_by_role("link", name="模型检测").click()
        if trace_option.is_checked():
            trace_option.uncheck()
        page.locator("#base").fill(model_url)
        page.locator("#model").fill("fixture-model")
        page.locator("#model-key").fill(model_key)
        page.locator("#base").fill("https://changed.fixture.test/v1")
        expect(page.locator("#model-key")).to_have_value("")
        page.locator("#base").fill(model_url)
        page.locator("#model-key").fill(model_key)
        page.locator("#limit").fill("1")
        gsm8k.uncheck()
        mgsm.uncheck()
        page.get_by_role("checkbox",name="基础推理样题",exact=True).uncheck()
        page.locator("#seed").fill("26")
        expect(bank_usage).to_contain_text("18 道推理题 1 题")
        for check in ["cache", "rewrite", "performance", "fingerprint", "bazaar"]:
            page.locator(f'[data-group="checks"][value="{check}"]').check()
        blocks.select_option("1536")
        page.locator("#cache-seed").fill("123")
        for purpose in ["最多 6 次请求", "指定输出", "耗时波动"]:
            expect(page.locator("#rounds")).to_have_accessible_description(re.compile(purpose))
        standard.uncheck()
        expect(page.locator("#start")).to_be_disabled()
        expect(page.locator("#status")).to_contain_text("至少选择一种")
        expect(cost).to_have_text("待估算")
        standard.check()
        page.locator("#consent-testllm").check()
        iq.check()
        expect(page.locator("#consent-testllm")).not_to_be_checked()
        expect(page.locator('[data-usage="testllm"]')).to_contain_text("标准检测、智商检测，共提交 2 个任务")
        page.locator("#start").click()
        assert not external
        page.locator("#consent-bazaar").check()
        page.locator("#start").click()
        assert not external
        page.locator("#consent-testllm").check()
        page.locator("#start").click()
        expect(page.locator("#report h1")).to_contain_text("fixture-model", timeout=60000)
        expect(page.get_by_text("fixture verdict", exact=True).first).to_be_visible()
        stored = page.evaluate("JSON.parse(localStorage.getItem('modellens.public.reports.v1'))[0]")
        rounds = stored["spec"]["rounds"]
        assert rounds == 10
        assert stored["spec"]["blocks"] == 1536 and stored["spec"]["cacheSeed"] == 123
        assert stored["results"]["cache"]["groups"]["same"]["target"]["hitRatio"] == 0
        assert stored["results"]["reasoning"]["targetSummary"]["scored"] == 1
        picked = stored["spec"]["questions"][0]
        rows=page.request.get(base+"/data/reasoning-18.json").json()["items"]
        assert picked["bankKey"]=="reasoning-18" and any((q["id"],q["text"])==(picked["id"],picked["text"]) for q in rows)
        assert picked["bankRevision"] == next(b["revision"] for b in stored["spec"]["banks"] if b["id"] == picked["bankKey"])
        multi = stored["results"]["fingerprint"]
        assert multi["mode"] == "fingerpoint" and multi["verdictKey"] == "unscorable"
        assert len(multi["rounds"]) == 3 and all(len(r["samples"]) == 3 and r["analysis"]["results"] == [] for r in multi["rounds"])
        assert len(stored["results"]["fingerprint"]["snapshot"]) == 64
        version=page.request.get(base+"/data/fingerprint/version.json").json()
        assert stored["results"]["fingerprint"]["sdkHash"]==version["sdkHash"] and len(version["sdkHash"])==64
        timing = stored["results"]["performance"]["target"]
        assert timing["successful"] == timing["streamed"] == rounds
        assert timing["medianTTFT"] is not None and timing["jsonResponses"] == 0
        assert all(0 <= sample["ttftMs"] <= sample["latencyMs"] for sample in timing["samples"])
        expect(page.locator('[data-section="performance"]')).to_contain_text("首文本中位数")
        assert stored["results"]["rewrite"]["abnormal"] == rounds
        # Each round adds six cache requests, one rewrite and one latency sample.
        assert len(external) == 18 + 8 * rounds, len(external)
        assert stored["spec"]["testllm"]["modes"] == ["standard","iq"]
        for mode in ["standard","iq"]:
            result = stored["results"]["testllm-"+mode]
            assert result["remoteStatus"] == "done" and result["raw"]["mode"] == mode
            assert result["remoteId"] == "fixture-"+mode
        testllm_panel = page.locator('[data-evidence="source-testllm-iq"]')
        standard_panel = page.locator('[data-evidence="source-testllm-standard"]')
        expect(standard_panel.locator(".provider-verdict")).to_have_text("通过")
        expect(testllm_panel.locator(".provider-verdict")).to_have_text("推理样本通过")
        prompts = [json.loads(body)["messages"][0]["content"] for url, _, body in external if url.startswith(model_url)]
        cache_prompts = iter(prompts[1:])
        for group in ["same", "head", "tail"]:
            assert stored["results"]["cache"]["groups"][group]["target"]["reported"] == rounds
            for _ in range(rounds):
                warm, repeat = next(cache_prompts), next(cache_prompts)
                assert len(warm.split("\n",1)[0][2:]) == 1536*9-1
                if group == "same":
                    assert warm == repeat
                elif group == "head":
                    assert warm[0] != repeat[0] and warm[1:] == repeat[1:]
                else:
                    assert warm.endswith("RED.") and repeat == warm[:-4] + "TAN."
        snapshot = page.evaluate("JSON.stringify(localStorage)")
        assert model_key not in snapshot and platform_key not in snapshot and "hidden-vendor-key" not in snapshot
        for action in ["export-json", "export-report"]:
            with page.expect_download() as transfer:
                page.locator(f'[data-act="{action}"]').click()
            document = transfer.value.path().read_text("utf8")
            assert model_key not in document and platform_key not in document
            assert "fixture verdict" in document
            assert "推理样本通过" in document
            assert all(testllm+"/r/fixture-"+mode in document for mode in ["standard","iq"])
        bazaar_panel = page.locator('[data-evidence="source-bazaar"]')
        bazaar_panel.locator(":scope > summary").click()
        page.screenshot(path=shots / "cloud-report.png")
        expect(page.locator('[data-act="attach"]')).to_have_count(0)
        expect(bazaar_panel.get_by_text("查看第三方原始结果", exact=True)).to_be_visible()
        expect(bazaar_panel.get_by_role("link", name="第三方原报告")).to_have_attribute("href", provider+"/report/fixture-run")
        testllm_panel.locator(":scope > summary").click()
        expect(testllm_panel.get_by_role("link", name="第三方原报告")).to_have_attribute("href", testllm+"/r/fixture-iq")
        standard_panel.locator(":scope > summary").click()
        expect(standard_panel.get_by_role("link", name="第三方原报告")).to_have_attribute("href", testllm+"/r/fixture-standard")
        page.get_by_role("link", name="模型检测").click()
        expect(page.locator("#consent-bazaar")).not_to_be_checked()
        for check in ["reasoning", "cache", "rewrite", "fingerprint", "bazaar", "testllm"]:
            page.locator(f'[data-group="checks"][value="{check}"]').uncheck()
        expect(page.locator("#limit-hint")).to_be_hidden()
        expect(page.locator("#round-hint")).not_to_contain_text("缓存")
        expect(page.locator("#round-hint")).to_contain_text("耗时波动")
        page.locator("#remember").check()
        page.route("https://model.fixture.test/**", lambda route: route.abort("failed"))
        page.locator("#start").click()
        expect(page.locator("#report")).to_contain_text("CORS")
        page.unroute("https://model.fixture.test/**")
        page.reload()
        page.get_by_role("link", name="模型检测").click()
        expect(page.locator("#start")).to_be_enabled()
        page.locator("#base").fill(model_url)
        expect(page.locator("#model-key")).to_have_value(model_key)
        page.locator("#clear-keys").click()
        expect(page.locator("#model-key")).to_have_value("")
        assert model_key not in page.evaluate("JSON.stringify(localStorage)")
        page.locator("#select-none").click()
        dubias.check()
        expect(page.locator("#third-list")).to_have_text("未选择")
        expect(page.locator("#sampling")).to_be_hidden()
        page.locator("#model").fill(controls["dubias"])
        page.locator("#model-key").fill(model_key)
        previous = len(external)
        fingerpoint_run = True
        page.locator("#start").click()
        point_panel = page.locator('[data-jump-target="fingerprints"] [data-section="fingerprint"]')
        expect(point_panel).to_contain_text("末轮候选与所填型号相符", timeout=45000)
        expect(page.locator('[data-jump-target="providers"]')).to_have_count(0)
        saved = page.evaluate("JSON.parse(localStorage.getItem('modellens.public.reports.v1'))[0]")
        assert saved["spec"]["stages"] == ["fingerprint"] and saved["spec"]["dubiasMode"] == "fingerpoint"
        assert list(saved["results"]) == ["fingerprint"]
        point = saved["results"]["fingerprint"]
        assert point["state"] == "done" and point["verdictKey"] == "candidate_match"
        assert [r["analysis"]["prediction"] for r in point["rounds"]] == [retained[1]["dubias"]]*2 + [controls["dubias"]]
        assert point["comparison"]["method"] == "exact_id" and point["mode"] == "fingerpoint"
        assert all(r["analysis"]["used_outputs"] == 3 and len(r["samples"]) == 3 for r in point["rounds"])
        assert len(point["rounds"][0]["analysis"]["results"]) == len(version["models"]) > 5
        manifest = page.request.get(base + "/data/resources.json").json()["fingerprints"]["dubias"]
        assert manifest["methods"] == ["fingerprint"] and manifest["modes"] == ["fingerpoint"]
        assert point["snapshot"] == manifest["bankHash"]
        assert point["sdkHash"] == manifest["sdkHash"] and point["dataVersion"] == manifest["dataVersion"]
        assert len(external) == previous + 9 and fingerpoint_calls == [model_url+"/chat/completions"]*9
        assert model_key not in json.dumps(saved)
        for action in ["export-json", "export-report"]:
            with page.expect_download() as transfer:
                page.locator(f'[data-act="{action}"]').click()
            exported = transfer.value.path().read_text("utf8")
            assert model_key not in exported and point["sdkHash"] in exported
            assert ("candidate_match" if action=="export-json" else "末轮候选与所填型号相符") in exported
        fingerpoint_run = False
        page.get_by_role("link", name="模型检测").click()
        previous = len(external)
        # A publication race or damaged snapshot must fail before the first sample.
        page.route("**/data/fingerprint/version.json", lambda route: route.fulfill(
            json={**version,"detectorHash":"0"*64}))
        page.locator("#start").click()
        expect(point_panel).to_contain_text("校验失败", timeout=30000)
        failed = page.evaluate("JSON.parse(localStorage.getItem('modellens.public.reports.v1'))[0]")
        assert failed["state"] == "failed" and len(external) == previous
        page.unroute("**/data/fingerprint/version.json")
        page.get_by_role("link", name="模型检测").click()
        for url, method, headers, body in requests:
            if url.startswith(base + "/"):
                record = json.dumps([url, headers, body])
                assert model_key not in record and platform_key not in record
                assert method == "GET", (method, url)
        for path in ["/admin", "/admin/", "/admin/app.js", "/admin/api/settings"]:
            assert page.request.get(base + path).status == 403
        assert page.request.post(base + "/api/runs", data={"test":"synthetic"}).status == 405
        assert not errors, errors
        if admin:
            staff = browser.new_page(extra_http_headers={"Cf-Access-Jwt-Assertion":admin["jwt"]})
            staff.goto(admin["admin"] + "/admin/")
            expect(staff.locator("#fields")).to_be_enabled()
            publish_testllm = staff.get_by_role("checkbox",name="TestLLM",exact=True)
            publish_cctest = staff.get_by_role("checkbox",name="CCTest",exact=True)
            staff_methods = staff.get_by_role("group",name="模型指纹检测",exact=True)
            expect(staff_methods.get_by_role("checkbox")).to_have_count(2)
            publish_point = staff_methods.get_by_role("checkbox",name="Dubias/Fingerpoint",exact=True)
            expect(publish_point).to_be_checked()
            expect(publish_point).to_have_accessible_description(review_description)
            publish_point.uncheck()
            expect(publish_testllm).to_be_checked()
            expect(publish_cctest).not_to_be_checked()
            starter = staff.get_by_role("checkbox",name="基础推理样题",exact=True)
            expect(starter).to_be_checked()
            starter.uncheck()
            publish_testllm.uncheck()
            publish_cctest.check()
            maintenance_file = Path(__file__).resolve().parents[1] / "cloud/banks/reasoning-18.md"
            staff.locator("#bank-file").set_input_files(maintenance_file)
            expect(staff.locator("#notice")).to_contain_text("已载入本页")
            expect(staff.locator("#published")).not_to_be_checked()
            bank = json.loads(staff.locator("#bank").input_value())
            assert len(bank["items"]) == 18
            sections = [f"## [{q['id']}]\n\n{q['text']}\n\n答案：{q['answer']}" for q in bank["items"]]
            assert maintenance_file.read_text(encoding="utf-8").endswith("\n\n".join(sections) + "\n")
            expect(staff.locator("#endpoint-evalscope")).to_have_count(0)
            expect(staff.locator("#endpoint-modeltrace")).to_have_count(0)
            staff.get_by_role("button",name="保存配置",exact=True).click()
            expect(staff.locator("#notice")).to_contain_text("版本 1")
            assert page.request.get(base+"/api/catalog").json()["custom"] is None
            assert page.request.get(base+"/data/starter.json").status == 404
            page.reload()
            expect(page.get_by_role("checkbox",name="基础推理样题",exact=True)).to_have_count(0)
            expect(testllm_check).to_have_count(0)
            expect(dubias).to_have_count(0)
            expect(trace_option).to_be_checked()
            expect(page.locator("#third-testllm")).to_have_count(0)
            expect(cctest).to_be_disabled()
            page.locator("#protocol").select_option("messages")
            expect(cctest).to_be_checked()
            expect(page.locator("#usage-credits")).to_have_text(re.compile(r"^[1-9]\d* 次$"))
            expect(page.locator("#usage-credit-cost")).to_contain_text(re.compile(r"¥[\d,]+(?:\.\d+)?"))
            expect(page.locator("#consent-cctest")).not_to_be_checked()
            staff.reload()
            expect(staff.locator("#fields")).to_be_enabled()
            expect(publish_testllm).not_to_be_checked()
            expect(publish_cctest).to_be_checked()
            publish_testllm.check()
            publish_point.check()
            publish_cctest.uncheck()
            starter.check()
            staff.locator("#published").check()
            staff.get_by_role("button",name="保存配置",exact=True).click()
            expect(staff.locator("#notice")).to_contain_text("版本 2")
            assert page.request.get(base+"/api/catalog").json()["custom"] == bank
            page.reload()
            expect(testllm_check).to_be_checked()
            expect(dubias).to_be_checked()
            expect(point_usage).to_contain_text("共 9 次模型直连")
            expect(cctest).to_have_count(0)
            site_bank = page.get_by_role("checkbox",name=bank["title"]+"（站点自建）",exact=True)
            expect(site_bank).to_have_accessible_description(re.compile("参考答案"))
            for option in page.locator('[data-group="banks"]').all():
                option.uncheck()
            site_bank.check()
            page.locator("#limit").fill("18")
            expect(page.locator('[data-usage="reasoning"]')).to_contain_text("实际抽取 18 题")
            staff.evaluate("window.scrollTo(0,0)")
            staff.screenshot(path=shots / "cloud-admin.png")
            for option in staff.get_by_role("group",name="内置检测项",exact=True).get_by_role("checkbox").all():
                option.uncheck()
            for option in staff_methods.get_by_role("checkbox").all():
                option.uncheck()
            staff.get_by_role("button",name="保存配置",exact=True).click()
            expect(staff.locator("#notice")).to_contain_text("版本 3")
            page.reload()
            expect(providers).to_be_visible()
            expect(builtin).to_have_count(0)
            expect(fingerprints).to_have_count(0)
            expect(trace_option).to_have_count(0)
            testllm_check.uncheck()
            providers.get_by_role("checkbox",name="BazaarLink Probe",exact=True).check()
            expect(page.locator("#consent-bazaar")).not_to_be_checked()
            expect(page.locator("#sampling")).to_be_hidden()
            providers.get_by_role("checkbox",name="BazaarLink Probe",exact=True).uncheck()
            staff.get_by_role("checkbox",name="ModelTrace",exact=True).check()
            staff.get_by_role("button",name="保存配置",exact=True).click()
            expect(staff.locator("#notice")).to_contain_text("版本 4")
            page.reload()
            expect(trace_option).to_be_checked()
            for option in providers.get_by_role("checkbox").all():
                if option.is_checked():
                    option.uncheck()
            expect(page.locator("#third-list")).to_have_text("未选择")
            expect(page.locator("#consent-modeltrace, #token-modeltrace")).to_have_count(0)
            page.locator("#base").fill(model_url)
            page.locator("#model").fill("fixture-model")
            page.locator("#model-key").fill(model_key)
            previous = len(external)
            trace_run=True
            page.locator("#start").click()
            expect(page.locator('[data-evidence="source-evalscope"]')).to_have_count(0)
            panel=page.locator('[data-evidence="source-modeltrace"]')
            expect(panel).to_be_visible(timeout=45000)
            outcome=page.evaluate("JSON.parse(localStorage.getItem('modellens.public.reports.v1'))[0].results.modeltrace")
            assert outcome["state"]=="done", (outcome.get("error"),outcome.get("attempts"),trace_calls)
            expect(panel.locator(".provider-verdict")).to_contain_text("接受归因",timeout=45000)
            panel.locator(":scope > summary").click()
            expect(panel.get_by_text("当前浏览器",exact=True)).to_be_visible()
            expect(panel.get_by_text("查看本地比对结果",exact=True)).to_be_visible()
            assert len(external)==previous+3 and trace_calls==[model_url+"/chat/completions"]*3
            report = page.evaluate("localStorage.getItem('modellens.public.reports.v1')")
            trace=json.loads(report)[0]["results"]["modeltrace"]
            assert trace["raw"]["accepted_model"]==controls["expected"] and len(trace["snapshot"])==40 and len(trace["bankHash"])==64
            assert model_key not in report
            assert all(req[1]=="GET" and model_key not in json.dumps(req)
                       for req in requests if req[0].startswith(base+"/"))
            staff.close()
        assert not errors, errors
        browser.close()
    print("Desktop/mobile, provider visibility, TestLLM SSE and report, key recipients, exports and admin access passed.")


if __name__ == "__main__":
    if sys.argv[1:] == ["--fixture"]:
        proc = subprocess.Popen(["node","tests/cloud-fixture.mjs"], stdout=subprocess.PIPE, text=True)
        try:
            fixture = json.loads(proc.stdout.readline())
            main(fixture["url"], fixture)
        finally:
            proc.terminate()
            proc.wait()
    else:
        main((sys.argv[1] if len(sys.argv)>1 else "http://127.0.0.1:8787").rstrip("/"))
