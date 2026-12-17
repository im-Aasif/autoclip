import { onScopeDispose, ref, shallowRef } from 'vue'
import { api, ApiError, type Job } from '../../frontend/src/api'

interface Progress {
  stage: string
  overall: number
  stage_progress: number
  message: string
}

const terminal = (status: Job['status']) => ['done', 'failed', 'cancelled'].includes(status)

export function useJobStream(id: string) {
  const job = shallowRef<Job>()
  const progress = shallowRef<Progress>()
  const disconnected = ref(false)
  const loadError = ref('')
  const actionError = ref('')
  const pending = ref<'cancel' | 'retry' | ''>('')
  const cancelling = ref(false)
  let disposed = false
  let session = connect()

  function connect(initial?: Job) {
    const source = new EventSource(`/api/jobs/${encodeURIComponent(id)}/events`)
    let stopped = false
    let revision = 0
    let active: AbortController | undefined
    let finalStatus: Job['status'] | undefined
    const timer = setInterval(() => check(), 15000)

    function close() {
      stopped = true
      clearInterval(timer)
      source.close()
      disconnected.value = false
      active?.abort()
      active = undefined
      progress.value = undefined
    }

    function apply(snapshot: Job) {
      if (snapshot.id !== id) return
      const live = progress.value
      if (terminal(snapshot.status)) {
        finalStatus = snapshot.status
        close()
      } else {
        if (stopped || snapshot.progress < (job.value?.progress ?? 0)) return
        // The first GET can arrive after progress, before any full snapshot.
        if (live && live.overall >= snapshot.progress) {
          snapshot = { ...snapshot, status: 'running', progress: live.overall, current_stage: live.stage }
        } else progress.value = undefined
      }
      job.value = snapshot
      loadError.value = ''
    }

    async function check(force = false) {
      if (disposed || (active && !force)) return
      active?.abort()
      const controller = new AbortController()
      active = controller
      const timeout = setTimeout(() => controller.abort(), 10000)
      const started = revision
      try {
        const snapshot = await api.getJob(id, controller.signal)
        if (active !== controller) return
        if (finalStatus && snapshot.status !== finalStatus) {
          if (!job.value) loadError.value = 'Waiting for the final job status.'
          return
        }
        if (started !== revision && job.value && !terminal(snapshot.status)) return
        apply(snapshot)
      } catch (e) {
        if (active !== controller || job.value) return
        loadError.value = e instanceof ApiError && e.status === 404
          ? 'Job not found.' : 'Job is unavailable right now. Please try again.'
      } finally {
        clearTimeout(timeout)
        if (active === controller) active = undefined
      }
    }

    source.onopen = () => { if (!stopped) disconnected.value = false }
    source.onerror = () => {
      if (stopped) return
      disconnected.value = true
      void check()
    }
    source.addEventListener('snapshot', event => {
      if (stopped) return
      revision++
      apply(JSON.parse(event.data))
    })
    source.addEventListener('progress', event => {
      if (stopped) return
      const next: Progress = JSON.parse(event.data)
      if (next.overall < (job.value?.progress ?? progress.value?.overall ?? 0)) return
      revision++
      progress.value = next
      if (job.value) job.value = { ...job.value, status: 'running', current_stage: next.stage, progress: next.overall }
    })
    for (const status of ['done', 'failed', 'cancelled'] as const) {
      source.addEventListener(status, event => {
        if (stopped) return
        finalStatus = status
        close()
        const current = job.value
        if (current) job.value = {
          ...current, status, error: JSON.parse(event.data || '{}').error ?? null,
          progress: status === 'done' ? 1 : current.progress,
        }
        // Refresh timings once, without restarting polling on failure.
        void check(true)
      })
    }
    if (initial) apply(initial)
    else void check()
    return { close, check, apply }
  }

  async function act(action: 'cancel' | 'retry') {
    if (pending.value) return
    pending.value = action
    actionError.value = ''
    try {
      const result = await (action === 'cancel' ? api.cancelJob(id) : api.retryJob(id))
      if (disposed) return
      if (action === 'retry') {
        session.close()
        // Retry responses can omit source metadata until the next snapshot.
        const source = result.source ?? job.value?.source ?? null
        job.value = undefined
        cancelling.value = false
        session = connect({ ...result, source })
      } else if (job.value && !terminal(job.value.status)) {
        cancelling.value = true
        if (terminal(result.status)) session.apply(result)
        else void session.check(true)
      }
    } catch (e) {
      actionError.value = e instanceof Error ? e.message : 'Request failed.'
    } finally {
      pending.value = ''
    }
  }

  onScopeDispose(() => { disposed = true; session.close() })
  return { job, progress, disconnected, loadError, actionError, pending, cancelling, act, refresh: () => session.check(true) }
}
