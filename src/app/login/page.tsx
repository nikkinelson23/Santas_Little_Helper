'use client'
import { MakersMark } from '@/components/brand/MakersMark'
import { Suspense, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

// Email one-time code sign-in. A typed code (not just a magic link) matters
// for the installed PWA on iPhone: links open in Safari, whose session is not
// shared with the Home Screen app.
function LoginForm() {
  const router = useRouter()
  const params = useSearchParams()
  const next = params.get('next')?.startsWith('/') && !params.get('next')?.startsWith('//') ? params.get('next')! : '/today'
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [step, setStep] = useState<'email' | 'code'>('email')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(
    params.get('error') === 'link'
      ? "That sign-in link couldn't be used here. Links only work in the same browser where you asked for them, so request a new one here and open it in this browser. On iPhone, enter the 6-digit code from the email in the Home Screen app instead of tapping the link."
      : null,
  )
  const supabase = createClient()

  async function sendCode(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: true, emailRedirectTo: `${window.location.origin}/auth/confirm?next=${encodeURIComponent(next)}` },
    })
    setBusy(false)
    if (error) setError(error.message)
    else setStep('code')
  }

  async function verify(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true); setError(null)
    const { error } = await supabase.auth.verifyOtp({ email, token: code.trim(), type: 'email' })
    setBusy(false)
    if (error) setError(error.message)
    else { router.replace(next); router.refresh() }
  }

  return (
    <main>
      <h1>The Merry Little Ledger</h1>
      <p className="tagline">Making a list. Making someone&apos;s day.</p>
      {step === 'email' ? (
        <form className="card" onSubmit={sendCode}>
          <label htmlFor="email">Email</label>
          <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <p className="muted">We&apos;ll email you a sign-in code or link. No password needed.</p>
          <button disabled={busy}>{busy ? 'Sending…' : 'Email me a code'}</button>
        </form>
      ) : (
        <form className="card" onSubmit={verify}>
          <p className="muted">Check {email}. Enter the code from the email, or tap its link in this same browser.</p>
          <label htmlFor="code">Sign-in code</label>
          <input id="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6,10}" required value={code} onChange={(e) => setCode(e.target.value)} />
          <button disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>{' '}
          <button type="button" className="secondary" onClick={() => setStep('email')}>Use a different email</button>
        </form>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <MakersMark />
    </main>
  )
}

export default function LoginPage() {
  return <Suspense><LoginForm /></Suspense>
}
