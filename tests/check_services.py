"""Exercise the browser ModelTrace engine against a loopback model, with no paid requests."""
import argparse
import json
from playwright.sync_api import expect, sync_playwright
from model_fixture import peer


def preview(port):
    model,url=peer()
    key="fixture-modeltrace-browser-only"
    base=f"http://127.0.0.1:{port}"
    try:
        with sync_playwright() as pw:
            browser=pw.chromium.launch()
            page=browser.new_page()
            sent=[]
            page.on("request",lambda r:sent.append((r.url,r.method,dict(r.headers),r.post_data)))
            page.goto(base)
            opts=page.locator('[data-group="checks"]')
            expect(opts.first).to_be_visible()
            for opt in opts.all():
                if opt.is_checked() and opt.get_attribute("value")!="modeltrace":
                    opt.uncheck()
            expect(page.get_by_role("checkbox",name="ModelTrace",exact=True)).to_be_checked()
            for protocol in ("chat","responses","messages"):
                page.get_by_role("link",name="模型检测",exact=True).click()
                page.locator("#protocol").select_option(protocol)
                page.locator("#base").fill(url)
                page.locator("#model").fill("fixture-sequence")
                page.locator("#model-key").fill(key)
                before=len(model.calls)
                page.locator("#start").click()
                expect(page.locator("#reports")).to_be_visible(timeout=45000)
                saved=page.evaluate("JSON.parse(localStorage.getItem('modellens.public.reports.v1'))[0]")
                trace=saved["results"]["modeltrace"]
                assert saved["spec"]["profile"]["protocol"]==protocol and trace["state"]=="done",trace.get("error")
                assert trace["raw"]["used_outputs"]==3 and len(model.calls)==before+3
                assert len(trace["snapshot"])==40 and len(trace["bankHash"])==64
                assert all((a=="Bearer "+key or b==key) for _,a,b in model.auth[before:])
                assert all(dest.startswith(url+"/") for dest,method,*_ in sent if method=="POST")
                assert all(key not in json.dumps(row) for row in sent if row[0].startswith(base+"/"))
            browser.close()
        print("ModelTrace sampled and scored all three protocols in Chromium.")
    finally:
        model.shutdown()
        model.server_close()


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--preview",nargs="?",type=int,default=8787,const=8787)
    preview(parser.parse_args().preview)
