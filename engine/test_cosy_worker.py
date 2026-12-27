# SPDX-License-Identifier: MIT
"""No device access, network services or recorded speech. Run via Python -I -B."""
import base64
import io
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cosy_worker as cw


def msg(ticket=1, text="请播放音乐。", voice="中文女", **extra):
    return (json.dumps(dict(id=ticket, text=text, voice=voice, **extra),
                       ensure_ascii=False) + "\n").encode()


class WorkerTests(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.calls = []
        self.loaded = 0
        self.data = b"\x01\0" * (cw.FRAME_BYTES // 2 + 1)
        self.worker = cw.Synth(self.load, self.store)

    def store(self, ticket, **event):
        self.events.append(dict(id=ticket, **event))

    def load(self):
        self.loaded += 1
        return self

    def speak(self, text, voice, tick):
        self.calls.append((text, voice))
        tick()
        return self.data

    def finish(self):
        self.worker.tasks.put_nowait(None)
        self.worker.run()
        self.assertFalse(self.worker.active)

    def test_id_validation(self):
        for ticket in (True, -1, 2**53, "", "xx\n", "\0", "x"*97, None, {}, []):
            with self.subTest(ticket=ticket), self.assertRaises(ValueError):
                cw.read_request(msg(ticket))
        self.assertEqual(cw.read_request(msg("request-1"))[0], "request-1")

    def test_bounds(self):
        for text in ("", None, True, "  ", "。！", "x"*641, "a\0b", "\ud801", "好。" * 49):
            with self.subTest(text=repr(text)[:12]), self.assertRaises(ValueError):
                cw.units(text)
        self.assertEqual(cw.units("  您好！\n今晚听歌"), ["您好！", "今晚听歌。"])
        self.assertEqual(cw.units("周末愉快。"), ["周末愉快。"])
        chunks = cw.units("歌"*640)
        self.assertLessEqual(len(chunks[0]), 16)
        self.assertTrue(all(len(part) <= 29 for part in chunks))
        self.assertEqual(sum(part.count("歌") for part in chunks), 640)

    def test_no_extra_audio_or_paths(self):
        for raw in (msg(voice="陌生音色"), msg(voice="../voice"),
                    msg(audio="sample"), msg(prompt="x"), msg(path="fake")):
            self.worker.submit(raw)
        self.assertEqual(self.events, [{"id":1, "error":"invalid-voice"}] * 5)
        self.assertFalse(self.worker.active)
        self.assertEqual(self.loaded, 0)

    def test_persistent_stream(self):
        requests = b"\xff\n{}\n[]\n" + msg("a") + msg("b", "你好！再见。", "中文男")
        self.worker.serve(io.BytesIO(requests))
        self.assertEqual(self.loaded, 1)
        self.assertEqual(self.calls, [("请播放音乐。","中文女"),("你好！","中文男"),("再见。","中文男")])
        self.assertEqual([m["id"] for m in self.events if m.get("done")], ["a","b"])
        frames = [e for e in self.events if "pcm" in e]
        self.assertTrue(all(e["rate"] == 22050 for e in frames))
        payload = [base64.b64decode(e["pcm"], validate=True) for e in frames]
        self.assertEqual(list(map(len,payload)), [4410,2]*3)
        self.assertEqual(b"".join(payload), self.data*3)

    def test_oversized_line_stops_before_further_input(self):
        self.worker.serve(io.BytesIO(b"x"*(cw.MAX_LINE+1) + b"\n" + msg()))
        self.assertEqual(self.events, [])
        self.assertEqual(self.loaded, 0)

    def test_duplicate_then_cancel_before_loading(self):
        self.worker.submit(msg("a"))
        self.worker.submit(msg("a"))
        self.worker.submit(b'{"id":"a","cancel":true}')
        self.finish()
        self.assertEqual(self.loaded, 0)
        self.assertEqual(self.events, [{"id":"a", "error":"cancelled"}])

    def test_cancel_during_model_call(self):
        def interrupt(*args):
            self.worker.submit(b'{"id":1,"cancel":true}')
            args[-1]()
            self.fail("Cancellation was not checked")
        self.speak = interrupt
        self.worker.submit(msg())
        self.finish()
        self.assertEqual(self.events, [{"id":1, "error":"cancelled"}])

    def test_queue_bounded(self):
        for i in range(5):
            self.worker.submit(msg(i))
        self.assertEqual(self.events, [{"id":4, "error":"busy"}])
        self.assertEqual(self.worker.tasks.qsize(), 4)

    def test_deadline(self):
        self.worker.submit(msg())
        with patch.object(cw.time, "monotonic", side_effect=[1, 146]):
            self.finish()
        self.assertEqual(self.events, [{"id":1, "error":"timeout"}])

    def test_missing_model_redacts_exception(self):
        def unavailable():
            raise FileNotFoundError("example-private-path")
        self.worker.loader = unavailable
        self.worker.submit(msg())
        self.finish()
        self.assertEqual(self.events, [{"id":1, "error":"missing-assets"}])

    def test_invalid_pcm(self):
        self.data = b"\xff"
        self.worker.submit(msg())
        self.finish()
        self.assertEqual(self.events, [{"id":1, "error":"synthesis-failed"}])


if __name__ == "__main__":
    unittest.main()
