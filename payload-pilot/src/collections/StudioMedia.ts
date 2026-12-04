import type { CollectionConfig } from 'payload'
import { STUDIO_MEDIA_TYPES, SVG_TRANSFER_MIME } from '../pilot/studio-media-types'

export const StudioMedia = {
  slug: 'studio-media' as const,
  admin: { hidden: true },
  access: { create: () => false, update: () => false, delete: () => false, read: () => false },
  upload: { mimeTypes: [...Object.keys(STUDIO_MEDIA_TYPES), SVG_TRANSFER_MIME] },
  fields: [
    { name: 'assetKey', type: 'text', required: true, unique: true },
    { name: 'assetPath', type: 'text', required: true },
    { name: 'ownerId', type: 'text', required: true, index: true },
    { name: 'shaderId', type: 'text', required: true, index: true },
    { name: 'bucket', type: 'text', required: true },
    { name: 'digest', type: 'text', required: true },
  ],
} satisfies CollectionConfig
