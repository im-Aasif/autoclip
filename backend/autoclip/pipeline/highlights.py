"""Highlight detection — transcript in, ranked clips out.

The transcript is cut into overlapping windows so that long videos fit inside
small context windows, each window is scored by the configured provider, and the
resulting candidates are merged, deduplicated, boundary-refined, and ranked.

Overlap matters: a clip straddling a window edge would otherwise be seen only in
halves by both windows and proposed by neither. The overlap costs tokens and
buys back the clips that live on the seams.
"""

from __future__ import annotations

import asyncio
import json
import logging
from bisect import bisect_right
from collections.abc import Callable
from pathlib import Path

from ..db.models import Clip, new_id
from ..profiles import IDEAL_SECONDS
from ..providers import ClipCandidate, DetectionConfig, LLMProvider, TranscriptWindow
from ..providers.base import load_prompt, render_window_prompt
from ..providers.ollama_provider import CONTEXT_LENGTH
from . import boundaries
from .activity import Activity
from .prepare import Silence
from .text import normalised_tokens
from .transcript import Transcript

log = logging.getLogger(__name__)

#: Window length and overlap in seconds of speech.
WINDOW_S = 8 * 60
OVERLAP_S = 60

#: Two candidates covering this much of the same words are the same clip.
DEDUPE_IOU = 0.4

#: Hosted providers tolerate parallel windows; a local model is already
#: saturating the GPU, so extra concurrency only adds contention.
HOSTED_CONCURRENCY = 3
LOCAL_CONCURRENCY = 1

# Editorial scoring is deliberately deterministic. Small models are useful for
# proposing moments, but their absolute 0-100 scores are not trustworthy enough
# to be the final ranking signal.
IDEAL_MIN_DURATION_S = 18.0
IDEAL_MAX_DURATION_S = 35.0
MIN_PUBLISHABLE_SCORE = 50
MAX_INTERNAL_PAUSE_S = boundaries.MAX_INTERNAL_PAUSE_S

_OPENING_PRONOUNS = {
    "he",
    "her",
    "hers",
    "him",
    "his",
    "it",
    "its",
    "she",
    "that",
    "they",
    "this",
}
_WEAK_OPENERS = {"and", "anyway", "because", "but", "so", "then", "um", "well", "yeah"}


class HighlightError(RuntimeError):
    """Highlight detection produced nothing usable."""


