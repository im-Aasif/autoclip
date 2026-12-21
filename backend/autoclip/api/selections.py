"""User-controlled selections: cached-transcript regeneration and manual ranges."""

from __future__ import annotations

import asyncio
import hashlib
import json
import math
import shutil
import sqlite3
from dataclasses import asdict

from fastapi import APIRouter, HTTPException, Query
from pydantic import ValidationError

from ..config import Settings
from ..db import store
from ..db.models import Clip, Job, new_id
from ..db.models import Transcript as TranscriptRow
from ..jobs.queue import queue
from ..pipeline import cache
from ..pipeline.resources import request_owned
from ..pipeline.runner import JobWorkspace
from ..pipeline.selection import copy_prepared_inputs, validated_transcript
from ..pipeline.transcript import Transcript
from ..providers import PROVIDERS
from .clips import _clip_out
from .schemas import ClipOut, JobOut, RegenerateIn, TranscriptClipIn

router = APIRouter(prefix="/api/jobs", tags=["selections"])


async def _job_source(job_id):
    job = await asyncio.to_thread(store.get_job, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    if job.status in ("running", "queued"):
        raise HTTPException(
            status_code=409, detail="Wait for processing to stop before creating clips."
        )
    source = await asyncio.to_thread(store.get_source, job.source_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Source not found.")
    return job, source


def _transcript(job_id):
    target = JobWorkspace(job_id).transcript
    if not target.is_file():
        raise HTTPException(status_code=404, detail="No cached transcript yet.")
    try:
        raw = target.read_bytes()
        return Transcript.from_dict(json.loads(raw)), hashlib.sha256(raw).hexdigest()
    except (OSError, ValueError, TypeError, KeyError) as exc:
        raise HTTPException(status_code=409, detail="Cached transcript is unreadable.") from exc


@router.get("/{job_id}/transcript")
async def job_transcript(
    job_id: str, offset: int = Query(default=0, ge=0), limit: int = Query(default=150, ge=1, le=200)
):
    job, _ = await _job_source(job_id)
    transcript, revision = await asyncio.to_thread(_transcript, job_id)
    settings = Settings.model_validate(job.settings) if job.settings else Settings()
    return {
        "revision": revision,
        "total": len(transcript.words),
        "offset": offset,
        "min_duration_s": settings.clips.min_duration_s,
        "max_duration_s": settings.clips.max_duration_s,
        "words": [
            {"index": i, **asdict(word)}
            for i, word in enumerate(transcript.words[offset : offset + limit], start=offset)
        ],
    }


def _range(job, source, payload):
    transcript, revision = _transcript(job.id)
    if revision != payload.transcript_revision:
        raise HTTPException(
            status_code=409, detail="Transcript changed. Reload before selecting words."
        )
    first, last = payload.start_word, payload.end_word
    if last < first or last >= len(transcript.words):
        raise HTTPException(status_code=400, detail="Choose a valid inclusive word range.")
    words = transcript.words[first : last + 1]
    start, end = words[0].start, words[-1].end
    settings = Settings.model_validate(job.settings) if job.settings else Settings()
    if not (math.isfinite(start) and math.isfinite(end) and 0 <= start < end <= source.duration_s):
        raise HTTPException(
            status_code=400, detail="Selected words exceed valid source boundaries."
        )
    if not settings.clips.min_duration_s <= end - start <= settings.clips.max_duration_s:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Selected range must be {settings.clips.min_duration_s:g}–"
                f"{settings.clips.max_duration_s:g} seconds under this job's saved limits."
            ),
        )
    return transcript, revision, words, start, end


@router.post("/{job_id}/transcript-clips/preview")
async def preview_transcript_clip(job_id: str, payload: TranscriptClipIn):
    job, source = await _job_source(job_id)
    _, revision, words, start, end = await asyncio.to_thread(_range, job, source, payload)
    return {
        "transcript_revision": revision,
        "start_s": start,
        "end_s": end,
        "duration_s": end - start,
        "words": [asdict(word) for word in words],
    }


