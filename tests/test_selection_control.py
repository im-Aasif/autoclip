"""Phase 4 controls must never replace reviewed work or silently rerun transcription."""

from pathlib import Path

import pytest
import test_api as api_fixtures
from autoclip.config import Settings
from autoclip.db import store
from autoclip.db.models import Clip, ClipEdit, Export, Job
from autoclip.pipeline import cache, captions, transcribe
from autoclip.pipeline.runner import JobWorkspace, PipelineError, PipelineRunner
from autoclip.pipeline.transcript import Transcript, Word

client = api_fixtures.client
source = api_fixtures.source


@pytest.fixture
def selection(client, source):
    settings = Settings(
        active_provider="ollama", clips={"min_duration_s": 1, "max_duration_s": 4, "max_clips": 3}
    )
    job = store.create_job(
        Job(
            id="original",
            source_id=source.id,
            status="done",
            provider="ollama",
            settings=settings.model_dump(mode="json"),
            campaign={"name": "Frozen campaign"},
        )
    )
    clip = Clip(
        id="reviewed",
        job_id=job.id,
        start_s=1,
        end_s=3.8,
        start_word=1,
        end_word=3,
        status="kept",
        title="Reviewed title",
    )
    store.replace_clips(job.id, [clip], highlight_fingerprint="committed")
    store.upsert_clip_edit(
        ClipEdit(
            clip_id=clip.id,
            caption_style="clean_lower",
            edited_words=[{"text": "Corrected", "start": 1, "end": 1.8}],
        )
    )
    store.create_export(Export(id="historical", clip_id=clip.id, path="historical.mp4"))
    workspace = JobWorkspace(job.id)
    workspace.audio.write_bytes(b"cached audio")
    Transcript(words=[Word(f"word{i}", i, i + 0.8) for i in range(12)]).save(workspace.transcript)
    key = cache.fingerprint(
        [
            "transcript-v1",
            cache.source_key(source),
            cache.file_digest(workspace.audio),
            settings.whisper.model_dump(),
        ]
    )
    cache.record(workspace.transcript, key)
    return job, source, workspace


def request(client, **fields):
    revision = client.get("/api/jobs/original/transcript").json()["revision"]
    return {
        "transcript_revision": revision,
        "start_word": 1,
        "end_word": 3,
        "title": "Manual moment",
        "request_id": "manual",
        **fields,
    }


def test_manual_ranges_append_and_are_idempotent_without_replacing_work(client, selection):
    before = client.get("/api/clips/reviewed").json()
    payload = request(client)
    preview = client.post("/api/jobs/original/transcript-clips/preview", json=payload)
    assert preview.status_code == 200
    assert [w["text"] for w in preview.json()["words"]] == ["word1", "word2", "word3"]
    assert len(store.list_clips("original")) == 1
    response = client.post("/api/jobs/original/transcript-clips", json=payload)
    assert response.status_code == 201, response.text
    clip = response.json()
    assert clip["origin"] == "manual" and clip["visual_review_required"]
    assert clip["rank"] == 1  # fixture's existing rank is zero
    assert clip["start_s"] == 1 and clip["end_s"] == 3.8
    assert (
        client.post("/api/jobs/original/transcript-clips", json=payload).json()["id"] == clip["id"]
    )
    assert len(store.list_clips("original")) == 2
    assert client.get("/api/clips/reviewed").json() == before
    assert store.get_highlight_fingerprint("original") == "committed"
    assert client.get(f"/api/clips/{clip['id']}/alternatives").json()["cuts"] == []


@pytest.mark.parametrize(
    "fields,status",
    [
        ({"start_word": -1}, 422),
        ({"end_word": 100}, 400),
        ({"start_word": 4, "end_word": 1}, 400),
        ({"end_word": 1}, 400),
        ({"end_word": 8}, 400),
        ({"transcript_revision": "stale"}, 409),
    ],
)
def test_manual_ranges_enforce_saved_limits_indices_and_transcript_revision(
    client, selection, fields, status
):
    response = client.post("/api/jobs/original/transcript-clips", json=request(client, **fields))
    assert response.status_code == status, response.text
    assert len(store.list_clips("original")) == 1


def test_transcript_pagination_and_running_job_guard(client, selection):
    page = client.get("/api/jobs/original/transcript?offset=3&limit=2").json()
    assert page["total"] == 12
    assert [w["index"] for w in page["words"]] == [3, 4]
    assert page["min_duration_s"] == 1 and page["max_duration_s"] == 4
    assert client.get("/api/jobs/original/transcript?limit=999").status_code == 422
    payload = request(client)
    store.update_job("original", status="running")
    assert client.get("/api/jobs/original/transcript").status_code == 409
    assert client.post("/api/jobs/original/transcript-clips", json=payload).status_code == 409
    assert (
        client.post("/api/jobs/original/regenerate", json={"request_id": "new"}).status_code == 409
    )


def test_regeneration_copies_inputs_and_snapshots_settings_without_touching_original(
    client, selection
):
    job, source, workspace = selection
    before = client.get("/api/clips/reviewed").json()
    response = client.post(
        "/api/jobs/original/regenerate", json={"request_id": "new", "profile": "podcast"}
    )
    assert response.status_code == 201, response.text
    child = store.get_job(response.json()["id"])
    assert response.json()["parent_job_id"] == "original"
    assert child.settings["clips"] == {**job.settings["clips"], "profile": "podcast"}
    assert child.campaign == job.campaign
    assert child.provider == job.provider
    assert child.input_snapshot["source_identity"] == cache.source_key(source)
    clone = JobWorkspace(child.id)
    assert Transcript.load(clone.transcript).words[1].text == "word1"  # never caption edits
    assert clone.audio.read_bytes() == workspace.audio.read_bytes()
    assert store.list_clips(child.id) == []
    assert (
        client.post("/api/jobs/original/regenerate", json={"request_id": "new"}).json()["id"]
        == child.id
    )
    clone.audio.write_bytes(b"independent copy")
    assert workspace.audio.read_bytes() == b"cached audio"
    assert client.get("/api/clips/reviewed").json() == before
    assert store.get_job(job.id).status == "done"
    assert store.get_transcript(child.id).word_count == 12


