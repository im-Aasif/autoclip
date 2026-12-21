"""Comparisons freeze prompts and never use hosted inference."""

from pathlib import Path
from types import SimpleNamespace

import pytest
from autoclip.campaigns import Campaign
from autoclip.evaluation import (
    compare,
    compare_variants,
    comparison_plan,
    prompt_variants,
    window_coverage,
)
from autoclip.pipeline import highlights
from autoclip.pipeline.transcript import Transcript
from autoclip.providers import ClipCandidate, DetectionConfig


def test_sampled_plan_reports_eligible_and_selected_coverage():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    config = DetectionConfig()
    full, _ = comparison_plan(transcript, config)
    sampled, report = comparison_plan(transcript, config, sample_windows=3)
    assert sampled == [full[0], full[len(full) // 2], full[-1]]
    assert report["eligible_coverage"] == window_coverage(transcript, full)
    assert report["sampled"]
    assert report["selected_coverage"]["window_count"] == 3
    assert (
        report["selected_coverage"]["covered_words"] < report["eligible_coverage"]["covered_words"]
    )
    assert comparison_plan(transcript, config, sample_windows=99)[0] == full
    with pytest.raises(ValueError):
        comparison_plan(transcript, config, sample_windows=1)


def test_coverage_counts_unique_words_and_missing_tail():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    windows = [
        highlights._make_window(transcript, a, b) for a, b in [(8, 12), (0, 9), (3, 5), (15, 16)]
    ]
    coverage = window_coverage(transcript, windows)
    assert coverage["covered_words"] == 15
    assert coverage["trailing_uncovered_words"] == len(transcript.words) - 17
    assert coverage["last_covered_s"] == transcript.words[16].end
    assert window_coverage(transcript, [])["last_covered_s"] is None


def test_full_comparison_uses_production_local_windows():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    config = DetectionConfig()
    windows, report = comparison_plan(transcript, config)
    assert windows and windows == highlights._local_windows(transcript, config)
    assert any("measured ranges" in item["user_prompt"] for item in report["windows"])


async def test_models_get_identical_window_objects_and_are_released():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    config = DetectionConfig()
    windows, report = comparison_plan(transcript, config, 90, 176)
    seen = []
    released = []

    class Provider:
        def __init__(self, model):
            self.model = model

        async def detect_highlights(self, window, configuration):
            seen.append((self.model, window, configuration))
            return SimpleNamespace(
                clips=[
                    ClipCandidate(
                        start_word_index=90,
                        end_word_index=140,
                        hook="in order to see",
                        score=90,
                    )
                ]
            )

        async def release(self):
            released.append(self.model)

    await compare(transcript, ["qwen", "llama"], config, windows, report, factory=Provider)
    assert released == ["qwen", "llama"]
    assert seen[0][1] is seen[1][1]
    assert seen[0][2] is seen[1][2]
    assert report["results"][0]["clips"] == report["results"][1]["clips"]
    metrics = report["results"][0]["quality_metrics"]
    assert metrics["verified_hook_count"] == 1
    assert metrics["decision_counts"] == {"accepted": 1}
    assert metrics["mean_duration_s"] > 0
    assert metrics["clips_per_source_hour"] is None


async def test_failed_model_is_released_before_next_model():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    config = DetectionConfig()
    windows, report = comparison_plan(transcript, config, 90, 176)
    events = []

    class Provider:
        def __init__(self, model):
            self.model = model

        async def detect_highlights(self, *args):
            events.append("run " + self.model)
            raise RuntimeError("local test failure")

        async def release(self):
            events.append("release " + self.model)

    await compare(transcript, ["qwen", "llama"], config, windows, report, factory=Provider)
    assert events == ["run qwen", "release qwen", "run llama", "release llama"]
    assert all(result["errors"] for result in report["results"])


async def test_prompt_variants_keep_windows_and_settings_fixed():
    transcript = Transcript.load(Path(__file__).parent / "fixtures" / "jwst_editorial.json")
    campaign = Campaign.model_validate_json(
        (Path(__file__).parent / "fixtures" / "jwst_campaign.json").read_text(encoding="utf-8")
    )
    config = DetectionConfig(min_duration_s=15, max_duration_s=35, max_clips=3)
    variants = prompt_variants(config, "education", campaign)
    assert list(variants) == ["generic", "category", "campaign"]
    assert variants["generic"].campaign_guidance == ""
    assert "misconceptions" in variants["category"].campaign_guidance
    assert "infrared observations" in variants["campaign"].campaign_guidance
    assert all(v.min_duration_s == 15 and v.max_duration_s == 35 for v in variants.values())
    windows, _ = comparison_plan(transcript, config, 90, 176)
    report = {
        "variants": {
            name: comparison_plan(transcript, v, 90, 176)[1] for name, v in variants.items()
        }
    }
    seen = []

    class Provider:
        def __init__(self, model):
            self.model = model

        async def detect_highlights(self, window, configuration):
            seen.append((window, configuration.campaign_guidance))
            return SimpleNamespace(clips=[])

        async def release(self):
            pass

    await compare_variants(transcript, ["test"], variants, windows, report, factory=Provider)
    assert all(window is windows[0] for window, _ in seen)
    assert [guidance for _, guidance in seen] == [v.campaign_guidance for v in variants.values()]
    assert all(
        v["results"][0]["successful_windows_after_retry"] == 1 for v in report["variants"].values()
    )
    assert all(
        v["results"][0]["human_review"]["campaign_relevance"] is None
        for v in report["variants"].values()
    )


def test_mismatched_campaign_category_is_rejected():
    with pytest.raises(ValueError, match="must match"):
        prompt_variants(DetectionConfig(), "education", Campaign(name="Game", category="gaming"))
