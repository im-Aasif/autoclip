# Highlight selection benchmark

Run this command on each revision with the same installed Ollama model. Change the output path between runs. Without `--run` it only freezes the plan.

```sh
uv run --no-sync python -m autoclip.evaluation --transcript tests/fixtures/jwst_editorial.json --model qwen3.5:2b --min-duration 15 --max-duration 35 --max-clips 3 --run --output comparison-results/local-jwst.json
```

Compare the transcript hash, model digest, limits and window coverage first. `quality_metrics` counts verified proposals before deduplication and reports context additions, question endings and mean duration for kept clips. Clips per source hour uses the entire transcript duration, so only compare full-source runs. Human review fields are deliberately left blank.

## Phase 1 development sample

Frozen JWST transcript `a23bd100746f`, Qwen 3.5 2B `1e2d21a4f03a`. Five windows, five proposals and no request errors on each run. Baseline is the first Phase 1 commit, not the pre-refactor application.

| Measure | 46c9fa7 | Sentence-grouped prompts |
| --- | ---: | ---: |
| Verified hooks | 1 | 3 |
| Duplicate proposals removed | 0 | 1 |
| Accepted clips | 1 | 2 |
| Elapsed seconds | 27.424 | 21.090 |

The baseline kept words 78–140. The new run kept 90–176 and 377–459. Replaying the same proposals after correcting the opening penalty for repaired phrases ranked the infrared explanation (90–176) first. The second clip still opens mid-thought. No adjacent question/answer expansion fired in this sample; synthetic regression cases cover both directions and hard limits.

These are individual local runs on a development fixture used for tuning, not an independent quality or speed evaluation. For a release comparison, repeat on unseen interviews, narratives and multi-speaker recordings. Review the rendered clips without showing model scores, marking standalone opening, complete payoff, and keep/reject with seconds trimmed. Report per-source results and repeated-run timing, not just totals.
