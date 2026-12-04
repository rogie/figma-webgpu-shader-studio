import { notFound } from 'next/navigation'
import { Preview } from '@/pilot/Preview'
import { readComposition } from '@/pilot/store'
import { isArchiveId } from '@/pilot/archive'

export const dynamic = 'force-dynamic'

export default async function SharePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isArchiveId(id)) notFound()
  const record = await readComposition(id)
  if (!record?.state.shared) notFound()
  return <main style={{ maxWidth: 720, margin: '48px auto', padding: 20 }}>
    <h1>Shared test composition</h1>
    <Preview graph={record.state.shared} mediaUrl={record.state.mediaFilename ? `/api/pilot-media/${encodeURIComponent(record.id)}` : undefined} />
  </main>
}
