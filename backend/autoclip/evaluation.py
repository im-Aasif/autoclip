"""Repeatable local model comparison on a frozen transcript (no retranscription).

uv run python -m autoclip.evaluation --transcript tests/fixtures/jwst_editorial.json
Add --run to perform local inference. No hosted provider is used.
"""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import time
from collections import Counter
from dataclasses import asdict, replace
from pathlib import Path

import httpx

from .campaigns import PRESETS, Campaign, Category, selection_guidance
from .pipeline import activity, highlights
from .pipeline.resources import async_resources
from .pipeline.transcript import Transcript
from .profiles import GUIDANCE
from .providers import DetectionConfig, OllamaProvider
from .providers.base import load_prompt, render_window_prompt
from .providers.magnitude_benchmark import MagnitudeBenchmark, local_models


def window_coverage(transcript: Transcript, windows):
    """Count overlapping words once and expose speech missing at the end."""
    covered = 0
    last = -1
    for window in sorted(windows, key=lambda w: w.first_word):
        covered += max(0, window.last_word - max(last, window.first_word - 1))
        last = max(last, window.last_word)
    total = len(transcript.words)
    return {
        "window_count": len(windows),
        "word_count": total,
        "covered_words": covered,
        "word_coverage_pct": round(100 * covered / total, 2) if total else None,
        "last_covered_s": transcript.words[last].end if last >= 0 else None,
        "trailing_uncovered_words": total - last - 1,
    }


