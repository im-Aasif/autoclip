"""Durable render ownership, snapshots, retries, cancellation and restart recovery."""

import asyncio
import threading
from pathlib import Path

import pytest
import test_api as api_fixtures
from autoclip import config
from autoclip.db import export_tasks as tasks
from autoclip.db import store
from autoclip.db.models import Clip, Export, Job
from autoclip.jobs.exports import ExportQueue
from autoclip.pipeline import export, render_snapshot
from autoclip.pipeline.reframe.croppath import centre_crop
from autoclip.pipeline.resources import PipelineCancelled
from autoclip.pipeline.runner import JobWorkspace
from autoclip.pipeline.transcript import Transcript, Word

client = api_fixtures.client
source = api_fixtures.source


@pytest.fixture
def selection(client, source, monkeypatch):
    job = store.create_job(
        Job(
            id="job", source_id=source.id, status="done", settings={"export": {"centre_crop": True}}
        )
    )
    clip = Clip(
        id="clip",
        job_id=job.id,
        start_s=1,
        end_s=3,
        start_word=1,
        end_word=2,
        title="Original title",
        status="kept",
    )
    store.replace_clips(job.id, [clip])
    Transcript(words=[Word(f"word{i}", i, i + 0.8) for i in range(5)]).save(
        JobWorkspace(job.id).transcript
    )
    monkeypatch.setattr(
        render_snapshot, "build_crop_path", lambda *a, **k: centre_crop(640, 360, 2)
    )
    return job, clip


def enqueue(client, **fields):
    response = client.post("/api/clips/clip/export-tasks", json={"request_id": "request", **fields})
    assert response.status_code == 202, response.text
    return response.json()


def fake_render(request, *, on_progress=None, **kwargs):
    if on_progress:
        on_progress(0.5)
    request.destination.parent.mkdir(parents=True, exist_ok=True)
    request.destination.write_bytes(b"video")
    return request.destination


def test_enqueue_is_idempotent_and_freezes_inputs(client, selection):
    job, clip = selection
    first = enqueue(client)
    assert first["status"] == "queued"
    assert first["clip_revision"] == 0
    client.patch(
        "/api/clips/clip/captions",
        json={
            "caption_style": "clean_lower",
            "words": [{"text": "Edited", "start": 1, "end": 1.8}],
        },
    )
    client.patch("/api/clips/clip", json={"title": "New title", "start_s": 0, "end_s": 4})
    second = enqueue(client)
    assert first["id"] == second["id"]
    assert len(client.get("/api/jobs/job/export-tasks").json()) == 1
    snapshot = tasks.get(first["id"])["snapshot"]
    assert snapshot["clip"]["title"] == "Original title"
    assert snapshot["clip"]["start_s"] == 1
    assert snapshot["style"]["key"] == "bold_pop"
    assert [w["text"] for w in snapshot["words"]] == ["word1", "word2"]
    assert snapshot["transcript"]["words"][0]["text"] == "word0"
    assert snapshot["settings"]["write_srt"] == config.load().export.write_srt
    assert client.get("/api/export-tasks/missing").status_code == 404
    assert client.get("/api/jobs/missing/export-tasks").status_code == 404


def test_old_snapshot_cannot_mark_newer_edits_exported(client, selection, monkeypatch):
    queued = enqueue(client)
    client.patch("/api/clips/clip/captions", json={"caption_style": "clean_lower"})
    captured = []

    def render(request, **kwargs):
        captured.append(request)
        return fake_render(request, **kwargs)

    monkeypatch.setattr(export, "export_clip", render)
    ExportQueue()._run_one(tasks.claim())
    done = client.get(f"/api/export-tasks/{queued['id']}").json()
    assert done["status"] == "done" and done["progress"] == 1
    assert done["record"]["has_snapshot"]
    assert store.get_clip("clip").status == "kept"
    assert captured[0].style.key == "bold_pop"
    assert client.post(f"/api/export-tasks/{queued['id']}/retry").status_code == 409
    assert len(store.list_exports("clip")) == 1
    assert tasks.finish(queued["id"], Path(store.list_exports("clip")[0].path)) is False


def test_retry_uses_same_snapshot_not_new_settings(client, selection, monkeypatch):
    queued = enqueue(client, write_srt=True)
    monkeypatch.setattr(
        export,
        "export_clip",
        lambda *a, **k: (_ for _ in ()).throw(export.ExportError("Encoder unavailable")),
    )
    worker = ExportQueue()
    worker._run_one(tasks.claim())
    failed = tasks.get(queued["id"])
    assert failed["status"] == "failed" and "Encoder unavailable" in failed["error"]
    client.patch("/api/clips/clip/captions", json={"ratio": "1:1"})
    response = client.post(f"/api/export-tasks/{queued['id']}/retry")
    assert response.status_code == 202
    assert response.json()["ratio"] == "9:16"
    assert tasks.get(queued["id"])["snapshot"] == failed["snapshot"]
    monkeypatch.setattr(export, "export_clip", fake_render)
    worker._run_one(tasks.claim())
    assert tasks.get(queued["id"])["status"] == "done"
    assert tasks.get(queued["id"])["attempts"] == 2


def test_cancel_wins_before_publication_and_retry_is_explicit(client, selection, monkeypatch):
    queued = enqueue(client)
    task_id = queued["id"]
    client.post(f"/api/export-tasks/{task_id}/cancel")
    assert tasks.get(task_id)["status"] == "cancelled"
    assert tasks.claim() is None
    client.post(f"/api/export-tasks/{task_id}/retry")

    def render(request, **kwargs):
        fake_render(request, **kwargs)
        tasks.cancel(task_id)

    monkeypatch.setattr(export, "export_clip", render)
    ExportQueue()._run_one(tasks.claim())
    assert tasks.get(task_id)["status"] == "cancelled"
    assert store.list_exports("clip") == []
    assert store.get_clip("clip").status == "kept"


