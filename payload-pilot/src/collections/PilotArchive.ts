import type { CollectionConfig } from 'payload'

export const PilotArchive = {
  slug: 'pilot-archive' as const,
  admin: { hidden: true },
  access: { create: () => false, read: () => false, update: () => false, delete: () => false },
  fields: [
    { name: 'key', type: 'text', unique: true, required: true },
    { name: 'data', type: 'json', required: true },
  ],
} satisfies CollectionConfig
