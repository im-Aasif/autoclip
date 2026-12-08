import { useCallback, useEffect, useId, useRef, useState } from 'react'

import { formatTimecode, type Word } from '../api'

/**
 * Trim handles that snap to word boundaries.
 *
 * Snapping is the whole point: a cut placed mid-word is always wrong, and free
 * dragging makes it the default outcome. The handles move continuously and
 * settle onto the nearest word edge on release.
 */
export function TrimBar({
  words,
  startS,
  endS,
  originalStart,
  originalEnd,
  sourceDuration,
  onCommit,
  disabled = false,
}: {
  words: Word[]
  startS: number
  endS: number
  originalStart: number
  originalEnd: number
  sourceDuration?: number
  onCommit: (start: number, end: number) => Promise<{ start: number; end: number } | boolean>
  disabled?: boolean
}) {
  const track = useRef<HTMLDivElement>(null)
  const helpId = useId()
  const [dragging, setDragging] = useState<'start' | 'end' | null>(null)
  const [local, setLocal] = useState<{ start: number; end: number }>({ start: startS, end: endS })
  const localRef = useRef(local)
  const savedRef = useRef({ start: startS, end: endS })
  const active = useRef(true)
  const committing = useRef(false)
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!committing.current) {
      savedRef.current = { start: startS, end: endS }
      localRef.current = savedRef.current
      setLocal(savedRef.current)
    }
  }, [startS, endS])
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  // Keep the track focused around the original clip for precise pointer edits.
  const windowStart = Math.max(0, Math.min(originalStart - 5, startS))
  const upperBound = sourceDuration != null && Number.isFinite(sourceDuration)
    ? sourceDuration
    : Math.max(originalEnd + 5, endS)
  const windowEnd = Math.min(upperBound, Math.max(originalEnd + 5, endS))
  const span = Math.max(0.1, windowEnd - windowStart)

  const toFraction = (t: number) => (t - windowStart) / span
  const toTime = (fraction: number) => windowStart + fraction * span

  const snap = useCallback(
    (t: number, edge: 'start' | 'end') => {
      if (words.length === 0) return t
      const candidates = words.map((w) => (edge === 'start' ? w.start : w.end))
      let best = candidates[0]
      for (const candidate of candidates) {
        if (Math.abs(candidate - t) < Math.abs(best - t)) best = candidate
      }
      // Only snap when a word edge is genuinely nearby; otherwise the handle
      // would jump somewhere the user didn't point at.
      return Math.abs(best - t) < 0.5 ? best : t
    },
    [words],
  )

  const commit = (next: { start: number; end: number }) => {
    if (committing.current) return
    committing.current = true
    setPending(true)
    setFailed(false)
    void Promise.resolve().then(() => onCommit(next.start, next.end)).then((result) => {
      if (!result) throw new Error('Trim was not saved')
      savedRef.current = typeof result === 'object' ? result : next
      if (active.current) {
        localRef.current = savedRef.current
        setLocal(savedRef.current)
      }
    }).catch(() => {
      if (active.current) {
        localRef.current = savedRef.current
        setLocal(savedRef.current)
        setFailed(true)
      }
    }).finally(() => {
      committing.current = false
      if (active.current) setPending(false)
    })
  }

  const adjust = (edge: 'start' | 'end', key: string) => {
    if (disabled || committing.current || dragging) return
    const current = localRef.current
    const min = edge === 'start' ? windowStart : current.start + 1
    const max = edge === 'start' ? current.end - 1 : windowEnd
    const delta = key === 'ArrowLeft' || key === 'ArrowDown' ? -0.1
      : key === 'ArrowRight' || key === 'ArrowUp' ? 0.1
      : key === 'PageDown' ? -1 : key === 'PageUp' ? 1 : 0
    const value = key === 'Home' ? min : key === 'End' ? max : current[edge] + delta
    const bounded = Math.min(max, Math.max(min, Math.round(value * 1000) / 1000))
    if (bounded === current[edge]) return
    const next = { ...current, [edge]: bounded }
    localRef.current = next
    setLocal(next)
    commit(next)
  }

  useEffect(() => {
    if (!dragging) return
    if (disabled) {
      localRef.current = savedRef.current
      setLocal(savedRef.current)
      setDragging(null)
      return
    }

    const move = (event: PointerEvent) => {
      const rect = track.current?.getBoundingClientRect()
      if (!rect) return
      const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
      const time = toTime(fraction)
      const current = localRef.current
      const next = dragging === 'start'
          ? { ...current, start: Math.max(windowStart, Math.min(time, current.end - 1)) }
          : { ...current, end: Math.min(windowEnd, Math.max(time, current.start + 1)) }
      localRef.current = next
      setLocal(next)
    }

    const release = () => {
      const current = localRef.current
      const snapped = dragging === 'start'
        ? { ...current, start: Math.max(windowStart, Math.min(snap(current.start, 'start'), current.end - 1)) }
        : { ...current, end: Math.min(windowEnd, Math.max(snap(current.end, 'end'), current.start + 1)) }
      localRef.current = snapped
      setLocal(snapped)
      setDragging(null)
      if (Math.abs(snapped.start - savedRef.current.start) <= 0.01 &&
          Math.abs(snapped.end - savedRef.current.end) <= 0.01) return
      commit(snapped)
    }
    const cancel = () => {
      localRef.current = savedRef.current
      setLocal(savedRef.current)
      setDragging(null)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', release, { once: true })
    window.addEventListener('pointercancel', cancel, { once: true })
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', cancel)
    }
  }, [dragging, snap, onCommit, startS, endS, disabled, windowStart, windowEnd])

  const left = toFraction(local.start)
  const right = toFraction(local.end)
  const duration = local.end - local.start

  return (
    <div className="select-none">
      <div className="flex items-baseline justify-between">
        <span className="eyebrow">Trim</span>
        <span className="numeric text-xs text-ink-400">
          {formatTimecode(local.start)} → {formatTimecode(local.end)}
          <span className="ml-3 text-sodium-500">{duration.toFixed(1)}s</span>
        </span>
      </div>

      <div ref={track} className="relative mt-3 h-14 cursor-ew-resize bg-ink-850">
        {/* Word density as a crude waveform stand-in: taller where speech is
            dense, which is enough to aim a cut by. */}
        <div className="absolute inset-0 flex items-end gap-px overflow-hidden px-px opacity-60">
          {buildDensity(words, windowStart, windowEnd, 90).map((value, index) => (
            <div
              key={index}
              className="flex-1 bg-ink-700"
              style={{ height: `${12 + value * 78}%` }}
            />
          ))}
        </div>

        <div
          className="absolute inset-y-0 bg-sodium-700/25"
          style={{ left: `${left * 100}%`, right: `${(1 - right) * 100}%` }}
        />

        <Handle position={left} edge="start" value={local.start} min={windowStart} max={local.end - 1} helpId={helpId} disabled={disabled || pending} onGrab={() => setDragging('start')} onAdjust={adjust} />
        <Handle position={right} edge="end" value={local.end} min={local.start + 1} max={windowEnd} helpId={helpId} disabled={disabled || pending} onGrab={() => setDragging('end')} onAdjust={adjust} />
      </div>
      <p id={helpId} className="mt-2 text-xs text-ink-400">Use arrow keys to adjust by 0.1 seconds, Page Up or Down by 1 second, or Home and End for the limits.</p>
      {pending && <p role="status" className="mt-2 text-xs text-ink-400">Saving trim…</p>}
      {failed && <p role="alert" className="mt-2 text-xs text-signal-bad">Trim was not saved. Restored the last saved trim.</p>}
      {disabled && !pending && <p className="mt-2 text-xs text-ink-500">Save or discard caption edits and wait for the current operation before trimming.</p>}
    </div>
  )
}

