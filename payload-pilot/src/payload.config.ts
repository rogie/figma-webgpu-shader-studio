import { mongooseAdapter } from '@payloadcms/db-mongodb'
import { buildFigmaConfig } from '@payloadcms/figma'
import { lexicalEditor } from '@payloadcms/richtext-lexical'
import { buildConfig } from 'payload'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Users } from './collections/Users'
import { PilotCompositions } from './collections/PilotCompositions'
import { PilotMedia } from './collections/PilotMedia'
import { PilotArchive } from './collections/PilotArchive'
import { StudioMedia } from './collections/StudioMedia'
import { MAX_STUDIO_MEDIA_BYTES } from './pilot/studio-media-types'

const sourceDir = dirname(fileURLToPath(import.meta.url))
const config = {
  admin: { user: Users.slug, importMap: { baseDir: sourceDir } },
  collections: [Users, PilotCompositions, PilotMedia, PilotArchive, StudioMedia],
  editor: lexicalEditor(),
  upload: { limits: { fileSize: MAX_STUDIO_MEDIA_BYTES } },
  typescript: { outputFile: join(sourceDir, 'payload-types.ts') },
}

const managed = process.env.FIGMA_CONTENT_API_CONTENT_SYSTEM_ID || process.env.FIGMA_PROJECT_ID

// Code generation and the initial build can run before the tenant exists.
// The pilot route requires the managed adapter at runtime.
export default managed
  ? buildFigmaConfig({ ...config, figma: {} })
  : buildConfig({ ...config, secret: '', db: mongooseAdapter({ url: '' }) })
