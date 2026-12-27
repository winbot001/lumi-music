# SPDX-License-Identifier: MIT
"""Offline, no microphone. Optional fixtures come from tools/recognition-test.ps1."""
import base64
import json
import os
from pathlib import Path
import re
import tempfile
import unittest
import wave

import numpy as np

from recognition import LIMIT, RATE, WAKE, Recognizer, samples

ROOT = Path(__file__).resolve().parents[1]
AUDIO = os.environ.get("LUMI_ASR_FIXTURES")


def fixture(name):
    with wave.open(str(Path(AUDIO) / (name + ".wav")), "rb") as inp:
        assert (inp.getnchannels(), inp.getsampwidth(), inp.getframerate()) == (1, 2, RATE)
        return inp.readframes(inp.getnframes())


def split(pcm, size=1920):
    yield from (pcm[i:i + size] for i in range(0, len(pcm), size))


def words(text):
    return re.sub(r"[\s。！？、，!?.,]", "", text)


class Recognition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.engine = Recognizer(ROOT / "models")
        cls.engine.boot()

    def setUp(self):
        self.engine.reset()

    def test_signed_little_endian(self):
        x = samples(b"\x00\x80\x00\x00\xff\x7f")
        self.assertEqual(x.dtype, np.float32)
        self.assertEqual(x.tolist(), [-1.0, 0.0, 32767 / 32768])
        for invalid in [b"", b"\x00", 4, b"\x00" * (LIMIT * 2 + 2)]:
            with self.assertRaises(ValueError):
                samples(invalid)

    def test_missing_pack(self):
        with tempfile.TemporaryDirectory() as empty:
            with self.assertRaises(FileNotFoundError):
                Recognizer(empty).boot()

    def test_silence_does_not_wake(self):
        for block in split(bytes(RATE * 2 * 4)):
            self.assertFalse(self.engine.listen(block))

    def test_reset_cancels_and_bounds_storage(self):
        r = self.engine
        r.begin()
        self.assertFalse(r.feed(bytes(1920))["ended"])
        with self.assertRaises(RuntimeError):
            r.listen(bytes(1920))
        r.reset()
        self.assertEqual(r.finish(), "")
        with self.assertRaises(RuntimeError):
            r.feed(bytes(1920))
        r.begin()
        output = r.feed(bytes(2 * LIMIT))
        self.assertEqual(output, {"speech": False, "ended": True})
        self.assertEqual(r.finish(), "")

    @unittest.skipUnless(AUDIO, "Use tools/recognition-test.ps1 for synthesized PCM")
    def test_open_vocabulary_wake_and_negatives(self):
        for name in ["wake", "wake2", "combo", "negative", "next", "test", "pause"]:
            with self.subTest(name=name):
                self.engine.reset()
                hit = next((hit for block in split(fixture(name) + bytes(32_000))
                            if (hit := self.engine.listen(block))), "")
                self.assertEqual(hit, WAKE if name in ["wake", "wake2", "combo"] else "")

    @unittest.skipUnless(AUDIO, "Use tools/recognition-test.ps1 for synthesized PCM")
    def test_vad_partial_then_final(self):
        for name, expected in [("pause", "暂停播放"), ("next", "下一首"),
                               ("test", "今天晚上我想听一些轻松的音乐")]:
            with self.subTest(name=name):
                r = self.engine
                r.begin()
                partials = []
                for block in split(fixture(name) + bytes(RATE * 3), 1834):
                    status = r.feed(block)
                    if status.get("partial"):
                        partials.append(status["partial"])
                    if status["ended"]:
                        break
                self.assertTrue(status["ended"] and status["speech"])
                if name == "test":
                    self.assertGreaterEqual(len(partials), 2)
                self.assertEqual(words(r.finish()), expected)
                self.assertEqual(r.finish(), "")

    @unittest.skipUnless(AUDIO, "Use tools/recognition-test.ps1 for synthesized PCM")
    def test_manual_finish_and_cancel(self):
        r = self.engine
        r.begin()
        for block in split(fixture("pause")):
            r.feed(block)
        r.reset()
        self.assertEqual(r.finish(), "")
        r.begin()
        for block in split(fixture("next")):
            r.feed(block)
        self.assertEqual(words(r.finish()), "下一首")

    @unittest.skipUnless(AUDIO, "Use tools/recognition-test.ps1 for synthesized PCM")
    def test_wake_then_command_through_service(self):
        from service import process
        def line(cmd, **data):
            return json.dumps(dict(id="isolated", cmd=cmd, **data)).encode()
        def lines():
            yield line("wake")
            for block in split(fixture("combo") + bytes(RATE * 3)):
                yield line("pcm", pcm=base64.b64encode(block).decode())
            yield line("close")
        seen = []
        process(self.engine, lines(), lambda ticket, kind, **kw: seen.append((kind, kw)))
        events = [e for e, _ in seen]
        self.assertEqual(events[:2], ["ready", "awake"])
        self.assertIn("speech", events)
        self.assertEqual(events[-2:], ["decoding", "final"])
        self.assertEqual(words(seen[-1][-1]["text"]), "暂停播放")


if __name__ == "__main__":
    unittest.main(verbosity=2)
