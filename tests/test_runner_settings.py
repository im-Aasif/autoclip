"""Queued and retried jobs must retain their submitted configuration."""

import pytest
from autoclip.api import clips as clips_api
from autoclip.config import Settings, save
from autoclip.db import store
from autoclip.db.models import Clip, Job, Source
from autoclip.pipeline import Stage
from autoclip.pipeline import runner as runner_module
from autoclip.pipeline.reframe import FACE_FALLBACK_WARNING
from autoclip.pipeline.reframe.croppath import centre_crop
from autoclip.pipeline.runner import PipelineRunner
from autoclip.pipeline.transcript import Transcript


def test_job_snapshot_wins_over_changed_global_settings():
    original = Settings()
    original.whisper.language = "hi"
    original.clips.max_clips = 2
    job = Job(id="snapshot", source_id="source", settings=original.model_dump())
    changed = Settings()
    changed.whisper.language = "en"
    save(changed)
    source = Source(id="source", type="upload", path="unused")
    runner = PipelineRunner(job, source)
    assert runner.settings.whisper.language == "hi"
    assert runner.settings.clips.max_clips == 2


def test_legacy_job_without_snapshot_uses_global_settings():
    settings = Settings()
    settings.whisper.language = "hi"
    save(settings)
    runner = PipelineRunner(
        Job(id="legacy", source_id="source"),
        Source(id="source", type="upload", path="unused"),
    )
    assert runner.settings.whisper.language == "hi"


def test_stage_wall_time_is_persisted_even_when_the_stage_fails(initialised_db, monkeypatch):
    source = store.create_source(Source(id="source", type="upload", path="unused"))
    job = store.create_job(Job(id="timed", source_id=source.id))
    runner = PipelineRunner(job, source)
    readings = iter((10.0, 12.75))
    monkeypatch.setattr(runner_module.time, "perf_counter", lambda: next(readings))

    with (
        pytest.raises(RuntimeError, match="failed stage"),
        runner._timed_stage(Stage.HIGHLIGHTS),
    ):
        raise RuntimeError("failed stage")

    assert store.get_job(job.id).stage_timings == {"highlights": 2.75}


@pytest.mark.parametrize("centre_only", [True, False])
def test_snapshot_controls_runner_and_api_ratio_rebuild(
    initialised_db, tmp_path, monkeypatch, centre_only
):
    source_path = tmp_path / "source.mp4"
    source_path.write_bytes(b"synthetic source")
    source = store.create_source(
        Source(id="source", type="upload", path=str(source_path), has_video=True)
    )
    settings = Settings()
    settings.export.centre_crop = centre_only
    settings.export.ratio = "9:16"
    job = store.create_job(Job(id="snapshot", source_id=source.id, settings=settings.model_dump()))
    changed = Settings()
    changed.export.centre_crop = not centre_only
    save(changed)
    clip = Clip(id="clip", job_id=job.id, start_s=0, end_s=20)
    store.replace_clips(job.id, [clip])
    transcript = Transcript()
    runner = PipelineRunner(store.get_job(job.id), source)
    transcript.save(runner.workspace.transcript)
    calls = []

    def build(video, *, start_s, end_s, config, **kwargs):
        calls.append((config.aspect_w, config.aspect_h, config.centre_only))
        return centre_crop(
            1920, 1080, end_s - start_s, aspect_w=config.aspect_w, aspect_h=config.aspect_h
        )

    monkeypatch.setattr(runner_module, "build_crop_path", build)
    monkeypatch.setattr(clips_api, "build_crop_path", build)
    runner._stage_reframe([clip], transcript)
    clips_api._crop_path_for(runner.workspace, clip, source, "1:1")
    assert calls == [(9, 16, centre_only), (1, 1, centre_only)]
    assert store.get_job(job.id).settings["export"]["centre_crop"] is centre_only


def test_face_warning_persisted_once_across_clips_and_cached_retry(
    initialised_db, tmp_path, monkeypatch
):
    source_path = tmp_path / "source.mp4"
    source_path.write_bytes(b"synthetic source")
    source = store.create_source(
        Source(id="source", type="upload", path=str(source_path), has_video=True)
    )
    job = store.create_job(Job(id="warnings", source_id=source.id, warnings=["Existing warning"]))
    clips = [
        Clip(id=f"clip{i}", job_id=job.id, start_s=i * 20, end_s=(i + 1) * 20) for i in range(2)
    ]
    store.replace_clips(job.id, clips)
    runner = PipelineRunner(job, source)
    transcript = Transcript()
    calls = []

    def build(video, *, start_s, end_s, config, **kwargs):
        calls.append(config.centre_only)
        path = centre_crop(1920, 1080, end_s - start_s)
        if not config.centre_only:
            path.warning = FACE_FALLBACK_WARNING
        return path

    monkeypatch.setattr(runner_module, "build_crop_path", build)
    runner._stage_reframe(clips, transcript)
    assert calls == [False, True]
    assert store.get_job(job.id).warnings == ["Existing warning", FACE_FALLBACK_WARNING]
    # A cached retry must restore a missing warning, without duplicating it per clip.
    store.update_job(job.id, warnings=["Existing warning"])
    runner._stage_reframe(clips, transcript)
    assert calls == [False, True]
    assert store.get_job(job.id).warnings == ["Existing warning", FACE_FALLBACK_WARNING]
