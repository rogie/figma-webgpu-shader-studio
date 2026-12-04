'use client'

import { useParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import type { Version, VersionInfo } from '@/pilot/archive'
import { SplatCanvas } from '@/pilot/SplatCanvas'

type View = { name: string; role: 'owner' | 'viewer'; version: Version; revision?: number; shared?: Version | null; history?: VersionInfo[]; graph?: { effects?: { values?: { splatSize?: number } }[] }; edits?: Version[]; files: { index: number; role: string; type: string; size: number }[] }
const label = (version: Version) => version === 'current' ? 'Original saved composition' : typeof version === 'number' ? `Version ${version}` : `Staging edit ${version.slice(5)}`

export default function ImportedComposition() {
  const { id } = useParams<{ id: string }>()
  const [view, setView] = useState<View | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    void fetch(`/api/archive?id=${encodeURIComponent(id)}`, { signal: controller.signal }).then(async (response) => {
      if (response.ok) setView(await response.json())
    }).catch(() => {})
    return () => controller.abort()
  }, [id])

  async function change(action: string, version?: Version, splatSize?: number) {
    setBusy(true)
    try {
      const response = await fetch('/api/archive', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action, version, splatSize, revision: view?.revision, ...(action === 'unlock' ? { code } : {}) }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      setView(data)
      setCode('')
      setMessage(action === 'restore' ? `${label(data.version)} restored in staging.` : action === 'save' ? `${label(data.version)} saved in staging.` : action === 'share' ? 'Snapshot available to viewers with the view-only code.' : action === 'unshare' ? 'Sharing turned off.' : '')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  function unlock(event: FormEvent) {
    event.preventDefault()
    void change('unlock')
  }

  return <main style={{ maxWidth: 720, margin: '48px auto', padding: 20, display: 'grid', gap: 16 }}>
    <h1>{view ? view.name : 'Imported Shader Studio composition'}</h1>
    {!view ? <form onSubmit={unlock} style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
      <label>Archive access code <input type="password" autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} required /></label>
      <button disabled={busy}>Open archive</button>
    </form> : <>
      <h2>{label(view.version)}</h2>
      <SplatCanvas id={id} key={`${view.version}:${view.revision}`} />
      {view.role === 'owner' && view.graph?.effects?.[0]?.values?.splatSize !== undefined &&
        <form key={`edit:${view.revision}`} onSubmit={(event) => {
          event.preventDefault()
          void change('save', undefined, Number(new FormData(event.currentTarget).get('splatSize')))
        }} style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <label>Splat size <input name="splatSize" type="number" min="0.2" max="4" step="0.01" defaultValue={view.graph.effects[0].values.splatSize} required /></label>
          <button disabled={busy}>Save staging edit</button>
        </form>}
      {view.files.map((file) => <figure key={file.index} style={{ margin: 0 }}>
        <img src={`/api/archive/media/${file.index}?id=${encodeURIComponent(id)}&snapshot=${encodeURIComponent(view.version)}`} alt={file.role} style={{ maxWidth: '100%', maxHeight: 380, borderRadius: 12 }} />
        <figcaption>{file.role} · {Math.round(file.size / 1024)} KB</figcaption>
      </figure>)}
      {view.role === 'owner' && <>
        {id === '683bc19e-ea4f-4e3a-8445-40fb52cbd082' && <p><a href={`/studio/composer/${id}`}>Open in Shader Studio editor</a></p>}
        <h2>Imported history</h2>
        <ul>{view.history?.map((entry) => <li key={entry.version}>
          {entry.restorable ? <button disabled={busy} onClick={() => void change('restore', entry.version)}>Restore version {entry.version}</button> : `Version ${entry.version} · Incomplete visual checkpoint`}
        </li>)}</ul>
        {!!view.edits?.length && <>
          <h2>Staging edits</h2>
          <ul>{view.edits.map((version) => <li key={version}><button disabled={busy} onClick={() => void change('restore', version)}>Restore {label(version).toLowerCase()}</button></li>)}</ul>
        </>}
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          <button disabled={busy || view.version === 'current'} onClick={() => void change('restore', 'current')}>Back to original saved composition</button>
          <button disabled={busy} onClick={() => void change('share')}>Share with viewer code</button>
          {view.shared != null && <button disabled={busy} onClick={() => void change('unshare')}>Turn off sharing</button>}
        </div>
        {view.graph && <details><summary>Composition data</summary><pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(view.graph, null, 2)}</pre></details>}
      </>}
    </>}
    <p role="status">{message}</p>
  </main>
}
