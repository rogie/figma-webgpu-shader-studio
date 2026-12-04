const localOrigin = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/

export function studioOrigin() {
  const configured = process.env.STUDIO_ORIGIN?.trim()
  if (!configured) throw new Error('Shader Studio origin is not configured.')
  const url = new URL(configured)
  if (url.protocol !== 'https:' && !localOrigin.test(url.origin)) {
    throw new Error('Shader Studio origin is not configured.')
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error('Shader Studio origin must contain only a scheme and authority.')
  }
  return url.origin
}

export function studioDefaultPath() {
  const path = process.env.STUDIO_BASE_PATH || '/studio/'
  return /^\/(?:[\w-]+\/)*$/.test(path) ? path : '/studio/'
}

export function studioReturnTo(candidate: string | null, origin: string) {
  const home = studioDefaultPath()
  if (!candidate || candidate.length > 2048 || !candidate.startsWith('/') || candidate.startsWith('//') || /[\\\x00-\x20]/.test(candidate)) return home
  const url = new URL(candidate, origin)
  if (url.origin !== origin || url.pathname.startsWith('//') || url.pathname.startsWith('/api/') || /\/oauth\/callback\/?$/.test(url.pathname)) return home
  return url.pathname + url.search + url.hash
}

export function isSameStudioOrigin(request: Request) {
  if (request.headers.get('sec-fetch-site') === 'cross-site') return false
  const origin = request.headers.get('origin')
  if (!origin) return true
  try { return origin === studioOrigin() } catch { return false }
}
