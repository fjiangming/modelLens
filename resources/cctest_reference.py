"""Read published CCTest estimates from public documents without submitting a job."""
import json
import re
from decimal import Decimal
from html.parser import HTMLParser
from urllib.request import Request

from .http_client import open_public


class PublicDocument(HTMLParser):
    def __init__(self):
        super().__init__()
        self.text = []
        self.structured = []
        self.hidden = False
        self.json_ld = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style"):
            self.hidden = True
            self.json_ld = tag == "script" and dict(attrs).get("type") == "application/ld+json"

    def handle_endtag(self, tag):
        if tag in ("script", "style"):
            self.hidden = self.json_ld = False

    def handle_data(self, data):
        if self.json_ld:
            self.structured.append(json.loads(data))
        elif not self.hidden:
            self.text.append(data)

    def visible(self):
        return " ".join(" ".join(self.text).split())


def document(page):
    url = "https://cctest.ai/" + page
    with open_public(Request(url, headers={"User-Agent": "ModelLens-resource-check"}), timeout=20) as response:
        data = response.read(2_000_001)
    if len(data) > 2_000_000:
        raise ValueError("CCTest 公开说明超过大小限制。")
    parsed = PublicDocument()
    parsed.feed(data.decode("utf8"))
    parsed.close()
    return parsed


def estimate(faq, pricing, docs):
    answers = [entry["acceptedAnswer"]["text"] for page in faq.structured if page.get("@type") == "FAQPage"
               for entry in page["mainEntity"] if "API 额度" in entry["name"]]
    number = r"([0-9][0-9,]*)"
    span = number + r"\s*[-–~至]\s*" + number
    usage = re.search(span + r"\s*个?输入\s*tokens?\s*和\s*" + span + r"\s*个?输出\s*tokens?",
                      " ".join(answers), re.I)
    plan = re.search(r"检测次数包\s*(?:最受欢迎\s*)?[¥￥]\s*(\d+(?:\.\d{1,2})?)\s+" + number + r"\s*次\s*/", pricing.visible())
    charge = re.search(r"每次消耗\s*" + number + r"\s*次检测额度", docs.visible())
    if not (usage and plan and charge):
        raise ValueError("CCTest 的用量、次数包或扣次说明已变更。")
    low_in, high_in, low_out, high_out = (int(n.replace(",", "")) for n in usage.groups())
    result = {"input": [low_in, high_in], "output": [low_out, high_out],
              "packCents": int(Decimal(plan[1]) * 100), "packCredits": int(plan[2].replace(",", "")),
              "perRun": int(charge[1].replace(",", ""))}
    validate(result)
    return result


def validate(data):
    for field in ("input", "output"):
        pair = data[field]
        if len(pair) != 2 or not all(type(n) is int for n in pair) or not 0 < pair[0] <= pair[1] <= 50_000_000:
            raise ValueError("CCTest token 范围无效。")
    if not all(type(data[k]) is int and 0 < data[k] <= 10_000_000 for k in ("packCents", "packCredits", "perRun")):
        raise ValueError("CCTest 次数包价格或扣次无效。")


def refresh(dest):
    data = estimate(document("faq"), document("pricing"), document("docs"))
    dest.write_bytes((json.dumps(data, separators=(",", ":")) + "\n").encode())
