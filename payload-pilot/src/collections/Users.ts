import type { CollectionConfig } from 'payload'

// The staging gate protects the pilot; two isolated browser sessions exercise
// its owner and viewer boundaries. No password signup is needed for the fixture.
export const Users = {
  slug: 'users',
  auth: { disableLocalStrategy: true },
  access: { admin: () => false, create: () => false, read: () => false, update: () => false, delete: () => false },
  fields: [],
} satisfies CollectionConfig
