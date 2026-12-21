"""Offline editorial probes never change the provider's original proposals."""

import pytest
from autoclip.editorial_trials import challengers
from autoclip.evaluation import comparison_plan
from autoclip.holdout import blind, freeze, score
from autoclip.pipeline.transcript import Transcript, Word
from autoclip.providers import DetectionConfig


def trial(text, profile, minimum, maximum, clips, activity=None):
    transcript = Transcript(words=[Word(t, i, i + 0.8) for i, t in enumerate(text.split())])
    config = DetectionConfig(
        profile=profile, min_duration_s=minimum, max_duration_s=maximum, max_clips=1
    )
    _, plan = comparison_plan(transcript, config)
    plan.update(engine="ollama", models=["local"], mode="plan_only", activity=activity or {})
    return transcript, plan, [{"start_s": a, "end_s": b} for a, b in clips]


def test_forward_skip_preserves_complete_opening_and_minimum():
    t, plan, clips = trial(
        "Part of it. Next sentence has several more words.", "educational", 4, 12, [(1, 8.8)]
    )
    assert dict(challengers(t, plan, clips, 10))["opening"] == [(3, 8.8)]
    assert clips[0]["start_s"] == 1
    plan["config"]["min_duration_s"] = 7
    assert dict(challengers(t, plan, clips, 10))["opening"] == [(1, 8.8)]


def test_named_answer_stops_at_sentence_and_never_violates_cap():
    t, plan, clips = trial(
        "Who made the discovery? It was Ada Lovelace. More.", "podcast", 2, 10, [(0, 3.8)]
    )
    assert dict(challengers(t, plan, clips, 10))["named_answer"] == [(0, 7.8)]
    plan["config"]["max_duration_s"] = 6
    assert dict(challengers(t, plan, clips, 10))["named_answer"] == [(0, 3.8)]


def test_gaming_probes_are_separate_and_require_evidence():
    t, plan, clips = trial(
        "Wait what! That happened.", "gaming", 5, 20, [], {"audio": [1.2], "visual": [18]}
    )
    variants = dict(challengers(t, plan, clips, 30))
    assert variants["short_reaction"] == [(0, 7)]
    assert variants["visual_only"] == [(12, 27)]
    plan["config"]["min_duration_s"] = 15
    plan["activity"]["visual"] = [1]
    assert not any(dict(challengers(t, plan, clips, 30)).values())


def test_blind_trials_use_one_frozen_baseline_without_showing_hypothesis(tmp_path):
    t, plan, clips = trial(
        "Who was it? Ada Lovelace. Then another story.", "podcast", 2, 10, [(0, 2.8)]
    )
    media = tmp_path / "source"
    media.write_bytes(b"fixture")
    manifest = freeze(
        media,
        plan,
        {"duration_s": 10, "cuts": [{"start_s": 0, "end_s": 4.8, "focus": "named_answer"}]},
    )
    run = {
        **plan,
        "mode": "local_inference",
        "results": [
            {
                "model": "local",
                "clips": clips,
                "errors": [],
                "successful_windows_after_retry": len(plan["windows"]),
            }
        ],
    }
    sheet, key = blind(manifest, {"baseline": run}, transcript=t)
    assert "named_answer" not in str(sheet)
    assert len(sheet["items"]) == 2
    for item in sheet["items"]:
        item.update(keep=True, opening_complete=True, payoff_complete=True, trim_effort_s=0)
    result = score(manifest, key, sheet)
    assert result[-1]["run"] == "baseline:named_answer"
    assert result[-1]["references"][0]["best_kept_iou"] == 1
    t.words[0].text = "Changed"
    with pytest.raises(ValueError, match="transcript"):
        blind(manifest, {"baseline": run}, transcript=t)
