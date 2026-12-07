import argparse
import hashlib
import re
from pathlib import Path


ID = r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}"
HEADING = re.compile(rf"^## \[({ID})\][ \t]*$", re.M)
TXT_HEADING = re.compile(rf"^\[({ID})\][ \t]*$", re.M)
KEY_LINE = re.compile(rf"^[ \t]*({ID})[ \t]+FINAL[ \t]*[:：][ \t]*(.*)$", re.I)
ANSWER = re.compile(r"^答案[：:][ \t]*(.*)$")


def clean(value):
    return value.removeprefix("\ufeff").replace("\r\n", "\n").replace("\r", "\n").strip("\n")


def split_sections(text, marker):
    matches = list(marker.finditer(text))
    if not matches:
        return text, []
    parts = []
    for i, match in enumerate(matches):
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        parts.append((match[1].lower(), text[match.end():end].strip("\n")))
    return text[:matches[0].start()].strip("\n"), parts


def question_type(item):
    text, answer = item["text"], item["answer"].strip()
    if re.search(r"^A[)）.][ \t]", text, re.M) and re.search(r"^B[)）.][ \t]", text, re.M):
        return "选择"
    if re.fullmatch(r"[+-]?\d+(?:[./]\d+)?", answer):
        return "数值"
    if "," in answer or "，" in answer:
        return "有序答案"
    return "文本"


def validate(bank):
    errors, seen = [], set()
    if not bank["title"].strip():
        errors.append("请填写题库名称。")
    if not bank["items"]:
        errors.append("没有识别到题目。")
    for item in bank["items"]:
        key = item["id"]
        if not re.fullmatch(ID, key):
            errors.append(f"无效题号 {key!r}。可使用字母、数字、连字符或下划线。")
        if key.lower() in seen:
            errors.append(f"题号 {key} 重复。")
        seen.add(key.lower())
        if not item["text"].strip():
            errors.append(f"{key} 缺少题干。")
        if not item["answer"].strip():
            errors.append(f"{key} 缺少参考答案。")
        if "\n" in item["answer"] or "\r" in item["answer"]:
            errors.append(f"{key} 的参考答案需要写在一行。")
        if HEADING.search(item["text"]):
            errors.append(f"{key} 的题干含有保留的题号标题。")
        item["kind"] = question_type(item)
    if HEADING.search(bank["instructions"]):
        errors.append("作答说明中含有保留的题号标题。")
    if "\n" in bank["title"] or "\r" in bank["title"]:
        errors.append("题库名称需要写在一行。")
    return errors


def parse_txt(title, questions, answers):
    intro, blocks = split_sections(clean(questions), TXT_HEADING)
    intro = re.sub(r"\n+以下是全部题目[：:]\s*$", "", intro)
    keys, errors = {}, []
    for line in clean(answers).splitlines():
        match = KEY_LINE.fullmatch(line)
        if not match:
            continue
        key, value = match[1].lower(), match[2].strip()
        if key in keys:
            errors.append(f"{key} 出现多条答案。")
        keys[key] = value
    items = [{"id": key, "text": body, "answer": keys.get(key, "")} for key, body in blocks]
    bank = {"title": title.strip(), "instructions": intro, "items": items}
    for key in sorted(keys.keys() - {q["id"] for q in items}):
        errors.append(f"答案 {key} 找不到对应题目。")
    return bank, errors + validate(bank)


def parse_markdown(text):
    intro, blocks = split_sections(clean(text), HEADING)
    lines = intro.split("\n")
    title = lines[0][2:].strip() if lines[0].startswith("# ") else ""
    bank = {"title": title, "instructions": "\n".join(lines[1:]).strip("\n"), "items": []}
    for key, body in blocks:
        lines = body.split("\n")
        last = ANSWER.fullmatch(lines[-1])
        answer = last[1].strip() if last else ""
        prompt = "\n".join(lines[:-1]).strip("\n") if last else body
        bank["items"].append({"id": key, "text": prompt, "answer": answer})
    return bank, validate(bank)


def markdown(bank):
    blocks = ["# " + bank["title"], bank["instructions"]]
    blocks.extend(f"## [{q['id']}]\n\n{q['text']}\n\n答案：{q['answer']}" for q in bank["items"])
    return "\n\n".join(block for block in blocks if block) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("questions", type=Path)
    parser.add_argument("answers", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--title", default="18 道推理题")
    args = parser.parse_args()
    answer_text = args.answers.read_text(encoding="utf-8-sig")
    recorded = re.search(r"SHA-256[：:]\s*([a-f0-9]{64})", answer_text, re.I)
    digest = hashlib.sha256(args.questions.read_bytes()).hexdigest()
    if recorded and digest != recorded[1].lower():
        parser.error("原题文件与答案记录的 SHA-256 不一致。")
    bank, issues = parse_txt(args.title, args.questions.read_text(encoding="utf-8-sig"), answer_text)
    if issues:
        parser.error(" ".join(issues))
    args.output.write_text(markdown(bank), encoding="utf-8", newline="\n")
    print(f"{len(bank['items'])} questions; SHA-256 {digest}")
