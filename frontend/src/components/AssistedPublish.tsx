import { useState } from 'react'
import { api, formatBytes, type Clip } from '../api'

type Draft = { caption: string; link: string }
const storageKey = 'autoclip.tiktok.drafts.v1'

function readDrafts(): Record<string, Draft> {
  try { return JSON.parse(localStorage.getItem(storageKey) || '{}') }
  catch { return {} }
}

export function AssistedPublish({ clips }: { clips: Clip[] }) {
  const [selected, setSelected] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>(readDrafts)
  const [copyStatus, setCopyStatus] = useState('')
  const [suggestion, setSuggestion] = useState<{ exportId: string; text: string } | null>(null)
  const [generating, setGenerating] = useState(false)
  const exports = clips.flatMap((clip) => clip.exports.map((record) => ({ clip, record })))
  const choice = exports.find(({ record }) => record.id === selected)
  const draft = drafts[selected] || { caption: '', link: '' }

  const update = (patch: Partial<Draft>) => {
    const next = { ...drafts, [selected]: { ...draft, ...patch } }
    setDrafts(next)
    try { localStorage.setItem(storageKey, JSON.stringify(next)) }
    catch { setCopyStatus('Could not save this draft in your browser.') }
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(draft.caption); setCopyStatus('Caption copied.') }
    catch { setCopyStatus('Copy failed. Select the caption text and copy it manually.') }
  }
  const generate = async () => {
    if (!choice) return
    const exportId = selected
    setGenerating(true)
    setCopyStatus('')
    try { setSuggestion({ exportId, text: (await api.suggestPost(choice.clip.id)).text }) }
    catch (error) { setCopyStatus(error instanceof Error ? error.message : 'Could not generate suggestions.') }
    finally { setGenerating(false) }
  }

  return (
    <details className="mt-6 border border-ink-800 p-4">
      <summary className="cursor-pointer font-medium text-ink-100">Publish a clip to TikTok</summary>
      <p className="mt-3 text-sm text-ink-400">Choose an export, prepare your caption, and finish the upload on TikTok. AutoClip does not post for you.</p>
      {exports.length === 0 ? <p className="mt-3 text-sm text-ink-400">Export a clip first to prepare it for publishing.</p> : <div className="mt-4 max-w-2xl space-y-4">
        <label className="block text-sm text-ink-200">Exported clip
          <select className="mt-2 block w-full bg-ink-850 p-2 text-ink-100" value={selected} onChange={(e) => { setSelected(e.target.value); setCopyStatus('') }}>
            <option value="">Select an export</option>
            {exports.map(({ clip, record }) => <option key={record.id} value={record.id}>{clip.title || 'Untitled clip'} — {record.ratio}, {record.style}, {formatBytes(record.size_bytes)} ({new Date(record.created_at).toLocaleString()})</option>)}
          </select>
        </label>
        {choice && <>
          <video className="max-h-80 max-w-full" controls src={choice.record.download_url} />
          <a className="btn btn-ghost" href={choice.record.download_url} download>Download selected clip</a>
          {choice.record.subtitle_download_url && <a className="btn btn-ghost" href={choice.record.subtitle_download_url} download>Download subtitles (.srt)</a>}
          <label className="block text-sm text-ink-200">Post caption and hashtags
            <textarea className="mt-2 block w-full bg-ink-850 p-3 text-ink-100" rows={4} value={draft.caption} onChange={(e) => update({ caption: e.target.value })} placeholder="Write your caption and hashtags" />
          </label>
          <button type="button" className="btn btn-ghost" disabled={generating} onClick={generate}>{generating ? 'Generating…' : 'Generate caption and hashtags'}</button>
          <p className="text-xs text-ink-500">Uses the current clip transcript and campaign with your configured AI provider. Cloud providers receive that text. Suggestions may differ from an older export; review before posting.</p>
          {suggestion?.exportId === selected && <div className="space-y-2 border border-ink-800 p-3">
            <p className="text-sm text-ink-300 whitespace-pre-wrap">{suggestion.text}</p>
            <button type="button" className="btn btn-ghost" onClick={() => { update({ caption: suggestion.text }); setSuggestion(null) }}>Use suggestion (replaces caption)</button>
          </div>}
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn btn-ghost" onClick={copy} disabled={!draft.caption}>Copy caption</button>
            <a className="btn btn-primary" href="https://www.tiktok.com/tiktokstudio/upload" target="_blank" rel="noopener noreferrer">Open TikTok upload</a>
          </div>
          <p aria-live="polite" className="text-xs text-ink-400">{copyStatus}</p>
          <p className="text-sm text-ink-400">In TikTok, sign in if needed, choose the downloaded file, paste your caption, review the settings and publish. Then copy the post link below.</p>
          <label className="block text-sm text-ink-200">Published post link (optional)
            <input className="mt-2 block w-full bg-ink-850 p-2 text-ink-100" type="url" value={draft.link} onChange={(e) => update({ link: e.target.value })} placeholder="https://www.tiktok.com/@.../video/..." />
          </label>
          <p className="text-xs text-ink-500">Caption and link are saved in this browser on this computer. AutoClip does not verify the post or its link.</p>
        </>}
      </div>}
    </details>
  )
}