def test_restart_recovers_claim_and_reuses_completed_file(client, selection, monkeypatch):
    queued = enqueue(client)
    task = tasks.claim()
    assert task["status"] == "running"
    tasks.recover()
    assert tasks.get(task["id"])["status"] == "queued"
    monkeypatch.setattr(export, "export_clip", fake_render)
    # Simulate a crash after a durable file was written but before DB publication.
    original_finish = tasks.finish
    monkeypatch.setattr(tasks, "finish", lambda *a: (_ for _ in ()).throw(RuntimeError("crash")))
    ExportQueue()._run_one(tasks.claim())
    tasks.retry(task["id"])
    monkeypatch.setattr(tasks, "finish", original_finish)
    monkeypatch.setattr(export, "is_completed_export", lambda path, fingerprint: path.is_file())
    monkeypatch.setattr(
        export, "export_clip", lambda *a, **k: pytest.fail("must reuse completed file")
    )
    ExportQueue()._run_one(tasks.claim())
    assert tasks.get(queued["id"])["status"] == "done"
    assert len(store.list_exports("clip")) == 1


async def test_worker_outlives_request_and_shutdown_requeues_inflight(
    client, selection, monkeypatch
):
    queued = enqueue(client)
    started = threading.Event()
    stopped = threading.Event()

    def render(request, *, cancelled, **kwargs):
        started.set()
        while not cancelled():
            stopped.wait(0.01)
        stopped.set()
        raise PipelineCancelled("shutdown")

    monkeypatch.setattr(export, "export_clip", render)
    worker = ExportQueue()
    await worker.start()
    try:
        assert await asyncio.to_thread(started.wait, 5)
        # Enqueue returned long before rendering completes. Edits remain usable.
        assert (
            client.patch("/api/clips/clip", json={"title": "Changed while rendering"}).status_code
            == 200
        )
    finally:
        await asyncio.wait_for(worker.stop(), 5)
    assert stopped.is_set()
    assert tasks.get(queued["id"])["status"] == "queued"
    monkeypatch.setattr(export, "export_clip", fake_render)
    await worker.start()
    try:
        for _ in range(100):
            if tasks.get(queued["id"])["status"] == "done":
                break
            await asyncio.sleep(0.02)
        assert tasks.get(queued["id"])["status"] == "done"
    finally:
        await worker.stop()


def test_cancelled_running_task_stays_cancelled_after_restart(client, selection):
    queued = enqueue(client)
    tasks.claim()
    tasks.cancel(queued["id"])
    tasks.recover()
    assert tasks.get(queued["id"])["status"] == "cancelled"
    assert tasks.claim() is None


def test_frozen_cached_crop_uses_the_same_key_as_review(client, selection, monkeypatch):
    from autoclip.api.clips import _crop_key
    from autoclip.pipeline import cache

    job, clip = selection
    source = store.get_source(job.source_id)
    workspace = JobWorkspace(job.id)
    crop = centre_crop(1920, 1080, 2)
    crop.segments[0].keyframes[0].x = 0
    crop.source_start_s, crop.source_end_s, crop.ratio = 1, 3, "9:16"
    target = workspace.crop_path(clip.id)
    crop.save(target)
    cache.record(target, _crop_key(workspace, store.get_clip(clip.id), source, "9:16"))
    queued = enqueue(client)
    assert tasks.get(queued["id"])["snapshot"]["crop_path"] == crop.to_dict()
    monkeypatch.setattr(
        render_snapshot, "build_crop_path", lambda *a, **k: pytest.fail("cached crop")
    )
    monkeypatch.setattr(export, "export_clip", fake_render)
    ExportQueue()._run_one(tasks.claim())
    assert tasks.get(queued["id"])["status"] == "done"
    assert store.get_clip("clip").status == "exported"


def test_source_changes_fail_without_publishing(client, selection, monkeypatch):
    queued = enqueue(client)
    snapshot = tasks.get(queued["id"])["snapshot"]
    Path(snapshot["source"]["path"]).write_bytes(b"changed")
    monkeypatch.setattr(export, "export_clip", lambda *a, **k: pytest.fail("source changed"))
    ExportQueue()._run_one(tasks.claim())
    assert tasks.get(queued["id"])["status"] == "failed"
    assert "Source media changed" in tasks.get(queued["id"])["error"]
    assert store.list_exports("clip") == []


def test_publishing_uses_export_snapshot_and_legacy_exports_are_explicit(
    client, selection, monkeypatch
):
    from autoclip.api import clips as api_clips

    queued = enqueue(client)
    monkeypatch.setattr(export, "export_clip", fake_render)
    ExportQueue()._run_one(tasks.claim())
    client.patch(
        "/api/clips/clip/captions", json={"words": [{"text": "New", "start": 1, "end": 2}]}
    )
    seen = []

    async def suggest(transcript, title, campaign):
        seen.append((transcript, title, campaign))
        return {"text": "Suggested"}

    monkeypatch.setattr(api_clips, "_post_suggestion", suggest)
    response = client.post(f"/api/exports/{queued['id']}/post-suggestion")
    assert response.status_code == 200
    assert seen == [("word1 word2", "Original title", None)]
    store.create_export(Export(id="legacy", clip_id="clip", path="legacy.mp4"))
    assert client.post("/api/exports/legacy/post-suggestion").status_code == 409
