"""Wire formats used by the evaluation workers."""
import ipaddress
import json
import re
import time
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener


class ServiceError(Exception):
    def __init__(self, message, status=None, retry_after=None, details=None):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after
        self.details = details


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def valid_url(value):
    value = str(value or "").strip().rstrip("/")
    u = urlsplit(value)
    if u.scheme not in ("https", "http") or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise ValueError("请输入有效的 HTTP(S) 服务地址，不含凭据、查询参数或片段。")
    return value


def opener(url, redirects=False):
    host = urlsplit(url).hostname
    try:
        local = ipaddress.ip_address(host).is_loopback
    except ValueError:
        local = host == "localhost"
    handlers = [ProxyHandler({})] if local else []
    if not redirects:
        handlers.append(NoRedirect())
    return build_opener(*handlers)


def open_request(url, body=None, headers=None, timeout=60):
    request = Request(url, headers={"Accept":"application/json", "User-Agent":"ModelLens/1", **(headers or {})})
    if body is not None:
        request.data = json.dumps(body, ensure_ascii=False).encode()
        request.add_header("Content-Type", "application/json")
    try:
        return opener(url).open(request, timeout=timeout)
    except HTTPError as e:
        try:
            data=e.read(65536).decode("utf8",errors="replace")
            try:
                details=json.loads(data)
            except ValueError:
                details=data
        finally:
            e.close()
        retry = e.headers.get("Retry-After", "")
        raise ServiceError(f"服务返回 HTTP {e.code}", e.code, int(retry) if retry.isdigit() else None,details) from None
    except (OSError, ValueError):
        raise ServiceError("连接失败或请求超时，请检查服务地址和网络。") from None


def http_json(url, body=None, headers=None, timeout=60):
    with open_request(url, body, headers, timeout) as response:
        return read_json(response)


def read_json(response):
    size = 16 * 1024 * 1024
    raw = response.read(size + 1)
    if len(raw) > size:
        raise ServiceError("响应超过 16 MiB。")
    try:
        value = json.loads(raw)
    except (ValueError, UnicodeError):
        raise ServiceError("服务未返回有效 JSON。") from None
    if not isinstance(value, dict):
        raise ServiceError("服务返回的 JSON 结构不正确。")
    return value


PRIVATE_FIELDS = re.compile(r'authorization|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password|cookie|headers|client[-_]?ip|(^|_)ip($|_)', re.I)


def scrub(value, secrets=(), *, raw_fields=False):
    if isinstance(value, dict):
        return {(scrub(k,secrets) if raw_fields else k):
                ("[已隐藏]" if PRIVATE_FIELDS.search(k) else scrub(v,secrets,raw_fields=raw_fields or k=="raw"))
                for k,v in value.items()}
    if isinstance(value, list):
        return [scrub(x,secrets,raw_fields=raw_fields) for x in value]
    if isinstance(value, str):
        for key in secrets:
            if key:
                value = value.replace(key, "[已隐藏]")
        value = re.sub(r'(?i)([?&](?:key|token|api_key|signature)=)[^&\s]+', r'\1[已隐藏]', value)
    return value


PROTOCOLS = {"chat":"chat/completions", "responses":"responses", "messages":"messages"}


def endpoint(base, protocol):
    path = PROTOCOLS[protocol]
    if base.endswith("/"+path):
        return base
    return base + ("/v1/" if not urlsplit(base).path.strip("/") else "/") + path


def content_parts(items, types):
    return "".join(x.get("text", "") for x in items if isinstance(x,dict) and x.get("type") in types)


def decoded(data, protocol):
    if protocol == "messages":
        return content_parts(data.get("content", []), {"text"})
    if protocol == "responses":
        if "output_text" in data:
            return data["output_text"]
        return "".join(content_parts(i.get("content", []), {"output_text","text"}) for i in data.get("output", []))
    choices = data.get("choices") or []
    msg = choices[0].get("message", {}).get("content") if choices else None
    return content_parts(msg, {"text","output_text"}) if isinstance(msg, list) else msg or ""


