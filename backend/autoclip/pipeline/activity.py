"""Weak activity cues from the existing preparation artifacts, not event labels."""

from __future__ import annotations

import logging
import wave
from bisect import bisect_left
from collections import deque
from dataclasses import dataclass
from pathlib import Path
from statistics import median

from .prepare import THUMBNAIL_INTERVAL_S

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Activity:
    audio: tuple[float, ...] = ()
    visual: tuple[float, ...] = ()

    def cues(self, start: float, end: float) -> list[str]:
        found = []
        for times, label in ((self.audio, "audio surge"), (self.visual, "thumbnail change")):
            index = bisect_left(times, start)
            if index < len(times) and times[index] < end:
                found.append(label)
        return found


def _surges(path: Path):
    import numpy as np

    # Compare half-second RMS against the preceding five seconds. A noise
    # floor avoids rewarding near-silence. Stream the WAV even on long jobs.
    history: deque[float] = deque(maxlen=10)
    with wave.open(str(path), "rb") as wav:
        if wav.getsampwidth() != 2 or wav.getnchannels() != 1:
            return
        rate = wav.getframerate()
        while data := wav.readframes(rate // 2):
            samples = np.frombuffer(data, dtype="<i2").astype(np.float32)
            level = float(np.sqrt(np.mean(samples * samples)))
            if len(history) >= 4 and level > max(1000, 2 * median(history)):
                yield (wav.tell() - len(samples) / 2) / rate
            history.append(level)


def _changes(directory: Path):
    import cv2
    import numpy as np

    previous = None
    last = -1
    for path in sorted(directory.glob("thumb_*.jpg")):
        suffix = path.stem.removeprefix("thumb_")
        if not suffix.isdecimal():
            continue
        index = int(suffix)
        data = np.frombuffer(path.read_bytes(), dtype=np.uint8)
        try:
            frame = cv2.imdecode(data, cv2.IMREAD_COLOR) if data.size else None
            if frame is None:
                continue
            small = cv2.resize(frame, (16, 9), interpolation=cv2.INTER_AREA)
        except cv2.error:
            continue
        if last == index - 1 and previous is not None and cv2.absdiff(previous, small).mean() > 45:
            yield (index - 1) * THUMBNAIL_INTERVAL_S
        previous, last = small, index


def measure(audio: Path | None, thumbnails: Path | None) -> Activity:
    """Missing or unusable optional cues must not invalidate transcript selection."""
    peaks = changes = ()
    if audio and audio.is_file():
        try:
            peaks = tuple(_surges(audio))
        except (OSError, EOFError, wave.Error):
            log.warning("Could not measure gaming audio peaks.", exc_info=True)
    if thumbnails and thumbnails.is_dir():
        try:
            changes = tuple(_changes(thumbnails))
        except (ImportError, OSError, RuntimeError):
            log.warning("Could not measure gaming thumbnail changes.", exc_info=True)
    return Activity(peaks, changes)
