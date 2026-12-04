import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function GET(_request: Request, { params }: { params: Promise<{ path?: string[] }> }) {
  const path = (await params).path || []
  if (path[0] === 'assets' || path.some((part) => part.includes('.'))) return new Response(null, { status: 404 })
  const html = await readFile(join(process.cwd(), 'public/studio/index.html'), 'utf8')
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' } })
}
