'use client'

import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Preview } from '@/pilot/Preview'
import { colors, composition } from '@/pilot/state'
import type { PilotView } from '@/pilot/state'

export default function PilotPage() {
  const [view, setView] = useState<PilotView | null>(null)
  const [color, setColor] = useState<(typeof colors)[number]>(colors[0])
  const [strength, setStrength] = useState(25)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)

  function accept(next: PilotView, updateUrl = false) {
    setView(next)
    setColor(next.state.graph.fill.color)
    setStrength(next.state.graph.effects[0].values.strength)
    if (updateUrl) window.history.replaceState(null, '', `/?id=${encodeURIComponent(next.id)}`)
  }

  async function reload(id: string) {
    setBusy(true)
    try {
      const response = await fetch(`/api/pilot?id=${encodeURIComponent(id)}`)
      const next = await response.json()
      if (!response.ok) throw new Error(next.error)
      accept(next)
      setMessage('Loaded the saved composition.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not load composition.')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('id')
    if (id) void reload(id)
  }, [])

  async function mutate(action: string, checkpoint?: number) {
    setBusy(true)
    try {
      const response = await fetch('/api/pilot', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id: view?.id, revision: view?.revision, color, strength, checkpoint }),
      })
      const next = await response.json()
      if (!response.ok) throw new Error(next.error)
      accept(next, action === 'create')
      setMessage(action === 'share' ? 'Shared snapshot published.' : action === 'restore' ? `Restored checkpoint ${checkpoint}.` : action === 'unshare' ? 'Sharing turned off.' : 'Composition saved.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update composition.')
    } finally {
      setBusy(false)
    }
  }

  function save(event: FormEvent) {
    event.preventDefault()
    void mutate('save')
  }

  return <main style={{ maxWidth: 720, margin: '48px auto', padding: 20, display: 'grid', gap: 16 }}>
    <h1>Shader Studio Payload Pilot</h1>
    {view ? <>
      <Preview graph={composition(color, strength)} mediaUrl={view.state.mediaFilename ? `/api/pilot-media/${encodeURIComponent(view.id)}` : undefined} />
      <form onSubmit={save} style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <label>Fill <select value={color} onChange={(event) => setColor(colors.find((choice) => choice === event.target.value) ?? colors[0])}>
          {colors.map((choice, index) => <option value={choice} key={choice}>{['Violet', 'Rose', 'Green'][index]}</option>)}
        </select></label>
        <label>Grain <input type="range" min={0} max={100} value={strength} onChange={(event) => setStrength(Number(event.target.value))} /></label>
        <button disabled={busy}>Save checkpoint</button>
        <button type="button" disabled={busy} onClick={() => void reload(view.id)}>Reload saved version</button>
      </form>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <button disabled={busy} onClick={() => void mutate('share')}>{view.state.shared ? 'Update shared snapshot' : 'Share saved snapshot'}</button>
        {view.state.shared && <>
          <a href={`/share/${encodeURIComponent(view.id)}`} target="_blank" rel="noreferrer">Open shared view</a>
          <button disabled={busy} onClick={() => void mutate('unshare')}>Turn off sharing</button>
        </>}
      </div>
      <h2>Checkpoints</h2>
      <ul>{view.state.checkpoints.map((entry) => <li key={entry.revision}>
        <button disabled={busy} onClick={() => void mutate('restore', entry.revision)}>Restore revision {entry.revision}</button>
      </li>)}</ul>
    </> : <button disabled={busy} onClick={() => void mutate('create')}>Create test composition</button>}
    <p role="status">{message}</p>
  </main>
}
