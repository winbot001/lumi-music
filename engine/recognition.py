# SPDX-License-Identifier: MIT
"""Lumi's offline input engine. No input device or network is opened by this module."""
from __future__ import annotations

import re
from pathlib import Path

import numpy as np
import sherpa_onnx as sherpa

RATE = 16_000
WINDOW = 512
LIMIT = 30 * RATE
WAKE = "你好露米"


def samples(data: bytes) -> np.ndarray:
    """Turn little-endian mono PCM16 into an owned array for the current call."""
    if not isinstance(data, (bytes, bytearray, memoryview)) or not data or len(data) % 2:
        raise ValueError("Expected a nonempty PCM16 block")
    if len(data) > 2 * LIMIT:
        raise ValueError("PCM16 block too large")
    return np.frombuffer(data, dtype="<i2").astype(np.float32) * np.float32(1 / 32768)


class Recognizer:
    """One capture per process. Call reset() on cancel or before changing modes."""

    def __init__(self, models_dir):
        self.root = Path(models_dir).resolve()
        self._asr = self._vad = self._spotter = None
        self._wave = None
        self.reset()

    def boot(self):
        if self._asr is not None:
            return
        root = self.root
        paths = ["sensevoice/model.int8.onnx", "sensevoice/tokens.txt",
                 "silero/silero_vad.onnx", "kws/encoder.int8.onnx",
                 "kws/decoder.int8.onnx", "kws/joiner.int8.onnx",
                 "kws/tokens.txt", "kws/keywords.txt"]
        for path in paths:
            part = root / path
            if not part.is_file() or not part.stat().st_size:
                raise FileNotFoundError("Missing voice asset: " + path)
        # Check the fixed wake phrase before calling native code with the phonemes.
        tokens = {row.split()[0] for row in
                  (root / "kws/tokens.txt").read_text("utf-8").splitlines() if row.strip()}
        phrase = (root / "kws/keywords.txt").read_text("utf-8").strip().split()
        if not phrase or phrase[-1] != "@" + WAKE or not set(phrase[:-1]) <= tokens:
            raise ValueError("Invalid wake word tokens")
        config = sherpa.VadModelConfig()
        config.silero_vad.model = str(root / "silero/silero_vad.onnx")
        config.silero_vad.window_size = WINDOW
        config.silero_vad.threshold = 0.5
        config.silero_vad.min_speech_duration = 0.16
        config.silero_vad.min_silence_duration = 0.85
        config.silero_vad.max_speech_duration = 30.0
        config.sample_rate = RATE
        config.num_threads = 1
        config.provider = "cpu"
        if not config.validate():
            raise ValueError("Invalid Silero configuration")
        detector = sherpa.VoiceActivityDetector(config, buffer_size_in_seconds=32)
        spotter = sherpa.KeywordSpotter(
            tokens=str(root / "kws/tokens.txt"),
            encoder=str(root / "kws/encoder.int8.onnx"),
            decoder=str(root / "kws/decoder.int8.onnx"),
            joiner=str(root / "kws/joiner.int8.onnx"),
            keywords_file=str(root / "kws/keywords.txt"),
            num_threads=1, provider="cpu", keywords_score=1.0,
            keywords_threshold=0.25, num_trailing_blanks=1,
        )
        decoder = sherpa.OfflineRecognizer.from_sense_voice(
            model=str(root / "sensevoice/model.int8.onnx"),
            tokens=str(root / "sensevoice/tokens.txt"),
            language="zh", provider="cpu", num_threads=2, use_itn=True,
        )
        self._vad, self._spotter, self._asr = detector, spotter, decoder

    def reset(self):
        self._listener = None
        if self._wave is not None:
            self._wave[:self._size].fill(0)
        self._wave = None
        self._size = self._cursor = 0
        self._heard = self._ended = False
        self._next_partial = int(0.85 * RATE)
        self._last_partial = ""
        if self._vad is not None:
            self._vad.reset()

    def begin(self):
        self.boot()
        self.reset()
        self._wave = np.empty(LIMIT, dtype=np.float32)

    def listen(self, pcm16_bytes: bytes) -> str:
        if self._wave is not None:
            raise RuntimeError("Wake listening cannot run during dictation")
        self.boot()
        if self._listener is None:
            self._listener = self._spotter.create_stream()
        stream = self._listener
        stream.accept_waveform(RATE, samples(pcm16_bytes))
        while self._spotter.is_ready(stream):
            self._spotter.decode_stream(stream)
            if self._spotter.get_result(stream) == WAKE:
                self._listener = None
                return WAKE
        return ""

    def _transcribe(self) -> str:
        # SenseVoiceSmall is non-streaming. Re-decode bounded prefixes for display.
        # Never send a partial to the command router.
        if not self._heard or self._size < WINDOW:
            return ""
        stream = self._asr.create_stream()
        stream.accept_waveform(RATE, self._wave[:self._size])
        self._asr.decode_stream(stream)
        text = re.sub(r"<\|[^|]{0,48}\|>", "", stream.result.text)
        return " ".join(text.split())[:220]

    def _check_window(self, block):
        self._vad.accept_waveform(block)
        if self._vad.is_speech_detected():
            self._heard = True
        if not self._vad.empty():
            self._heard = self._ended = True
            self._vad.pop()

    def feed(self, pcm16_bytes: bytes) -> dict:
        if self._wave is None:
            raise RuntimeError("Call begin() to start a capture")
        if self._ended:
            return {"speech": self._heard, "ended": True}
        chunk = samples(pcm16_bytes)[:LIMIT - self._size]
        end = self._size + len(chunk)
        self._wave[self._size:end] = chunk
        self._size = end
        # Keep every short suffix for the next call. IPC block sizes need not
        # be multiples of Silero's 512 sample window.
        while self._cursor + WINDOW <= end and not self._ended:
            stop = self._cursor + WINDOW
            self._check_window(self._wave[self._cursor:stop])
            self._cursor = stop
        self._ended |= end >= LIMIT
        status = {"speech": self._heard, "ended": self._ended}
        if self._heard and not self._ended and end >= self._next_partial:
            self._next_partial = end + max(RATE, end // 4)
            partial = self._transcribe()
            if partial and partial != self._last_partial:
                status["partial"] = self._last_partial = partial
        return status

    def finish(self) -> str:
        if self._wave is None:
            return ""
        try:
            # On manual stop feed a final short window to VAD only, without
            # padding or otherwise changing the audio submitted to ASR.
            if not self._ended and self._cursor < self._size:
                suffix = self._wave[self._cursor:self._size]
                self._check_window(np.pad(suffix, (0, WINDOW - len(suffix))))
            if not self._heard and self._size >= RATE // 5:
                for _ in range(3):
                    self._check_window(np.zeros(WINDOW, dtype=np.float32))
                    if self._heard:
                        break
            return self._transcribe()
        finally:
            self.reset()
