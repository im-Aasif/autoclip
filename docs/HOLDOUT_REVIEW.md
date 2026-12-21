# Independent playback review

Use a new recording you have permission to process. Do not reuse the gameplay, podcast or JWST examples used for tuning. Use a separate source for each test, keep it out of the repository, and keep all output under the ignored `comparison-results/` directory. This is a local review protocol, not an automatic quality grade.

## Before viewing suggestions

1. Have an editor watch the source and record reference cuts in `references.json`, in seconds from source start. Use the actual media duration, not the timestamp of the last spoken word. Include missed opportunities, especially silent action. Each focus is `opening`, `named_answer`, `short_reaction`, `visual_only` or `other`. Example format (invented times):

```json
{"duration_s": 120.5, "cuts": [
  {"start_s": 12.5, "end_s": 30.0, "focus": "named_answer"},
  {"start_s": 60.0, "end_s": 76.0, "focus": "visual_only"}
]}
```

2. Freeze the source, transcript, evaluation plan and references before inference. Use one directory per recording. These examples assume Bash, a local Ollama model and a prepared transcript. Use identical arguments throughout. Set explicit hard limits appropriate to the test; for short reactions, predeclare a short minimum rather than relaxing it after seeing results. For gaming add the same `--audio` and `--thumbnails` to every evaluation command.

```sh
d=comparison-results/holdout-new
source="$d/source.mp4"
args=(--transcript "$d/transcript.json" --model qwen3.5:2b --profile podcast --min-duration 15 --max-duration 35 --max-clips 3)
uv run --no-sync python -m autoclip.evaluation "${args[@]}" --output "$d/plan.json"
uv run --no-sync python -m autoclip.holdout freeze --source "$source" --plan "$d/plan.json" --references "$d/references.json" --output "$d/frozen.json"
```

## Paired editorial trials (Phase 4B)

For post-processing experiments, run inference **once** on the frozen plan to produce `baseline.json` (command below). Instead of a second inference and the two-run `blind` command, use:

```sh
uv run --no-sync python -m autoclip.holdout blind --source "$source" --manifest "$d/frozen.json" --run "$d/baseline.json" --trial-transcript "$d/transcript.json" --output "$d/blind-01"
```

This checks the transcript digest and generates isolated challengers using the same baseline cuts, without consulting the reference cuts. Review and score as below. The private key identifies each trial. An unchanged proposal set means the rule did not fire, not that it improved quality.

- `opening`: skip a short lowercase fragment after an incomplete boundary to the next sentence, only if the remaining duration is legal.
- `named_answer` (podcast): extend a name-related closing question through the adjacent short sentence if it contains a possible English proper name, within pause and duration limits. Capitalization is not entity recognition.
- `short_reaction` (gaming): require a nearby audio surge and exclamation/question. Predeclare a minimum of 10 seconds or less; the experiment does not override longer minima.
- `visual_only` (gaming): look for a thumbnail change in an interval without transcript words. This is not proof of silence or gameplay action. For each gaming trial only the first non-overlapping lead is added, replacing the last ranked pick if full. Check displaced picks as well as additions. No automatic exports or production selection changes.

## Compare and review

Run the following evaluation once on the baseline and again on the candidate build, changing only the output filename to `candidate.json`. Record build IDs, model digest, hardware and cold/warm state separately. Use the same model checkpoint and full-source windows. Do not run during app processing or exports. The tool checks plan equality, not the actual model binaries or whether inference really used the supplied video. Matched plans isolate post-processing changes; changes to prompts, models, activity inputs or window selection require a separately designed experiment.

```sh
uv run --no-sync python -m autoclip.evaluation "${args[@]}" --run --output "$d/baseline.json"
# After both reports exist:
uv run --no-sync python -m autoclip.holdout blind --source "$source" --manifest "$d/frozen.json" --run "$d/baseline.json" --run "$d/candidate.json" --output "$d/blind-01"
```

Give the playback reviewer **only** the recording and `blind-01/review.json`, not the private mapping, references or model reports. Each exact time range appears once in random order. Watch the specified source ranges in isolation. Set `keep` to whether the moment merits publication with reasonable trimming, `opening_complete` to whether the setup is intelligible without prior context, and `payoff_complete` to whether the answer/action resolves before the cut. Use JSON booleans. Record `trim_effort_s` as the sum of absolute start/end adjustments in seconds (zero if neither needs adjustment), even for rejected proposals. Do not edit IDs or times. Save as `rated.json`.

```sh
uv run --no-sync python -m autoclip.holdout score --source "$source" --manifest "$d/frozen.json" --key "$d/blind-01/private-key.json" --review "$d/rated.json" --output "$d/scores.json"
```

Read counts alongside proposal totals, including zero-proposal runs. `best_kept_iou` is the maximum time intersection-over-union with a kept proposal, zero if none overlap. It is not a one-to-one assignment, a verdict on editorial quality or proof of visual understanding. The same proposal may overlap multiple references. Inspect misses by focus and distinguish references outside the predeclared duration limits. Full-source plans can still leave speech uncovered; inspect `selected_coverage` in the original reports. Keep blinded ratings and original reports for audit; use a new output directory for another run. Do not treat synthetic test cases as holdout evidence.
