import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingIncludes: { '/studio/**': ['./public/studio/index.html'] },
}
export default withPayload(config, { devBundleServerPackages: false })
