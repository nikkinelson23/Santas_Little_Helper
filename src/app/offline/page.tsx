import { SiteFooter } from '@/components/brand/MakersMark'

export default function Offline() {
  return (
    <main>
      <h1>You&apos;re offline</h1>
      <p className="muted">Reconnect to see your people. Nothing you saved has been lost.</p>
      <SiteFooter />
    </main>
  )
}
