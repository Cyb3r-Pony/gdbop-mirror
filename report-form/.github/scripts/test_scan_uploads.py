"""Run: python3 -m unittest .github/scripts/test_scan_uploads.py  (needs Pillow; ClamAV optional)"""
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(__file__))
import scan_uploads as su  # noqa: E402
from PIL import Image  # noqa: E402

RID = "MVR-GDBOP-20261025-ABCDE"
UUID = "0b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11"


def png_bytes(size=(8, 6), color=(200, 30, 30), text=None):
    from PIL import PngImagePlugin

    im = Image.new("RGB", size, color)
    info = PngImagePlugin.PngInfo()
    if text:
        info.add_text("secret", text)
    out = io.BytesIO()
    im.save(out, "PNG", pnginfo=info)
    return out.getvalue()


def jpg_with_exif():
    im = Image.new("RGB", (10, 10), (10, 120, 10))
    exif = Image.Exif()
    exif[0x010F] = "SecretCameraMaker"
    exif[0x8825] = {1: "N", 2: (42.0, 41.0, 0.0)}  # GPS IFD
    out = io.BytesIO()
    im.save(out, "JPEG", exif=exif)
    return out.getvalue()


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.store = su.DirStore(self.dir)

    def tearDown(self):
        shutil.rmtree(self.dir)

    def marker(self, stem, ext="png"):
        return json.loads(self.store.get(f"rejected/{RID}/{stem}.{ext}"))

    def put(self, data, ext="png", stage="quarantine", rid=RID, stem=UUID):
        key = f"{stage}/{rid}/{stem}.{ext}"
        self.store.put(key, data, "x")
        return key

    def keys(self, prefix):
        return sorted(self.store.list(prefix))


class Reencode(unittest.TestCase):
    def test_strips_exif_and_gps_from_jpeg(self):
        src = jpg_with_exif()
        self.assertIn(b"SecretCameraMaker", src)
        out = su.reencode(src, "jpg")
        self.assertNotIn(b"SecretCameraMaker", out)
        im = Image.open(io.BytesIO(out))
        self.assertEqual(len(im.getexif()), 0)
        self.assertEqual(im.size, (10, 10))

    def test_strips_png_text_chunks_and_trailing_data(self):
        src = png_bytes(text="TOPSECRET") + b"<?php evil ?>"
        out = su.reencode(src, "png")
        self.assertNotIn(b"TOPSECRET", out)
        self.assertNotIn(b"evil", out)
        self.assertEqual(Image.open(io.BytesIO(out)).size, (8, 6))

    def test_webp_roundtrip(self):
        buf = io.BytesIO()
        Image.new("RGBA", (5, 5), (1, 2, 3, 128)).save(buf, "WEBP")
        out = su.reencode(buf.getvalue(), "webp")
        self.assertEqual(su.detect(out), "webp")

    def test_rejects_wrong_format_and_garbage(self):
        with self.assertRaises(Exception):
            su.reencode(png_bytes(), "jpg")  # PNG bytes claimed as JPEG
        with self.assertRaises(Exception):
            su.reencode(b"\x89PNG\r\n\x1a\n" + b"garbage" * 10, "png")

    def test_decompression_bomb_is_refused(self):
        old = su.MAX_PIXELS
        su.MAX_PIXELS = 10
        try:
            with self.assertRaises(Exception):
                su.reencode(png_bytes(size=(50, 50)), "png")
        finally:
            su.MAX_PIXELS = old


class Dimensions(unittest.TestCase):
    def test_reads_declared_size_from_each_header(self):
        self.assertEqual(su.dimensions(png_bytes(size=(8, 6)), "png"), (8, 6))
        self.assertEqual(su.dimensions(jpg_with_exif(), "jpg"), (10, 10))
        buf = io.BytesIO()
        Image.new("RGBA", (5, 5), (1, 2, 3, 128)).save(buf, "WEBP")
        self.assertEqual(su.dimensions(buf.getvalue(), "webp"), (5, 5))

    def test_unparseable_header_returns_none_and_falls_back(self):
        self.assertIsNone(su.dimensions(b"\x89PNG\r\n\x1a\n" + b"junk", "png"))

    def test_guard_rejects_on_the_header_before_decoding(self):
        # A normal image whose true size exceeds the (lowered) cap must be refused
        # by the header check, not by Image.open() — the point of the guard.
        old = su.MAX_PIXELS
        su.MAX_PIXELS = 10
        try:
            captured = {}
            real_open = Image.open

            def spy(*a, **k):
                captured["opened"] = True
                return real_open(*a, **k)

            Image.open = spy
            try:
                with self.assertRaises(ValueError):
                    su.reencode(png_bytes(size=(50, 50)), "png")
                self.assertNotIn("opened", captured)  # rejected before Image.open ran
            finally:
                Image.open = real_open
        finally:
            su.MAX_PIXELS = old


