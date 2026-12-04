import type { CollectionConfig } from 'payload'

// All client access goes through the pilot routes, which return separate owner
// and shared views. Keep the collection inaccessible through generic CRUD.
export const PilotCompositions = {
  slug: 'pilot-revisions' as const,
  admin: { hidden: true },
  access: { create: () => false, read: () => false, update: () => false, delete: () => false },
  fields: [
    { name: 'compositionId', type: 'text', required: true, index: true },
    { name: 'commitKey', type: 'text', required: true, unique: true },
    { name: 'ownerDigest', type: 'text', required: true },
    { name: 'revision', type: 'number', required: true },
    { name: 'state', type: 'json', required: true },
  ],
} satisfies CollectionConfig
