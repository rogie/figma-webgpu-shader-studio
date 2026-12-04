'use client'

import { useEffect, useRef, useState } from 'react'

type Controller = { destroy: () => void; captureThumbnail: (options: { width: number; height: number; type: string; shouldResume: () => boolean }) => Promise<Blob | null> }
type Renderer = (canvas: HTMLCanvasElement, data: unknown, onError: (error: Error | string | null) => void) => Promise<Controller>
declare global {
  interface Window { mountShaderStudioPayloadPreview?: Renderer }
}

let modulePending: Promise<Renderer> | undefined
function loadRenderer() {
  if (window.mountShaderStudioPayloadPreview) return Promise.resolve(window.mountShaderStudioPayloadPreview)
  modulePending ??= new Promise<Renderer>((resolve, reject) => {
    const script = document.createElement('script')
    script.type = 'module'
    script.src = '/pilot-renderer/renderer.js'
    script.onload = () => window.mountShaderStudioPayloadPreview
      ? resolve(window.mountShaderStudioPayloadPreview)
      : reject(new Error('The Shader Studio renderer did not initialize.'))
    script.onerror = () => reject(new Error('The Shader Studio renderer could not load.'))
    document.head.append(script)
  })
  return modulePending
}

export function SplatCanvas({ id }: { id: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [message, setMessage] = useState('Loading WebGPU preview…')
  const [status, setStatus] = useState('loading')
  const [notice, setNotice] = useState('')
  const [frame, setFrame] = useState('')

  useEffect(() => {
    const abort = new AbortController()
    const element = canvas.current
    let renderer: Controller | undefined
    let objectUrl = ''
    const failed = (error: Error | string | null) => {
      if (abort.signal.aborted || !error) return
      setStatus('error')
      setMessage(error instanceof Error ? error.message : error)
    }
    async function start() {
      if (!element) return
      try {
        const response = await fetch(`/api/archive/render?id=${encodeURIComponent(id)}`, { signal: abort.signal })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || 'Shader preview unavailable.')
        const mount = await loadRenderer()
        if (abort.signal.aborted) return
        setNotice(data.notice)
        renderer = await mount(element, data, failed)
        if (abort.signal.aborted) {
          renderer.destroy()
          return
        }
        // These snapshots are static. Present a readback of the real GPU frame:
        // WebGPU canvas compositing can clear the swapchain between paints.
        const captured = await renderer.captureThumbnail({ width: 640, height: 400, type: 'image/png', shouldResume: () => false })
        if (abort.signal.aborted) return
        if (!captured) throw new Error('The renderer did not return a WebGPU frame.')
        objectUrl = URL.createObjectURL(captured)
        setFrame(objectUrl)
        setStatus('ready')
        setMessage('WebGPU preview ready.')
      } catch (error) {
        failed(error instanceof Error ? error : new Error(String(error)))
      }
    }
    void start()
    return () => {
      abort.abort()
      renderer?.destroy()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [id])

  return <section aria-label="Shader Studio WebGPU preview" data-render-state={status} style={{ display: 'grid', gap: 8 }}>
    <div style={{ position: 'relative' }}>
      <canvas ref={canvas} aria-hidden="true" style={{ display: 'block', width: '100%', aspectRatio: '16 / 10', background: '#101014', borderRadius: 12 }} />
      {frame && <img src={frame} alt="Splat WebGPU render" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', borderRadius: 12 }} />}
    </div>
    <p role="status">{message}</p>
    {notice && <p>{notice}</p>}
  </section>
}
