# AutoClip Vue workspace

From `frontend/`, run `npm ci` and `npm run dev` (port 5174; API proxy to 8000). `npm run build` type-checks and writes the packaged app to `backend/autoclip/static`. Run `npm run test:browser` with Playwright Chromium installed.

Routes: import (`/`), Projects (`/projects`), progress (`/jobs/:jobId`), Review (`/jobs/:jobId/clips`), Settings (`/settings`) and optional Campaigns (`/campaigns`). In Review, use Space for playback, ↑/↓ to select clips and K/R to keep/reject when focus is outside a control. Trim handles support arrows, Page Up/Down and Home/End. Exports are durably queued on the server. Once enqueue is acknowledged, you can leave or close the tab; reopen Review for progress, cancel and retry. Retry uses the saved snapshot; export again for newer edits. Keep the local server running, or restart it to resume interrupted requests.

Review also offers **Regenerate selection** (a separate review-only project from verified cached transcription), **Create from transcript** (preview and append an original word range), and **Captions → Create reusable caption style**. Existing edits/exports are preserved; saved styles are immutable and must be explicitly selected to apply.

For an optional live media check, build first, then run `uv run --no-sync python frontend/smoke/media.py` from the repository root with Chrome, FFmpeg and the project Python environment installed. This starts FastAPI and its workers with a temporary database. A generated clip checks server-owned rendering across a Review reload, off-centre and alternate cropping, split framing, timed subtitles, burned captions, manual transcript clipping and a saved custom style render. It does not test model inference or pixel-identical typography.

## Desktop wireframes (px)

Projects: 56 masthead → Projects / Refresh / New project → recent jobs.

```
width   gutters    source            status    created   open
1024    32 each    1fr               144       184       104
1280    32 each    1fr               144       184       104
1440    80 each    1fr               144       184       104
```

Review: 56 masthead → independently scrolling panes → 64 action bar.

```
1024 | ranks 248 | source + timeline 776 | Details overlay 320
1280 | ranks 248 | source + timeline 712 | Details 320
1440 | ranks 288 | source + timeline 800 | Details 352
     | selected title                    | Reject Keep Export |
```

Below 900 use a stacked list and player. Inspector target tabs: Details / Edit / Captions. The source preview approximates captions and framing. Use History & publishing to inspect the actual rendered video. Tokens: charcoal canvas and raised surfaces, mint for active selection and primary actions, 14px body, 13px metadata, 8px spacing grid.