class Process(Base):
    def test_clean_image_is_released_and_original_removed(self):
        self.put(png_bytes(text="TOPSECRET"))
        counts = su.process(self.store, "true")
        self.assertEqual(counts, {"clean": 1, "rejected": 0, "ignored": 0, "errors": 0})
        self.assertEqual(self.keys("quarantine/"), [])
        self.assertEqual(self.keys("clean/"), [f"clean/{RID}/{UUID}.png"])
        self.assertNotIn(b"TOPSECRET", self.store.get(f"clean/{RID}/{UUID}.png"))

    def test_infected_is_deleted_and_marked(self):
        self.put(png_bytes())
        counts = su.process(self.store, "false")  # exit 1 == infected
        self.assertEqual(counts["rejected"], 1)
        self.assertEqual(self.keys("clean/"), [])
        self.assertEqual(self.keys("quarantine/"), [])
        self.assertEqual(self.marker(UUID)["reason"], "infected")

    def test_scanner_failure_keeps_file_in_quarantine(self):
        self.put(png_bytes())
        counts = su.process(self.store, "sh -c 'exit 2'")
        self.assertEqual(counts["errors"], 1)
        self.assertEqual(len(self.keys("quarantine/")), 1)
        self.assertEqual(self.keys("clean/"), [])

    def test_missing_scanner_fails_closed(self):
        self.put(png_bytes())
        counts = su.process(self.store, "definitely-not-a-real-scanner")
        self.assertEqual(counts["errors"], 1)
        self.assertEqual(self.keys("clean/"), [])

    def test_type_mismatch_and_corrupt_are_rejected(self):
        self.put(jpg_with_exif(), ext="png", stem="1b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")  # JPEG named .png
        self.put(b"\x89PNG\r\n\x1a\n" + b"garbage" * 20, stem="2b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")  # bad body
        self.put(b"MZ\x90\x00" + b"x" * 30, stem="3b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")  # not an image
        counts = su.process(self.store, "true")
        self.assertEqual(counts["rejected"], 3)
        self.assertEqual(self.keys("clean/"), [])
        self.assertEqual(self.keys("quarantine/"), [])

    def test_corrupt_file_keeps_only_its_hash_size_and_type(self):
        data = b"\x89PNG\r\n\x1a\n" + b"not really an image"
        self.put(data)
        self.assertEqual(su.process(self.store, "true")["rejected"], 1)
        marker = self.marker(UUID)
        self.assertEqual((marker["reason"], marker["size"], marker["type"]), ("invalid", len(data), "png"))
        self.assertEqual(marker["sha256"], hashlib.sha256(data).hexdigest())
        self.assertEqual(sorted(marker), ["reason", "scanned_at", "sha256", "size", "type"])
        self.assertEqual(self.keys("quarantine/"), [])  # the file itself is gone

    def test_oversized_is_rejected(self):
        self.put(png_bytes() + b"\0" * (su.MAX_BYTES + 1))
        self.assertEqual(su.process(self.store, "true")["rejected"], 1)

    def test_unexpected_keys_are_dropped(self):
        self.store.put("quarantine/not-a-report/x.png", png_bytes(), "x")
        counts = su.process(self.store, "true")
        self.assertEqual(counts["ignored"], 1)
        self.assertEqual(self.keys("quarantine/"), [])

    def test_several_files_and_second_run_is_a_noop(self):
        self.put(png_bytes(), stem="4b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")
        self.put(jpg_with_exif(), ext="jpg", stem="5b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")
        counts = su.process(self.store, "true")
        self.assertEqual(counts["clean"], 2)
        self.assertEqual(su.process(self.store, "true"), {"clean": 0, "rejected": 0, "ignored": 0, "errors": 0})