function Handle({
  position,
  edge,
  onGrab,
  disabled,
  value,
  min,
  max,
  onAdjust,
  helpId,
}: {
  position: number
  edge: 'start' | 'end'
  onGrab: () => void
  disabled: boolean
  value: number
  min: number
  max: number
  onAdjust: (edge: 'start' | 'end', key: string) => void
  helpId: string
}) {
  return (
    <button
      type="button"
      role="slider"
      aria-disabled={disabled}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={`${Number(value.toFixed(3))} seconds`}
      aria-describedby={helpId}
      onKeyDown={(e) => {
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) {
          e.preventDefault()
          onAdjust(edge, e.key)
        }
      }}
      onPointerDown={(e) => {
        e.preventDefault()
        if (!disabled) onGrab()
      }}
      aria-label={`${edge === 'start' ? 'Start' : 'End'} of clip`}
      className="absolute inset-y-0 w-3 -translate-x-1/2 cursor-ew-resize focus-visible:outline focus-visible:outline-2 focus-visible:outline-sodium-400"
      style={{ left: `${position * 100}%` }}
    >
      <span className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-sodium-500" />
      <span className="absolute left-1/2 top-1/2 h-6 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-sodium-400" />
    </button>
  )
}

/** Words per bucket, normalised — a proxy for speech density. */
function buildDensity(words: Word[], start: number, end: number, buckets: number): number[] {
  const values = new Array(buckets).fill(0)
  const span = Math.max(0.1, end - start)

  for (const word of words) {
    const index = Math.floor(((word.start - start) / span) * buckets)
    if (index >= 0 && index < buckets) values[index] += 1
  }

  const peak = Math.max(1, ...values)
  return values.map((value) => value / peak)
}