def comparison_plan(
    transcript: Transcript,
    config: DetectionConfig,
    first=None,
    last=None,
    *,
    fixed_windows=None,
    sample_windows=None,
):
    if sample_windows is not None and sample_windows < 2:
        raise ValueError("Sample at least two windows.")
    if fixed_windows is not None:
        windows = fixed_windows
    elif first is not None or last is not None:
        first = first if first is not None else 0
        last = last if last is not None else len(transcript.words) - 1
        if not 0 <= first < last < len(transcript.words) or last - first + 1 > 120:
            raise ValueError("Select a valid excerpt of 2-120 words.")
        excerpt = highlights._make_window(transcript, first, last)
        excerpt.text = highlights._local_text(transcript, first, last)
        excerpt.text += highlights._local_choices(transcript, excerpt, config)
        windows = [excerpt]
    else:
        windows = highlights._local_windows(transcript, config)
    coverage = window_coverage(transcript, windows)
    if sample_windows is not None and len(windows) > sample_windows:
        # Evenly spaced by eligible window index, including both endpoints.
        steps = sample_windows - 1
        windows = [
            windows[(i * (len(windows) - 1) + steps // 2) // steps] for i in range(sample_windows)
        ]
    prompt = load_prompt(config.prompt_version)
    report = {
        "transcript_sha256": hashlib.sha256(
            json.dumps(transcript.to_dict(), sort_keys=True, ensure_ascii=False).encode()
        ).hexdigest(),
        "config": asdict(config),
        "sampled": first is not None or last is not None or len(windows) < coverage["window_count"],
        "eligible_coverage": coverage,
        "selected_coverage": window_coverage(transcript, windows),
        "system_prompt": prompt,
        "system_prompt_sha256": hashlib.sha256(prompt.encode()).hexdigest(),
        "windows": [
            {
                "first_word": window.first_word,
                "last_word": window.last_word,
                "user_prompt": render_window_prompt(window, config),
            }
            for window in windows
        ],
        "results": [],
    }
    return windows, report


def quality_metrics(transcript, decisions, clips, *, complete_run=True):
    """Report observable proxies; no inference about human approval or relevance."""
    statuses = Counter(d["status"] for d in decisions)
    kept = [d for d in decisions if d["status"] == "accepted"]
    source_s = transcript.words[-1].end - transcript.words[0].start if transcript.words else 0
    return {
        "decision_counts": dict(statuses),
        "verified_hook_count": sum(d.get("hook_status") == "match" for d in decisions),
        "context_expansions_kept": sum("exchange_context" in d for d in kept),
        "question_endings": sum(
            highlights._question(transcript.words[c.end_word].text) for c in clips
        ),
        "mean_duration_s": round(sum(c.end_s - c.start_s for c in clips) / len(clips), 2)
        if clips
        else None,
        "clips_per_source_hour": round(3600 * len(clips) / source_s, 2)
        if complete_run and source_s > 0
        else None,
    }


async def compare(
    transcript, models, config, windows, report, factory=OllamaProvider, *, cues=None
):
    """Use identical prompts/settings sequentially; always release each model."""
    async with async_resources():
        for model in models:
            provider = factory(model)
            started = time.perf_counter()
            candidates = []
            errors = []
            runtime = {}
            window_seconds = []
            try:
                for window in windows:
                    window_start = time.perf_counter()
                    try:
                        result = await provider.detect_highlights(window, config)
                        candidates.extend(result.clips)
                    except Exception as exc:
                        errors.append({"first_word": window.first_word, "error": str(exc)})
                    finally:
                        window_seconds.append(round(time.perf_counter() - window_start, 3))
                if isinstance(provider, MagnitudeBenchmark):
                    runtime = {
                        "requests": provider.requests,
                        "reasoning_effort": "none",
                        "response_format": "json_schema",
                    }
                if isinstance(provider, OllamaProvider):
                    try:
                        async with httpx.AsyncClient(timeout=5) as client:
                            status = (await client.get(f"{provider.url}/api/ps")).json()
                        runtime = {"loaded_models": status.get("models", [])}
                    except Exception as exc:
                        runtime = {"measurement_error": str(exc)}
            finally:
                await provider.release()
            decisions = []
            clips = highlights.build_clips(
                transcript,
                candidates,
                config,
                job_id="comparison",
                decisions=decisions,
                activity=cues,
            )
            report["results"].append(
                {
                    "model": model,
                    "runtime": runtime,
                    "window_seconds": window_seconds,
                    "elapsed_s": round(time.perf_counter() - started, 3),
                    "errors": errors,
                    "window_count": len(windows),
                    "successful_windows_after_retry": len(windows) - len(errors),
                    "quality_metrics": quality_metrics(
                        transcript, decisions, clips, complete_run=not report.get("sampled", False)
                    ),
                    "raw_candidate_count": len(candidates),
                    "accepted_clip_count": len(clips),
                    "duplicate_candidate_count": sum(
                        decision["status"] == "duplicate_proposal" for decision in decisions
                    ),
                    "token_usage": provider.usage
                    if isinstance(provider, MagnitudeBenchmark)
                    else None,
                    "human_review": {
                        "timestamp_accuracy": None,
                        "campaign_relevance": None,
                        "hook_quality": None,
                        "standalone_coherence": None,
                    },
                    "decisions": decisions,
                    "clips": [
                        {
                            "start_s": clip.start_s,
                            "end_s": clip.end_s,
                            "start_word": clip.start_word,
                            "end_word": clip.end_word,
                            "title": clip.title,
                            "hook": clip.hook,
                            "score": clip.score,
                            "reason": clip.reason,
                        }
                        for clip in clips
                    ],
                }
            )
    return report


def prompt_variants(config: DetectionConfig, category: Category, campaign: Campaign | None):
    """Freeze a fair prompt comparison without changing post-processing settings."""
    if category not in PRESETS:
        raise ValueError(f"Unknown category: {category}")
    if campaign is not None and campaign.category != category:
        raise ValueError("Campaign category must match the selected category.")
    config = replace(config, schema_output=True)
    variants = {
        "generic": replace(config, campaign_guidance=""),
        "category": replace(
            config,
            campaign_guidance=selection_guidance(Campaign(name="Benchmark", category=category)),
        ),
    }
    if campaign is not None:
        variants["campaign"] = replace(config, campaign_guidance=selection_guidance(campaign))
    return variants


async def compare_variants(
    transcript, models, variants, windows, report, factory=OllamaProvider, *, cues=None
):
    """Run the same windows sequentially for each prompt and model."""
    for name, config in variants.items():
        variant_report = report["variants"][name]
        await compare(
            transcript, models, config, windows, variant_report, factory=factory, cues=cues
        )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--transcript", type=Path, required=True)
    parser.add_argument("--output", type=Path, default=Path("comparison-results/report.json"))
    parser.add_argument("--model", action="append")
    parser.add_argument("--engine", choices=("ollama", "magnitude"), default="ollama")
    parser.add_argument("--profile", choices=tuple(GUIDANCE), default="standard")
    parser.add_argument("--audio", type=Path, help="Prepared mono PCM16 WAV for gaming activity")
    parser.add_argument(
        "--thumbnails", type=Path, help="Prepared thumbnail directory for gaming activity"
    )
    parser.add_argument("--first-word", type=int)
    parser.add_argument("--last-word", type=int)
    parser.add_argument(
        "--sample-windows", type=int, help="Compare N evenly spaced eligible windows (minimum 2)"
    )
    parser.add_argument("--min-duration", type=float, default=15)
    parser.add_argument("--max-duration", type=float, default=35)
    parser.add_argument("--max-clips", type=int, default=3)
    parser.add_argument(
        "--temperature",
        type=float,
        default=0.0,
        help="Local benchmark only (0–1); freeze a separate plan when changing this.",
    )
    parser.add_argument(
        "--category", choices=sorted(PRESETS), help="Compare generic and category prompts"
    )
    parser.add_argument(
        "--campaign-json", type=Path, help="Add a campaign profile to the comparison"
    )
    parser.add_argument(
        "--run", action="store_true", help="Perform local inference; default is plan only"
    )
    args = parser.parse_args()
    if args.sample_windows is not None and (
        args.sample_windows < 2 or args.first_word is not None or args.last_word is not None
    ):
        parser.error("--sample-windows requires at least two windows and no excerpt bounds.")
    if args.campaign_json and not args.category:
        parser.error("--campaign-json requires --category.")
    if not 0 < args.min_duration < args.max_duration:
        parser.error("Duration range must be positive and increasing.")
    if not 1 <= args.max_clips <= 50:
        parser.error("Max clips must be between 1 and 50.")
    if not 0 <= args.temperature <= 1:
        parser.error("--temperature must be between 0 and 1.")
    transcript = Transcript.load(args.transcript)
    config = DetectionConfig(
        temperature=args.temperature,
        profile=args.profile,
        schema_output=True,
        min_duration_s=args.min_duration,
        max_duration_s=args.max_duration,
        max_clips=args.max_clips,
    )
    windows, report = comparison_plan(
        transcript, config, args.first_word, args.last_word, sample_windows=args.sample_windows
    )
    cues = None
    if args.audio or args.thumbnails:
        if args.profile != "gaming":
            parser.error("Activity inputs require --profile gaming.")
        if (
            args.audio
            and not args.audio.is_file()
            or args.thumbnails
            and not args.thumbnails.is_dir()
        ):
            parser.error("Activity inputs must exist.")
        cues = activity.measure(args.audio, args.thumbnails)
        report["activity"] = asdict(cues)
    variants = None
    if args.category:
        try:
            campaign = (
                Campaign.model_validate_json(args.campaign_json.read_text(encoding="utf-8"))
                if args.campaign_json
                else None
            )
            variants = prompt_variants(config, args.category, campaign)
        except (ValueError, OSError) as exc:
            parser.error(str(exc))
        report["category"] = args.category
        report["variants"] = {
            name: {
                **comparison_plan(transcript, variant, fixed_windows=windows)[1],
                "sampled": report["sampled"],
                "eligible_coverage": report["eligible_coverage"],
            }
            for name, variant in variants.items()
        }
    if args.engine == "magnitude" and not args.model:
        parser.error("Choose an installed local --model from 'magnitude models list'.")
    report["engine"] = args.engine
    models = args.model or ["qwen3:4b-instruct", "llama3.1:8b"]
    report["models"] = models
    report["mode"] = "local_inference" if args.run else "plan_only"
    if args.run:
        # Do not compete with an active server on the same small GPU. A
        # cross-process lock is not claimed by the in-process resource gate.
        try:
            health = httpx.get(
                "http://127.0.0.1:8000/api/health", timeout=3, trust_env=False
            ).json()
        except httpx.ConnectError:
            health = {}
        if health.get("running_job") or health.get("queued"):
            parser.error("Wait for application jobs to finish before comparison.")
        if args.engine == "magnitude":
            factory = MagnitudeBenchmark
            try:
                installed = local_models()
            except httpx.HTTPError as exc:
                parser.error(f"Cannot reach local Magnitude: {exc}")
            if set(models) - {m["id"] for m in installed}:
                parser.error("Choose an installed local model from 'magnitude models list'.")
            report["installed_models"] = [m for m in installed if m["id"] in models]
        else:
            factory = OllamaProvider
            tags = httpx.get("http://localhost:11434/api/tags", timeout=5).json()
            report["installed_models"] = [
                model for model in tags.get("models", []) if model.get("name") in models
            ]
        if variants is None:
            asyncio.run(
                compare(transcript, models, config, windows, report, factory=factory, cues=cues)
            )
        else:
            asyncio.run(
                compare_variants(
                    transcript, models, variants, windows, report, factory=factory, cues=cues
                )
            )
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(args.output)
    print(f"Saved {report['mode']} comparison to {args.output}")


if __name__ == "__main__":
    main()