class Silence(Base):
    """The public Actions log must not learn anything from a run."""

    def run_main(self, env):
        import contextlib
        out, err = io.StringIO(), io.StringIO()
        old = dict(os.environ)
        os.environ.update(env)
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                code = su.main(["--local", self.dir])
        finally:
            os.environ.clear(); os.environ.update(old)
        return code, out.getvalue(), err.getvalue()

    def test_prints_nothing_on_success_or_when_idle(self):
        self.put(png_bytes())
        code, out, err = self.run_main({"SCAN_CMD": "true"})
        self.assertEqual((code, out, err), (0, "", ""))
        self.assertEqual(self.run_main({"SCAN_CMD": "true"}), (0, "", ""))  # nothing left

    def test_prints_nothing_when_files_are_rejected_or_scanner_fails(self):
        self.put(png_bytes())
        self.assertEqual(self.run_main({"SCAN_CMD": "false"}), (0, "", ""))  # infected -> rejected, quiet
        self.put(png_bytes(), stem="6b9c1f06-2f4e-4f5e-9a57-8f3f2f9c1a11")
        self.assertEqual(self.run_main({"SCAN_CMD": "sh -c 'exit 2'"}), (1, "", ""))  # scanner error -> exit 1, quiet

    def test_unexpected_exception_prints_no_details(self):
        import subprocess
        # without --local and without R2_* variables, S3Store() raises KeyError inside main()
        env = {k: v for k, v in os.environ.items() if not k.startswith("R2_")}
        proc = subprocess.run(
            [sys.executable, os.path.join(os.path.dirname(__file__), "scan_uploads.py")],
            capture_output=True, text=True, env=env,
        )
        self.assertEqual(proc.returncode, 1)
        self.assertEqual((proc.stdout, proc.stderr), ("", ""))  # no traceback, no variable names


FAKE_SCANNER = '''import os, sys
d = sys.argv[-1]
open(os.environ["FAKE_LOG"], "a").write("run\\n")
bad = 0
for n in sorted(os.listdir(d)):
    if b"EVIL" in open(os.path.join(d, n), "rb").read():
        print(os.path.join(d, n) + ": Fake.Sig FOUND")
        bad = 1
sys.exit(bad)
'''


