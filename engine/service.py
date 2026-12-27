# SPDX-License-Identifier: MIT
"""Local speech pipe. A single main process grants and revokes one capture at a time."""
import base64
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))


def emit(ticket, kind, **data):
    print(json.dumps(dict(id=ticket, kind=kind, **data), ensure_ascii=True), flush=True)


def process(engine, lines, send=emit):
    active = None
    mode = None
    frames = 0
    last_speech = -1
    for line in lines:
        if len(line) > 20000:
            break
        try:
            data = json.loads(line)
            ticket = data["id"]
            if not isinstance(ticket, str) or not 1 <= len(ticket) <= 64:
                continue
            cmd = data["cmd"]
            if cmd == "close":
                break
            if cmd in ("begin", "wake"):
                engine.reset()
                active, mode, frames, last_speech = ticket, cmd, 0, -1
                if mode == "begin":
                    engine.begin()
                send(ticket, "ready", mode=mode)
                continue
            if ticket != active:
                continue
            if cmd == "cancel":
                engine.reset()
                active = None
                continue
            if cmd == "pcm":
                samples = base64.b64decode(data["pcm"], validate=True)
                if not 0 < len(samples) <= 8192 or len(samples) % 2:
                    raise ValueError()
                if mode == "wake":
                    if engine.listen(samples):
                        engine.reset()
                        engine.begin()
                        mode, frames = "begin", 0
                        send(ticket, "awake")
                    continue
                frames += len(samples) // 2
                status = engine.feed(samples)
                if status.get("partial"):
                    send(ticket, "partial", text=status["partial"][:220])
                if status.get("speech") and last_speech < 0:
                    last_speech = frames
                    send(ticket, "speech")
                if last_speech < 0 and frames >= 7 * 16000:
                    send(ticket, "empty")
                    engine.reset()
                    active = None
                    continue
                if not status.get("ended") and frames < 30 * 16000:
                    continue
                cmd = "finish"
            if cmd == "finish" and mode == "begin":
                send(ticket, "decoding")
                text = engine.finish().strip()[:220] if frames else ""
                send(ticket, "final" if text else "empty", text=text)
                active = None
                engine.reset()
        except Exception:
            if active:
                send(active, "error")
            active = None
            engine.reset()


def main():
    from recognition import Recognizer
    engine = Recognizer(ROOT / "models")
    engine.boot()
    process(engine, iter(lambda: sys.stdin.buffer.readline(20001), b""))


if __name__ == "__main__":
    main()
