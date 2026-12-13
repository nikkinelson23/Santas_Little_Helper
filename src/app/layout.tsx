import type { Metadata, Viewport } from 'next'
import { Cormorant_Garamond, DM_Sans } from 'next/font/google'
import { RegisterServiceWorker } from '@/components/pwa/RegisterServiceWorker'
import './globals.css'

const display = Cormorant_Garamond({ subsets: ['latin'], weight: ['500', '600'], style: ['normal', 'italic'], variable: '--font-cormorant', display: 'swap' })
const ui = DM_Sans({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-dm-sans', display: 'swap' })

export const metadata: Metadata = {
  title: "The Merry Little Ledger",
  description: "Making a list. Making someone's day.",
  applicationName: "The Merry Little Ledger",
  appleWebApp: { capable: true, title: 'Merry Ledger', statusBarStyle: 'default' },
  icons: { icon: '/icons/favicon-48.png', apple: '/icons/apple-touch-icon.png' },
  formatDetection: { telephone: false },
  robots: { index: false, follow: false },
}

export const viewport: Viewport = {
  themeColor: '#234638',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${ui.variable}`}>
      <body>
        {children}
        <RegisterServiceWorker />
      </body>
    </html>
  )
}
