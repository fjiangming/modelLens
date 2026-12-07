import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from modellens import resources as res
from modellens import cctest_reference as cctest


class ResourceUpdates(unittest.TestCase):
    def test_cctest_budget_uses_published_numbers_and_rejects_an_unknown_plan(self):
        def page(html):
            doc=cctest.PublicDocument()
            doc.feed(html)
            doc.close()
            return doc
        answer={"@type":"FAQPage","mainEntity":[{"name":"检测会消耗我的 API 额度吗？",
                "acceptedAnswer":{"text":"100-350 个输入 tokens 和 600-1,600 个输出 tokens"}}]}
        faq=page('<script type="application/ld+json">'+json.dumps(answer)+'</script>')
        plan=page("<h2>检测次数包</h2><b>¥60.00</b><p>2,000 次 / 180 天</p>")
        docs=page("按次调用，每次消耗 2 次检测额度。")
        self.assertEqual(cctest.estimate(faq,plan,docs),{"input":[100,350],"output":[600,1600],
                         "perRun":2,"packCents":6000,"packCredits":2000})
        with self.assertRaises(ValueError):
            cctest.estimate(faq,page("<script>检测次数包 ¥50.00 5000 次 / 180 天</script>"),docs)

    def test_only_complete_verified_snapshots_activate_and_rollback(self):
        seed_root,seed=res.snapshot("seed")
        with tempfile.TemporaryDirectory() as temp:
            cache=Path(temp)
            def upstream(repo,paths,stage):
                for name in paths.values():
                    (stage/name).parent.mkdir(parents=True,exist_ok=True)
                    shutil.copyfile(seed_root/name,stage/name)
                return seed["traceCommit"]

            def price(old,new):
                data=json.loads(old.read_bytes())
                data["rates"]["openai"]["gpt-4.1"]=[1,2]
                new.write_text(json.dumps(data),"utf8")

            with patch.object(res,"CACHE",cache):
                estimates=lambda dest:shutil.copyfile(seed_root/res.BAZAAR,dest)
                sdk_files=lambda dest:shutil.copytree(seed_root/res.sdk.PREFIX,dest)
                def update(fetch=upstream):
                    return res.refresh(cache,fetch,price,estimates,sdk_files,
                                       lambda dest:shutil.copyfile(seed_root/res.CCTEST,dest))
                update()
                first=res.pointer()
                self.assertNotEqual(first["active"],"seed")
                self.assertEqual(first["previous"],"seed")
                update()
                self.assertEqual(res.pointer(),first)
                def broken(repo,paths,stage):
                    commit=upstream(repo,paths,stage)
                    if res.GRADER in paths.values():
                        (stage/res.GRADER).write_text("def evaluate_correctness(a,b):\n return open(a)\n","utf8")
                    return commit
                with self.assertRaises(ValueError):
                    update(broken)
                self.assertEqual(res.pointer(),first)
                res.rollback(cache)
                self.assertEqual(res.pointer()["active"],"seed")
                self.assertIn("回退",update())
                self.assertEqual(res.pointer()["active"],"seed")

                legacy={**seed,"files":{k:v for k,v in seed["files"].items() if not k.startswith(res.sdk.PREFIX)}}
                legacy_id=res.identity(legacy)
                (cache/legacy_id).mkdir()
                res.atomic_json(cache/legacy_id/"manifest.json",legacy)
                res.atomic_json(cache/"current.json",{"active":first["active"],"previous":legacy_id})
                res.rollback(cache)
                self.assertEqual(res.pointer(),{"active":"seed","previous":None,"blocked":first["active"]})
                res.atomic_json(cache/"current.json",{"active":legacy_id,"previous":"seed"})
                self.assertEqual(res.active_key(),"seed")
