import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getUserId } from '@/lib/supabase/server'

export default async function Home() {
  if (await getUserId()) redirect('/today')
  return (
    <main>
      <h1>Santa&apos;s Little Helper</h1>
      <p className="muted">Making a list. Making someone&apos;s day.</p>
      <div className="card">
        <p>Remember the little things about the people who matter: favorite coffee, birthdays, kids&apos; names, the gift they loved.</p>
        <Link className="button" href="/login">Sign in</Link>
      </div>
      <p className="muted"><Link href="/privacy">Privacy</Link></p>
    </main>
  )
}
