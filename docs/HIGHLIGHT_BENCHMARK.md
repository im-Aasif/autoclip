# Highlight selection benchmark

Run this command on each revision with the same installed Ollama model. Change the output path between runs. Without `--run` it only freezes the plan.

```sh
uv run --no-sync python -m autoclip.evaluation --transcript tests/fixtures/jwst_editorial.json --model qwen3.5:2b --min-duration 15 --max-duration 35 --max-clips 3 --run --output comparison-results/local-jwst.json
```

Compare the transcript hash, model digest, limits and window coverage first. `quality_metrics` counts verified proposals before deduplication and reports context additions, question endings and mean duration for kept clips. Clips per source hour uses the entire transcript duration, so only compare full-source runs. Human review fields are deliberately left blank.

## Full-source model comparison

The 228.744-second NASA JWST interview was decoded to 16 kHz mono and transcribed with faster-whisper `small` in English. Its 480-word transcript exactly matched the development fixture, so this is not a holdout. To reproduce selection, add `--model qwen3.5:4b` alongside `--model qwen3.5:2b` in the command above. Both models saw the same five windows with a three-clip cap. Neither reported a request error.

| Model (digest prefix) | Selection time | Verified / proposed | Kept | GPU-resident model bytes |
| --- | ---: | ---: | ---: | ---: |
| Qwen 3.5 2B `1e2d21a4f03a` | 22.442 s | 3 / 5 | 2 | 100% |
| Qwen 3.5 4B `d8b0f5e9760c` | 133.161 s | 4 / 7 | 3 | 48% |

Times are one sequential run per model, including load/release, excluding transcription, reframing and rendering. The 4B model split across GPU and CPU. Its extra proposal that survived review checks was not a clear editorial win. Prefer 2B for this machine pending independent sources.

### Editorial review

Four distinct cuts were rendered with face tracking and bold_pop captions. Each contained 1080×1920 H.264 video and AAC audio. Three sampled frames per cut showed the speaker and readable captions. Judgments below use transcripts and frames, not a listening test or blinded viewer ratings.

| Words | Model | Assessment |
| --- | --- | --- |
| 90–140 | 4B | Best standalone cut. The early-galaxies question leads directly to why JWST uses infrared. |
| 90–176 | 2B | Same strong opening, adds a second example about dust. The ending refers to an image not visible in sampled frames. |
| 209–292 | 4B | Starts partway through a sentence, then lists discoveries. Try starting at word 203 (106.42 s) to restore the introduction. Check the transcribed galaxy name before publishing. |
| 377–459 | Both | Opens with “we've never seen before” without its subject. Try word 385 (182.40 s), about 2.5 seconds later. The payoff is speculative. |

Next test: compare short and extended alternatives for the same moment, and measure how often a reviewer has to move an opening off a transcription segment break. Use unseen conversational and gaming sources before generalizing.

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
