# AutoClip development handoff

Start here, then read [benchmark evidence](HIGHLIGHT_BENCHMARK.md) and [architecture](ARCHITECTURE.md). Baseline: `a540e7d` (Phase 1.5). Update this file after each milestone with the new commit, evidence and next decisions. Check `git status --short` first. The existing `.gitignore` edit belongs to the user. Leave it and local media alone. Do not commit credentials, demo videos, transcripts, or generated reports.

## Product direction and current state

Keep the core loop **Import → Discover → Review → Export** fast. Improve the fraction of clips worth keeping and reduce manual trimming before adding more providers or publishing features. Keep campaign guidance optional, preserve job snapshots, and never invalidate reviewed clips just to regenerate suggestions.

- **Phase 1** (`46c9fa7`, `2568722`): duration preferences guide ranking rather than setting hard limits. Ollama sees grouped transcript fragments, measured choices across the window, and exact word IDs. Original hooks are validated before deterministic refinement and adjacent Q&A recovery. This is not a separate semantic segmentation model.
- **Evaluation** (`ccfb931`, `1500360`): frozen prompts, matched window sampling and unique word coverage. `d84ada9` fixes relative FFmpeg paths when rendering with captions.
- **Phase 1.5** (`a540e7d`): New → Options → Highlight style. Standard keeps previous behavior. Gaming permits 5 s pauses and adds bounded audio/thumbnail bonuses to valid candidates. Podcast can extend short answers and contrasts. Educational favors explanations. Non-standard profiles spread close contenders over time and retain distinct overlapping alternatives in `highlights_diagnostics.json` under `alternative_cuts`. These are **not selectable in Review yet**. User/project duration limits still apply.
- Code map: `backend/autoclip/profiles.py`, `providers/base.py`, `pipeline/{highlights,boundaries,activity,runner}.py`, `evaluation.py`, `frontend/src/pages/Ingest.tsx`. Keep detection fingerprints consistent with effective settings and media signals; preserve old selections on retry.

## Magnitude vs Ollama: sampled comparison complete, second model blocked

Read [the matched results and reproduction steps](HIGHLIGHT_BENCHMARK.md#magnitude-local-comparison) first. Use `--engine magnitude --model <exact-local-id>`; the default engine is still Ollama. The comparison adapter in `backend/autoclip/providers/magnitude_benchmark.py` is benchmark-only. It uses loopback Chat Completions, schema output, no reasoning and the same frozen windows as Ollama. It does not modify global settings or unload the user's desktop model.

- Liquid LFM3 1.7B completed all nine matched windows. A tiny JSON request via the existing `OpenAIProvider` also succeeded. Liquid generated more alternatives and duplicates, but took longer. Keep Ollama Qwen 2B as the baseline pending blinded playback and repeated runs.
- Qwen3.5 4B Heretic could not load (VRAM); no results for that model. Context restored to Automatic. Only retry with sufficient headroom. Check `magnitude status`, `magnitude models list`, `magnitude hardware`, then load one local model at a time and wait for Ready. Do not close applications, adjust global memory limits or reuse cloud credentials.
- Integration is distinct from benchmarking: production `highlights.detect` still uses hosted-size windows and concurrency for OpenAI-compatible jobs. Before adding a local route, test explicit loopback handling, serial requests, schema compatibility and production-sized jobs. Keep cloud defaults unchanged. Do not treat the JSON smoke test as evidence of end-to-end app performance.
- Next product milestone is Phase 2 below. Further experiments: repeat cold/warm runs separately, compare full passes with identical settings, and blind-review opening, payoff and trim effort. Different checkpoints compare setups, not engine performance in isolation.

## Local baseline and limitations

- RTX 3050 Laptop GPU: Qwen 3.5 2B fully GPU-resident; 4B about 48% on GPU. Keep **Ollama `qwen3.5:2b` as the comparison baseline**, not a forced app default. 4B was slower and not consistently better. Podcast/gameplay 4B results are sampled, not full runs.
- Local inputs: `demo-videos/{Gameplay_Demo.mp4,PodcastClip_Demo.mp4,InfoVideo_Demo.webm}`. Frozen transcripts: `comparison-results/holdout/{Gameplay,PodcastClip}/transcript.json` (local only) and tracked `tests/fixtures/jwst_editorial.json`. The full NASA transcription matched the fixture; it is not independent evidence. For gaming use the same local `audio.wav` and `thumbs/` alongside the transcript. Recreate missing artifacts with Whisper small and the existing preparation pipeline.
- Gaming coverage improved from 63.74% to 90.88% at unchanged limits, but 198 trailing words remained uncovered. Media cues rank spoken proposals, not silent action. Podcast still sometimes omits a named answer; JWST still has a weak mid-thought opening. These recordings informed tuning. Seek new holdouts before generalizing. See the benchmark doc for exact results and limitations.

## Remaining development, in order

### Phase 2 — Review (in progress)

**`a287889` — draft safety and quick review.** Items 1–2 implemented in `frontend/src/pages/{Review.tsx,useReview.ts}` and the caption/layout editors. Quick review is opt-in; advanced editing remains the initial view. Save on departure writes captions then layout; if layout fails, captions stay saved and the pending layout can be retried. Refresh uses the native browser warning, not persistent local drafts. The new refresh regression failed before implementation. Afterward `npx tsc --noEmit` and all 23 Playwright tests passed, including delayed saves, failure/retry, navigation, switching and quick decisions. Frontend-only; no backend suite or media parity run.

**Resume at item 3:** persist alternate cuts with the selection revision, add an API and preview/apply flow, and compare browser preview with actual rendered framing and captions. Do not serve mutable diagnostics directly.

Original checklist:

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
