"""Selection-bound alternate cuts: preview is non-destructive; apply reuses trim semantics."""

import pytest
import test_api as api_fixtures
from autoclip.api import clips as api_clips
from autoclip.db import store
from autoclip.db.models import Clip, ClipEdit, Export, Job, Source
from autoclip.pipeline.reframe.croppath import centre_crop
from autoclip.pipeline.runner import JobWorkspace
from autoclip.pipeline.transcript import Transcript, Word

client = api_fixtures.client
source = api_fixtures.source


@pytest.fixture
def selection(client, source: Source, monkeypatch):
    job = store.create_job(Job(id="job", source_id=source.id, status="done"))
    clip = Clip(
        id="clip",
        job_id=job.id,
        start_s=2,
        end_s=6,
        start_word=2,
        end_word=5,
        status="exported",
        title="My title",
        visual_review_required=True,
    )
    store.replace_clips(
        job.id,
        [clip],
        highlight_fingerprint="fingerprint",
        alternative_cuts={clip.id: [{"start_s": 1, "end_s": 5, "start_word": 1, "end_word": 4}]},
    )
    workspace = JobWorkspace(job.id)
    Transcript(words=[Word(f"word{i}", i, i + 0.8) for i in range(10)]).save(workspace.transcript)
    store.upsert_clip_edit(
        ClipEdit(
            clip_id=clip.id,
            caption_style="clean_lower",
            edited_words=[
                {"text": "Corrected", "start": 2, "end": 2.8, "speaker": None},
                {"text": "word4", "start": 4, "end": 4.8, "speaker": None},
                {"text": "word5", "start": 5, "end": 5.8, "speaker": None},
            ],
        )
    )
    store.create_export(Export(id="old", clip_id=clip.id, path="old.mp4"))
    store.update_clip(clip.id, visual_review_status="reviewed")
    calls = []

    def crop(*args, start_s, end_s, **kwargs):
        calls.append((start_s, end_s))
        path = centre_crop(1920, 1080, end_s - start_s)
        path.segments[0].keyframes[0].x = 0
        return path

    monkeypatch.setattr(api_clips, "build_crop_path", crop)
    data = client.get("/api/clips/clip/alternatives").json()
    payload = {
        "selection_revision": data["selection_revision"],
        "cut_id": data["cuts"][1]["id"],
        "expected_start_s": 2,
        "expected_end_s": 6,
    }
    return job, clip, workspace, payload, calls


def test_preview_and_apply_preserve_review_work(client, selection):
    job, clip, workspace, payload, calls = selection
    before = client.get("/api/clips/clip").json()
    edit = store.get_clip_edit(clip.id)
    # A mutable diagnostic file is not an API source of truth.
    (workspace.root / "highlights_diagnostics.json").write_text('{"windows": []}')
    response = client.post("/api/clips/clip/alternatives/preview", json=payload)
    assert response.status_code == 200, response.text
    preview = response.json()
    assert preview["clip"]["start_s"] == 1
    assert [w["text"] for w in preview["words"]] == ["word1", "Corrected", "word4"]
    assert preview["crop_path"]["source_start_s"] == 1
    assert preview["crop_path"]["segments"][0]["keyframes"][0]["x"] == 0
    assert client.get("/api/clips/clip").json() == before
    assert store.get_clip_edit(clip.id) == edit
    assert not workspace.crop_path(clip.id).exists()
    assert calls == [(1, 5)]

    response = client.post("/api/clips/clip/alternatives/apply", json=payload)
    assert response.status_code == 200, response.text
    applied = response.json()
    assert applied["start_s"] == 1 and applied["end_s"] == 5
    assert applied["title"] == "My title"
    assert applied["status"] == "candidate"
    assert applied["visual_review_status"] == "pending"
    assert applied["caption_style"] == "clean_lower"
    assert applied["exports"] == before["exports"]
    assert client.get("/api/clips/clip/words").json() == preview["words"]
    assert client.get("/api/clips/clip/caption-plan").json()["groups"] == preview["groups"]
    # The exact export crop helper produces the geometry shown in preview.
    rendered_path = api_clips._crop_path_for(
        workspace, store.get_clip(clip.id), store.get_source(job.source_id), "9:16"
    )
    assert rendered_path.to_dict() == preview["crop_path"]
    assert client.post("/api/clips/clip/alternatives/apply", json=payload).status_code == 409


@pytest.mark.parametrize("endpoint", ["preview", "apply"])
def test_stale_revision_unknown_cut_and_running_jobs_are_rejected(client, selection, endpoint):
    job, _, _, payload, _ = selection
    url = f"/api/clips/clip/alternatives/{endpoint}"
    assert client.post(url, json={**payload, "selection_revision": "stale"}).status_code == 409
    assert client.post(url, json={**payload, "cut_id": "unknown"}).status_code == 404
    assert client.post(url, json={**payload, "expected_start_s": 3}).status_code == 409
    store.update_job(job.id, status="running")
    assert client.post(url, json=payload).status_code == 409


def test_legacy_and_missing_clips_do_not_read_diagnostics(client, source):
    job = store.create_job(Job(id="legacy", source_id=source.id, status="done"))
    store.replace_clips(job.id, [Clip(id="legacy", job_id=job.id, start_s=0, end_s=2)])
    workspace = JobWorkspace(job.id)
    (workspace.root / "highlights_diagnostics.json").write_text('{"alternative_cuts": [1]}')
    assert client.get("/api/clips/legacy/alternatives").json()["cuts"] == []
    assert client.get("/api/clips/missing/alternatives").status_code == 404


async def test_runner_commits_alternatives_and_retry_does_not_replace_them(
    initialised_db, tmp_path, monkeypatch
):
    import json
    from types import SimpleNamespace

    from autoclip.pipeline import runner as module
    from test_cache_provenance import make_runner

    runner = make_runner(tmp_path)
    calls = []

    async def detect(*args, diagnostics_path, **kwargs):
        calls.append(True)
        diagnostics_path.write_text(
            json.dumps(
                {
                    "windows": [
                        {
                            "status": "editorial_checks",
                            "decisions": [
                                {
                                    "clip_id": "selected",
                                    "alternative_cuts": [
                                        {"start_s": 0, "end_s": 0.9, "start_word": 0, "end_word": 0}
                                    ],
                                }
                            ],
                        }
                    ]
                }
            )
        )
        return [Clip(id="selected", job_id=runner.job.id, start_s=0, end_s=1)]

    async def release():
        pass

    monkeypatch.setattr(
        module, "build_provider", lambda *a: SimpleNamespace(name="test", release=release)
    )
    monkeypatch.setattr(module.highlights, "detect", detect)
    await runner._stage_highlights(Transcript(), [])
    committed = store.get_selection_cuts(runner.job.id, "selected")
    assert len(committed[1]) == 2
    (runner.workspace.root / "highlights_diagnostics.json").write_text("{}")
    await runner._stage_highlights(Transcript(), [])
    assert len(calls) == 1
    assert store.get_selection_cuts(runner.job.id, "selected") == committed


def test_selection_replacement_changes_revision_and_removes_old_cuts(client, selection):
    job, clip, _, payload, _ = selection
    store.replace_clips(job.id, [clip], highlight_fingerprint="fingerprint")
    current = client.get("/api/clips/clip/alternatives").json()
    assert current["selection_revision"] != payload["selection_revision"]
    assert current["cuts"] == []
    assert client.post("/api/clips/clip/alternatives/apply", json=payload).status_code == 409
