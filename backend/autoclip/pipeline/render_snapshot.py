"""Frozen render inputs, independent of later edits, settings or transcript files."""

from __future__ import annotations

from dataclasses import asdict
from pathlib import Path
from types import SimpleNamespace

from ..config import ExportSettings
from . import cache, export
from .captions import CaptionStyle, get_style
from .reframe import ReframeConfig, build_crop_path
from .reframe.croppath import CropPath, centre_crop
from .transcript import Transcript, Word


def capture(
    *,
    clip,
    source,
    edit,
    transcript: Transcript,
    campaign,
    settings: ExportSettings,
    ratio: str,
    style: str,
    centre_only: bool,
    cached_crop: Path | None = None,
) -> dict:
    aspect = tuple(int(part) for part in ratio.split(":"))
    config = ReframeConfig(aspect_w=aspect[0], aspect_h=aspect[1], centre_only=centre_only)
    source_identity = cache.source_key(source)
    crop = None
    if cached_crop and cached_crop.exists():
        key = cache.crop_key(source_identity, transcript, config, clip.start_s, clip.end_s)
        try:
            path = CropPath.load(cached_crop)
            if path.matches(clip.start_s, clip.end_s, ratio) and cache.matches(cached_crop, key):
                crop = path.to_dict()
        except (OSError, ValueError, KeyError, TypeError):
            pass
    words = (
        edit.edited_words
        if edit and edit.edited_words is not None
        else [asdict(word) for word in transcript.slice(clip.start_word, clip.end_word)]
    )
    return {
        "version": 1,
        "clip": asdict(clip),
        "source": asdict(source),
        "source_identity": source_identity,
        "transcript": transcript.to_dict(),
        "words": words,
        "words_are_edited": bool(edit and edit.edited_words is not None),
        "style": asdict(get_style(style)),
        "ratio": ratio,
        "layout": edit.layout if edit else None,
        "reframe": asdict(config),
        "crop_path": crop,
        "settings": settings.model_dump(),
        "campaign": campaign,
    }


def prepare(snapshot: dict, destination: Path, work_dir: Path, cancelled=lambda: False):
    source = SimpleNamespace(**snapshot["source"])
    if cache.source_key(source) != snapshot["source_identity"]:
        raise export.ExportError(
            "Source media changed since this export was queued. Queue a new export."
        )
    clip = SimpleNamespace(**snapshot["clip"])
    saved_crop = work_dir / "crop.json"
    if snapshot["layout"] or not source.has_video:
        path = centre_crop(
            source.width or 1920,
            source.height or 1080,
            clip.end_s - clip.start_s,
            aspect_w=export.RATIOS[snapshot["ratio"]][0],
            aspect_h=export.RATIOS[snapshot["ratio"]][1],
        )
    elif snapshot["crop_path"]:
        path = CropPath.from_dict(snapshot["crop_path"])
    elif saved_crop.exists():
        path = CropPath.load(saved_crop)
    else:
        path = build_crop_path(
            Path(source.path),
            start_s=clip.start_s,
            end_s=clip.end_s,
            transcript=Transcript.from_dict(snapshot["transcript"]),
            config=ReframeConfig(**snapshot["reframe"]),
            cancelled=cancelled,
        )
        path.source_start_s, path.source_end_s, path.ratio = (
            clip.start_s,
            clip.end_s,
            snapshot["ratio"],
        )
        work_dir.mkdir(parents=True, exist_ok=True)
        path.save(saved_crop)
    edit = SimpleNamespace(
        layout=snapshot["layout"],
        edited_words=snapshot["words"] if snapshot["words_are_edited"] else None,
    )
    return export.make_request(
        clip=clip,
        source=source,
        destination=destination,
        crop_path=path,
        words=[Word(**word) for word in snapshot["words"]],
        style=CaptionStyle(**snapshot["style"]),
        ratio=snapshot["ratio"],
        edit=edit,
    )
