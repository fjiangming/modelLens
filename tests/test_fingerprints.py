import base64
import hashlib
import io
import json
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from modellens.catalog import ASSETS
from modellens.engine import Engine
from modellens.fingerprints import Fingerprints, SEED_SRI
from modellens.store import Store


def manifest_variant(original):
    out=io.BytesIO()
    with tarfile.open(fileobj=io.BytesIO(original),mode="r:gz") as src, tarfile.open(fileobj=out,mode="w:gz") as dest:
        for member in src:
            data=src.extractfile(member).read()
            if member.name=="package/bundle.json":
                manifest=json.loads(data)
                manifest["fixture_revision"]=2
                data=json.dumps(manifest).encode()
                member.size=len(data)
            dest.addfile(member,io.BytesIO(data))
    changed=out.getvalue()
    return changed,"sha512-"+base64.b64encode(hashlib.sha512(changed).digest()).decode()


class FingerprintVersions(unittest.TestCase):
    def test_replay_integrity_and_rollback(self):
        archive=(ASSETS/"lmfpd-data.tgz").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            store=Store(Path(tmp)/"test.db")
            fp=Fingerprints(store)
            self.assertTrue(fp.update(seed=True)["ok"])
            original=fp.pin()
            self.assertEqual(len(original["models"]),82)
            self.assertEqual(original["detectorHash"],"46b98a0851359027e78ae621a21568a718e98ba5475140712630c48d85880b22")
            with self.assertRaises(ValueError):
                fp.install(archive+b"x",SEED_SRI)
            archive2,integrity=manifest_variant(archive)
            store.put("fp-hold","control",{"outputs":[{"text":"no usable samples","expected_count":300}],"model":"known-positive"})
            with self.assertRaises(ValueError):
                fp.install(archive2,integrity)
            self.assertEqual(fp.pin()["id"],original["id"])
            store.delete("fp-hold","control")
            fp.install(archive2,integrity)
            newer=fp.pin()
            self.assertNotEqual(newer["id"],original["id"])
            self.assertEqual(fp.configure("rollback")["current"],original["id"])
            fp.install(archive2,integrity)
            self.assertEqual(fp.pin()["id"],original["id"])
            engine=Engine(store)
            profile=store.save_profile({"name":"test","model":"unknown","protocol":"chat","url":"http://127.0.0.1:1"})
            key=engine.enqueue({"profile":profile["id"],"stages":["fingerprint"]})["id"]
            with patch("modellens.adapters.call_model",return_value={"text":"insufficient sample"}) as request:
                engine.execute(key)
                self.assertEqual(request.call_count,3)
            old=store.run(key)
            self.assertEqual(old["results"]["fingerprint"]["target"]["verdict"],"暂无该版本参考")
            self.assertEqual(old["results"]["fingerprint"]["sdkHash"],original["sdkHash"])
            store.put("fp-version",newer["id"],{**newer,"sdk":"obsolete","sdkSnapshot":"obsolete"})
            with patch("modellens.adapters.call_model",side_effect=AssertionError("Replay sent an API request")):
                review=engine.replay(key,newer["id"])["id"]
                engine.execute(review)
            updated=store.run(review)
            self.assertEqual(updated["state"],"partial")
            self.assertEqual(updated["spec"]["replayOf"],key)
            self.assertEqual(updated["results"]["fingerprint"]["snapshot"],newer["id"])
            self.assertEqual(updated["results"]["fingerprint"]["sdk"],original["sdk"])
            self.assertEqual(updated["results"]["fingerprint"]["sdkHash"],original["sdkHash"])
            self.assertEqual(store.run(key),old)
