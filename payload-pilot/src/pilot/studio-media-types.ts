export const MAX_STUDIO_MEDIA_BYTES = 25 * 1024 * 1024
// A Figma Cloud request or response must also fit the function envelope.
export const MAX_STUDIO_INLINE_BYTES = 3 * 1024 * 1024
export const SVG_TRANSFER_MIME = 'application/octet-stream'
export const STUDIO_MEDIA_TYPES = {
  'image/png': 'png',
  'image/apng': 'apng',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'video/mp4': 'mp4',
  'video/quicktime': 'mov',
  'video/webm': 'webm',
  'video/x-m4v': 'm4v',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
  'audio/wav': 'wav',
  'audio/wave': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/flac': 'flac',
  'audio/x-m4a': 'm4a',
  'audio/m4a': 'm4a',
} as const
export type StudioMime = keyof typeof STUDIO_MEDIA_TYPES
export function isStudioMime(value: unknown): value is StudioMime {
  return typeof value === 'string' && Object.hasOwn(STUDIO_MEDIA_TYPES, value)
}
