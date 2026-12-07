import { useEffect, useRef, useState } from 'react'

import { api, ApiError, type Job } from './api'

export interface StageProgress {
  stage: string
  stageProgress: number
  overall: number
  message: string
}

const isTerminal = (status: Job['status']) => ['done', 'failed', 'cancelled'].includes(status)

export function useJobStream(jobId: string | undefined) {
  const [job, setJob] = useState<Job | null>(null)
  const [progress, setProgress] = useState<StageProgress | null>(null)
  const [connected, setConnected] = useState(false)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'not-found' | 'unavailable'>('loading')
  const [reconnecting, setReconnecting] = useState(false)
  const retryRef = useRef<() => void>(() => {})

  useEffect(() => {
    let cancelled = false
    let terminal = false
    let revision = 0
    let requestId = 0
    let inFlight = false
    let activeRequest: { controller: AbortController; timeout: ReturnType<typeof setTimeout> } | null = null
    let latestJob: Job | null = null
    let latestProgress: StageProgress | null = null
    let interval: ReturnType<typeof setInterval> | undefined
    setJob(null)
    setProgress(null)
    setConnected(false)
    setReconnecting(false)
    setLoadState(jobId ? 'loading' : 'not-found')
    if (!jobId) return

    const source = new EventSource(`/api/jobs/${jobId}/events`)
    const close = () => {
      source.close()
      setConnected(false)
      setReconnecting(false)
    }
    const applyJob = (current: Job) => {
      if (terminal && !isTerminal(current.status)) return
      if (latestJob && !isTerminal(current.status) && current.progress < latestJob.progress) return
      if (!latestJob && latestProgress && !isTerminal(current.status) && latestProgress.overall > current.progress) {
        current = { ...current, status: 'running', current_stage: latestProgress.stage, progress: latestProgress.overall }
      }
      if (latestProgress && (latestProgress.stage !== current.current_stage || current.progress > latestProgress.overall)) {
        latestProgress = null
      }
      latestJob = current
      setJob(current)
      setLoadState('ready')
      setProgress(latestProgress)
      if (isTerminal(current.status)) {
        terminal = true
        latestProgress = null
        setProgress(null)
        close()
        if (interval) clearInterval(interval)
      }
    }
    const reconcile = (supersede = false) => {
      if (inFlight && !supersede) return
      if (activeRequest) {
        clearTimeout(activeRequest.timeout)
        activeRequest.controller.abort()
      }
      inFlight = true
      const startedRevision = revision
      const id = ++requestId
      const controller = new AbortController()
      const timeout = setTimeout(() => {
        if (cancelled || id !== requestId) return
        ++requestId
        inFlight = false
        activeRequest = null
        controller.abort()
        if (!latestJob) setLoadState('unavailable')
      }, 10000)
      activeRequest = { controller, timeout }
      void api.getJob(jobId, controller.signal).then((current) => {
        if (cancelled || id !== requestId) return
        // Stream updates received after this request began are newer than its snapshot.
        if (startedRevision !== revision && latestJob && !isTerminal(current.status)) return
        applyJob(current)
      }).catch((error: unknown) => {
        if (cancelled || id !== requestId) return
        if (!latestJob) setLoadState(error instanceof ApiError && error.status === 404 ? 'not-found' : 'unavailable')
      }).finally(() => {
        clearTimeout(timeout)
        if (id === requestId) {
          inFlight = false
          activeRequest = null
        }
      })
    }
    retryRef.current = () => reconcile(true)
    reconcile()
    interval = setInterval(() => reconcile(), 15000)

    source.onopen = () => {
      if (cancelled || terminal) return
      setConnected(true)
      setReconnecting(false)
    }
    source.addEventListener('snapshot', (event) => {
      if (cancelled || terminal) return
      revision++
      applyJob(JSON.parse((event as MessageEvent).data) as Job)
    })
    source.addEventListener('progress', (event) => {
      if (cancelled || terminal) return
      const data = JSON.parse((event as MessageEvent).data)
      if (data.overall < (latestJob?.progress ?? latestProgress?.overall ?? 0)) return
      revision++
      latestProgress = { stage: data.stage, stageProgress: data.stage_progress, overall: data.overall, message: data.message }
      setProgress(latestProgress)
      if (latestJob) {
        latestJob = { ...latestJob, status: 'running', current_stage: data.stage, progress: data.overall }
        setJob(latestJob)
      }
    })
    const onTerminal = (status: Job['status']) => (event: Event) => {
      if (cancelled || terminal) return
      revision++
      terminal = true
      const data = JSON.parse((event as MessageEvent).data ?? '{}')
      if (latestJob) {
        latestJob = { ...latestJob, status, error: data.error ?? null, progress: status === 'done' ? 1 : latestJob.progress }
        setJob(latestJob)
      }
      latestProgress = null
      setProgress(null)
      close()
      if (interval) clearInterval(interval)
      reconcile(true)
    }
    source.addEventListener('done', onTerminal('done'))
    source.addEventListener('failed', onTerminal('failed'))
    source.addEventListener('cancelled', onTerminal('cancelled'))
    source.onerror = () => {
      if (cancelled || terminal) return
      setConnected(false)
      setReconnecting(true)
      reconcile()
    }
    return () => {
      cancelled = true
      clearInterval(interval)
      if (activeRequest) {
        clearTimeout(activeRequest.timeout)
        activeRequest.controller.abort()
      }
      source.close()
      retryRef.current = () => {}
    }
  }, [jobId])

  return { job, progress, connected, loadState, reconnecting, retry: () => retryRef.current() }
}
