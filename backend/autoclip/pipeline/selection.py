"""Validated transcript reuse for new, non-destructive selections."""

from __future__ import annotations

import shutil
from pathlib import Path

from ..config import Settings
from . import cache
from .transcript import Transcript


def validated_transcript(job, source, root: Path):
    """Reject missing/stale caches rather than silently transcribing or using new media."""
    target = root / "transcript.json"
    if not target.is_file():
        raise ValueError(
            "No cached transcript. Finish transcription before creating another selection."
        )
    identity = cache.source_key(source)
    revision = cache.file_digest(target)
    if job.input_snapshot:
        valid = (
            identity == job.input_snapshot["source_identity"]
            and revision == job.input_snapshot["transcript_revision"]
        )
    else:
        audio = root / "audio.wav"
        if not audio.is_file():
            raise ValueError("Transcript provenance is unavailable: prepared audio is missing.")
        settings = Settings.model_validate(job.settings) if job.settings else Settings()
        key = cache.fingerprint(
            ["transcript-v1", identity, cache.file_digest(audio), settings.whisper.model_dump()]
        )
        valid = cache.matches(target, key)
    if not valid:
        raise ValueError("Cached transcript or source changed. Original clips have been preserved.")
    transcript = Transcript.load(target)
    if not transcript.words:
        raise ValueError("The cached transcript contains no words.")
    return transcript, identity, revision


def copy_prepared_inputs(original: Path, destination: Path) -> None:
    """Copies, never links: a retry cannot mutate its parent's working files."""
    for name in ("audio.wav", "silences.json", "thumbnails.json"):
        for path in (original / name, original / (name + ".cache.json")):
            if path.is_file():
                shutil.copy2(path, destination / path.name)
    if (original / "thumbnails").is_dir():
        shutil.copytree(original / "thumbnails", destination / "thumbnails")
