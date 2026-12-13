import Link from 'next/link'
import { redirect } from 'next/navigation'
import { getUserId } from '@/lib/supabase/server'

// Signed-in shell. The proxy already redirects signed-out users; this is a
// second check so a misconfigured matcher can never expose an app page.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!(await getUserId())) redirect('/login')
  return (
    <>
      {children}
      <nav className="tabbar" aria-label="Main">
        <Link href="/today">Today</Link>
        <Link href="/share">Share</Link>
        <Link href="/visits">Visits</Link>
        <Link href="/notebook">Notebook</Link>
        <Link href="/ask">Ask</Link>
        <Link href="/surprises">Surprises</Link>
        <Link href="/bright">Bright</Link>
        <Link href="/settings">Settings</Link>
      </nav>
    </>
  )
}
