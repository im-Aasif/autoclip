# AutoClip development handoff

Start here, then read [benchmark evidence](HIGHLIGHT_BENCHMARK.md) and [architecture](ARCHITECTURE.md). Baseline: `a540e7d` (Phase 1.5). Update this file after each milestone with the new commit, evidence and next decisions. Check `git status --short` first. The existing `.gitignore` edit belongs to the user. Leave it and local media alone. Do not commit credentials, demo videos, transcripts, or generated reports.

## Product direction and current state

Keep the core loop **Import → Discover → Review → Export** fast. Improve the fraction of clips worth keeping and reduce manual trimming before adding more providers or publishing features. Keep campaign guidance optional, preserve job snapshots, and never invalidate reviewed clips just to regenerate suggestions.

- **Phase 1** (`46c9fa7`, `2568722`): duration preferences guide ranking rather than setting hard limits. Ollama sees grouped transcript fragments, measured choices across the window, and exact word IDs. Original hooks are validated before deterministic refinement and adjacent Q&A recovery. This is not a separate semantic segmentation model.
- **Evaluation** (`ccfb931`, `1500360`): frozen prompts, matched window sampling and unique word coverage. `d84ada9` fixes relative FFmpeg paths when rendering with captions.
- **Phase 1.5** (`a540e7d`): New → Options → Highlight style. Standard keeps previous behavior. Gaming permits 5 s pauses and adds bounded audio/thumbnail bonuses to valid candidates. Podcast can extend short answers and contrasts. Educational favors explanations. Non-standard profiles spread close contenders over time and retain distinct overlapping alternatives in `highlights_diagnostics.json` under `alternative_cuts`. These are **not selectable in Review yet**. User/project duration limits still apply.
- Code map: `backend/autoclip/profiles.py`, `providers/base.py`, `pipeline/{highlights,boundaries,activity,runner}.py`, `evaluation.py`, `frontend/src/pages/Ingest.tsx`. Keep detection fingerprints consistent with effective settings and media signals; preserve old selections on retry.

## Next experiment: Magnitude vs Ollama

**Not run yet.** Magnitude CLI 0.3.35 was installed but its service was stopped when checked. No model ID, compatibility result or speed is confirmed. Ask the user to open Magnitude or approve starting a background service. Do not change their model or global AutoClip settings just to benchmark.

1. Run `magnitude status`, `magnitude models list`, `magnitude hardware`. Confirm the chosen model is local, not a proxied cloud provider. Record exact model ID, quantization, context and placement. `magnitude docs remote-access` documents the same-host OpenAI-compatible base URL `http://127.0.0.1:10100/inference/v1`. Verify `GET /inference/v1/models` and a small Chat Completions request before sending a transcript. No network access or real OpenAI key is needed. Use a disposable placeholder, not a saved cloud credential. Do not append `/chat/completions` to the base URL.
2. **Do not just pass a Magnitude ID to `--model`.** `backend/autoclip/evaluation.py` currently defaults to `OllamaProvider`, checks Ollama tags and collects Ollama runtime data. Its `compare` accepts a factory. Add an explicit local Magnitude mode or use a controlled factory `lambda model: OpenAIProvider(model, base_url='http://127.0.0.1:10100/inference/v1', api_key='not-needed')`. Keep the benchmark loopback-only, fail closed on missing endpoint, bypass Ollama-only checks, label the provider, and test with mocked responses. Verify JSON mode, unsupported-parameter retry and malformed-output recovery. Record the actual format: Ollama schema output is not the same as OpenAI JSON mode.
3. **Separate model comparison from app integration.** Freeze the exact same `comparison_plan` windows and prompts for both providers. Production `highlights.detect` only uses `_local_windows` and single-window concurrency for `provider.name == 'ollama'`; OpenAI-compatible jobs otherwise get hosted windows and concurrency. Benchmark the actual app path separately before recommending a local routing change. Avoid changing behavior for hosted OpenAI users.
4. Use the same three local sources, matching profile, cues, 15–35 s limits and cap of 3. Start with `--sample-windows 3` (first/middle/last eligible windows); compare full passes if promising. Run one model at a time, separate cold load from warm inference, and repeat before making speed claims. Compare exact hook verification, bad boundaries, duplicates, coverage, errors, memory and elapsed time. Blind-review actual playback for opening, payoff, keep/reject and trim seconds. A bigger model or more accepted proposals is not inherently better. A different checkpoint compares the whole setup, not the engines alone.