def parse_stream(response, protocol, start):
    text, usage, first, model, completed = [], {}, None, "", False
    read_bytes = 0
    while raw := response.readline(2*1024*1024+1):
        read_bytes += len(raw)
        if read_bytes > 16*1024*1024 or len(raw)>2*1024*1024:
            raise ServiceError("流式响应超过读取上限。")
        if not raw.startswith(b"data:"):
            continue
        line = raw[5:].strip()
        if not line:
            continue
        if line == b"[DONE]":
            completed = True
            break
        data = json.loads(line)
        if data.get("error") or data.get("type") in ("error","response.failed","response.incomplete"):
            raise ServiceError("流式请求返回错误或输出未完成。")
        if protocol == "chat":
            choices = data.get("choices") or []
            delta = choices[0].get("delta", {}).get("content") if choices else ""
            completed |= bool(choices and choices[0].get("finish_reason"))
        elif protocol == "messages":
            delta = data.get("delta", {}).get("text", "")
            msg = data.get("message", {})
            usage.update(msg.get("usage") or {})
            model = msg.get("model") or model
            completed |= data.get("type") == "message_stop"
        else:
            delta = data.get("delta", "") if data.get("type") == "response.output_text.delta" else ""
            obj = data.get("response") or {}
            usage.update(obj.get("usage") or {})
            model = obj.get("model") or model
            completed |= data.get("type") == "response.completed"
        usage.update(data.get("usage") or {})
        model = data.get("model") or model
        if isinstance(delta, str) and delta:
            if first is None:
                first = round((time.monotonic()-start)*1000)
            text.append(delta)
    if not completed:
        raise ServiceError("流式连接提前结束。")
    return "".join(text), usage, first, model


def call_model(profile, key, prompt, *, max_tokens=1024, stream=False, prefix=None, suffix=None):
    protocol = profile["protocol"]
    url = endpoint(profile["url"], protocol)
    headers = {}
    if key:
        headers["x-api-key" if protocol=="messages" else "Authorization"] = key if protocol=="messages" else "Bearer "+key
    text = prefix + suffix if prefix is not None else prompt
    body = {"model":profile["model"],"stream":stream}
    if protocol == "responses":
        body.update(input=text,max_output_tokens=max_tokens)
    elif protocol == "messages":
        headers["anthropic-version"] = "2023-06-01"
        content = text if prefix is None else [
            {"type":"text","text":prefix,"cache_control":{"type":"ephemeral"}},{"type":"text","text":suffix}]
        body.update(max_tokens=max_tokens,messages=[{"role":"user","content":content}])
    else:
        cap_field = "max_completion_tokens" if profile.get("modernLimits") else "max_tokens"
        body.update(messages=[{"role":"user","content":text}], **{cap_field:max_tokens})
        if stream:
            body["stream_options"] = {"include_usage":True}
    start = time.monotonic()
    with open_request(url, body, headers, int(profile.get("timeout",90))) as response:
        req_id = response.headers.get("x-request-id") or response.headers.get("request-id")
        if "text/event-stream" in response.headers.get("Content-Type","").lower():
            answer, usage, first, model = parse_stream(response, protocol, start)
        else:
            data = read_json(response)
            if data.get("error") or data.get("status") == "failed":
                raise ServiceError("模型服务返回错误。")
            answer, usage, first, model = decoded(data, protocol), data.get("usage") or {}, None, data.get("model")
    def count_of(value):
        return value if type(value) is int and value>=0 else None
    count = count_of(usage.get("prompt_tokens",usage.get("input_tokens")))
    cached = count_of(usage.get("cache_read_input_tokens"))
    writes = count_of(usage.get("cache_creation_input_tokens"))
    if protocol == "messages" and count is not None:
        count += (cached or 0) + (writes or 0)
    for field in ("prompt_tokens_details","input_tokens_details"):
        if cached is None:
            details=usage.get(field)
            if isinstance(details,dict):
                cached = count_of(details.get("cached_tokens"))
    if not isinstance(answer,str):
        raise ServiceError("模型返回了不支持的文本结构。")
    return {"text":answer,"inputTokens":count,"cachedTokens":cached,"writeTokens":writes,
            "outputTokens":count_of(usage.get("completion_tokens",usage.get("output_tokens"))),
            "ttftMs":first,"latencyMs":round((time.monotonic()-start)*1000),"model":model,"requestId":req_id}
