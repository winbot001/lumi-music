# SPDX-License-Identifier: MIT
"""Isolated local PCM worker. The parent owns all playback, never this process."""
from __future__ import annotations

import base64
import json
import os
import queue
import re
import sys
import threading
import time
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(ENGINE_DIR))

MAX_LINE = 8192
MAX_CHARS = 640
MAX_CHUNKS = 48
FRAME_BYTES = 4410  # 100 ms of 16-bit mono audio
RATE = 22050
VOICE_IDS = ("中文女", "中文男")


def send(ticket, **values):
    line = json.dumps({"id":ticket, **values}, separators=(',', ':'), ensure_ascii=True)
    sys.stdout.buffer.write(line.encode("ascii") + b"\n")
    sys.stdout.buffer.flush()


def read_request(raw):
    msg = json.loads(raw)
    if not isinstance(msg, dict):
        raise ValueError("bad-request")
    ticket = msg.get("id")
    if not ((isinstance(ticket, str) and 0 < len(ticket) <= 96 and ticket.isascii()
             and ticket.isprintable()) or (type(ticket) is int and 0 <= ticket < 2**53)):
        raise ValueError("bad-id")
    return ticket, msg


def units(text):
    if not isinstance(text,str) or not text.strip() or len(text)>MAX_CHARS:
        raise ValueError("invalid-text")
    if re.search(r'[\x00-\x08\x0b-\x1f\ud800-\udfff]', text):
        raise ValueError("invalid-text")
    # Keep text literal. In particular, no prompt strings or SSML processing.
    rest = re.sub(r'\s+', ' ', text.strip()).replace('…', '。')
    result = []
    while rest:
        limit = 15 if not result else 28
        window = rest[:limit]
        hard = re.search(r'[。！？!?；;](?:[”」’])?', window)
        if hard:
            offset = hard.end()
        elif len(rest) <= limit:
            offset = len(rest)
        else:
            stops = [i.end() for i in re.finditer(r'[，,、:：\s]', window) if i.end() >= 5]
            offset = stops[-1] if stops else limit
        piece = rest[:offset].strip()
        rest = rest[offset:].lstrip()
        if not re.search(r'[\w\u3400-\u9fff]', piece):
            continue
        if not re.search(r'[。！？!?，,；;：:.\u201d]$', piece):
            piece += '，' if rest else '。'
        result.append(piece)
        if len(result)>MAX_CHUNKS:
            raise ValueError("too-many-chunks")
    if not result:
        raise ValueError("invalid-text")
    return result


def load_model():
    import torch
    from cosy_sft import CosySFT
    torch.set_num_threads(min(os.cpu_count() or 1, 4))
    torch.set_num_interop_threads(1)
    return CosySFT()


class Synth:
    def __init__(self, loader=load_model, sink=send):
        self.loader = loader
        self.model = None
        self.sink = sink
        self.lock = threading.Lock()
        self.active = {}
        self.tasks = queue.Queue(maxsize=4)

    def submit(self, raw):
        ticket, data = read_request(raw)
        with self.lock:
            if data.get("cancel") is True:
                flag = self.active.get(ticket)
                if flag:
                    flag.set()
                return
            if ticket in self.active:
                return
            if set(data) - {'id','text','voice'} or data.get('voice') not in VOICE_IDS:
                self.sink(ticket, error="invalid-voice")
                return
            try:
                parts = units(data.get('text'))
            except ValueError as exc:
                self.sink(ticket, error=str(exc))
                return
            flag = threading.Event()
            try:
                self.tasks.put_nowait((ticket, data['voice'], parts, flag))
            except queue.Full:
                self.sink(ticket, error="busy")
                return
            self.active[ticket] = flag

    def run(self):
        while True:
            req = self.tasks.get()
            if req is None:
                break
            ticket, voice, parts, flag = req
            deadline = time.monotonic() + 144
            def check():
                if flag.is_set():
                    raise InterruptedError()
                if time.monotonic() > deadline:
                    raise TimeoutError()
            error = None
            try:
                check()
                if self.model is None:
                    self.model = self.loader()
                for part in parts:
                    check()
                    pcm = self.model.speak(part, voice, check)
                    if not pcm or len(pcm) % 2:
                        raise ValueError()
                    for i in range(0, len(pcm), FRAME_BYTES):
                        check()
                        payload = base64.b64encode(pcm[i:i+FRAME_BYTES]).decode('ascii')
                        self.sink(ticket, pcm=payload, rate=RATE)
            except InterruptedError:
                error = "cancelled"
            except TimeoutError:
                error = "timeout"
            except (FileNotFoundError, ModuleNotFoundError):
                error = "missing-assets"
            except Exception:
                error = "synthesis-failed"
            finally:
                with self.lock:
                    self.active.pop(ticket, None)
                    if flag.is_set():
                        error = "cancelled"
                    self.sink(ticket, **({"error":error} if error else {"done":True}))

    def serve(self, pipe):
        worker = threading.Thread(target=self.run, daemon=True)
        worker.start()
        try:
            for raw in iter(lambda: pipe.readline(MAX_LINE+1), b''):
                if len(raw)>MAX_LINE:
                    break
                try:
                    self.submit(raw)
                except (ValueError, TypeError, RecursionError):
                    continue
        finally:
            self.tasks.put(None)
            worker.join()


if __name__ == "__main__":
    # On Windows loading NumPy's native extension from a thread while another
    # blocks in stdin.readline() can hang until EOF. Import first, before the
    # reader starts. Checkpoint loading stays lazy and cancellable by the host.
    try:
        import torch
    except (ImportError, OSError):
        def unavailable():
            raise ModuleNotFoundError()
        worker = Synth(loader=unavailable)
    else:
        worker = Synth()
    worker.serve(sys.stdin.buffer)

