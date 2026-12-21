"""Opt-in editorial profiles and local activity signals."""

import wave

import cv2
import numpy as np
import pytest
from autoclip.api.jobs import _apply_overrides
from autoclip.api.schemas import JobSettingsIn
from autoclip.config import Settings
from autoclip.pipeline import activity, highlights
from autoclip.pipeline.transcript import Transcript, Word
from autoclip.providers import ClipCandidate, DetectionConfig, detection_config
from autoclip.providers.base import render_window_prompt
from pydantic import ValidationError


def test_profile_is_per_job_and_does_not_replace_limits():
    saved = Settings()
    saved.clips.min_duration_s = 18
    job = _apply_overrides(saved, JobSettingsIn(profile="gaming", max_duration_s=28))
    config = detection_config(Settings.model_validate(job.model_dump(mode="json")))
    assert (config.profile, config.min_duration_s, config.max_duration_s) == ("gaming", 18, 28)
    assert saved.clips.profile == "standard"
    with pytest.raises(ValidationError):
        JobSettingsIn(profile="unknown")


def proposal(first, last, hook, score=85):
    return ClipCandidate(start_word_index=first, end_word_index=last, hook=hook, score=score)


def test_gaming_pause_limit_applies_to_planning_and_validation():
    t = Transcript(
        words=[Word("Try", 0, 3), Word("again.", 3, 7), Word("We", 11, 14), Word("won!", 14, 18)]
    )
    c = proposal(0, 3, "Try again")
    standard = DetectionConfig()
    gaming = DetectionConfig(profile="gaming")
    assert not highlights._local_windows(t, standard)
    assert not highlights.build_clips(t, [c], standard, job_id="test")
    window = highlights._local_windows(t, gaming)[0]
    assert "immediate spoken reaction" in render_window_prompt(window, gaming)
    assert len(highlights.build_clips(t, [c], gaming, job_id="test")) == 1
    t.words[2] = Word("We", 13, 14)
    assert not highlights._local_windows(t, gaming)
    assert not highlights.build_clips(t, [c], gaming, job_id="test")


def test_activity_uses_relative_peaks_and_adjacent_thumbnails(tmp_path):
    audio = tmp_path / "audio.wav"
    with wave.open(str(audio), "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(
            np.repeat(np.array([100, 100, 100, 100, 5000], dtype="<i2"), 8000).tobytes()
        )
    for i, value in [(1, 0), (2, 255), (4, 0)]:
        image = np.full((16, 16, 3), value, dtype=np.uint8)
        (tmp_path / f"thumb_{i:05d}.jpg").write_bytes(cv2.imencode(".jpg", image)[1].tobytes())
    cues = activity.measure(audio, tmp_path)
    assert cues.audio == (2.25,)
    assert cues.visual == (5,)
    assert cues.cues(2.25, 5) == ["audio surge"]
    assert activity.measure(None, None) == activity.Activity()


def test_gaming_activity_is_bounded_and_does_not_validate_bad_hooks():
    t = Transcript(words=[Word("Try", 0, 5), Word("again.", 5, 18)])
    cues = activity.Activity((1, 2, 3), (4, 5))
    c = proposal(0, 1, "Try again")
    config = DetectionConfig(profile="gaming")

    def build(candidate):
        return highlights.build_clips(t, [candidate], config, job_id="test", activity=cues)

    assert build(c)[0].score == 89
    assert not build(proposal(0, 1, "Invented"))
    assert not build(proposal(0, 1, "Try again", 49))


def test_pause_after_unfinished_phrase_is_not_a_gaming_payoff():
    t = Transcript(
        words=[
            Word("I", 0, 5),
            Word("was", 5, 8),
            Word("kicked", 8, 15),
            Word("by", 15, 17),
            Word("Guys.", 20, 22),
        ],
        language="en",
    )
    decisions = []
    config = DetectionConfig(profile="gaming")
    clips = highlights.build_clips(
        t, [proposal(0, 3, "I was")], config, job_id="test", decisions=decisions
    )
    assert not clips
    assert decisions[0]["status"] == "incomplete_payoff"


def test_podcast_recovers_short_contrast_only_when_it_fits():
    t = Transcript(
        words=[
            Word("Progress", 0, 4),
            Word("isn't", 4, 8),
            Word("luck.", 8, 16),
            Word("It's", 16, 17),
            Word("practice.", 17, 19),
        ]
    )
    c = proposal(0, 2, "Progress")

    def cut(profile, maximum):
        config = DetectionConfig(profile=profile, max_duration_s=maximum)
        return highlights.build_clips(t, [c], config, job_id="test")[0].end_word

    assert cut("standard", 35) == cut("podcast", 17) == 2
    assert cut("podcast", 35) == 4


def test_diversity_keeps_best_and_records_alternate_without_inflating_clip_count():
    t = Transcript(words=[Word(f"Word{i}.", i * 5, i * 5 + 5) for i in range(60)])
    candidates = [
        proposal(0, 3, "Word0", 95),
        proposal(0, 4, "Word0", 93),
        proposal(5, 8, "Word5", 91),
        proposal(50, 53, "Word50", 88),
    ]
    decisions = []
    config = DetectionConfig(profile="educational", max_clips=2)
    clips = highlights.build_clips(t, candidates, config, job_id="test", decisions=decisions)
    assert [c.start_word for c in clips] == [0, 50]
    assert decisions[0]["alternative_cuts"][0]["end_word"] == 4
    assert decisions[1]["status"] == "duplicate_proposal"
    standard = highlights.build_clips(t, candidates, DetectionConfig(max_clips=2), job_id="test")
    assert [c.start_word for c in standard] == [0, 5]
