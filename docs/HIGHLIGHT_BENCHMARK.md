# Highlight selection benchmark

Run this command on each revision with the same installed Ollama model. Change the output path between runs. Without `--run` it only freezes the plan.

```sh
uv run --no-sync python -m autoclip.evaluation --transcript tests/fixtures/jwst_editorial.json --model qwen3.5:2b --min-duration 15 --max-duration 35 --max-clips 3 --run --output comparison-results/local-jwst.json
```

Compare the transcript hash, model digest, limits and window coverage first. `quality_metrics` counts verified proposals before deduplication and reports context additions, question endings and mean duration for kept clips. Clips per source hour uses the entire transcript duration, so only compare full-source runs. Human review fields are deliberately left blank.

## Magnitude local comparison

Magnitude Desktop 0.3.35, RTX 3050 Laptop, one model at a time. Three evenly spaced **eligible** windows per source, matching Phase 1.5 profiles, 15–35 s, cap 3 per source. Verified equal transcript hashes, configs, system and user prompts and activity cues across engines. Both requested schema output, temperature 0, reasoning off, 1,024 output tokens. Times are summed per-window wall times (including validation), excluding model startup, preparation and release. One warmed sample, not a full pass or a blinded quality study.

| Workload | Magnitude Liquid LFM3 1.7B | Ollama Qwen3.5 2B |
| --- | ---: | ---: |
| Educational | 13.20 s | 11.94 s |
| Gaming | 21.93 s | 10.20 s |
| Podcast | 19.41 s | 9.94 s |
| Total / median window | 54.54 s / 6.71 s | 32.08 s / 3.22 s |
| Verified hooks / proposals | 21 / 25 | 7 / 9 |
| Duplicate proposals removed | 10 | 0 |
| Algorithm-kept clips | 9 | 6 |
| Failed windows | 0 | 0 |

Liquid (QAD-Q4_0, automatic 256K) returned more options, not necessarily better options. Both picked the concise JWST explanation (words 90–140) and the same gameplay cut (1205–1246). Liquid also kept mid-thought openings, e.g. “forming their stars…” and “to the America right now?”. Keep Ollama 2B as the speed baseline. Raw runs are local in `comparison-results/magnitude/{liquid,ollama}-{educational,gaming,podcast}.json`. A separate basic JSON smoke request through AutoClip's OpenAI adapter worked on Liquid. The production OpenAI job path was not benchmarked.

**No score for Qwen3.5 4B Heretic** (`local:qwen3.5-4b-heretic-q4_k_m:07b453f9ea32`, Q4_K_M). Magnitude reported insufficient GPU memory at Automatic 32K, 8K and 4K. Even at 4K it requested 3,587,026,180 bytes vs 3,531,289,396 available. Restored Automatic. This is not the Ollama 4B model tested below. Do not assume closing an app alone will fix the runtime's allocation limit.

### Reproduce

Start Magnitude Desktop, verify the local ID with `magnitude models list`, load it with `magnitude models load <id>` and wait for Ready. Initial compilation can take minutes. The benchmark uses `http://127.0.0.1:10100/inference/v1` only. No API key or AutoClip settings changes are required.

```sh
uv run --no-sync python -m autoclip.evaluation --engine magnitude --model hf:LiquidAI/LFM3-1.7B-GGUF/LFM3-1.7B-QAD-Q4_0.gguf --transcript tests/fixtures/jwst_editorial.json --profile educational --sample-windows 3 --run --output comparison-results/magnitude/liquid-educational.json
```

Substitute the podcast or gameplay transcript and corresponding profile. For gaming add the prepared audio and thumbnails described below. Compare with `--engine ollama --model qwen3.5:2b` and a distinct output file. Warm each engine with a small JSON request before timing. Use the sum of `window_seconds` rather than `elapsed_s` to exclude adapter teardown; Ollama unloads after each run, Magnitude remains loaded until stopped.

## Phase 1.5: opt-in profiles

Change `--profile` to `gaming`, `podcast`, or `educational` to compare with `standard`. For a production-equivalent gaming pass, supply `--audio path/to/audio.wav --thumbnails path/to/thumbnails` (mono PCM16 and `thumb_00001.jpg` onward at 5 s intervals). Without these, the CLI still uses the gaming prompt, pause limit and ranking but cannot award media bonuses. Input media stays local.

Full passes with Qwen 3.5 2B, 15–35 seconds and a three-clip cap, using the same frozen transcripts as below:

| Source / profile | Eligible words, standard → profile | Windows | Verified hooks / proposals | Selection time |
| --- | ---: | ---: | ---: | ---: |
| Gameplay / Gaming | 63.74% → 90.88% | 34 | 33/38 | 116.5 s |
| Podcast / Podcast | 100% → 100% | 30 | 28/36 | 107.0 s |
| JWST / Educational | 95.83% → 95.83% | 5 | 3/5 | 22.6 s |

Times exclude preparing activity cues. These recordings informed development, so the results measure coverage and behavior, not independent editorial quality. No request errors occurred. The gameplay pass identified 18 audio surges and 75 large thumbnail changes. Each kind of cue can add two points once per already-valid candidate; neither proves a reaction occurred. The last 198 gameplay words still fell outside eligible windows. A subsequent replay of the proposals rejected one unfinished cut ending in “kicked by” and replaced it in the top three. One overlapping alternative was retained in diagnostics.

The podcast run retained three clips but none of the top three needed the new short-answer expansion. Educational selected the concise infrared explanation (words 90–140) and still retained the weak opening at 377. Review the actual moments before publishing.

For non-standard profiles, ranking favors different start times when quality scores are close. `highlights_diagnostics.json` stores `alternative_cuts` on the selected proposal when another validated cut overlaps it above the deduplication threshold but differs in boundaries. Alternatives are not separate clips or exports. Campaign duration preferences take precedence over profile scoring targets; neither overrides hard limits.

## Gameplay and podcast holdouts

Both recordings were decoded in full to mono 16 kHz and transcribed with faster-whisper `small` (language detected as English). Local transcript hashes: `309a541b45d2` gameplay, `1edea20dda24` podcast. The RTX 3050 Laptop GPU held all of Qwen 3.5 2B but only about 48% of 4B. Model digests match the JWST run below. Neither model had request errors.

### Matched local inference

Use `--sample-windows 3` with the command above, substituting the source transcript and adding `--model qwen3.5:4b`. Sampling takes the first, middle and last **eligible** windows, not equal divisions of video time. The measured runs loaded and released each model separately for each source. Prompt equality was checked against the CLI plans. Counts below are verified hooks / proposed clips before deduplication and the final number kept by the algorithm (cap 3), not human approvals.

| Source | Sampled words | 2B time, verified, kept | 4B time, verified, kept |
| --- | ---: | --- | --- |
| Podcast | 353 / 2,011 | 15.5 s, 3/3, 2 | 50.5 s, 4/4, 3 |
| Gameplay | 271 / 2,598 | 16.5 s, 4/4, 3 | 42.6 s, 1/3, 1 |

4B selected a clearer podcast opening at 380.6 s, but another proposal ended immediately before the answer. In gameplay, 2B kept the opening challenge and two overlapping excerpts from the opening minute counted as distinct. Model size alone is not a reliable quality signal. Prefer 2B on this device. These are single runs; no full-source 4B or blinded viewer comparison was performed.

### Full 2B passes

Omit `--sample-windows` for all eligible windows. Coverage counts unique transcript words, not video seconds. `eligible_coverage` describes the pre-sampling plan; `selected_coverage` describes prompts actually selected. Audio preparation and transcription took 50.0 s for podcast and 94.6 s for gameplay; selection below excludes both and rendering.

| Source | Limits | Windows | Word coverage | Selection | Verified / proposed |
| --- | --- | ---: | ---: | ---: | ---: |
| Podcast (12:02) | 15–35 s | 30 | 100% | 92.5 s | 22/30 |
| Gameplay (22:01) | 15–35 s | 25 | 63.74% | 100.6 s | 31/36 |
| Gameplay | 12–35 s | 34 | 77.94% | 115.0 s | 33/37 |

The 12-second run overlapped the test suite, so its timing is not a controlled speed comparison. Each pass returned three clips. Review used transcripts and sampled source frames, not rendered playback.

- Podcast: the 81.7–116.7 s question and answer stops before the speaker names the country. The 111.5–146.3 s alternative contains the payoff. The highest-scoring opening at 446.1 s relies on preceding context.
- Gameplay: 68 gaps exceeded the 2.5 s pause threshold. No speech block after 895.53 s reached 15 s, excluding the last 600 words. At 12 s six additional late proposals passed checks but all missed the top three. The top pick stayed at 230.9–265.9 s, where sampled frames show falls. Two of the original top three picks changed.
- Next experiment: retain hard user limits, offer shorter gaming presets, and compare time-diverse candidates before the final cap. For discussions, test whether the named answer follows the proposed end. Do not equate complete punctuation with a complete answer.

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
