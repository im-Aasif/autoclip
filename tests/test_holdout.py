"""Synthetic contract checks only; these are not editorial quality measurements."""

import pytest
from autoclip.evaluation import comparison_plan
from autoclip.holdout import blind, freeze, score
from autoclip.pipeline.transcript import Transcript, Word
from autoclip.providers import DetectionConfig


def test_temperature_requires_a_separate_plan(tmp_path, monkeypatch):
    import json
    import sys

    from autoclip.evaluation import main
    from autoclip.holdout import _plan

    source = tmp_path / "transcript.json"
    Transcript(words=[Word(f"word{i}", i, i + 0.8) for i in range(60)]).save(source)
    output = tmp_path / "plan.json"
    args = ["evaluation", "--transcript", str(source), "--output", str(output)]
    monkeypatch.setattr(sys, "argv", args)
    main()
    baseline = json.loads(output.read_text(encoding="utf-8"))
    monkeypatch.setattr(sys, "argv", [*args, "--temperature", "0.2"])
    main()
    recovery = json.loads(output.read_text(encoding="utf-8"))
    assert baseline["config"]["temperature"] == 0
    assert recovery["config"]["temperature"] == 0.2
    assert baseline["windows"] == recovery["windows"]
    assert _plan(baseline) != _plan(recovery)
    monkeypatch.setattr(sys, "argv", [*args, "--temperature", "nan"])
    with pytest.raises(SystemExit):
        main()


@pytest.fixture
def setup(tmp_path):
    source = tmp_path / "recording"
    source.write_bytes(b"fixture")
    transcript = Transcript(words=[Word(f"word{i}", i, i + 0.8) for i in range(60)])
    _, plan = comparison_plan(transcript, DetectionConfig(min_duration_s=5, max_duration_s=20))
    plan.update(engine="ollama", models=["local"], mode="plan_only")
    manifest = freeze(
        source,
        plan,
        {
            "duration_s": 60,
            "cuts": [
                {"start_s": 1, "end_s": 10, "focus": "opening"},
                {"start_s": 40, "end_s": 45, "focus": "visual_only"},
            ],
        },
    )
    result = {
        "model": "local",
        "errors": [],
        "successful_windows_after_retry": len(plan["windows"]),
        "clips": [{"start_s": 1, "end_s": 10, "title": "secret", "score": 95}],
    }
    return manifest, {**plan, "mode": "local_inference", "results": [result]}


def test_blind_deduplicates_and_scores_per_run_including_empty_results(setup):
    manifest, run = setup
    empty = {**run, "results": [{**run["results"][0], "clips": []}]}
    sheet, key = blind(manifest, {"baseline": run, "challenger": run, "empty": empty})
    assert len(sheet["items"]) == 1
    assert not any(word in str(sheet) for word in ("secret", "baseline", "score", "local"))
    with pytest.raises(ValueError):
        score(manifest, key, sheet)
    sheet["items"][0].update(
        keep=True, opening_complete=False, payoff_complete=True, trim_effort_s=2
    )
    a, b, c = score(manifest, key, sheet)
    assert a["kept"] == b["kept"] == 1
    assert a["opening_complete"] == 0 and a["mean_trim_effort_s"] == 2
    assert [r["best_kept_iou"] for r in a["references"]] == [1, 0]
    assert c["proposed"] == 0 and c["mean_trim_effort_s"] is None
    sheet["items"][0]["start_s"] = 2
    with pytest.raises(ValueError, match="altered"):
        score(manifest, key, sheet)


@pytest.mark.parametrize("change", ["sampled", "errors", "duration", "prompt", "model", "activity"])
def test_rejects_unmatched_inputs_and_incomplete_runs(setup, change):
    manifest, run = setup
    result = run["results"][0]
    if change == "sampled":
        run["sampled"] = True
    elif change == "errors":
        result["errors"] = ["failed window"]
    elif change == "duration":
        result["clips"][0]["end_s"] = 35
    elif change == "prompt":
        run["windows"][0]["user_prompt"] = "changed"
    elif change == "model":
        result["model"] = "other"
    else:
        run["activity"] = {"audio": [1]}
    with pytest.raises(ValueError):
        blind(manifest, {"changed": run})
