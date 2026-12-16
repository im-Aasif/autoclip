import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useBlocker, useParams } from 'react-router-dom'

import {
  api,
  formatBytes,
  formatDuration,
  type CaptionStyle,
  type Clip,
  type CropPath,
  type ExportRecord,
  type Job,
  type SplitLayout,
  type Word,
} from '../api'
import { CaptionEditor } from '../components/CaptionEditor'
import { ClipPlayer } from '../components/ClipPlayer'
import { ErrorNote } from '../components/ErrorNote'
import { JobTimings } from '../components/JobTimings'
import { TrimBar } from '../components/TrimBar'
import { SplitLayoutEditor } from '../components/SplitLayoutEditor'
import { AssistedPublish } from '../components/AssistedPublish'

const RATIOS = ['9:16', '1:1', '16:9'] as const

export function Review() {
  const { jobId } = useParams()
  // Remount all request-owned state when the route changes. Late responses
  // from an old job cannot update the newly mounted review.
  return <JobReview key={jobId} jobId={jobId} />
}

function JobReview({ jobId }: { jobId: string | undefined }) {
  const [job, setJob] = useState<Job | null>(null)
  const [clips, setClips] = useState<Clip[]>([])
  const [styles, setStyles] = useState<CaptionStyle[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [words, setWords] = useState<Word[]>([])
  const wordsRef = useRef<Word[]>([])
  const savedWords = useRef<Word[]>([])
  const dirtyRef = useRef(false)
  const [transcript, setTranscript] = useState<{ key: string; status: 'loading' | 'error' | 'ready' }>({ key: '', status: 'loading' })
  const [transcriptRetry, setTranscriptRetry] = useState(0)
  const [captionPlan, setCaptionPlan] = useState<{ key: string; groups: Word[][] }>()
  const [cropPath, setCropPath] = useState<CropPath | null>(null)
  const [wordsDirty, setWordsDirty] = useState(false)
  const [savingWords, setSavingWords] = useState(false)
  const [exporting, setExporting] = useState<Set<string>>(new Set())
  const exportLock = useRef(false)
  const mutationLock = useRef(false)
  const mounted = useRef(true)
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchResults, setBatchResults] = useState<{ clip: Clip; status: 'pending' | 'rendering' | 'success' | 'failed'; reason?: string; record?: ExportRecord }[]>([])
  const [error, setError] = useState<Error | null>(null)
  const [renderedPreview, setRenderedPreview] = useState<{ id: string; url: string } | null>(null)
  const blocker = useBlocker(wordsDirty || savingWords || batchRunning || exporting.size > 0)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    if (blocker.state !== 'blocked') return
    setError(new Error(batchRunning || exporting.size > 0 ? 'Wait for rendering to finish before leaving this review.' : 'Save or discard caption edits before leaving this review.'))
    blocker.reset()
  }, [blocker, batchRunning, exporting.size])

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current && !savingWords && !batchRunning && exporting.size === 0) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [savingWords, batchRunning, exporting.size])

  const requireSavedWords = () => {
    if (!dirtyRef.current && !savingWords && !mutationLock.current && !exportLock.current) return true
    setError(new Error('Save or discard caption edits and wait for rendering before switching clips, trimming, or exporting.'))
    return false
  }

  const discardWords = () => {
    if (!selected || savingWords || mutationLock.current || exportLock.current) return
    wordsRef.current = savedWords.current
    dirtyRef.current = false
    setWords(savedWords.current)
    setWordsDirty(false)
    setError(null)
  }

  useEffect(() => {
    if (!jobId) return
    let cancelled = false
    void Promise.all([api.getJob(jobId), api.listClips(jobId), api.captionStyles()])
      .then(([loadedJob, loadedClips, loadedStyles]) => {
        if (cancelled) return
        setJob(loadedJob)
        setClips(loadedClips)
        setStyles(loadedStyles)
        setSelectedId(loadedClips[0]?.id ?? null)
      })
      .catch((err) => { if (!cancelled) setError(err as Error) })
    return () => { cancelled = true }
  }, [jobId])

  const selected = useMemo(
    () => clips.find((clip) => clip.id === selectedId) ?? null,
    [clips, selectedId],
  )
  const transcriptKey = selected ? `${selected.id}:${selected.start_s}:${selected.end_s}` : ''
  const transcriptReady = transcript.key === transcriptKey && transcript.status === 'ready'

  useEffect(() => { setRenderedPreview(null) },
    [selected?.id, selected?.start_s, selected?.end_s, selected?.ratio,
      selected?.caption_style, selected?.layout, wordsDirty])

  useEffect(() => {
    if (!selected) return
    let cancelled = false
    const key = transcriptKey
    setTranscript({ key, status: 'loading' })
    dirtyRef.current = false
    wordsRef.current = []
    savedWords.current = []
    setWordsDirty(false)
    setWords([])
    api
      .getClipWords(selected.id)
      .then((loaded) => { if (!cancelled) {
        wordsRef.current = loaded
        savedWords.current = loaded
        setWords(loaded)
        setTranscript({ key, status: 'ready' })
      } })
      .catch(() => { if (!cancelled) setTranscript({ key, status: 'error' }) })
    return () => { cancelled = true }
  }, [transcriptKey, transcriptRetry])

  useEffect(() => {
    if (!selected) return
    let cancelled = false
    setCropPath(null)
    // 404 is expected for audio-only sources and jobs that never reframed; the
    // player falls back to a centre crop, matching what the renderer does.
    api
      .getCropPath(selected.id)
      .then((loaded) => { if (!cancelled) setCropPath(loaded) })
      .catch(() => { if (!cancelled) setCropPath(null) })
    return () => { cancelled = true }
  }, [selected?.id, selected?.start_s, selected?.end_s, selected?.ratio])

  const patchClip = useCallback((updated: Clip) => {
    setClips((current) => current.map((clip) => (clip.id === updated.id ? updated : clip)))
  }, [])

  useEffect(() => {
    let cancelled = false
    setCaptionPlan(undefined)
    if (!selected || wordsDirty || savingWords) return
    void api.getCaptionPlan(selected.id).then((plan) => {
      if (!cancelled) setCaptionPlan({ key: transcriptKey, groups: plan.groups })
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [selected?.id, selected?.start_s, selected?.end_s, selected?.ratio,
      selected?.caption_style, wordsDirty, savingWords])

  const setStatus = async (clip: Clip, status: Clip['status']) => {
    if (!requireSavedWords()) return
    mutationLock.current = true
    setSavingWords(true)
    try {
      patchClip(await api.patchClip(clip.id, { status }))
    } catch (err) {
      setError(err as Error)
    } finally {
      mutationLock.current = false
      setSavingWords(false)
    }
  }

  const commitTrim = async (start: number, end: number) => {
    if (!selected || !requireSavedWords()) return false
    mutationLock.current = true
    setSavingWords(true)
    try {
      const updated = await api.patchClip(selected.id, { start_s: start, end_s: end })
      patchClip(updated)
      return { start: updated.start_s, end: updated.end_s }
    } catch (err) {
      setError(err as Error)
      return false
    } finally {
      mutationLock.current = false
      setSavingWords(false)
    }
  }

  const saveWords = async () => {
    if (!selected || !transcriptReady || savingWords || mutationLock.current || exportLock.current) return
    mutationLock.current = true
    setSavingWords(true)
    try {
      const submitted = wordsRef.current
      patchClip(await api.patchCaptions(selected.id, { words: submitted }))
      savedWords.current = submitted
      dirtyRef.current = false
      setWordsDirty(false)
      setError(null)
    } catch (err) {
      setError(err as Error)
    } finally {
      mutationLock.current = false
      setSavingWords(false)
    }
  }

  const setStyle = async (clip: Clip, styleKey: string) => {
    if (!requireSavedWords()) return
    mutationLock.current = true
    setSavingWords(true)
    try {
      patchClip(await api.patchCaptions(clip.id, { caption_style: styleKey }))
    } catch (err) {
      setError(err as Error)
    } finally {
      mutationLock.current = false
      setSavingWords(false)
    }
  }

  const setRatio = async (clip: Clip, ratio: string) => {
    if (!requireSavedWords()) return
    mutationLock.current = true
    setSavingWords(true)
    try {
      patchClip(await api.patchCaptions(clip.id, { ratio }))
    } catch (err) {
      setError(err as Error)
    } finally {
      mutationLock.current = false
      setSavingWords(false)
    }
  }

  const saveLayout = async (clip: Clip, layout: SplitLayout | null) => {
    if (!requireSavedWords()) return
    mutationLock.current = true
    setSavingWords(true)
    try { patchClip(await api.setLayout(clip.id, layout)); setError(null) }
    catch (err) { setError(err as Error) }
    finally { mutationLock.current = false; setSavingWords(false) }
  }

  const renderClip = async (clip: Clip) => {
    setExporting((current) => new Set(current).add(clip.id))
    try {
      const rendered = await api.exportClip(clip.id, clip.ratio, clip.caption_style)
      setClips((current) => current.map((item) => item.id === clip.id
        ? { ...item, status: 'exported', exports: [rendered, ...item.exports.filter((record) => record.id !== rendered.id)] }
        : item))
      if (clip.id === selectedId) setRenderedPreview({ id: clip.id, url: rendered.download_url })
      return rendered
    } finally {
      setExporting((current) => {
        const next = new Set(current)
        next.delete(clip.id)
        return next
      })
    }
  }

  const exportClip = async (clip: Clip) => {
    if (!requireSavedWords()) return
    exportLock.current = true
    setError(null)
    try { await renderClip(clip) }
    catch (err) { setError(err instanceof Error ? err : new Error(String(err))) }
    finally { exportLock.current = false }
  }

  const exportBatch = async (targets: Clip[], retry = false) => {
    if (!targets.length || !requireSavedWords()) return
    exportLock.current = true
    setBatchRunning(true)
    setError(null)
    if (retry) {
      const ids = new Set(targets.map((clip) => clip.id))
      setBatchResults((current) => current.map((item) => ids.has(item.clip.id) ? { ...item, status: 'pending', reason: undefined } : item))
    } else {
      setBatchResults(targets.map((clip) => ({ clip, status: 'pending' })))
    }
    try {
      for (const clip of targets) {
        if (!mounted.current) break
        setBatchResults((current) => current.map((item) => item.clip.id === clip.id ? { ...item, status: 'rendering' } : item))
        try {
          const record = await renderClip(clip)
          setBatchResults((current) => current.map((item) => item.clip.id === clip.id ? { ...item, clip, status: 'success', reason: undefined, record } : item))
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err)
          setBatchResults((current) => current.map((item) => item.clip.id === clip.id ? { ...item, status: 'failed', reason } : item))
        }
      }
    } finally {
      exportLock.current = false
      setBatchRunning(false)
    }
  }

  const keptCount = clips.filter((clip) => clip.status === 'kept').length
  const retryTargets = batchResults.filter((item) => item.status === 'failed')
    .map((item) => clips.find((clip) => clip.id === item.clip.id))
    .filter((clip): clip is Clip => !!clip && clip.status === 'kept')
  const activeStyle = styles.find((style) => style.key === selected?.caption_style)

  if (error && clips.length === 0) {
    return (
      <div className="max-w-3xl pt-24">
        <ErrorNote error={error} />
      </div>
    )
  }

  if (!job) return <p className="pt-24 text-sm text-ink-500">Loading…</p>

  return (
    <div className="pt-10">
      <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-ink-800 pb-5">
        <div className="min-w-0">
          <Link to="/" onClick={(event) => { if (!requireSavedWords()) event.preventDefault() }}
            className="eyebrow transition-colors hover:text-sodium-500">
            ← All jobs
          </Link>
          <h1 className="mt-2 max-w-2xl truncate font-display text-[clamp(1.5rem,3vw,2.25rem)] leading-tight text-ink-100">
            {job.source?.title || 'Untitled'}
          </h1>
        </div>

        <div className="flex items-baseline gap-6">
          <span className="numeric text-xs text-ink-500">
            {clips.length} clips · {keptCount} kept
          </span>
          <button onClick={() => exportBatch(clips.filter((clip) => clip.status === 'kept'))} disabled={keptCount === 0 || wordsDirty || savingWords || batchRunning || exporting.size > 0}
            className="btn btn-primary">
            Export kept
          </button>
        </div>
      </div>

      <JobTimings job={job} />

      {batchResults.length > 0 && <section className="mt-6 border border-ink-800 p-4" aria-label="Batch export results">
        <p role="status" className="text-sm text-ink-200">
          Batch export: {batchResults.filter((item) => item.status === 'success').length} succeeded, {batchResults.filter((item) => item.status === 'failed').length} failed of {batchResults.length}{batchRunning ? ' · in progress' : ' · complete'}
        </p>
        <ul className="mt-2 space-y-1 text-sm text-ink-400">
          {batchResults.map((item) => <li key={item.clip.id}>
            {item.clip.title || 'Untitled clip'} — {item.status}{item.reason ? `: ${item.reason}` : ''}
            {item.record && <> · <a className="text-sodium-500 underline" href={item.record.download_url} download>Download MP4</a>
              {item.record.subtitle_download_url && <> · <a className="text-sodium-500 underline" href={item.record.subtitle_download_url} download>Download subtitles (.srt)</a></>}</>}
            {item.status === 'failed' && !retryTargets.some((clip) => clip.id === item.clip.id) && ' (not kept or already exported; excluded from retry)'}
          </li>)}
        </ul>
        {batchResults.some((item) => item.status === 'failed') && <button className="btn btn-ghost mt-3" disabled={!retryTargets.length || batchRunning || exporting.size > 0 || wordsDirty || savingWords} onClick={() => exportBatch(retryTargets, true)}>Retry failed</button>}
      </section>}

      <AssistedPublish clips={clips} />

      {job.warnings?.map((warning, i) => <p key={i} className="mt-4 border-l-2 border-sodium-600 pl-4 text-sm text-ink-300">{warning}</p>)}

      {job.campaign && <CampaignReview disabled={batchRunning || exporting.size > 0 || savingWords} campaign={job.campaign} selected={selected} onReviewChange={async (status) => {
        if (!selected || !requireSavedWords()) return
        mutationLock.current = true
        setSavingWords(true)
        try { patchClip(await api.patchClip(selected.id, { visual_review_status: status })) }
        catch (err) { setError(err as Error) }
        finally { mutationLock.current = false; setSavingWords(false) }
      }} />}

      {error && (
        <div className="mt-6 max-w-3xl">
          <ErrorNote error={error} onDismiss={() => setError(null)} />
        </div>
      )}

      {clips.length === 0 ? (
        <EmptyState />
      ) : (
        <div className="mt-8 grid gap-x-10 gap-y-10 lg:grid-cols-[minmax(0,20rem)_minmax(0,26rem)_minmax(0,1fr)]">
          {/* Ranked list */}
          <section className="lg:max-h-[76vh] lg:overflow-y-auto lg:pr-1">
            <p className="eyebrow border-b border-ink-800 pb-2">Ranked</p>
            <ul>
              {clips.map((clip, index) => (
                <li key={clip.id}>
                  <ClipRow
                    clip={clip}
                    index={index}
                    selected={clip.id === selectedId}
                    disabled={batchRunning || exporting.size > 0 || savingWords}
                    onSelect={() => { if (requireSavedWords()) setSelectedId(clip.id) }}
                    onKeep={() =>
                      setStatus(clip, clip.status === 'kept' ? 'candidate' : 'kept')
                    }
                    onDiscard={() =>
                      setStatus(clip, clip.status === 'discarded' ? 'candidate' : 'discarded')
                    }
                  />
                </li>
              ))}
            </ul>
          </section>

          {/* Player + trim */}
          <section className="space-y-8">
            {selected && jobId && (
              <>
                <ClipPlayer
                  key={`player:${selected.id}:${renderedPreview?.id === selected.id ? renderedPreview.url : 'source'}`}
                  src={renderedPreview?.id === selected.id ? renderedPreview.url : api.mediaUrl(jobId)}
                  startS={renderedPreview?.id === selected.id ? 0 : selected.start_s}
                  endS={renderedPreview?.id === selected.id ? selected.duration_s : selected.end_s}
                  words={renderedPreview?.id === selected.id || !transcriptReady ? [] : words}
                  style={renderedPreview?.id === selected.id ? undefined : activeStyle}
                  ratio={selected.ratio}
                  cropPath={renderedPreview?.id === selected.id ? null : cropPath}
                  captionGroups={renderedPreview?.id === selected.id || !transcriptReady ? [] : captionPlan?.key === transcriptKey ? captionPlan.groups : undefined}
                  layout={renderedPreview?.id === selected.id ? null : selected.layout}
                />
                <p className="text-xs text-ink-500">
                  {renderedPreview?.id === selected.id
                    ? 'Playing the actual export, including rendered captions and framing.'
                    : 'Source preview: caption appearance is approximate. Export to review the actual render.'}
                </p>
                {renderedPreview?.id === selected.id && (
                  <button className="btn btn-ghost" onClick={() => setRenderedPreview(null)}>
                    Return to source preview
                  </button>
                )}
                <TrimBar
                  key={`trim:${selected.id}`}
                  disabled={wordsDirty || savingWords || batchRunning || exporting.size > 0}
                  words={transcriptReady ? words : []}
                  startS={selected.start_s}
                  endS={selected.end_s}
                  originalStart={selected.start_s}
                  originalEnd={selected.end_s}
                  sourceDuration={job.source?.duration_s}
                  onCommit={commitTrim}
                />
              </>
            )}
          </section>

          {/* Editor + style */}
          <section className="space-y-10">
            {selected && (
              <>
                <div>
                  <p className="eyebrow">Why this clip</p>
                  <p className="mt-2 max-w-prose text-[0.9375rem] leading-relaxed text-ink-300">
                    {selected.reason || 'No rationale returned for this clip.'}
                  </p>
                  {selected.hook && (
                    <p className="mt-3 border-l-2 border-ink-700 pl-3 font-display text-lg italic text-ink-200">
                      “{selected.hook}”
                    </p>
                  )}
                </div>

                {!transcriptReady ? transcript.key === transcriptKey && transcript.status === 'error' ? (
                  <div role="alert" className="text-sm text-ink-400">
                    <p>Could not load the transcript.</p>
                    <button className="btn btn-ghost mt-3" onClick={() => setTranscriptRetry((n) => n + 1)}>Retry transcript</button>
                  </div>
                ) : <p role="status" className="text-sm text-ink-500">Loading transcript…</p> : <CaptionEditor
                  key={transcriptKey}
                    onDiscard={discardWords}
                  words={words}
                  onChange={(next) => {
                    wordsRef.current = next
                    const dirty = JSON.stringify(next) !== JSON.stringify(savedWords.current)
                    dirtyRef.current = dirty
                    setWords(next)
                    setWordsDirty(dirty)
                  }}
                  onSave={saveWords}
                  saving={savingWords || batchRunning || exporting.size > 0}
                  dirty={wordsDirty}
                />}

                <div>
                  <p className="eyebrow border-b border-ink-800 pb-2">Caption style</p>
                  <div className="mt-3 space-y-1">
                    {styles.map((style) => (
                      <button
                        key={style.key}
                        onClick={() => setStyle(selected, style.key)}
                        disabled={batchRunning || exporting.size > 0 || savingWords}
                        className={[
                          'block w-full border-l-2 py-2 pl-3 text-left transition-colors duration-200',
                          style.key === selected.caption_style
                            ? 'border-sodium-500 bg-ink-850/60'
                            : 'border-transparent hover:border-ink-700 hover:bg-ink-850/30',
                        ].join(' ')}
                      >
                        <span className="text-sm text-ink-100">{style.label}</span>
                        <span className="mt-0.5 block text-xs leading-snug text-ink-500">
                          {style.description}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <p className="eyebrow border-b border-ink-800 pb-2">Aspect ratio</p>
                  <div className="mt-3 flex gap-2">
                    {RATIOS.map((ratio) => (
                      <button
                        key={ratio}
                        onClick={() => setRatio(selected, ratio)}
                        disabled={batchRunning || exporting.size > 0 || savingWords || (!!selected.layout && ratio !== '9:16')}
                        className={[
                          'numeric btn',
                          ratio === selected.ratio ? 'btn-primary' : 'btn-ghost',
                        ].join(' ')}
                      >
                        {ratio}
                      </button>
                    ))}
                  </div>
                </div>

                {jobId && job.source?.has_video && <SplitLayoutEditor key={selected.id} src={api.mediaUrl(jobId)} startS={selected.start_s} endS={selected.end_s} layout={selected.layout} disabled={wordsDirty || savingWords || batchRunning || exporting.size > 0} onSave={(layout) => void saveLayout(selected, layout)} />}

                <div className="border-t border-ink-800 pt-6">
                  <button
                    onClick={() => exportClip(selected)}
                    disabled={batchRunning || exporting.size > 0 || wordsDirty || savingWords}
                    className="btn btn-primary w-full"
                  >
                    {exporting.has(selected.id) ? 'Rendering…' : 'Export this clip'}
                  </button>

                  {selected.exports.length > 0 && (
                    <ul className="mt-4 space-y-2">
                      {selected.exports.map((record) => (
                        <li
                          key={record.id}
                          className="flex items-baseline justify-between gap-3 text-xs"
                        >
                          <a
                            href={record.download_url}
                            download
                            className="truncate text-sodium-500 underline underline-offset-4"
                          >
                            {record.ratio} · {record.style}
                          </a>
                          {record.subtitle_download_url && <a href={record.subtitle_download_url} download className="text-sodium-500 underline underline-offset-4" aria-label={`Download subtitles (.srt) for ${record.ratio} ${record.style}`}>Subtitles (.srt)</a>}
                          <span className="numeric shrink-0 text-ink-600">
                            {formatBytes(record.size_bytes)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

function CampaignReview({ campaign, selected, onReviewChange, disabled }: { campaign: NonNullable<Job['campaign']>; selected: Clip | null; onReviewChange: (status: Clip['visual_review_status']) => void; disabled: boolean }) {
  const requirements = [...campaign.requirements, ...campaign.restrictions].filter(Boolean)
  const checks = campaign.review_checks.filter(Boolean)
  const unknowns = campaign.unconfirmed.filter(Boolean)
  return (
    <details className="mt-6 max-w-4xl border border-ink-800 p-4 text-sm text-ink-300" open>
      <summary className="cursor-pointer font-medium text-ink-100">
        Campaign review: {campaign.name}
      </summary>
      <p className="mt-3 text-ink-400">
        {selected ? `Reviewing “${selected.title}”. ` : ''}
        Requirements have not been automatically verified. Check the final edit before publishing.
      </p>
      {selected?.visual_review_required && <p className="mt-3 text-sodium-500">This candidate requires visual review. Transcript-only detection cannot verify gameplay, logos or framing.</p>}
      {selected?.visual_review_required && <label className="mt-3 block">Manual visual review
        <select disabled={disabled} className="field mt-1" value={selected.visual_review_status} onChange={(event) => onReviewChange(event.target.value as Clip['visual_review_status'])}>
          <option value="pending">Requires review</option><option value="reviewed">Reviewed</option><option value="issue_found">Issue found</option>
        </select>
        <span className="mt-1 block text-xs text-ink-400">Your review note is not an automated compliance determination. Trimming or editing resets it.</span>
      </label>}
      {checks.length > 0 && <div className="mt-4">
        <p className="eyebrow">Requires manual review</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">{checks.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>}
      {requirements.length > 0 && <div className="mt-4">
        <p className="eyebrow">Requirements and restrictions — not assessed</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">{requirements.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>}
      {Object.keys(campaign.platform_tags).length > 0 && <div className="mt-4">
        <p className="eyebrow">Platform tags — check before publishing</p>
        {Object.entries(campaign.platform_tags).filter(([, tag]) => tag).map(([platform, tag]) => <p key={platform}>{platform}: {tag}</p>)}
      </div>}
      {unknowns.length > 0 && <div className="mt-4">
        <p className="eyebrow">Unconfirmed definitions</p>
        <ul className="mt-2 list-disc space-y-1 pl-5">{unknowns.map((item, i) => <li key={i}>{item}</li>)}</ul>
      </div>}
      <p className="mt-4 text-ink-400">Post-publication engagement, audience and approval cannot be verified here.</p>
    </details>
  )
}

function ClipRow({
  clip,
  index,
  selected,
  onSelect,
  onKeep,
  onDiscard,
  disabled,
}: {
  clip: Clip
  index: number
  selected: boolean
  onSelect: () => void
  onKeep: () => void
  onDiscard: () => void
  disabled: boolean
}) {
  return (
    <div
      className={[
        'rise group relative border-b border-ink-850 transition-colors duration-200',
        selected ? 'bg-ink-850/70' : 'hover:bg-ink-850/35',
        clip.status === 'discarded' ? 'opacity-40 hover:opacity-100 focus-within:opacity-100' : '',
      ].join(' ')}
      style={{ animationDelay: `${Math.min(index, 10) * 35}ms` }}
    >
      <button
        type="button"
        aria-disabled={disabled}
        onClick={() => { if (!disabled) onSelect() }}
        aria-label={`Select clip ${index + 1}: ${clip.title || 'Untitled clip'}`}
        aria-pressed={selected}
        className="grid w-full grid-cols-[2.25rem_minmax(0,1fr)] gap-x-3 py-3 pl-2 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-sodium-500"
      >
        {/* The score is the thing you scan by, so it gets the display face. */}
        <span
          className={[
            'numeric self-start font-display text-2xl leading-none',
            clip.score >= 85 ? 'text-sodium-500' : selected ? 'text-ink-200' : 'text-ink-500',
          ].join(' ')}
        >
          {clip.score}
        </span>

        <span className="min-w-0">
          <span className="block truncate text-[0.9375rem] leading-snug text-ink-100">
            {clip.title || 'Untitled clip'}
          </span>
          <span className="mt-1 flex items-baseline gap-3 pr-24">
            <span className="numeric text-xs text-ink-500">{formatDuration(clip.duration_s)}</span>
            {clip.user_trimmed && <span className="text-xs text-ink-600">trimmed</span>}
            {clip.exports.length > 0 && (
              <span className="text-xs text-signal-good">exported</span>
            )}
          </span>
        </span>
      </button>
      {/* Reveal secondary actions for pointer and keyboard interaction. */}
      <div
        className={[
          'absolute bottom-3 right-2 flex gap-3 transition-opacity duration-200',
          selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
        ].join(' ')}
      >
        <button
          type="button"
          aria-disabled={disabled}
          onClick={() => { if (!disabled) onKeep() }}
          aria-label={`${clip.status === 'kept' ? 'Unkeep' : 'Keep'} clip ${index + 1}: ${clip.title || 'Untitled clip'}`}
          aria-pressed={clip.status === 'kept'}
          className={`text-xs focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sodium-500 ${clip.status === 'kept' ? 'text-signal-good' : 'text-ink-400 hover:text-ink-100'}`}
        >
          {clip.status === 'kept' ? 'unkeep' : 'keep'}
        </button>
        <button
          type="button"
          aria-disabled={disabled}
          onClick={() => { if (!disabled) onDiscard() }}
          aria-label={`${clip.status === 'discarded' ? 'Restore' : 'Drop'} clip ${index + 1}: ${clip.title || 'Untitled clip'}`}
          aria-pressed={clip.status === 'discarded'}
          className="text-xs text-ink-400 hover:text-signal-bad focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sodium-500"
        >
          {clip.status === 'discarded' ? 'restore' : 'drop'}
        </button>
      </div>
    </div>
  )
}

function EmptyState() {
  return (
    <div className="max-w-xl pt-20">
      <h2 className="font-display text-3xl text-ink-200">No clips came back.</h2>
      <p className="mt-4 text-sm leading-relaxed text-ink-400">
        No proposals passed the selection checks. The model may have found no candidates,
        or its proposals may have failed validation.
      </p>
      <p className="mt-3 text-sm leading-relaxed text-ink-400">
        If you expected clips, try a larger provider model, or widen the length range so
        shorter moments qualify.
      </p>
    </div>
  )
}