class Batch(Base):
    """One scanner process per batch, mixed verdicts, parallel release."""

    def setUp(self):
        super().setUp()
        self.log = os.path.join(self.dir, "..", f"fake-{os.path.basename(self.dir)}.log")
        script = os.path.join(tempfile.gettempdir(), f"fakescan-{os.path.basename(self.dir)}.py")
        with open(script, "w") as fh:
            fh.write(FAKE_SCANNER)
        self.script = script
        self.cmd = f"{sys.executable} {script}"
        self._old = os.environ.get("FAKE_LOG")
        os.environ["FAKE_LOG"] = self.log

    def tearDown(self):
        os.environ.pop("FAKE_LOG", None) if self._old is None else os.environ.__setitem__("FAKE_LOG", self._old)
        for f in (self.log, self.script):
            if os.path.exists(f):
                os.remove(f)
        super().tearDown()

    def runs(self):
        if not os.path.exists(self.log):
            return 0
        with open(self.log) as fh:
            return fh.read().count("run")

    def uid(self, i):
        return f"{i:08x}-2f4e-4f5e-9a57-8f3f2f9c1a11"

    def test_limit_is_one_and_a_half_megabytes(self):
        self.assertEqual(su.MAX_BYTES, int(1.5 * 1024 * 1024))
        self.put(png_bytes() + b"\0" * (su.MAX_BYTES - len(png_bytes()) + 1))
        self.assertEqual(su.process(self.store, "true")["rejected"], 1)
        self.assertEqual(self.marker(UUID)["reason"], "too_large")

    def test_one_scanner_process_and_only_the_infected_file_is_rejected(self):
        for i in range(3):
            data = png_bytes(color=(10 * i, 50, 50))
            if i == 1:
                data += b"EVIL"  # still a valid PNG for the type check; the scanner flags it
            self.put(data, stem=self.uid(i))
        counts = su.process(self.store, self.cmd)
        self.assertEqual((counts["clean"], counts["rejected"], counts["errors"]), (2, 1, 0))
        self.assertEqual(self.runs(), 1)  # three files, ONE scanner process
        marker = self.marker(self.uid(1))
        self.assertEqual((marker["reason"], marker["source"], marker["signature"]), ("infected", "clamav", "Fake.Sig"))
        self.assertEqual(len(marker["sha256"]), 64)
        self.assertEqual(marker["type"], "png")
        self.assertRegex(marker["scanned_at"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$")
        self.assertLess(len(json.dumps(marker)), 400)  # small enough to keep for a long time
        self.assertEqual(sorted(self.keys("clean/")), [f"clean/{RID}/{self.uid(0)}.png", f"clean/{RID}/{self.uid(2)}.png"])
        self.assertEqual(self.keys("quarantine/"), [])

    def test_many_files_are_processed_in_chunks_with_one_scan_each(self):
        old = su.CHUNK
        su.CHUNK = 10
        try:
            for i in range(25):
                self.put(png_bytes(color=(i, i, i)), stem=self.uid(i))
            counts = su.process(self.store, self.cmd)
        finally:
            su.CHUNK = old
        self.assertEqual(counts["clean"], 25)
        self.assertEqual(self.runs(), 3)  # 10 + 10 + 5
        self.assertEqual(len(self.keys("clean/")), 25)
        self.assertEqual(self.keys("quarantine/"), [])

    def test_exit_1_without_names_rejects_the_whole_batch(self):
        self.put(png_bytes(), stem=self.uid(1))
        self.put(png_bytes(color=(1, 2, 3)), stem=self.uid(2))
        counts = su.process(self.store, "false")  # "infected" but no file named: fail safe
        self.assertEqual((counts["clean"], counts["rejected"]), (0, 2))

    def test_scanner_error_keeps_every_file_in_quarantine(self):
        for i in range(3):
            self.put(png_bytes(color=(i, 0, 0)), stem=self.uid(i))
        counts = su.process(self.store, "sh -c 'exit 2'")
        self.assertEqual((counts["clean"], counts["errors"]), (0, 3))
        self.assertEqual(len(self.keys("quarantine/")), 3)
        self.assertEqual(self.keys("clean/"), [])

    def test_sent_marker_is_left_alone(self):
        self.store.put(f"quarantine/{RID}/_sent", b"1", "text/plain")
        self.put(png_bytes())
        counts = su.process(self.store, "true")
        self.assertEqual((counts["clean"], counts["ignored"]), (1, 0))
        self.assertEqual(self.keys("quarantine/"), [f"quarantine/{RID}/_sent"])

    def test_scan_batch_names_nothing_about_files_in_its_result_keys(self):
        verdicts = su.scan_batch({"a": png_bytes(), "b": png_bytes() + b"EVIL"}, self.cmd)
        self.assertEqual(verdicts, {"a": "clean", "b": "infected"})
        self.assertEqual(su.scan_batch({}, self.cmd), {})


class VirusTotal(Base):
    """Hash-only lookups: the file never leaves; any failure is 'no opinion'."""

    def setUp(self):
        super().setUp()
        self._orig = su._vt_get
        self.calls = []
        self.sleeps = []

    def tearDown(self):
        su._vt_get = self._orig
        super().tearDown()

    def uid(self, i):
        return f"{i:08x}-2f4e-4f5e-9a57-8f3f2f9c1a11"

    def fake(self, answers):
        """answers: sha256 -> dict (known), None (unknown) or an exception to raise."""
        def _get(sha, key):
            self.calls.append((sha, key))
            a = answers.get(sha)
            if isinstance(a, BaseException):
                raise a
            return a
        su._vt_get = _get

    @staticmethod
    def stats(malicious):
        return {"data": {"attributes": {"last_analysis_stats": {"malicious": malicious, "harmless": 60}}}}

    def run_process(self, key="k"):
        return su.process(self.store, "true", key, sleep=self.sleeps.append)

    def test_without_a_key_nothing_is_looked_up(self):
        self.fake({})
        self.put(png_bytes())
        self.assertEqual(su.process(self.store, "true")["clean"], 1)
        self.assertEqual(self.calls, [])

    def test_known_malicious_hash_is_rejected_others_released(self):
        bad, good = png_bytes(color=(1, 1, 1)), png_bytes(color=(2, 2, 2))
        self.put(bad, stem=self.uid(1)); self.put(good, stem=self.uid(2))
        self.fake({hashlib.sha256(bad).hexdigest(): self.stats(5)})
        counts = self.run_process()
        self.assertEqual((counts["clean"], counts["rejected"]), (1, 1))
        marker = self.marker(self.uid(1))
        self.assertEqual((marker["reason"], marker["source"], marker["detections"]), ("infected", "virustotal", 5))
        self.assertEqual(marker["sha256"], hashlib.sha256(bad).hexdigest())
        self.assertEqual(self.keys("clean/"), [f"clean/{RID}/{self.uid(2)}.png"])
        # the lookup used the ORIGINAL file's hash, and the API key
        self.assertIn((hashlib.sha256(bad).hexdigest(), "k"), self.calls)

    def test_one_engine_is_not_enough(self):
        data = png_bytes()
        self.put(data)
        self.fake({hashlib.sha256(data).hexdigest(): self.stats(1)})
        self.assertEqual(self.run_process()["clean"], 1)

    def test_unknown_hash_and_network_errors_do_not_block(self):
        a, b = png_bytes(color=(3, 3, 3)), png_bytes(color=(4, 4, 4))
        self.put(a, stem=self.uid(1)); self.put(b, stem=self.uid(2))
        self.fake({hashlib.sha256(b).hexdigest(): OSError("network down")})  # a: unknown (None)
        counts = self.run_process()
        self.assertEqual((counts["clean"], counts["rejected"], counts["errors"]), (2, 0, 0))

    def test_quota_exhausted_stops_further_lookups(self):
        import urllib.error
        datas = [png_bytes(color=(i, 9, 9)) for i in range(4)]
        for i, d in enumerate(datas):
            self.put(d, stem=self.uid(i))
        quota = urllib.error.HTTPError("u", 429, "Too Many Requests", {}, io.BytesIO(b""))
        self.fake({hashlib.sha256(d).hexdigest(): quota for d in datas})
        counts = self.run_process()
        self.assertEqual(counts["clean"], 4)
        self.assertEqual(len(self.calls), 1)  # stopped after the first 429

    def test_free_api_pace_and_per_run_cap(self):
        old = su.VT_MAX_PER_RUN
        su.VT_MAX_PER_RUN = 3
        try:
            for i in range(5):
                self.put(png_bytes(color=(i, 7, 7)), stem=self.uid(i))
            self.fake({})
            counts = self.run_process()
        finally:
            su.VT_MAX_PER_RUN = old
        self.assertEqual(counts["clean"], 5)
        self.assertEqual(len(self.calls), 3)  # capped
        self.assertEqual(self.sleeps, [su.VT_INTERVAL, su.VT_INTERVAL])  # 4 lookups/minute

    def test_only_the_hash_is_sent(self):
        captured = {}

        class Resp(io.BytesIO):
            def __enter__(self):
                return self
            def __exit__(self, *a):
                return False

        def fake_urlopen(req, timeout=None):
            captured["url"], captured["data"], captured["method"] = req.full_url, req.data, req.get_method()
            captured["headers"] = dict(req.header_items())
            return Resp(b'{"data": {"attributes": {"last_analysis_stats": {"malicious": 0}}}}')

        import urllib.request
        orig = urllib.request.urlopen
        urllib.request.urlopen = fake_urlopen
        try:
            sha = hashlib.sha256(b"whatever").hexdigest()
            su._vt_get(sha, "secret-key")
        finally:
            urllib.request.urlopen = orig
        self.assertEqual(captured["url"], "https://www.virustotal.com/api/v3/files/" + sha)
        self.assertEqual((captured["method"], captured["data"]), ("GET", None))  # no file body
        self.assertEqual(captured["headers"].get("X-apikey"), "secret-key")

    def test_silent_with_virustotal_enabled(self):
        import contextlib
        data = png_bytes()
        self.put(data)
        self.fake({hashlib.sha256(data).hexdigest(): self.stats(9)})
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            self.run_process()
        self.assertEqual((out.getvalue(), err.getvalue()), ("", ""))


@unittest.skipUnless(shutil.which("clamscan"), "clamscan not installed")
class RealClam(unittest.TestCase):
    def test_runs_and_reports_something_sensible(self):
        verdict = su.scan(png_bytes(), "clamscan")
        # with a signature DB: clean. Without one clamscan errors -> we must fail closed.
        self.assertIn(verdict, ("clean", "error"))
        # the standard EICAR test string, split so antivirus doesn't flag this file
        eicar = b"X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + b"EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*"
        if verdict == "clean":  # a working scanner must catch it
            self.assertEqual(su.scan(eicar, "clamscan"), "infected")
        else:
            self.assertEqual(su.scan(eicar, "clamscan"), "error")


if __name__ == "__main__":
    unittest.main()
