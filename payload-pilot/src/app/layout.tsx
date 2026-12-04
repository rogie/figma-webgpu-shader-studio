import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import './pilot.css'

export const metadata: Metadata = { title: 'Shader Studio Payload Pilot' }

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>
}