## Local baseline and limitations

- RTX 3050 Laptop GPU: Qwen 3.5 2B fully GPU-resident; 4B about 48% on GPU. Keep **Ollama `qwen3.5:2b` as the comparison baseline**, not a forced app default. 4B was slower and not consistently better. Podcast/gameplay 4B results are sampled, not full runs.
- Local inputs: `demo-videos/{Gameplay_Demo.mp4,PodcastClip_Demo.mp4,InfoVideo_Demo.webm}`. Frozen transcripts: `comparison-results/holdout/{Gameplay,PodcastClip}/transcript.json` (local only) and tracked `tests/fixtures/jwst_editorial.json`. The full NASA transcription matched the fixture; it is not independent evidence. For gaming use the same local `audio.wav` and `thumbs/` alongside the transcript. Recreate missing artifacts with Whisper small and the existing preparation pipeline.
- Gaming coverage improved from 63.74% to 90.88% at unchanged limits, but 198 trailing words remained uncovered. Media cues rank spoken proposals, not silent action. Podcast still sometimes omits a named answer; JWST still has a weak mid-thought opening. These recordings informed tuning. Seek new holdouts before generalizing. See the benchmark doc for exact results and limitations.

## Remaining development, in order

### Phase 2 — Review (next product milestone)

1. Add regression tests for draft loss before refactoring. `frontend/src/pages/Review.tsx` mixes loading, selection, editing, export and navigation locks. `savingWords` also covers unrelated mutations. Extract request ownership, clip selection, draft, mutations and batch export into separate hooks with explicit operation states. Preserve job-keyed remounts, request cancellation, keyboard shortcuts, failed-request recovery and preview synchronization.
2. Unify unsaved changes. `frontend/src/components/SplitLayoutEditor.tsx` owns a local draft reset by layout props or a clip switch; caption-only guards do not protect it. Test switching clips, unrelated responses, navigation, refresh and failed saves. Provide Save / Discard / Cancel; do not overwrite newer edits on a late response.
3. Separate quick keep/reject review from advanced trim, captions, framing and split-layout controls. Show selection reasons and warnings. Expose alternate cuts through a stable API tied to the selection revision, not raw diagnostic files. Preview alternatives before applying; preserve caption edits and exports. Verify browser preview against rendered framing and captions.

### Phase 3 — Reliable exports and recovery

- Replace browser-owned long-running exports with persistent queued jobs, progress, cancellation, retry and reload recovery. Reuse existing job infrastructure. Centralize duplicated export-request construction in `api/clips.py` and `pipeline/runner.py`.
- Snapshot clip revision, transcript, trim, ratio, style and layout at enqueue. Prevent stale renders marking newer edits exported. `AssistedPublish.tsx` selects historical exports but suggestions use the current clip transcript; generate from the selected snapshot instead. Move publishing out of primary review.
- Consider server event sequence numbers for `frontend/src/useJobStream.ts` after covering SSE/polling races and terminal recovery with tests.

### Phase 4 — User control and further quality work

Regenerate a new selection from cached transcription without overwriting existing work; support transcript-selected clips and reusable custom styles. Evaluate forward opening repair, named-answer completion, short gaming reactions and visual-only discovery against reviewed holdouts. Keep hard limits and explicit campaign overrides authoritative.

## Verification

At `a540e7d`: 455 backend tests passed, 26 skipped; 19 Playwright tests passed; TypeScript passed. Changed Python files passed Ruff. Repo-wide checks were not clean: existing Ruff findings in `tests/test_campaign_feature_flag.py` and mypy errors in eight files. Do not conflate skipped live tests with model benchmarks.

```sh
uv run --no-sync python -m pytest -q
uv run --no-sync python -m pytest -q tests/test_highlight_profiles.py tests/test_highlights.py tests/test_evaluation.py tests/test_cache_provenance.py
cd frontend
npx tsc --noEmit
npx playwright test
```