@router.post("/{job_id}/transcript-clips", response_model=ClipOut, status_code=201)
@request_owned
async def create_transcript_clip(job_id: str, payload: TranscriptClipIn):
    key = f"{job_id}:{payload.request_id}"
    existing = await asyncio.to_thread(store.manual_clip_by_key, key)
    if existing:
        return await asyncio.to_thread(_clip_out, existing)
    job, source = await _job_source(job_id)
    _, revision, words, start, end = await asyncio.to_thread(_range, job, source, payload)
    try:
        _, _, verified = await asyncio.to_thread(
            validated_transcript, job, source, JobWorkspace(job_id).root
        )
        if verified != revision:
            raise ValueError("Transcript changed during selection. Reload and try again.")
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    clip = Clip(
        id=new_id(),
        job_id=job_id,
        start_s=start,
        end_s=end,
        start_word=payload.start_word,
        end_word=payload.end_word,
        title=payload.title.strip() or " ".join(w.text for w in words[:12]),
        reason=f"Manually selected transcript words {payload.start_word}–{payload.end_word}.",
        origin="manual",
        visual_review_required=bool(job.campaign),
    )
    try:
        result = await asyncio.to_thread(store.append_manual_clip, clip, key)
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return await asyncio.to_thread(_clip_out, result)


def _regenerate(job, source, payload):
    key = f"{job.id}:{payload.request_id}"
    existing = store.job_by_regeneration_key(key)
    if existing:
        return existing
    settings_data = (job.settings or Settings().model_dump()).copy()
    settings_data["clips"] = {
        **settings_data.get("clips", {}),
        **payload.model_dump(
            exclude_none=True, include={"profile", "min_duration_s", "max_duration_s", "max_clips"}
        ),
    }
    if payload.provider or job.provider:
        settings_data["active_provider"] = payload.provider or job.provider
    settings = Settings.model_validate(settings_data)
    if settings.active_provider not in PROVIDERS:
        raise ValueError("Unknown AI provider.")
    original = JobWorkspace(job.id)
    transcript, identity, _ = validated_transcript(job, source, original.root)
    child = Job(
        id=new_id(),
        source_id=source.id,
        parent_job_id=job.id,
        provider=settings.active_provider,
        settings=settings.model_dump(mode="json"),
        campaign=job.campaign,
        regeneration_key=key,
    )
    workspace = JobWorkspace(child.id)
    try:
        transcript.save(workspace.transcript)
        copy_prepared_inputs(original.root, workspace.root)
        child.input_snapshot = {
            "source_identity": identity,
            "transcript_revision": cache.file_digest(workspace.transcript),
        }
        try:
            store.create_job(child)
        except sqlite3.IntegrityError:
            existing = store.job_by_regeneration_key(key)
            if existing is None:
                raise
            shutil.rmtree(workspace.root)
            return existing
    except Exception:
        shutil.rmtree(workspace.root, ignore_errors=True)
        raise
    store.upsert_transcript(
        TranscriptRow(
            job_id=child.id,
            json_path=str(workspace.transcript),
            language=transcript.language,
            model=transcript.model,
            source=transcript.source,
            word_count=len(transcript.words),
            has_diarization=transcript.has_diarization,
        )
    )
    return child


@router.post("/{job_id}/regenerate", response_model=JobOut, status_code=201)
@request_owned
async def regenerate_selection(job_id: str, payload: RegenerateIn):
    existing = await asyncio.to_thread(
        store.job_by_regeneration_key, f"{job_id}:{payload.request_id}"
    )
    if existing:
        source = await asyncio.to_thread(store.get_source, existing.source_id)
        queue.notify()
        return JobOut.of(existing, source)
    job, source = await _job_source(job_id)
    try:
        child = await asyncio.to_thread(_regenerate, job, source, payload)
    except ValidationError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except (ValueError, OSError) as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    queue.notify()
    return JobOut.of(child, source)
