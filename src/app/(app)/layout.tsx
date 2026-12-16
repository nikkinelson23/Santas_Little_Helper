import { redirect } from 'next/navigation'
import { getUserId } from '@/lib/supabase/server'
import { TabBar } from '@/components/brand/TabBar'
import { SiteFooter } from '@/components/brand/MakersMark'

// Signed-in shell. The proxy already redirects signed-out users; this is a
// second check so a misconfigured matcher can never expose an app page.
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (!(await getUserId())) redirect('/login')
  return (
    <>
      {children}
      <SiteFooter />
      <TabBar />
    </>
  )
}
