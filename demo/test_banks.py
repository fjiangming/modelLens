import json
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from bank_format import markdown, parse_markdown, parse_txt
from server import BUILTIN, Handler, SEEDS, initialize


class BankFormatTest(unittest.TestCase):
    def test_exact_answers_and_multiline_prompt_survive_markdown(self):
        original = SEEDS["reasoning-18"]
        restored, errors = parse_markdown(markdown(original))
        self.assertEqual(errors, [])
        self.assertEqual(original, restored)
        answers = {q["id"]: q["answer"] for q in restored["items"]}
        self.assertEqual(len(answers), 18)
        self.assertEqual((answers["q12"], answers["q14"], answers["r01"]), ("11/4", "150, 1", "<no, unknown, no>"))
        self.assertIn("   /   \\", restored["items"][11]["text"])

    def test_txt_pairs_by_identifier_and_diagnoses_conflicts(self):
        text = "\ufeff规则\r\n[q01]\r\nOne\r\n[r02]\r\nTwo"
        bank, issues = parse_txt("Test", text, "r02 FINAL: A\nq01 FINAL: 11/4")
        self.assertFalse(issues)
        self.assertEqual([q["answer"] for q in bank["items"]], ["11/4", "A"])
        _, issues = parse_txt("Test", text + "\n[q01]\nAgain", "q01 FINAL: 1\nq01 FINAL: 2\nr03 FINAL: 3")
        self.assertEqual(len(issues), 4)


class PublicSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.database = Path(self.temp.name) / "banks.sqlite"
        initialize(self.database)
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.database = self.database
        self.server.public_only, self.server.token = False, "test-session"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.temp.cleanup()

    def post(self, path, data):
        req = Request(self.url + path, data=json.dumps(data).encode(),
                      headers={"Content-Type":"application/json", "Cookie":"lens_demo=test-session"})
        with urlopen(req) as response:
            return json.load(response)

    def test_public_projection_and_export_pin_published_version(self):
        draft = {"title":"QA library", "instructions":"Answer exactly.",
                 "items":[{"id":"q01","text":"Visible question","answer":"PRIVATE-SENTINEL"}]}
        bank = self.post("/api/banks", {"draft":draft})
        key = bank["key"]
        self.post(f"/api/banks/{key}/publish", {"revision":1, "showAnswers":False})
        draft["items"][0]["text"] = "DRAFT-ONLY-SENTINEL"
        self.post(f"/api/banks/{key}/save", {"revision":1, "draft":draft})
        for path in (f"/p/{key}",f"/p/{key}/download"):
            with urlopen(self.url+path) as response:
                page = response.read().decode()
                self.assertIn("Visible question", page)
                self.assertNotIn("PRIVATE-SENTINEL", page)
                self.assertNotIn("DRAFT-ONLY-SENTINEL", page)
        with self.assertRaises(HTTPError) as clash:
            self.post(f"/api/banks/{key}/save", {"revision":1, "draft":draft})
        self.assertEqual(clash.exception.code,409)
        self.post(f"/api/banks/{key}/publish", {"revision":2, "showAnswers":True})
        with urlopen(self.url+f"/p/{key}") as response:
            self.assertIn("PRIVATE-SENTINEL",response.read().decode())
        self.post(f"/api/banks/{key}/unpublish", {"revision":2})
        with self.assertRaises(HTTPError) as closed:
            urlopen(self.url+f"/p/{key}")
        self.assertEqual(closed.exception.code,404)
        with closing(sqlite3.connect(self.database)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM banks WHERE id=?", (BUILTIN,)).fetchone()[0],1)


if __name__ == "__main__":
    unittest.main()
