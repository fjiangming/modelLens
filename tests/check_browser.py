"""Browser acceptance check. Its database and peers are local and discarded on exit."""
import sys
import json
import tempfile
import threading
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from fixture import peer
from modellens.server import create


def main():
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as playwright:
        database=Path(tmp)/"browser.sqlite3"
        server=create(database,port=0,workers=False)
        server.engine.fp.update(seed=True)
        threading.Thread(target=server.serve_forever,daemon=True).start()
        upstream,url=peer()
        errors=[]
        screenshots=Path("artifacts/local-checks")
        screenshots.mkdir(parents=True,exist_ok=True)
        browser=playwright.chromium.launch()
        try:
            page=browser.new_page(viewport={"width":1440,"height":960},locale="zh-CN")
            page.on("pageerror",lambda error:errors.append(str(error)))
            writes=[]
            page.on("request",lambda req:writes.append((req.url,req.post_data or "")) if req.method=="POST" else None)
            base=f"http://127.0.0.1:{server.server_port}"
            page.goto(base)
            expect(page.get_by_role("heading",name="任务与报告")).to_be_visible()
            page.screenshot(path=screenshots/"desktop.png")
            page.get_by_role("button",name="添加模型连接").click()
            dialog=page.get_by_role("dialog")
            dialog.get_by_label("连接名称").fill("本地联调连接")
            dialog.get_by_label("模型 ID").fill("fixture")
            dialog.get_by_label("API 服务地址").fill(url)
            label="API 密钥（当前浏览器）"
            dialog.get_by_label(label,exact=True).fill("browser-fixture-model")
            dialog.get_by_role("button",name="保存连接").click()
            expect(dialog).not_to_be_visible()
            page.goto(base+"/#profiles")
            page.reload()
            expect(page.get_by_text("已存于本浏览器",exact=True)).to_be_visible()
            edit=page.get_by_role("button",name="编辑 本地联调连接")
            edit.click()
            expect(dialog.get_by_label(label,exact=True)).to_have_value("")
            dialog.get_by_role("button",name="保存连接").click()
            expect(dialog).not_to_be_visible()
            separate=browser.new_page()
            separate.goto(base+"/#profiles")
            expect(separate.get_by_text("本浏览器待填写")).to_be_visible()
            separate.close()
            page.locator(".rail a[href='#new']").click()
            page.get_by_label("缓存命中",exact=True).check()
            page.get_by_label("缓存、改写及性能轮次").fill("1")
            page.get_by_label("缓存前缀块数").fill("3")
            page.get_by_label("抽题数").fill("1")
            page.get_by_role("button",name="提交检测").click()
            expect(page.get_by_role("heading",name="本地联调连接 · 检测报告")).to_be_visible()
            port=server.server_port
            server.engine.shutdown()
            server.shutdown()
            server.server_close()
            server=create(database,port=port,workers=False)
            server.engine.start(updates=False)
            threading.Thread(target=server.serve_forever,daemon=True).start()
            page.reload()
            expect(page.get_by_text("等待浏览器密钥",exact=True)).to_be_visible()
            page.get_by_role("button",name="继续检测").click()
            expect(page.get_by_text("2 / 2 项已结束")).to_be_visible(timeout=25000)
            assert upstream.auth and all(a=="Bearer browser-fixture-model" for _,a,_ in upstream.auth)
            page.get_by_role("button",name="附加来源").click()
            dialog.get_by_label("来源名称").fill("浏览器联调样本")
            dialog.get_by_label("原始 JSON").fill('{"reference":42,"note":"echo browser-fixture-model"}')
            dialog.get_by_role("button",name="附加到任务").click()
            expect(page.get_by_text("浏览器联调样本")).to_be_visible()
            assert "echo [已隐藏]" in page.locator("main").text_content()
            assert all("browser-fixture-model" not in body for dest,body in writes if not (dest.endswith("/api/runs") or dest.endswith("/resume")))
            with page.expect_download() as exported:
                page.get_by_role("button",name="导出可视化报告").click()
            output=Path(tmp)/exported.value.suggested_filename
            exported.value.save_as(output)
            offline=browser.new_context(offline=True)
            snapshot=offline.new_page()
            snapshot.goto(output.as_uri())
            expect(snapshot.get_by_role("heading",name="本地联调连接 · 检测报告")).to_be_visible()
            snapshot.get_by_text("浏览器联调样本",exact=True).click()
            expect(snapshot.get_by_role("cell",name="echo [已隐藏]")).to_be_visible()
            assert not snapshot.locator("script,button").count()
            assert "browser-fixture-model" not in output.read_text("utf8")
            offline.close()
            page.screenshot(path=screenshots/"report.png")
            report=page.url
            page.locator(".rail a[href='#packs']").click()
            row=page.locator(".source-row").filter(has_text="GSM8K")
            row.get_by_role("button",name="公开设置").click()
            dialog.get_by_label("在公开目录展示此题库").check()
            dialog.get_by_role("button",name="保存公开设置").click()
            expect(row.get_by_text("已公开")).to_be_visible()
            row.get_by_role("link",name="浏览题目").click()
            page.get_by_role("button",name="下一页").click()
            total=page.request.get(base+"/api/packs/gsm8k").json()["total"]
            expect(page.get_by_text(f"31 至 60 / {total}")).to_be_visible()
            page.get_by_label("搜索题号或题干").fill("gsm-0001")
            page.get_by_role("button",name="搜索",exact=True).click()
            expect(page.get_by_text("1 至 1 / 1")).to_be_visible()
            page.locator(".rail a[href='#library']").click()
            expect(page.get_by_role("heading",name="题库工作台")).to_be_visible()
            page.get_by_role("button",name="以此检测").click()
            expect(page.locator('[name=banks][value=reasoning-18]')).to_be_checked()
            page.set_viewport_size({"width":390,"height":844})
            page.goto(base+"/#jobs")
            expect(page.get_by_role("heading",name="任务与报告")).to_be_visible()
            page.screenshot(path=screenshots/"mobile.png")
            for dest in [base+"/#jobs",report,base+"/#new",base+"/#library",base+"/#sources",base+"/#profiles",base+"/#fingerprints"]:
                page.goto(dest)
                expect(page.locator("main h1")).to_be_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth+1"),dest
            public=browser.new_page()
            public.goto(base+"/p/pack-gsm8k")
            expect(public.get_by_role("heading",name="GSM8K")).to_be_visible()
            assert not public.locator("details.answer").count()
            page.goto(base+"/#sources")
            page.get_by_role("button",name="接入服务").click()
            dialog.get_by_label("来源名称").fill("平台凭据联调")
            dialog.get_by_label("服务地址").fill(url+"/credential-echo")
            dialog.get_by_label("平台 API 密钥（当前浏览器）").fill("browser-fixture-source")
            dialog.get_by_role("button",name="保存来源").click()
            expect(dialog).not_to_be_visible()
            page.goto(base+"/#new")
            page.get_by_label("推理与编程",exact=True).uncheck()
            page.get_by_label("平台凭据联调",exact=False).first.check()
            page.get_by_label("授权本次提交给 平台凭据联调",exact=False).check()
            page.get_by_role("button",name="提交检测").click()
            expect(page.get_by_text("1 / 1 项已结束")).to_be_visible(timeout=12000)
            assert upstream.auth[-1]==("/credential-echo","Bearer browser-fixture-source",None)
            assert "apiKey" not in upstream.calls[-1][2]
            submitted=[body for dest,body in writes if dest.endswith("/api/runs")][-1]
            assert "browser-fixture-source" in submitted and "browser-fixture-model" not in submitted
            assert all("browser-fixture-source" not in body for dest,body in writes if dest.endswith("/api/sources"))

            page.goto(base+"/#new")
            page.get_by_label("推理与编程",exact=True).uncheck()
            page.get_by_role("checkbox",name="ModelTrace",exact=False).check()
            before=len(upstream.calls)
            page.get_by_role("button",name="提交检测").click()
            expect(page.locator('[data-evidence="source-modeltrace"] .provider-verdict')).to_have_text("样本不足",timeout=30000)
            assert len(upstream.calls)==before+6
            assert all(a=="Bearer browser-fixture-model" for _,a,_ in upstream.auth[-6:])
            submitted=[body for dest,body in writes if dest.endswith("/api/runs")][-1]
            assert "browser-fixture-model" not in submitted and "browser-fixture-source" not in submitted
            receipt=json.loads(submitted)
            assert receipt["credentials"]=={"profile":{},"source":{}} and receipt["browserResults"]["modeltrace"]["result"]["execution"]=="browser"

            page.goto(base+"/#profiles")
            edit.click()
            dialog.get_by_label(label,exact=True).fill("browser-fixture-rotated")
            dialog.get_by_role("button",name="保存连接").click()
            expect(dialog).not_to_be_visible()
            store_contains=lambda key:page.evaluate("key => Object.values(localStorage).some(v => v.includes(key))",key)
            assert store_contains("browser-fixture-rotated") and not store_contains("browser-fixture-model")
            edit.click()
            dialog.get_by_label("API 服务地址").fill(url+"/new")
            dialog.get_by_role("button",name="保存连接").click()
            expect(page.get_by_text("本浏览器待填写")).to_be_visible()
            assert not store_contains("browser-fixture-rotated")
            edit.click()
            dialog.get_by_label(label,exact=True).fill("browser-fixture-clear")
            dialog.get_by_role("button",name="保存连接").click()
            expect(page.get_by_text("已存于本浏览器",exact=True)).to_be_visible()
            edit.click()
            dialog.get_by_label("清除密钥").check()
            dialog.get_by_role("button",name="保存连接").click()
            expect(page.get_by_text("未设置密钥",exact=True)).to_be_visible()
            assert not store_contains("browser-fixture-clear")
            page.goto(base+"/#sources")
            page.get_by_role("button",name="删除 平台凭据联调").click()
            dialog.get_by_role("button",name="确认删除").click()
            expect(dialog).not_to_be_visible()
            assert not store_contains("browser-fixture-source")
            with server.engine.store.db() as db:
                assert "browser-fixture-" not in " ".join(db.iterdump())
            assert not errors,errors
            print("Desktop, mobile, browser key lifecycle, authenticated runs, restart recovery, evidence and catalog passed.")
        finally:
            browser.close()
            server.engine.shutdown()
            for s in (upstream,server):
                s.shutdown()
                s.server_close()


if __name__=="__main__":
    main()
