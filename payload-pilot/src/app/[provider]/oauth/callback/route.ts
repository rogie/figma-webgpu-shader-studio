import type { NextRequest } from 'next/server'
import { completeStudioOAuth } from '@/pilot/identity-oauth'

export async function GET(request: NextRequest, context: { params: Promise<{ provider: string }> }) {
  return completeStudioOAuth(request, (await context.params).provider)
}
