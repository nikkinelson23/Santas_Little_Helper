import { createClient } from '@/lib/supabase/server'
import { AccountActions } from './AccountActions'
import { ContactCardEditor } from './ContactCardEditor'

export const metadata = { title: 'The Workshop' }

export default async function SettingsPage() {
  const supabase = await createClient()
  const { data: profile } = await supabase.from('profiles').select('display_name, time_zone, ai_enabled').single()
  const { data: claims } = await supabase.auth.getClaims()
  return (
    <main>
      <h1>The Workshop</h1>
      <p className="muted" style={{ marginTop: -8 }}>Account, privacy and your data.</p>
      <div className="card">
        <p><strong>{profile?.display_name ?? 'You'}</strong></p>
        <p className="muted">{String(claims?.claims?.email ?? '')}</p>
        <p className="muted">Time zone: {profile?.time_zone}</p>
        <form action="/auth/signout" method="post"><button className="secondary">Sign out</button></form>
      </div>
      <div className="card">
        <h2>Install on your phone</h2>
        <p><strong>iPhone:</strong> open this site in Safari, tap Share, then Add to Home Screen.</p>
        <p><strong>Android:</strong> open in Chrome, tap the menu, then Install app.</p>
      </div>
      <ContactCardEditor />
      <AccountActions />
    </main>
  )
}
