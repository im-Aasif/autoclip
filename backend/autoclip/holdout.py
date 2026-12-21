"""Freeze reference cuts, blind local evaluation runs, then score reviewed playback."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from random import SystemRandom
from statistics import mean
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from .editorial_trials import challengers
from .pipeline.cache import file_digest, fingerprint
from .pipeline.transcript import Transcript


class Cut(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False, strict=True)
    start_s: float = Field(ge=0)
    end_s: float = Field(gt=0)

    @model_validator(mode="after")
    def ordered(self):
        if self.end_s <= self.start_s:
            raise ValueError("Cut end must follow start.")
        return self


class Reference(Cut):
    focus: Literal["opening", "named_answer", "short_reaction", "visual_only", "other"]


class References(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    duration_s: float = Field(gt=0)
    cuts: list[Reference] = Field(min_length=1)


class Rating(Cut):
    id: str
    keep: bool
    opening_complete: bool
    payoff_complete: bool
    trim_effort_s: float = Field(ge=0)


def _plan(report: dict) -> str:
    if report["sampled"] or "variants" in report or not report["windows"]:
        raise ValueError("Use a nonempty, full-source, single-prompt evaluation plan.")
    return fingerprint(
        {
            key: report[key]
            for key in (
                "transcript_sha256",
                "config",
                "windows",
                "system_prompt_sha256",
                "engine",
                "models",
            )
        }
        | {"activity": report.get("activity")}
    )


def freeze(source: Path, plan: dict, references: dict) -> dict:
    if plan["mode"] != "plan_only" or plan["results"]:
        raise ValueError("Freeze a plan-only report before running inference.")
    refs = References.model_validate(references)
    if len({(c.start_s, c.end_s) for c in refs.cuts}) != len(refs.cuts):
        raise ValueError("Duplicate reference boundaries.")
    if any(c.end_s > refs.duration_s for c in refs.cuts):
        raise ValueError("Reference cut exceeds source duration.")
    return {
        "source_sha256": file_digest(source),
        "plan": _plan(plan),
        "references": refs.model_dump(),
        "config": plan["config"],
        "models": plan["models"],
    }


def blind(
    manifest: dict, runs: dict[str, dict], *, transcript: Transcript | None = None
) -> tuple[dict, dict]:
    refs = References.model_validate(manifest["references"])
    config = manifest["config"]
    groups = []
    unique = {}
    for name, run in runs.items():
        if run["mode"] != "local_inference" or _plan(run) != manifest["plan"]:
            raise ValueError(f"{name}: run does not match frozen settings and windows.")
        if [r["model"] for r in run["results"]] != manifest["models"]:
            raise ValueError(f"{name}: missing or reordered model results.")
        for result in run["results"]:
            if result["errors"] or result["successful_windows_after_retry"] != len(run["windows"]):
                raise ValueError(f"{name}: incomplete inference; do not score as a full pass.")
            if len(result["clips"]) > config["max_clips"]:
                raise ValueError(f"{name}: clip count exceeds saved limit.")
            cuts = []
            for clip in result["clips"]:
                cut = Cut(start_s=clip["start_s"], end_s=clip["end_s"])
                duration = cut.end_s - cut.start_s
                if (
                    cut.end_s > refs.duration_s
                    or duration < config["min_duration_s"] - 1e-6
                    or duration > config["max_duration_s"] + 1e-6
                ):
                    raise ValueError(f"{name}: proposal outside frozen duration limits.")
                bounds = (cut.start_s, cut.end_s)
                unique[bounds] = cut.model_dump()
                cuts.append(bounds)
            groups.append({"run": name, "model": result["model"], "cuts": cuts})
            if transcript is not None:
                for trial, revised in challengers(
                    transcript, run, result["clips"], refs.duration_s
                ):
                    for a, b in revised:
                        unique[(a, b)] = Cut(start_s=a, end_s=b).model_dump()
                    groups.append(
                        {"run": f"{name}:{trial}", "model": result["model"], "cuts": revised}
                    )
    order = list(unique)
    SystemRandom().shuffle(order)
    ids = {bounds: f"cut-{i:03d}" for i, bounds in enumerate(order, 1)}
    items = [
        {
            "id": ids[b],
            **unique[b],
            "keep": None,
            "opening_complete": None,
            "payoff_complete": None,
            "trim_effort_s": None,
        }
        for b in order
    ]
    for group in groups:
        group["cuts"] = [ids[b] for b in group["cuts"]]
    key = {
        "manifest": fingerprint(manifest),
        "groups": groups,
        "bounds": {ids[b]: unique[b] for b in order},
    }
    return {"source_sha256": manifest["source_sha256"], "items": items}, key


def _iou(cut: Cut, ref: Cut) -> float:
    overlap = max(0, min(cut.end_s, ref.end_s) - max(cut.start_s, ref.start_s))
    return overlap / (max(cut.end_s, ref.end_s) - min(cut.start_s, ref.start_s))


def score(manifest: dict, key: dict, review: dict) -> list[dict]:
    if (
        key["manifest"] != fingerprint(manifest)
        or review["source_sha256"] != manifest["source_sha256"]
    ):
        raise ValueError("Wrong holdout manifest or source.")
    ratings = [Rating.model_validate(item) for item in review["items"]]
    by_id = {r.id: r for r in ratings}
    if (
        len(by_id) != len(ratings)
        or {r.id: {"start_s": r.start_s, "end_s": r.end_s} for r in ratings} != key["bounds"]
    ):
        raise ValueError("Missing, duplicate or altered review cuts.")
    refs = References.model_validate(manifest["references"]).cuts
    results = []
    for group in key["groups"]:
        cuts = [by_id[i] for i in group["cuts"]]
        results.append(
            {
                "run": group["run"],
                "model": group["model"],
                "proposed": len(cuts),
                "kept": sum(c.keep for c in cuts),
                "opening_complete": sum(c.opening_complete for c in cuts),
                "payoff_complete": sum(c.payoff_complete for c in cuts),
                "mean_trim_effort_s": mean(c.trim_effort_s for c in cuts) if cuts else None,
                "references": [
                    {
                        **ref.model_dump(),
                        "best_kept_iou": round(
                            max((_iou(c, ref) for c in cuts if c.keep), default=0), 4
                        ),
                    }
                    for ref in refs
                ],
            }
        )
    return results


def _read(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def _write(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("x", encoding="utf-8") as stream:
        json.dump(data, stream, indent=2, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="action", required=True)
    for action, inputs in [
        ("freeze", ("plan", "references")),
        ("blind", ("manifest",)),
        ("score", ("manifest", "key", "review")),
    ]:
        cmd = sub.add_parser(action)
        for arg in (*inputs, "source", "output"):
            cmd.add_argument(f"--{arg}", type=Path, required=True)
        if action == "blind":
            cmd.add_argument("--run", type=Path, action="append", required=True)
            cmd.add_argument(
                "--trial-transcript", type=Path, help="Replay offline editorial probes"
            )
    args = parser.parse_args()
    try:
        if args.action == "freeze":
            _write(args.output, freeze(args.source, _read(args.plan), _read(args.references)))
            return
        manifest = _read(args.manifest)
        if file_digest(args.source) != manifest["source_sha256"]:
            raise ValueError("Source does not match frozen media.")
        if args.action == "blind":
            if len({p.stem for p in args.run}) != len(args.run):
                raise ValueError("Run files must have distinct names.")
            transcript = Transcript.load(args.trial_transcript) if args.trial_transcript else None
            sheet, key = blind(
                manifest, {p.stem: _read(p) for p in args.run}, transcript=transcript
            )
            args.output.mkdir(parents=True, exist_ok=False)
            _write(args.output / "private-key.json", key)
            _write(args.output / "review.json", sheet)
        else:
            _write(args.output, score(manifest, _read(args.key), _read(args.review)))
    except (ValueError, KeyError, TypeError, OSError) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
