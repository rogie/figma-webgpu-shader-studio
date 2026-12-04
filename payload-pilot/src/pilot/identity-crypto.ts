import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto'

function secretKey() {
  const encoded = process.env.STUDIO_SECRET || ''
  const key = Buffer.from(encoded, 'base64url')
  if (!/^[\w-]{43}$/.test(encoded) || key.length !== 32) {
    throw new Error('Shader Studio server secret is not configured.')
  }
  return key
}

export function sealStudioSecret(value: unknown, scope: string) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secretKey(), iv)
  cipher.setAAD(Buffer.from(scope))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64url')
}

export function readStudioSecret<T>(value: string, scope: string): T | null {
  const key = secretKey()
  try {
    const payload = Buffer.from(value, 'base64url')
    const decipher = createDecipheriv('aes-256-gcm', key, payload.subarray(0, 12))
    decipher.setAAD(Buffer.from(scope))
    decipher.setAuthTag(payload.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(payload.subarray(28)), decipher.final()]).toString('utf8')) as T
  } catch {
    return null
  }
}

export function equalStudioSecret(first: string, second: string) {
  const a = Buffer.from(first)
  const b = Buffer.from(second)
  return a.length === b.length && timingSafeEqual(a, b)
}
