"""Durable export enqueue, observation and recovery controls."""

import asyncio

from fastapi import APIRouter, HTTPException

from ..config import load as load_settings
from ..db import export_tasks as tasks
from ..db import store
from ..db.models import new_id
from ..jobs.exports import queue
from ..pipeline import render_snapshot
from ..pipeline.resources import clip_serialized
from ..pipeline.runner import JobWorkspace
from .clips import _ensure_editable, _load_transcript
from .schemas import ExportOut, ExportTaskIn, ExportTaskOut

router = APIRouter(prefix="/api", tags=["exports"])


def _out(task):
    snapshot = task["snapshot"]
    record = store.get_export(task["export_id"]) if task["export_id"] else None
    return ExportTaskOut(
        **{
            key: task[key]
            for key in (
                "id",
                "job_id",
                "clip_id",
                "status",
                "progress",
                "stage",
                "error",
                "cancel_requested",
                "attempts",
                "created_at",
                "updated_at",
            )
        },
        title=snapshot["clip"]["title"],
        clip_revision=snapshot["clip"]["revision"],
        ratio=snapshot["ratio"],
        style=snapshot["style"]["key"],
        record=ExportOut.of(record) if record else None,
    )


async def _get(task_id):
    task = await asyncio.to_thread(tasks.get, task_id)
    if task is None:
        raise HTTPException(status_code=404, detail="Export task not found.")
    return task


@router.post("/clips/{clip_id}/export-tasks", response_model=ExportTaskOut, status_code=202)
@clip_serialized
async def enqueue_export(clip_id: str, payload: ExportTaskIn):
    key = f"{clip_id}:{payload.request_id}" if payload.request_id else None
    if key:
        existing = await asyncio.to_thread(tasks.by_request, key)
        if existing:
            return await asyncio.to_thread(_out, existing)
    clip = await asyncio.to_thread(store.get_clip, clip_id)
    if clip is None:
        raise HTTPException(status_code=404, detail="Clip not found.")
    await _ensure_editable(clip)
    job = await asyncio.to_thread(store.get_job, clip.job_id)
    source = await asyncio.to_thread(store.get_source, job.source_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Source not found.")
    edit = await asyncio.to_thread(store.get_clip_edit, clip_id)
    if edit and edit.layout and payload.ratio != "9:16":
        raise HTTPException(status_code=400, detail="Split layout requires 9:16 output.")
    transcript = await asyncio.to_thread(_load_transcript, clip.job_id)
    settings = load_settings().export
    if payload.write_srt is not None:
        settings.write_srt = payload.write_srt
    try:
        snapshot = await asyncio.to_thread(
            render_snapshot.capture,
            clip=clip,
            source=source,
            edit=edit,
            transcript=transcript,
            campaign=job.campaign,
            settings=settings,
            ratio=payload.ratio,
            style=payload.style,
            centre_only=bool(job.settings.get("export", {}).get("centre_crop", False)),
            cached_crop=JobWorkspace(clip.job_id).crop_path(clip.id),
        )
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail="Source media not found.") from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    task = await asyncio.to_thread(tasks.enqueue, new_id(), clip.id, clip.job_id, snapshot, key)
    queue.notify()
    return await asyncio.to_thread(_out, task)


@router.get("/jobs/{job_id}/export-tasks", response_model=list[ExportTaskOut])
async def list_export_tasks(job_id: str):
    if await asyncio.to_thread(store.get_job, job_id) is None:
        raise HTTPException(status_code=404, detail="Job not found.")
    return [
        await asyncio.to_thread(_out, task)
        for task in await asyncio.to_thread(tasks.list_for_job, job_id)
    ]


@router.get("/export-tasks/{task_id}", response_model=ExportTaskOut)
async def get_export_task(task_id: str):
    return await asyncio.to_thread(_out, await _get(task_id))


@router.post("/export-tasks/{task_id}/cancel", response_model=ExportTaskOut)
async def cancel_export_task(task_id: str):
    await _get(task_id)
    await asyncio.to_thread(tasks.cancel, task_id)
    return await get_export_task(task_id)


@router.post("/export-tasks/{task_id}/retry", response_model=ExportTaskOut, status_code=202)
async def retry_export_task(task_id: str):
    task = await _get(task_id)
    if task["status"] == "done":
        raise HTTPException(
            status_code=409, detail="This export is complete. Queue a new export instead."
        )
    await asyncio.to_thread(tasks.retry, task_id)
    queue.notify()
    return await get_export_task(task_id)
