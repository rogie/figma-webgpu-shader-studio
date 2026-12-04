import type { CollectionConfig } from 'payload'

export const PilotMedia = {
  slug: 'pilot-media' as const,
  admin: { hidden: true },
  // The only mounted file route checks the composition's owner and shared state
  // before it delegates to Payload's storage handler.
  access: { create: () => false, update: () => false, delete: () => false, read: () => true },
  upload: { mimeTypes: ['image/png', 'image/webp'] },
  fields: [],
} satisfies CollectionConfig
