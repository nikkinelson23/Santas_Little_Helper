import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getUserId } from '@/lib/supabase/server'
import { SiteFooter } from '@/components/brand/MakersMark'

export default async function Home() {
  if (await getUserId()) redirect('/today')
  return (
    <main>
      <h1>The Merry Little Ledger<sup style={{ fontSize: '0.4em' }}>™</sup></h1>
      <p className="tagline">Making a list. Making someone&apos;s day.</p>
      <div className="card">
        <p>Remember the little things that mean the big things: favorite coffee, birthdays, kids&apos; names, the gift they loved.</p>
        <Link className="button" href="/login">Sign in</Link>
      </div>
      <p className="muted"><Link href="/privacy">Privacy</Link></p>
      <SiteFooter />
    </main>
  )
}
