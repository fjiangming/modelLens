"""Loopback model for the browser ModelTrace protocol tests."""
import json
import re
import random
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread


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

    def respond(self, data, code=200):
        content=json.dumps(data).encode()
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type","application/json")
        self.send_header("Content-Length",str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def do_POST(self):
        body=json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.auth.append((self.path,self.headers.get("Authorization"),self.headers.get("x-api-key")))
        self.server.calls.append(("POST",self.path,body))
        if self.path not in {"/v1/messages","/v1/responses","/v1/chat/completions"}:
            return self.respond({},404)
        protocol=self.path.rsplit("/",1)[-1]
        prompt=body.get("input") if protocol=="responses" else body["messages"][0]["content"]
        if isinstance(prompt,list):
            prompt="".join(x["text"] for x in prompt)
        model=body["model"]
        sequence=random.Random(prompt)
        answer=", ".join(str(sequence.randint(1,355)) for _ in range(315))
        if protocol=="messages":
            payload={"model":model,"content":[{"type":"text","text":answer}]}
        elif protocol=="responses":
            payload={"model":model,"output":[{"content":[{"type":"output_text","text":answer}]}]}
        else:
            payload={"model":model,"choices":[{"message":{"role":"assistant","content":answer}}]}
        self.respond(payload)


def peer():
    server=ThreadingHTTPServer(("127.0.0.1",0),Peer)
    server.calls=[]
    server.auth=[]
    Thread(target=server.serve_forever,daemon=True).start()
    return server, "http://127.0.0.1:"+str(server.server_port)
