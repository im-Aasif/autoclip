import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, type CaptionStyle, type Clip, type CropPath, type ExportRecord, type Job, type SplitLayout, type Word } from '../api'

type Report = (error: Error | null) => void

export function useReviewSelection(jobId: string | undefined, setError: Report) {
  const [job, setJob] = useState<Job | null>(null)
  const [clips, setClips] = useState<Clip[]>([])
  const [styles, setStyles] = useState<CaptionStyle[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)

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

  const patchClip = useCallback((updated: Clip) => {
    setClips((current) => current.map((clip) => (clip.id === updated.id ? updated : clip)))
  }, [])


  return { job, clips, setClips, styles, selected, selectedId, setSelectedId, patchClip }
}

type Operation = 'captions' | 'layout' | 'status' | 'trim' | 'style' | 'ratio' | 'review'

export function useClipMutations(patchClip: (clip: Clip) => void, setError: Report) {
  const [operation, setOperation] = useState<Operation | null>(null)
  const lock = useRef(false)
  const mutate = async (kind: Operation, request: () => Promise<Clip>) => {
    if (lock.current) return
    lock.current = true
    setOperation(kind)
    setError(null)
    try {
      const updated = await request()
      patchClip(updated)
      return updated
    } catch (error) {
      setError(error as Error)
    } finally {
      lock.current = false
      setOperation(null)
    }
  }
  return { operation, mutate, lock }
}

export function useClipDraft(selected: Clip | null, mutate: ReturnType<typeof useClipMutations>['mutate']) {
  const [words, setWords] = useState<Word[]>([])
  const wordsRef = useRef<Word[]>([])
  const savedWords = useRef<Word[]>([])
  const dirtyRef = useRef(false)
  const [transcript, setTranscript] = useState<{ key: string; status: 'loading' | 'error' | 'ready' }>({ key: '', status: 'loading' })
  const [transcriptRetry, setTranscriptRetry] = useState(0)
  const [wordsDirty, setWordsDirty] = useState(false)
  const [layoutDraft, setLayoutDraft] = useState<SplitLayout>()
  const latestLayout = useRef<SplitLayout | undefined>(undefined)
  const changeLayout = (next?: SplitLayout) => {
    latestLayout.current = next
    setLayoutDraft(next)
  }
  const transcriptKey = selected ? `${selected.id}:${selected.start_s}:${selected.end_s}` : ''
  const transcriptReady = transcript.key === transcriptKey && transcript.status === 'ready'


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


  const changeWords = (next: Word[]) => {
    wordsRef.current = next
    dirtyRef.current = JSON.stringify(next) !== JSON.stringify(savedWords.current)
    setWords(next)
    setWordsDirty(dirtyRef.current)
  }
  const discardWords = () => changeWords(savedWords.current)
  const saveWords = async () => {
    if (!selected || !transcriptReady) return false
    const submitted = wordsRef.current
    if (!await mutate('captions', () => api.patchCaptions(selected.id, { words: submitted }))) return false
    savedWords.current = submitted
    changeWords(wordsRef.current)
    return !dirtyRef.current
  }
  const saveLayout = async (layout: SplitLayout | null) => {
    if (!selected) return false
    const submitted = latestLayout.current
    if (!await mutate('layout', () => api.setLayout(selected.id, layout))) return false
    if (latestLayout.current !== submitted) return false
    changeLayout()
    return true
  }
  return { words, wordsDirty, changeWords, saveWords, discardWords, layoutDraft, changeLayout, saveLayout,
    transcript, transcriptReady, transcriptKey, setTranscriptRetry,
    dirty: wordsDirty || !!layoutDraft, hasChanges: () => dirtyRef.current || !!latestLayout.current }
}

export function useReviewPreview(selected: Clip | null, transcriptKey: string, wordsDirty: boolean, busy: boolean) {
  const [captionPlan, setCaptionPlan] = useState<{ key: string; groups: Word[][] }>()
  const [cropPath, setCropPath] = useState<CropPath | null>(null)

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


  useEffect(() => {
    let cancelled = false
    setCaptionPlan(undefined)
    if (!selected || wordsDirty || busy) return
    void api.getCaptionPlan(selected.id).then((plan) => {
      if (!cancelled) setCaptionPlan({ key: transcriptKey, groups: plan.groups })
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [selected?.id, selected?.start_s, selected?.end_s, selected?.ratio,
      selected?.caption_style, wordsDirty, busy])


  return { cropPath, captionPlan }
}

export function useReviewExports(
  { selectedId, setClips }: ReturnType<typeof useReviewSelection>,
  requireSaved: () => boolean, setError: Report,
) {
  const [exporting, setExporting] = useState<Set<string>>(new Set())
  const exportLock = useRef(false)
  const mounted = useRef(true)
  const [batchRunning, setBatchRunning] = useState(false)
  const [batchResults, setBatchResults] = useState<{ clip: Clip; status: 'pending' | 'rendering' | 'success' | 'failed'; reason?: string; record?: ExportRecord }[]>([])
  const [renderedPreview, setRenderedPreview] = useState<{ id: string; url: string } | null>(null)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])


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
    if (!requireSaved() || exportLock.current) return
    exportLock.current = true
    setError(null)
    try { await renderClip(clip) }
    catch (err) { setError(err instanceof Error ? err : new Error(String(err))) }
    finally { exportLock.current = false }
  }

  const exportBatch = async (targets: Clip[], retry = false) => {
    if (!targets.length || !requireSaved() || exportLock.current) return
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


  return { exporting, exportLock, batchRunning, batchResults, renderedPreview, setRenderedPreview, exportClip, exportBatch }
}
