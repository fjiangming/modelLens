"""Loopback HTTP peers for repeatable transport and workflow integration tests."""
import json
import re
import random
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread


def credential(cfg,key):
    entry={"destination":[cfg.get("protocol") or cfg.get("kind"),cfg["url"],cfg.get("pollUrl","")],"key":key}
    if "kind" in cfg:
        entry["forwardKey"]=cfg["forwardKey"]
    return entry


class Peer(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def cors(self):
        origin=self.headers.get("Origin","")
        if re.fullmatch(r"http://(?:127\.0\.0\.1|localhost):[0-9]+",origin):
            self.send_header("Access-Control-Allow-Origin",origin)
            self.send_header("Access-Control-Allow-Methods","POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers","Content-Type, Authorization, x-api-key, anthropic-version, anthropic-dangerous-direct-browser-access")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.end_headers()

    def respond(self, data, code=200, sse=False):
        if sse:
            content="".join("data: "+(x if isinstance(x,str) else json.dumps(x))+"\n\n" for x in data).encode()
        else:
            content=json.dumps(data).encode()
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type","text/event-stream" if sse else "application/json")
        self.send_header("Content-Length",str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_GET(self):
        self.server.auth.append((self.path,self.headers.get("Authorization"),self.headers.get("x-api-key")))
        self.server.calls.append(("GET",self.path,{}))
        if self.path=="/jobs/fixture-7":
            return self.respond({"data":{"stage":"ready","assessment":"fixture-verdict"}})
        if self.path.startswith("/api/v1/check/") or self.path.startswith("/api/probe/run/"):
            return self.respond({"status":"done" if "/check/" in self.path else "completed",
                                 "verdictKey":"fixture-verdict","reportUrl":"https://example.org/test-report",
                                 "headers":{"Authorization":"sensitive"},"clientIp":"192.0.2.111"})
        self.respond({},404)

    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.auth.append((self.path,self.headers.get("Authorization"),self.headers.get("x-api-key")))
        self.server.calls.append(("POST",self.path,body))
        if self.path=="/api/v1/check":
            return self.respond({"taskId":"fixture-cc"})
        if self.path=="/api/probe/run":
            return self.respond({"runId":"fixture-bazaar"})
        if self.path=="/api/test/auto":
            return self.respond({"prediction":"fixture-model","api_test":{"requested":3,"attempted":3}})
        if self.path=="/aggregate":
            return self.respond({"verdict":"fixture-ok","received":body,"headers":{"Authorization":"example"}})
        if self.path=="/credential-echo":
            auth=self.headers.get("Authorization","")
            return self.respond({"note":auth,"target":body.get("apiKey"),"fields":{auth:"echo"}})
        if self.path=="/jobs":
            return self.respond({"data":{"task":"fixture-7"}})
        if self.path=="/broken":
            return self.respond({"error":"service unavailable"},503)
        protocol=self.path.rsplit("/",1)[-1]
        prompt=body.get("input") if protocol=="responses" else body["messages"][0]["content"]
        if isinstance(prompt,list):
            prompt="".join(x["text"] for x in prompt)
        model=body["model"]
        if model=="fixture-sequence":
            sequence=random.Random(prompt)
            answer=", ".join(str(sequence.randint(1,355)) for _ in range(315))
        elif "请作答以下试卷" in prompt:
            answer="\n".join(k+" FINAL: 42" for k in re.findall(r"(?m)^\[([\w-]+)\]$",prompt))
        elif "without markdown, a signature" in prompt:
            answer=prompt.splitlines()[-1]
        elif "保留编号" in prompt:
            answer=prompt.splitlines()[-1]
        elif "three lines verbatim" in prompt:
            answer="\n".join(prompt.splitlines()[-3:])
        elif "Measurement " in prompt:
            answer="READY"
        elif "word RED" in prompt or "word TAN" in prompt:
            answer=prompt.split()[-1].rstrip(".")
        else:
            answer="42"
        if model=="rewrite-test" and ("保留编号" in prompt or "signature" in prompt):
            answer+="\nFixture suffix."
        cached=0 if prompt.startswith("B ") else 12
        if protocol=="messages":
            usage={"input_tokens":4,"cache_read_input_tokens":cached,"cache_creation_input_tokens":2,"output_tokens":1}
            payload={"model":model,"content":[{"type":"text","text":answer}],"usage":usage}
            events=[{"type":"message_start","message":{"model":model,"usage":usage}},{"type":"content_block_delta",
                     "delta":{"type":"text_delta","text":answer}},{"type":"message_stop"}]
        elif protocol=="responses":
            usage={"input_tokens":18,"input_tokens_details":{"cached_tokens":cached},"output_tokens":1}
            payload={"model":model,"output":[{"content":[{"type":"output_text","text":answer}]}],"usage":usage}
            events=[{"type":"response.output_text.delta","delta":answer},{"type":"response.completed","response":payload}]
        else:
            usage={"prompt_tokens":18,"prompt_tokens_details":{"cached_tokens":cached},"completion_tokens":1}
            payload={"id":"fixture-response","object":"chat.completion","created":1,"model":model,
                     "choices":[{"index":0,"finish_reason":"stop","message":{"role":"assistant","content":answer}}],"usage":usage}
            events=[{"choices":[{"delta":{"content":answer}}],"model":model},{"choices":[],"usage":usage},"[DONE]"]
        if model=="usage-missing":
            usage.pop("prompt_tokens_details",None)
        self.respond(events if body.get("stream") else payload,sse=bool(body.get("stream")))


def peer():
    server=ThreadingHTTPServer(("127.0.0.1",0),Peer)
    server.calls=[]
    server.auth=[]
    Thread(target=server.serve_forever,daemon=True).start()
    return server, "http://127.0.0.1:"+str(server.server_port)
