const maxImageBytes = 512 * 1024
const privateHeaders = { 'Cache-Control': 'private, no-store' }

type ImageMetadata = { mime: 'image/png' | 'image/webp'; size?: number }

export function storageImageRequest(request: Request) {
  const url = new URL(request.url)
  // Archive navigation parameters (especially `version`) are not file selectors.
  url.search = ''
  const headers = new Headers(request.headers)
  headers.delete('range')
  headers.delete('if-none-match')
  return new Request(url, { headers, signal: request.signal })
}

function signedStorageUrl(location: string | null) {
  if (!location) return null
  try {
    const url = new URL(location)
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port &&
        /^(?:[a-z0-9.-]+\.)?s3(?:[.-][a-z0-9-]+)*\.amazonaws\.com$/i.test(url.hostname) &&
        url.searchParams.has('X-Amz-Signature')) return url
  } catch {
    return null
  }
  return null
}

export async function servePilotImage(downstream: Response, image: ImageMetadata) {
  const unavailable = () => new Response('Image unavailable.', { status: 502, headers: privateHeaders })
  try {
    const limit = image.size ?? maxImageBytes
    if (!Number.isSafeInteger(limit) || limit <= 0 || limit > maxImageBytes) return unavailable()

    let storage = downstream
    if (downstream.status === 302) {
      // Payload redirects to a signed storage URL when hosted on Figma Cloud.
      // Keep these small images same-origin and keep that URL server-side.
      const url = signedStorageUrl(downstream.headers.get('location'))
      if (!url) return unavailable()
      storage = await fetch(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) })
    }
    if (storage.status !== 200 || !storage.body) return unavailable()

    const buffer = new Uint8Array(limit)
    const reader = storage.body.getReader()
    let length = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (length + value.byteLength > limit) {
        await reader.cancel()
        return unavailable()
      }
      buffer.set(value, length)
      length += value.byteLength
    }
    if (!length || (image.size !== undefined && length !== image.size)) return unavailable()

    return new Response(buffer.subarray(0, length), {
      headers: {
        ...privateHeaders,
        'Content-Type': image.mime,
        'Content-Length': String(length),
        'Content-Disposition': 'inline',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return unavailable()
  }
}
