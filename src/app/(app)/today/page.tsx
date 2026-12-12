import { createClient } from '@/lib/supabase/server'

export default async function TodayPage() {
  const supabase = await createClient()
  const { data: profile } = await supabase.from('profiles').select('display_name').single()
  return (
    <main>
      <h1>Today</h1>
      <div className="card">
        <p>Hi{profile?.display_name ? `, ${profile.display_name}` : ''}. Upcoming dates, follow-ups and nudges will appear here.</p>
        <p className="muted">Placeholder screen: the feature threads replace this.</p>
      </div>
    </main>
  )
}
