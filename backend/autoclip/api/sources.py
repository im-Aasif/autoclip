"""Source ingestion endpoints."""

from __future__ import annotations

import asyncio
import logging
import shutil
import tempfile
from collections.abc import Callable
from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile

from .. import paths
from ..config import load as load_settings
from ..db import store
from ..db.models import Source
from ..pipeline import ingest
from .schemas import SourceOut, YouTubeIngestIn

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/sources", tags=["sources"])

#: Uploads stream to disk in chunks rather than being buffered whole — source
#: videos routinely exceed available RAM.
UPLOAD_CHUNK = 4 * 1024 * 1024


async def _import_and_register(import_source: Callable[[], Source]) -> Source:
    """Keep the worker alive through registration, even if the request is cancelled."""

    def run() -> Source:
        source = import_source()
        try:
            store.create_source(source)
        except BaseException:
            # Only the newly allocated source directory belongs to this import.
            try:
                shutil.rmtree(paths.source_media_dir(source.id))
            except BaseException:
                log.warning("Could not clean up source %s", source.id, exc_info=True)
            raise
        return source

    task = asyncio.create_task(asyncio.to_thread(run))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        # A thread cannot be stopped by cancelling its awaiter. Join it before
        # the caller cleans up staging, including if cancellation is repeated.
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                continue
            except BaseException:
                break
        if not task.cancelled():
            task.exception()  # Retrieve any worker failure; cancellation wins.
        raise


@router.get("", response_model=list[SourceOut])
async def list_sources(limit: int = 50) -> list[SourceOut]:
    sources = await asyncio.to_thread(store.list_sources, limit)
    return [SourceOut.of(s) for s in sources]


@router.get("/{source_id}", response_model=SourceOut)
async def get_source(source_id: str) -> SourceOut:
    source = await asyncio.to_thread(store.get_source, source_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Source not found.")
    return SourceOut.of(source)


@router.post("/youtube", response_model=SourceOut, status_code=201)
async def ingest_youtube(payload: YouTubeIngestIn) -> SourceOut:
    """Download a YouTube video and register it as a source."""
    if not ingest.is_youtube_url(payload.url):
        raise HTTPException(status_code=400, detail="That is not a YouTube URL.")

    settings = load_settings().ingest
    if payload.cookies_from_browser is not None:
        settings = settings.model_copy(
            update={"cookies_from_browser": payload.cookies_from_browser}
        )

    def import_youtube() -> Source:
        try:
            return ingest.ingest_youtube(payload.url, settings)
        except ingest.IngestError as exc:
            # The content can't be fetched; the hint tells the user what to change.
            raise HTTPException(
                status_code=422, detail={"message": str(exc), "hint": exc.hint}
            ) from exc

    source = await _import_and_register(import_youtube)
    return SourceOut.of(source)


@router.post("/upload", response_model=SourceOut, status_code=201)
async def upload_source(file: UploadFile = File(...)) -> SourceOut:
    """Accept a media upload and register it as a source."""
    original_basename = (file.filename or "upload").replace("\\", "/").rsplit("/", 1)[-1]
    filename = Path(original_basename)
    suffix = filename.suffix.lower()
    if suffix not in ingest.ACCEPTED_SUFFIXES:
        raise HTTPException(
            status_code=415,
            detail={
                "message": f"{suffix or 'This file'} is not a supported format.",
                "hint": f"Accepted: {', '.join(sorted(ingest.ACCEPTED_SUFFIXES))}",
            },
        )

    # Stage to a temp file first so a failed or abandoned upload never leaves a
    # half-written file in the media store.
    staging_path = None
    try:
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as staging:
                staging_path = Path(staging.name)
                while chunk := await file.read(UPLOAD_CHUNK):
                    staging.write(chunk)
        except Exception as exc:
            raise HTTPException(status_code=500, detail="Upload failed.") from exc

        assert staging_path is not None
        staged_file = staging_path

        def import_upload() -> Source:
            try:
                source = ingest.ingest_file(staged_file, move=True, title=filename.stem)
            except ingest.IngestError as exc:
                raise HTTPException(
                    status_code=422, detail={"message": str(exc), "hint": exc.hint}
                ) from exc
            source.filename = original_basename
            return source

        source = await _import_and_register(import_upload)
    finally:
        if staging_path is not None:
            try:
                staging_path.unlink(missing_ok=True)
            except OSError:
                log.warning("Could not remove upload staging file %s", staging_path, exc_info=True)

    return SourceOut.of(source)
