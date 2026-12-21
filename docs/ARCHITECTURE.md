# AutoClip architecture

This guide explains what AutoClip is made of and what happens when you create a clip. You do not need to understand the code to use the app. For installation and your first clip, start with the [README](../README.md); for campaign-specific details, see [Campaigns](CAMPAIGNS.md).

## The big picture

AutoClip runs on your computer. You interact with a page in your browser, while a local Python application does the processing and saves your work. The browser and the Python application communicate through an **API**: a set of requests such as “create a job” or “save this campaign.”

```text
Your browser (pages and controls)
              |
              v
Local AutoClip server (API, settings and job queue)
              |
              v
Video processing pipeline ---> AI provider for highlight suggestions
              |
              v
Local files + database ---> review, edit and export in the browser
```

A **job** is one run of the processing pipeline for a source video or audio file. AutoClip queues jobs and processes them one at a time, keeping the browser responsive while resource-intensive work runs in a worker thread. This limits competition for memory and GPU resources. The app normally serves both the interface and API from one local server; it does not need a separate frontend server for everyday use.

## What happens to a video?

1. **Ingest:** You upload a file or provide a YouTube link. AutoClip stores the source locally and reads information such as its duration.
2. **Prepare:** FFmpeg prepares the media, including audio and thumbnails, for later steps.
3. **Transcribe:** Faster Whisper converts speech to text and records timing for individual words. Optional speaker diarization can identify who spoke when; it has additional installation and model requirements.
4. **Find highlights:** The selected language model reads transcript sections and suggests promising moments. A campaign, if selected, supplies additional guidance. AutoClip checks, adjusts, removes overlaps, and ranks candidates.
5. **Reframe:** AutoClip analyzes shots and faces to decide how to fit a wide video into a different shape, such as a vertical phone screen. Speaker information can help when available.
6. **Review and edit:** You inspect candidates, adjust clip boundaries and captions, choose a style and aspect ratio, and optionally configure a facecam + gameplay layout. Campaign clips include review information.
7. **Export:** FFmpeg renders the selected clip, applies the layout and captions, and produces a downloadable video. Review the final file before publishing.

These are logical steps, not all separate buttons. Processing quality depends on the source, model and settings. The model suggests clips from transcript text; it cannot see or verify everything happening in the video.

## Features and how they fit together

### Campaigns and categories

A **campaign** is a reusable set of preferences and review information for a particular kind of clip. For example, a gaming campaign might favor funny reactions or discoveries, while an education campaign might favor clear explanations. On **Campaigns**, you can create, edit, duplicate or archive a profile. On **New**, select an active campaign before submitting a source, or use generic highlights without one.

The campaign form starts with a few fields. Selecting a category can suggest an editable objective; custom text is preserved. Additional fields are under **More options**. Category guidance also exists in the backend, so the category influences selection even when an objective is blank. The supplied Foltyn GTA 6 profile is an example, not a requirement.

When a job is created, AutoClip saves a **snapshot** (a copy at that moment) of its campaign. Later edits to the campaign do not change that job or its retries. For duration and clip count, explicit job options take precedence over campaign defaults, followed by global settings. Preferred durations guide selection and ranking, never detection limits.

Selection preferences guide the model. Publishing requirements and restrictions are presented for human review and are not automatically verified. The model only sees transcript text, so it cannot establish source eligibility, visual content, logos, copyright, or engagement. Campaign clips are flagged for visual review. Changing a trim, caption, style or ratio resets the recorded review status. See [Campaigns](CAMPAIGNS.md) for the full behavior and limitations.

### AI providers