def build_windows(
    transcript: Transcript,
    *,
    window_s: float = WINDOW_S,
    overlap_s: float = OVERLAP_S,
    max_words: int = 1200,
) -> list[TranscriptWindow]:
    """Split a transcript into overlapping windows.

    Preconditions:
        overlap_s is less than window_s, otherwise windows would never advance.
    """
    if not transcript.words:
        return []
    if overlap_s >= window_s:
        raise ValueError("overlap_s must be smaller than window_s")
    if window_s <= 0 or overlap_s < 0 or max_words < 2:
        raise ValueError("window_s/max_words must be positive and overlap_s non-negative")

    windows: list[TranscriptWindow] = []
    total_words = len(transcript.words)
    cursor = 0
    warnings = transcript.quality_warnings()

    while cursor < total_words:
        window_start_time = transcript.words[cursor].start
        window_end_time = window_start_time + window_s

        last = cursor
        while (
            last + 1 < total_words
            and last - cursor + 1 < max_words
            and transcript.words[last + 1].end <= window_end_time
        ):
            last += 1

        windows.append(_make_window(transcript, cursor, last, warnings))

        if last >= total_words - 1:
            break

        # Step forward by (window - overlap), measured in time then converted
        # back to a word index so overlap stays constant regardless of pace.
        next_time = transcript.words[last].end - overlap_s
        next_cursor = transcript.index_at_time(next_time)
        # Dense speech can hit the word budget before the time limit. Bound
        # overlap by half a window to avoid advancing just one word per request.
        cursor = max(cursor + max(1, (last - cursor + 1) // 2), next_cursor)

    return windows


def _make_window(
    transcript: Transcript, first: int, last: int, warnings: list[str] | None = None
) -> TranscriptWindow:
    start_s, end_s = transcript.time_range(first, last)
    words = transcript.slice(first, last)
    speakers = sorted({w.speaker for w in words if w.speaker})
    return TranscriptWindow(
        text=render_window_text(transcript, first, last),
        first_word=first,
        last_word=last,
        duration_s=end_s - start_s,
        speakers=speakers,
        language=transcript.language,
        quality_warnings=warnings if warnings is not None else transcript.quality_warnings(),
    )


def render_window_text(transcript: Transcript, first: int, last: int) -> str:
    """Render words as ``[index]word`` so the model can cite exact positions.

    Tagging every word is verbose, but it's the reason the model can't
    miscount — it never has to derive an index, only copy one.
    """
    parts: list[str] = []
    current_speaker: str | None = None

    for index in range(first, min(last + 1, len(transcript.words))):
        word = transcript.words[index]
        if word.speaker and word.speaker != current_speaker:
            current_speaker = word.speaker
            parts.append(f"\n<{word.speaker}>")
        parts.append(f"[{index}]{word.text} ({word.start:.2f}-{word.end:.2f}s)")

    return " ".join(parts).strip()


def _local_text(transcript: Transcript, first: int, last: int) -> str:
    """Group local input by thought, keeping exact word IDs for grounding."""
    words = transcript.words
    segments = {s.first_word for s in transcript.segments if first < s.first_word <= last}
    lines = []
    start = first
    for end in range(first, last + 1):
        complete = boundaries.complete_end(transcript, end)
        if (
            end != last
            and not complete
            and end + 1 not in segments
            and words[end].speaker == words[end + 1].speaker
        ):
            continue
        label = "Question" if _question(words[end].text) else "Sentence" if complete else "Fragment"
        speaker = f" <{words[start].speaker}>" if words[start].speaker else ""
        text = " ".join(f"[{i}]{words[i].text}" for i in range(start, end + 1))
        lines.append(f"{label}{speaker} ({words[start].start:.2f}-{words[end].end:.2f}s) {text}")
        start = end + 1
    return "\n".join(lines)


def _local_choices(
    transcript: Transcript, window: TranscriptWindow, config: DetectionConfig
) -> str:
    """Offer concrete cuts so small models needn't calculate times or count words."""
    first, last = window.first_word, window.last_word
    words = transcript.words
    ends = [i for i in range(first, last + 1) if boundaries.complete_end(transcript, i)]
    starts = [i for i in range(first, last) if i == 0 or boundaries.complete_end(transcript, i - 1)]
    # Sparse punctuation: ASR starts are suggestions only, never evidence of a payoff.
    segments = [s.first_word for s in transcript.segments if first <= s.first_word < last]
    # Discover possible payoffs first. Keep alternative setups until sampling,
    # rather than committing to the shortest cut at every sentence start.
    setups = sorted(
        {
            snapped
            for i in starts + segments
            if (snapped := boundaries.snap_start_to_sentence(transcript, i)) >= first
        }
    )
    payoffs = []
    for end in ends:
        valid = [
            start
            for start in setups
            if start < end
            and config.min_duration_s
            <= words[end].end - words[start].start
            <= config.max_duration_s
        ]
        if valid:
            payoffs.append((end, valid))
    if not payoffs:
        return ""

    # Spread the prompt budget across early, middle and late payoffs.
    count = min(5, len(payoffs))
    sampled = [payoffs[round(i * (len(payoffs) - 1) / max(1, count - 1))] for i in range(count)]
    # Cover each payoff before spending spare rows on alternative setups.
    cuts: dict[tuple[int, int], None] = {}
    for offset in range(5):
        for i, (end, valid) in enumerate(sampled):
            last_setup = len(valid) - 1
            picks = (last_setup, 0, last_setup // 2, last_setup // 4, round(0.75 * last_setup))
            index = picks[(i % 3 + offset) % len(picks)]
            cuts[valid[index], end] = None
    options = []
    for start, end in list(cuts)[:5]:
        duration = words[end].end - words[start].start
        hook = transcript.text_between(start, min(start + 5, end))
        options.append(f"{start} to {end} | {duration:.1f}s | {hook}")
    return (
        "\n---\nIdentify the strongest payoff first, then include enough setup to understand it. "
        "These measured ranges are examples, not a whitelist. Return no clips if none work. "
        "Copy the start, end and hook together from one row or cite an exact alternative. "
        "Do not quote the entire clip.\nstart to end | duration | hook\n" + "\n".join(options)
    )


def _local_windows(
    transcript: Transcript, config: DetectionConfig, *, expand: bool = False
) -> list[TranscriptWindow]:
    """Build bounded local prompts, allowing longer clips without growing num_ctx.

    The estimate deliberately charges for timestamp/index punctuation separately
    from UTF-8 text. It is not a model-specific tokenizer; the remaining context
    is reserved for output, chat framing and validation feedback on a retry.
    """
    if not transcript.words:
        return []
    words = transcript.words
    if words[-1].end - words[0].start < config.min_duration_s:
        return []
    warnings = transcript.quality_warnings()
    empty = TranscriptWindow(
        text="",
        first_word=0,
        last_word=len(words) - 1,
        language=transcript.language,
        quality_warnings=warnings,
    )
    overhead = load_prompt(config.prompt_version) + render_window_prompt(empty, config)
    # 1536 tokens are not available to the input: reserve response and repair.
    budget = CONTEXT_LENGTH - 1536 - (len(overhead.encode("utf-8")) + 2) // 3
    costs = [
        10 + (len(w.text.encode("utf-8")) + len((w.speaker or "").encode("utf-8")) + 2) // 3
        for w in words
    ]
    starts = [w.start for w in words]
    windows: list[TranscriptWindow] = []
    cursor = 0
    # Retain the established small requests for ordinary 15-second minimums.
    word_limit = 120 if config.min_duration_s <= 20 and not expand else CONTEXT_LENGTH
    window_s = max(120.0, config.min_duration_s * 2)
    overlap_s = max(20.0, config.min_duration_s)
    pause_limit = config.pause_limit_s
    limited_by_context = False
    while cursor < len(words):
        last = cursor
        used = 0
        # A punctuation-poor answer may need a little more room for its payoff.
        has_end = False
        while (
            last < len(words)
            and (last - cursor < word_limit or (not has_end and last - cursor < 160))
            and (last == cursor or transcript.pause_before(last) <= pause_limit)
            and (last == cursor or words[last].end <= words[cursor].start + window_s)
            and used + costs[last] <= budget
        ):
            used += costs[last]
            if words[last].end - words[cursor].start >= config.min_duration_s:
                has_end = has_end or boundaries.complete_end(transcript, last)
            last += 1
        if last == cursor:
            raise HighlightError(
                "Ollama's local context cannot fit the transcript and prompt. "
                "Shorten campaign guidance or use a hosted provider."
            )
        window = _make_window(transcript, cursor, last - 1, warnings)
        if window.duration_s >= config.min_duration_s:
            window.text = _local_text(transcript, cursor, last - 1)
            choices = _local_choices(transcript, window, config)
            if len(choices.encode("utf-8")) <= (budget - used) * 2:
                window.text += choices
            windows.append(window)
        if last == len(words):
            break
        if transcript.pause_before(last) > pause_limit:
            cursor = last
            continue
        limited_by_context = True
        next_time = words[last - 1].end - overlap_s
        next_cursor = bisect_right(starts, next_time) - 1
        # Permit up to 75% overlap when longer clips need seam coverage, while
        # bounding requests to at most roughly four per window's worth of words.
        # Ordinary short-clip jobs retain their existing half-window bound.
        divisor = 4 if config.min_duration_s > 20 or expand else 2
        cursor = max(cursor + max(1, (last - cursor + divisor - 1) // divisor), next_cursor)

    if not windows and limited_by_context:
        if word_limit == 120:
            return _local_windows(transcript, config, expand=True)
        raise HighlightError(
            f"The {config.min_duration_s:g}s minimum clip length cannot fit in Ollama's "
            "local context for this transcript. Reduce the minimum clip length, shorten "
            "campaign guidance, or use a hosted provider."
        )
    return windows


# --------------------------------------------------------------------------
# Detection
# --------------------------------------------------------------------------


async def detect(
    transcript: Transcript,
    provider: LLMProvider,
    config: DetectionConfig,
    *,
    job_id: str,
    silences: list[Silence] | None = None,
    on_progress: Callable[[float], None] | None = None,
    activity: Activity | None = None,
    diagnostics_path: Path | None = None,
) -> list[Clip]:
    """Run detection across the whole transcript and return ranked clips."""
    windows = (
        _local_windows(transcript, config)
        if provider.name == "ollama"
        else build_windows(transcript)
    )
    if not transcript.words:
        raise HighlightError("The transcript is empty, so there is nothing to clip.")
    log.info("Detecting highlights across %d window(s) with %s.", len(windows), provider.name)

    concurrency = LOCAL_CONCURRENCY if provider.name == "ollama" else HOSTED_CONCURRENCY
    semaphore = asyncio.Semaphore(concurrency)
    completed = 0
    lock = asyncio.Lock()
    outcomes: list[dict] = []
    quality_warnings = transcript.quality_warnings()
    for warning in quality_warnings:
        log.warning("Transcript review: %s", warning)

    def save_diagnostics(clips: list[Clip] | None = None) -> None:
        if diagnostics_path is None:
            return
        payload = {
            "profile": config.profile,
            "provider": provider.name,
            "model": provider.model,
            "prompt_version": config.prompt_version,
            "duration_range_s": [config.min_duration_s, config.max_duration_s],
            "temperature": config.temperature,
            "language": transcript.language,
            "quality_warnings": quality_warnings,
            "windows": outcomes,
            "final_clip_count": len(clips or []),
        }
        diagnostics_path.parent.mkdir(parents=True, exist_ok=True)
        temporary = diagnostics_path.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(diagnostics_path)

    if not windows:
        save_diagnostics()
        return []

    async def run_window(window: TranscriptWindow) -> list[ClipCandidate]:
        nonlocal completed
        async with semaphore:
            outcome: dict = {
                "first_word": window.first_word,
                "last_word": window.last_word,
                "duration_s": window.duration_s,
                "prompt_characters": len(window.text),
            }
            try:
                result = await provider.detect_highlights(window, config)
                candidates = result.clips
                outcome.update(status="ok", candidates=[c.model_dump() for c in candidates])
            except Exception as exc:
                # One bad window shouldn't lose the whole video's other windows.
                log.warning(
                    "Window %d-%d failed (%s); continuing with the remaining windows.",
                    window.first_word,
                    window.last_word,
                    exc,
                )
                candidates = []
                outcome.update(status="failed", error=str(exc))
            outcomes.append(outcome)
            async with lock:
                completed += 1
                if on_progress:
                    on_progress(completed / len(windows))
            return candidates

    results = await asyncio.gather(*(run_window(w) for w in windows))
    candidates = [c for group in results for c in group]
    save_diagnostics()

    failures = [outcome for outcome in outcomes if outcome["status"] == "failed"]
    if failures and not candidates:
        raise HighlightError(
            f"{provider.name}: {len(failures)} of {len(windows)} highlight windows failed; "
            f"no candidates were returned. First provider error: {failures[0]['error']}"
        )

    if not candidates:
        log.info("No highlights proposed in %d successfully processed windows.", len(windows))
        return []

    log.info("Providers proposed %d raw candidates.", len(candidates))
    decisions: list[dict] = []
    clips = build_clips(
        transcript,
        candidates,
        config,
        job_id=job_id,
        silences=silences or [],
        activity=activity,
        decisions=decisions,
    )
    outcomes.append({"status": "editorial_checks", "decisions": decisions})
    save_diagnostics(clips)
    if not clips:
        counts: dict[str, int] = {}
        for decision in decisions:
            status = decision["status"]
            counts[status] = counts.get(status, 0) + 1
        log.info("No candidates passed editorial validation: %s", counts)
    return clips


def _question(text: str) -> bool:
    return text.rstrip("\"'”’»)] ").endswith(("?", "？", "؟"))


def _exchange_context(
    transcript: Transcript, start: int, end: int, maximum: float
) -> tuple[int, int]:
    """Recover one adjacent question or answer without displacing the proposed payoff."""
    words = transcript.words
    first = boundaries.snap_start_to_sentence(transcript, start)
    last = boundaries.snap_end_to_sentence(transcript, end)
    if _question(words[last].text) and last + 1 < len(words):
        # Do not attach the next topic to a rhetorical question after a full story.
        if not any(w.ends_sentence for w in words[first:last]):
            answer = boundaries.snap_end_to_sentence(transcript, last + 1)
            if (
                boundaries.complete_end(transcript, answer)
                and not _question(words[answer].text)
                and words[answer].end - words[first].start <= maximum
                and all(
                    transcript.pause_before(i) <= MAX_INTERNAL_PAUSE_S
                    for i in range(last + 1, answer + 1)
                )
            ):
                return start, answer
    elif first and _question(words[first - 1].text):
        opening = _normalised_tokens(words[first].text)
        if opening and opening[0] in _OPENING_PRONOUNS | {"yes", "no", "because", "yeah"}:
            question = boundaries.snap_start_to_sentence(transcript, first - 1)
            if words[last].end - words[question].start <= maximum and all(
                transcript.pause_before(i) <= MAX_INTERNAL_PAUSE_S
                for i in range(question + 1, first + 1)
            ):
                return question, end
    return start, end


def _podcast_payoff(transcript: Transcript, start: int, end: int, maximum: float) -> int:
    """Keep a short spoken answer after a question or a contrast such as 'not X. It's Y.'"""
    words = transcript.words
    last = boundaries.snap_end_to_sentence(transcript, end)
    if last + 1 >= len(words) or not words[last].ends_sentence:
        return end
    answer = boundaries.snap_end_to_sentence(transcript, last + 1)
    if (
        answer - last > 14
        or not words[answer].ends_sentence
        or _question(words[answer].text)
        or words[answer].end - words[boundaries.snap_start_to_sentence(transcript, start)].start
        > maximum
        or any(
            transcript.pause_before(i) > MAX_INTERNAL_PAUSE_S for i in range(last + 1, answer + 1)
        )
    ):
        return end
    tail = transcript.text_between(max(start, last - 8), last).lower().replace("’", "'")
    next_text = transcript.text_between(last + 1, answer).lower().replace("’", "'")
    contrast = any(token in tail.split() for token in ("not", "isn't", "wasn't", "aren't"))
    if _question(words[last].text) or (
        contrast and next_text.startswith(("it's ", "it is ", "instead ", "but ", "rather "))
    ):
        return answer
    return end


def build_clips(
    transcript: Transcript,
    candidates: list[ClipCandidate],
    config: DetectionConfig,
    *,
    job_id: str,
    silences: list[Silence] | None = None,
    activity: Activity | None = None,
    decisions: list[dict] | None = None,
) -> list[Clip]:
    """Validate and refine all proposals, then deduplicate and rank survivors."""
    clips: list[Clip] = []
    ideal_min, ideal_max = IDEAL_SECONDS.get(
        config.profile, (IDEAL_MIN_DURATION_S, IDEAL_MAX_DURATION_S)
    )
    clip_decisions: dict[str, dict] = {}
    for candidate in candidates:
        decision: dict = {"candidate": candidate.model_dump(), "status": "accepted"}
        if decisions is not None:
            decisions.append(decision)
        if not 0 <= candidate.start_word_index < candidate.end_word_index < len(transcript.words):
            decision["status"] = "invalid_indices"
            continue
        # Verify what the provider actually proposed before our sentence snap
        # adds context. Never punish the provider for our own boundary change.
        hook_status = _hook_status(
            transcript, candidate.hook, candidate.start_word_index, candidate.end_word_index
        )
        decision["hook_status"] = hook_status
        if hook_status != "match":
            decision["status"] = "shifted_hook" if hook_status == "shifted" else "unverifiable_hook"
            continue
        start, end = _exchange_context(
            transcript, candidate.start_word_index, candidate.end_word_index, config.max_duration_s
        )
        if config.profile == "podcast":
            end = _podcast_payoff(transcript, start, end, config.max_duration_s)
        if (start, end) != (candidate.start_word_index, candidate.end_word_index):
            decision["exchange_context"] = {"start_word": start, "end_word": end}
        boundary = boundaries.refine(
            transcript,
            start,
            end,
            silences=silences or [],
            min_duration_s=config.min_duration_s,
            max_duration_s=config.max_duration_s,
        )
        if boundary is None:
            decision["status"] = "invalid_duration_or_boundary"
            log.debug(
                "Dropped candidate %d-%d: no valid boundary within the duration range.",
                candidate.start_word_index,
                candidate.end_word_index,
            )
            continue

        if config.profile != "standard":
            # A pause can end a speech block mid-phrase. Do not treat it as a payoff.
            final = transcript.words[boundary.end_word]
            unfinished = (
                not final.ends_sentence
                and transcript.language.split("-")[0] in ("", "en")
                and final.text.lower().rstrip(",;:") in {"by", "from", "into", "about", "until"}
            )
            if unfinished or not boundaries.complete_end(transcript, boundary.end_word):
                decision["status"] = "incomplete_payoff"
                continue

        largest_pause = max(
            (
                transcript.pause_before(index)
                for index in range(boundary.start_word + 1, boundary.end_word + 1)
            ),
            default=0.0,
        )
        decision["largest_internal_pause_s"] = largest_pause
        if largest_pause > config.pause_limit_s:
            decision["status"] = "excessive_internal_silence"
            continue

        score, penalties = _editorial_score(
            transcript,
            boundary.start_word,
            boundary.end_word,
            candidate.score,
            hook_status=hook_status,
            ideal_min_duration_s=(
                (config.preferred_min_duration_s or config.min_duration_s)
                if config.campaign_duration_ranking
                else ideal_min
            ),
            ideal_max_duration_s=(
                (config.preferred_max_duration_s or config.max_duration_s)
                if config.campaign_duration_ranking
                else ideal_max
            ),
        )
        # Activity can reorder publishable clips, never rescue an invalid proposal.
        if config.profile == "gaming" and activity and score >= MIN_PUBLISHABLE_SCORE:
            cues = activity.cues(boundary.start_s, boundary.end_s)
            decision["activity"] = cues
            score = min(100, score + 2 * len(cues))
        decision.update(score=score, penalties=penalties)
        decision["refined_range"] = {
            "start_word": boundary.start_word,
            "end_word": boundary.end_word,
            "start_s": boundary.start_s,
            "end_s": boundary.end_s,
        }
        if score < MIN_PUBLISHABLE_SCORE:
            decision["status"] = "below_score_threshold"
            log.debug(
                "Dropped candidate %d-%d: deterministic score %d (%s).",
                candidate.start_word_index,
                candidate.end_word_index,
                score,
                ", ".join(penalties),
            )
            continue

        reason = candidate.reason.strip()
        if decision.get("activity"):
            reason = f"{reason} Activity: {', '.join(decision['activity'])}.".strip()
        if penalties:
            note = "Auto checks: " + "; ".join(penalties) + "."
            reason = f"{reason} {note}".strip()

        clips.append(
            Clip(
                id=new_id(),
                job_id=job_id,
                start_s=boundary.start_s,
                end_s=boundary.end_s,
                start_word=boundary.start_word,
                end_word=boundary.end_word,
                title=candidate.title.strip()
                or transcript.text_between(
                    boundary.start_word, min(boundary.start_word + 8, boundary.end_word)
                ),
                hook=transcript.text_between(
                    boundary.start_word, min(boundary.start_word + 7, boundary.end_word)
                ),
                score=score,
                reason=reason,
            )
        )
        decision["clip_id"] = clips[-1].id
        clip_decisions[clips[-1].id] = decision

    # Refinement can move edges enough that two survivors now overlap.
    clips = _dedupe_clips(clips)
    distinct_ids = {clip.id for clip in clips}
    clips.sort(key=lambda c: c.score, reverse=True)
    if config.profile == "standard":
        clips = clips[: config.max_clips]
    else:
        clips = _spread_picks(clips, config.max_clips, transcript.words[-1].end)
    kept_ids = {clip.id for clip in clips}
    for clip_id, decision in clip_decisions.items():
        if clip_id not in kept_ids:
            decision["status"] = "rank_limit" if clip_id in distinct_ids else "duplicate_proposal"

    # Retain distinct alternate boundaries in diagnostics without creating more exports.
    if config.profile != "standard" and decisions is not None:
        for alt in decisions:
            if alt["status"] != "duplicate_proposal":
                continue
            cut = alt["refined_range"]
            for kept in clips:
                overlap = _iou(cut["start_word"], cut["end_word"], kept.start_word, kept.end_word)
                if DEDUPE_IOU < overlap < 1:
                    alternatives = clip_decisions[kept.id].setdefault("alternative_cuts", [])
                    if cut not in alternatives:
                        alternatives.append(cut)
                    break

    for rank, clip in enumerate(clips, start=1):
        clip.rank = rank

    log.info("Produced %d final clips.", len(clips))
    return clips


def _normalised_tokens(text: str) -> list[str]:
    return normalised_tokens(text)


def _hook_status(transcript: Transcript, hook: str, start_word: int, end_word: int) -> str:
    """Return ``match``, ``shifted``, ``absent``, or ``missing`` for a hook.

    A hook found later inside the candidate is conclusive evidence that the
    model described a different opening than the indices it returned. That
    candidate is rejected. A hook not found at all receives a score penalty:
    it may be a paraphrase from a weaker model, but it is not silently trusted.
    """
    hook_tokens = _normalised_tokens(hook)
    if not hook_tokens:
        return "missing"

    actual = [_normalised_tokens(word.text) for word in transcript.slice(start_word, end_word)]
    actual_tokens = [token for tokens in actual for token in tokens]
    size = len(hook_tokens)
    if actual_tokens[:size] == hook_tokens:
        return "match"

    for offset in range(1, len(actual_tokens) - size + 1):
        if actual_tokens[offset : offset + size] == hook_tokens:
            return "shifted"
    return "absent"


def _editorial_score(
    transcript: Transcript,
    start_word: int,
    end_word: int,
    raw_score: int,
    *,
    hook_status: str,
    ideal_min_duration_s: float = IDEAL_MIN_DURATION_S,
    ideal_max_duration_s: float = IDEAL_MAX_DURATION_S,
) -> tuple[int, list[str]]:
    """Apply reproducible penalties to a model's subjective score."""
    penalties: list[tuple[int, str]] = []
    words = transcript.slice(start_word, end_word)
    tokens = [_normalised_tokens(word.text) for word in words]
    flat = [part for token in tokens for part in token]

    if hook_status == "absent":
        penalties.append((20, "quoted hook is not in the selected range"))
    elif hook_status == "missing":
        penalties.append((8, "model supplied no verifiable hook"))

    segment_starts = {segment.first_word for segment in transcript.segments}
    complete_opening = (
        start_word == 0
        or transcript.words[start_word - 1].ends_sentence
        or start_word in segment_starts
        or boundaries.repairs_segment_start(transcript, start_word)
    )
    if not complete_opening:
        penalties.append((18, "opening is not a sentence or transcript-segment boundary"))

    if (
        start_word > 0
        and start_word in segment_starts
        and not boundaries.complete_end(transcript, start_word - 1)
    ):
        penalties.append((8, "opening is an ASR segment break, not a complete thought boundary"))

    if flat and flat[0] in _WEAK_OPENERS:
        penalties.append((10, f"weak opening word '{flat[0]}'"))
    if flat and flat[0] in _OPENING_PRONOUNS:
        penalties.append((12, f"opening pronoun '{flat[0]}' may lack context"))

    segment_ends = {segment.last_word for segment in transcript.segments}
    if not transcript.words[end_word].ends_sentence and end_word not in segment_ends:
        penalties.append((15, "ending has no complete payoff boundary"))

    if _question(transcript.words[end_word].text):
        penalties.append((8, "closing question may leave the viewer without an answer"))

    repeated = any(flat[index : index + 4] == [flat[index]] * 4 for index in range(len(flat) - 3))
    if repeated:
        penalties.append((5, "long consecutive repetition needs transcript review"))

    duration = transcript.words[end_word].end - transcript.words[start_word].start
    if duration > ideal_max_duration_s:
        amount = min(20, max(5, round(duration - ideal_max_duration_s)))
        penalties.append((amount, f"{duration:.1f}s exceeds the {ideal_max_duration_s:.0f}s ideal"))
    elif duration < ideal_min_duration_s:
        penalties.append((5, f"{duration:.1f}s is shorter than the ideal range"))

    score = max(0, min(100, raw_score - sum(amount for amount, _ in penalties)))
    return score, [label for _, label in penalties]


def dedupe(
    candidates: list[ClipCandidate], *, iou_threshold: float = DEDUPE_IOU
) -> list[ClipCandidate]:
    """Greedily keep the highest-scoring candidate from each overlapping cluster.

    Overlapping windows mean the same moment is often proposed two or three
    times, sometimes with slightly different edges. Highest score wins.
    """
    ordered = sorted(candidates, key=lambda c: c.score, reverse=True)
    kept: list[ClipCandidate] = []

    for candidate in ordered:
        if any(
            _iou(
                candidate.start_word_index,
                candidate.end_word_index,
                existing.start_word_index,
                existing.end_word_index,
            )
            > iou_threshold
            for existing in kept
        ):
            continue
        kept.append(candidate)

    return kept


def _spread_picks(clips: list[Clip], limit: int, duration: float) -> list[Clip]:
    """Break close editorial contests in favor of a different part of the recording."""
    if not clips:
        return []
    radius = min(180.0, duration / max(1, limit))
    remaining = list(clips)
    chosen: list[Clip] = []
    while remaining and len(chosen) < limit:

        def priority(clip: Clip) -> float:
            if not chosen or radius <= 0:
                return clip.score
            nearest = min(abs(clip.start_s - other.start_s) for other in chosen)
            return clip.score - 12 * max(0.0, 1 - nearest / radius)

        best = max(remaining, key=priority)
        chosen.append(best)
        remaining.remove(best)
    return chosen


def _dedupe_clips(clips: list[Clip], *, iou_threshold: float = DEDUPE_IOU) -> list[Clip]:
    ordered = sorted(clips, key=lambda c: c.score, reverse=True)
    kept: list[Clip] = []
    for clip in ordered:
        if any(
            _iou(clip.start_word, clip.end_word, other.start_word, other.end_word) > iou_threshold
            for other in kept
        ):
            continue
        kept.append(clip)
    return kept


def _iou(a_start: int, a_end: int, b_start: int, b_end: int) -> float:
    """Intersection over union of two inclusive index ranges."""
    intersection = max(0, min(a_end, b_end) - max(a_start, b_start) + 1)
    if intersection == 0:
        return 0.0
    union = (a_end - a_start + 1) + (b_end - b_start + 1) - intersection
    return intersection / union if union else 0.0
