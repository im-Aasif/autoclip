"""Offline-only paired challengers. No reference labels or production ranking inputs."""

import hashlib
import json
import re

from .pipeline.transcript import Transcript
from .providers import DetectionConfig


def _repair(words, first, last, start, end, config):
    # Only skip a short dependent fragment, never a complete opening sentence.
    if first and not words[first - 1].ends_sentence and words[first].text[:1].islower():
        for i in range(first + 1, min(last, first + 12) + 1):
            if words[i].start - start > 4:
                break
            if words[i - 1].ends_sentence:
                if end - words[i].start >= config.min_duration_s:
                    start = words[i].start
                break
    return start, end


def _answer(words, first, last, start, end, config):
    # English probe, deliberately conservative: require a question and a proper-name cue.
    question = " ".join(w.text for w in words[max(first, last - 24) : last + 1])
    if not re.search(r"\b(who|whose|name|called)\b[^?]*\?\s*$", question, re.I):
        return start, end
    named = False
    for i in range(last + 1, min(len(words), last + 19)):
        word = words[i]
        if (
            word.start - words[i - 1].end > config.pause_limit_s
            or word.end - start > config.max_duration_s
            or word.end - end > 8
        ):
            break
        token = word.text.strip(' .!?,”“"')
        if re.fullmatch(r"[A-Z][a-z]+", token) and token not in {
            "It",
            "The",
            "That",
            "He",
            "She",
            "His",
            "Her",
            "My",
            "We",
            "Well",
            "Yes",
            "No",
        }:
            named = True
        if word.ends_sentence:
            if named and not word.text.rstrip().endswith("?"):
                return start, max(end, word.end)
            break
    return start, end


def _events(transcript, activity, duration, config, visual):
    if not visual and config.min_duration_s > 10:
        return
    length = max(config.min_duration_s, min(config.max_duration_s, 15 if visual else 7))
    if length > duration:
        return
    for t in activity.get("visual" if visual else "audio", []):
        if not 0 <= t < duration:
            continue
        start = min(max(0, t - length * 0.4), duration - length)
        end = start + length
        i, j = transcript.indices_in_range(start, end)
        if visual:
            # A change in a word-free interval is a review lead, not an action label.
            if i == j:
                yield start, end
        elif any(
            abs(w.start - t) <= 1.5 and w.text.rstrip().endswith(("!", "?"))
            for w in transcript.words[i:j]
        ):
            yield start, end


def challengers(transcript: Transcript, run: dict, clips: list[dict], duration: float):
    raw = json.dumps(transcript.to_dict(), sort_keys=True, ensure_ascii=False).encode()
    if hashlib.sha256(raw).hexdigest() != run["transcript_sha256"]:
        raise ValueError("Challenger transcript does not match the baseline.")
    config = DetectionConfig(**run["config"])
    original = [(clip["start_s"], clip["end_s"]) for clip in clips]
    for name, repair in [("opening", _repair), ("named_answer", _answer)]:
        if name == "named_answer" and config.profile != "podcast":
            continue
        revised = []
        for start, end in original:
            first, stop = transcript.indices_in_range(start, end)
            bounds = (start, end)
            if first < stop:
                bounds = repair(transcript.words, first, stop - 1, start, end, config)
            if bounds[1] > duration or bounds[1] - bounds[0] < config.min_duration_s:
                bounds = (start, end)
            revised.append(bounds)
        yield name, revised
    if config.profile == "gaming":
        for name, visual in [("short_reaction", False), ("visual_only", True)]:
            revised = original.copy()
            for start, end in _events(
                transcript, run.get("activity", {}), duration, config, visual
            ):
                if any(start < b and end > a for a, b in original):
                    continue
                # Allow at most one new lead per trial, displacing only the last ranked pick.
                revised = [*original[: config.max_clips - 1], (start, end)]
                break
            yield name, revised