The **transcription model** turns speech into timed text. A separate **language model** suggests highlights from that text. AutoClip supports Ollama locally, as well as Anthropic, OpenAI, Gemini and OpenAI-compatible endpoints. Configure the active provider and model in Settings; the [README](../README.md#choose-an-ai-provider) explains how.

Ollama can perform highlight selection on your machine once its model is downloaded. With a cloud provider, transcript text and relevant selection guidance are sent to that provider; the source video and audio are not sent to it for highlight selection. Cloud usage may cost money. A small model can miss good moments or return invalid suggestions, so review remains important.

Provider adapters give the rest of the app a common way to request and validate suggestions. Both generic and campaign jobs use a structured JSON schema with Ollama. Invalid responses can be retried with validation feedback. If some transcript windows fail but others produce candidates, the job records a warning about incomplete coverage; a successful analysis with no candidates can finish without clips.

Local prompts group indexed words into questions, sentence endings and transcript fragments. Measured ranges offer alternative setups, not an exhaustive list. After checking the original hook, AutoClip can restore an adjacent question for a dependent answer or append the answer to an isolated question within the duration and pause limits. Opening on a transcription segment alone and ending on an unanswered question carry ranking penalties. These are heuristics, not semantic guarantees.

Ollama can use longer transcript windows for longer clips while keeping its local context allocation bounded. If the requested minimum cannot fit alongside the prompt, shorten the minimum or the campaign guidance, or choose another provider. Existing successful selections are reused on retry; create a new job to rerun highlight selection.

### Framing and facecam + gameplay

The standard layout analyzes individual shots and calculates crop positions to keep relevant content in frame. A **crop** is the part of the original picture retained for the output. Shot boundaries are handled separately so the crop does not pan across an edit.

If the face model cannot be downloaded or initialized, AutoClip uses a centered crop and warns that framing needs review. The CLI's `--centre-crop` option skips face tracking deliberately, and that choice is saved with the job for retries and later exports.

For gameplay with a facecam, the review screen also offers **Facecam + gameplay**. You draw one region around the facecam and one around the gameplay, adjust the facecam panel height, and save the layout. The 9:16 preview and export use those regions throughout the clip. This layout is manual and static: it does not follow a moving or disappearing facecam. An embedded facecam may also appear in the gameplay region, and content hidden behind an overlay cannot be recovered. Captions are drawn over the composed video, so check the exported result. **Use standard layout** returns to automatic framing.

### Captions, review and export

For new selections with distinct overlapping alternatives, **Details → Compare cuts** previews the original and alternate boundaries without changing the saved clip. Compare playback, duration and transcript before applying. Alternatives are saved with the selection revision in SQLite, not read from diagnostic files; older jobs without that snapshot show no alternatives. Save or discard caption/layout drafts before comparing. Applying uses the same rules as manual trim: overlapping caption corrections and removals, style, layout and historical exports are retained, newly included words come from the transcript, and words outside the new range are removed. Applying resets the visual review check and an exported clip needs a new export. Restoring original boundaries does not restore caption edits removed by a narrower trim.

The timed transcript provides the words and timing for captions. AutoClip supports four presets: bold pop, karaoke fill, clean lower and boxed. You can edit captions and choose a style in review. FFmpeg burns captions into the exported video using libass and bundled fonts. The preview helps with editing, but the rendered file is the final result to check.

### User-controlled selections and styles

**Regenerate selection** in Review creates a separate project selection from a verified copy of the cached original transcript. It inherits the original job's saved provider/model configuration, campaign guidance and settings, with explicit overrides for highlight style, provider, duration and clip count. Existing clips, edits and exports are not overwritten. The new job reuses transcription and stops for review instead of automatically exporting. Changed source media, missing cache provenance or altered transcripts fail explicitly. Copied prepared audio/thumbnails take additional disk space; original files are never linked for mutation.

**Create from transcript** works even if discovery found no clips. Choose inclusive original word IDs, preview the source range, and append a manual candidate. This uses the original transcript, not edited captions, and enforces the job's saved duration limits and source boundaries. The transcript revision and request ID protect against stale ranges and duplicate retries. A manually selected clip retains the usual trim, caption, framing, visual-review and export controls.

In **Captions**, save a reusable custom style with bundled fonts and bounded display controls. Styles are immutable: save a new one rather than changing a preset that existing clips may reference. Select a saved style to apply it; saving alone does not change any clip. Export requests also snapshot the actual style parameters, so later work cannot alter an old render.

### Durable export queue

Review exports are saved as persistent render requests before rendering begins. Once enqueue is acknowledged, you can navigate away or close the tab; the local server continues processing. Reopen Review to see the queue's progress, cancel work or retry failures. Retry uses the **saved snapshot**, so export again to include newer edits. The server must remain running to process work; after a restart it resumes interrupted requests, while explicit cancellations stay cancelled.

Each request freezes the clip revision, transcript/caption edits, trim, style, ratio, layout, source identity, campaign and render settings. Editing during a render does not change that request. A completed older revision appears in history but cannot mark a newer edit exported. Publishing suggestions use the selected export's saved transcript, not the current clip; older exports without snapshots still download but cannot generate suggestions. Workers share the same resource gate as processing jobs to avoid competing for the GPU. This is a single-local-server design, not a multi-process queue.

## Where your data lives

By default, AutoClip stores its data in `.autoclip` inside your user home directory. On Windows this is typically `C:\Users\YourName\.autoclip`; on macOS and Linux it is typically `~/.autoclip`. The `AUTOCLIP_HOME` environment variable can change the location. Older installations may continue using a pre-rename `.clipforge` directory if no new directory exists.

| Item | Purpose |
| --- | --- |
| `media/` | Uploaded or downloaded source media. |
| `work/<job_id>/` | Intermediate files for each job, such as audio, transcript and crop data. |
| `exports/` | Finished rendered clips. |
| `autoclip.db` | A local SQLite database containing records of sources, jobs, clips, campaigns and edits. |
| `config.json` | App settings. API keys use the operating system keyring when available; AutoClip warns if it falls back to local file storage. |

Intermediate files allow a retry to reuse completed work where possible instead of repeating every stage. The highlight selection and the fingerprint used to verify it are saved together in SQLite, so an interruption cannot leave the selected clips committed without their provenance. Intermediate files can take up disk space. Avoid deleting files while a job is running or when you still need its saved results.

## Repository map

A **frontend** is the part shown in your browser; the **backend** handles data and processing. The main parts of this repository are:

| Location | What it does |
| --- | --- |
| [frontend/src/](../frontend/src/) | Vue screens for creating jobs, campaigns, progress, review and settings. |
| [frontend/src/review/](../frontend/src/review/) | Review controls, including caption editing, playback, trimming and split-layout editing. |
| [backend/autoclip/app.py](../backend/autoclip/app.py) | Starts the local web application and serves the built interface. |
| [backend/autoclip/api/](../backend/autoclip/api/) | Handles requests between the browser and backend. |
| [backend/autoclip/cli.py](../backend/autoclip/cli.py) | Commands such as `serve`, `doctor` and `clip`. |
| [backend/autoclip/campaigns.py](../backend/autoclip/campaigns.py) | Campaign fields, category guidance and validation. |
| [backend/autoclip/jobs/](../backend/autoclip/jobs/) | Job queue and progress events sent to the browser. |
| [backend/autoclip/pipeline/](../backend/autoclip/pipeline/) | Media preparation, transcription, highlight selection, framing, captions and export. |
| [backend/autoclip/providers/](../backend/autoclip/providers/) | Connections to local and cloud language models. |
| [backend/autoclip/db/](../backend/autoclip/db/) | Database tables, migrations and stored records. |
| [backend/autoclip/config.py](../backend/autoclip/config.py), [paths.py](../backend/autoclip/paths.py), [system.py](../backend/autoclip/system.py) | Settings and secrets, data locations, and system capability checks. |
| [tests/](../tests/) | Automated checks for individual components and larger workflows. |

## Technical notes for contributors

The database contains `sources`, `jobs`, `transcripts`, `clips`, `clip_edits`, `exports`, `export_tasks`, `caption_styles` and `campaigns`. Export tasks and exports store immutable render snapshots; clips have edit revisions for stale-completion checks. Jobs also store campaign snapshots and warnings; clip edits can store a split layout. SQLite migrations are append-only: changing a migration that has already run would leave existing and fresh databases with different schemas. SQLite uses write-ahead logging, and connections are per thread.

Highlight suggestions refer to **word indices** rather than asking the model to calculate timestamps. The app looks up the measured timing and validates the returned indices. This reduces timing errors but does not make model output infallible. Campaign selection text is treated as untrusted input and is subject to independent validation and a length limit; these safeguards cannot guarantee resistance to every misleading prompt.

FFmpeg renders shot segments at a common output size and joins them in a filtergraph. Filtergraph assets use simple relative names from the render workspace to avoid platform-specific escaping problems. The system probes whether CTranslate2 can actually use CUDA and whether FFmpeg can actually use NVENC; detecting a GPU or listing an encoder alone is not enough. `autoclip doctor` reports the results and suggested fixes.

The server sends job progress to the browser using server-sent events (SSE). The pipeline runs in a worker thread, so the event broker passes updates safely to the server's event loop. Provider responses are validated before use, and pipeline artifacts support retries where possible.

Tests include unit and API checks, real FFmpeg render tests, and golden-set framing checks. The fixed golden-set reframing acceptance bar has not yet been validated; a successful test or render does not guarantee that a clip looks right or that the selected moment is useful. See [Contributing](CONTRIBUTING.md) for developer setup and test commands.