async def test_regenerated_runner_reuses_frozen_transcript_and_does_not_autoexport(
    client, selection, monkeypatch
):
    response = client.post("/api/jobs/original/regenerate", json={"request_id": "new"})
    child = store.get_job(response.json()["id"])
    runner = PipelineRunner(child, selection[1])
    monkeypatch.setattr(
        transcribe, "transcribe", lambda *a, **k: pytest.fail("must not transcribe")
    )
    monkeypatch.setattr(runner, "_stage_prepare", lambda: runner.workspace.audio)
    monkeypatch.setattr(runner, "_load_or_detect_silences", lambda audio: [])
    seen = []

    async def detect(transcript, silences):
        seen.append(transcript.words[1].text)
        return store.replace_clips(child.id, [Clip(id="new", job_id=child.id, start_s=1, end_s=3)])

    monkeypatch.setattr(runner, "_stage_highlights", detect)
    monkeypatch.setattr(runner, "_stage_reframe", lambda *a: {})
    monkeypatch.setattr(runner, "_stage_captions", lambda *a: None)
    monkeypatch.setattr(runner, "_stage_export", lambda *a: pytest.fail("review-only"))
    await runner.run()
    assert seen == ["word1"]
    assert store.get_job(child.id).status == "done"
    assert store.get_export("historical") is not None
    assert store.list_exports("new") == []
    runner.workspace.transcript.write_text("{}")
    with pytest.raises(PipelineError, match="inputs changed"):
        runner._stage_transcribe(runner.workspace.audio)


def test_stale_media_or_transcript_cannot_be_reused(client, selection):
    _, source, workspace = selection
    payload = request(client)
    Path(source.path).write_bytes(b"changed source")
    assert (
        client.post("/api/jobs/original/regenerate", json={"request_id": "new"}).status_code == 409
    )
    assert client.post("/api/jobs/original/transcript-clips", json=payload).status_code == 409
    assert len(store.list_jobs()) == 1
    assert len(store.list_clips("original")) == 1


def test_manual_clips_get_a_real_review_crop(client, selection, monkeypatch):
    from autoclip.api import clips as api_clips
    from autoclip.pipeline.reframe.croppath import centre_crop

    monkeypatch.setattr(api_clips, "build_crop_path", lambda *a, **k: centre_crop(640, 360, 2.8))
    created = client.post("/api/jobs/original/transcript-clips", json=request(client)).json()
    response = client.get(f"/api/clips/{created['id']}/crop-path")
    assert response.status_code == 200
    assert response.json()["source_start_s"] == 1
    assert JobWorkspace("original").crop_path(created["id"]).is_file()
    assert client.get("/api/clips/reviewed/crop-path").status_code == 404


def test_invalid_regeneration_overrides_do_not_create_a_job(client, selection):
    response = client.post(
        "/api/jobs/original/regenerate", json={"request_id": "new", "min_duration_s": 10}
    )
    assert response.status_code == 400
    assert len(store.list_jobs()) == 1


def test_saved_custom_styles_are_immutable_reusable_and_safe(client, selection):
    old = captions.get_style("boxed")
    response = client.post(
        "/api/caption-styles",
        json={
            "label": "My lower third",
            "base_style": "boxed",
            "font": "Inter",
            "primary": "#33AAFF",
            "accent": None,
            "size_ratio": 0.04,
            "max_words": 6,
            "margin_v_ratio": 0.12,
            "all_caps": False,
        },
    )
    assert response.status_code == 201, response.text
    custom = response.json()
    assert custom["custom"] and custom["key"].startswith("custom_")
    style = captions.get_style(custom["key"])
    assert style.font_file == "Inter-Variable.ttf" and style.accent is None
    assert style.boxed and style.primary == "#33AAFF" and not style.all_caps
    assert captions.get_style("boxed") == old
    assert custom in client.get("/api/caption-styles").json()
    another = client.post(
        "/api/jobs",
        json={"source_id": selection[1].id, "settings": {"caption_style": custom["key"]}},
    )
    assert another.status_code == 201
    assert store.get_job(another.json()["id"]).settings["export"]["caption_style"] == custom["key"]
    changed = client.patch("/api/clips/reviewed/captions", json={"caption_style": custom["key"]})
    assert changed.status_code == 200
    assert client.get("/api/clips/reviewed/caption-plan").status_code == 200
    assert client.patch(
        f"/api/caption-styles/{custom['key']}", json={"label": "mutate"}
    ).status_code in (404, 405)
    queued = client.post("/api/clips/reviewed/export-tasks", json={"style": custom["key"]})
    assert queued.status_code == 202
    from autoclip.db import export_tasks

    assert export_tasks.get(queued.json()["id"])["snapshot"]["style"]["primary"] == "#33AAFF"


@pytest.mark.parametrize(
    "fields",
    [
        {"font": "../secret.ttf"},
        {"font_file": "../secret"},
        {"primary": "red;\\pos(0,0)"},
        {"size_ratio": 0.9},
        {"max_words": 0},
        {"outline_width": -1},
        {"label": "   "},
    ],
)
def test_custom_style_controls_are_bounded_and_do_not_accept_paths_or_ass(client, fields):
    response = client.post("/api/caption-styles", json={"label": "Unsafe", **fields})
    assert response.status_code == 422, response.text
