import { NextResponse, type NextRequest } from 'next/server'
import type { EmailOtpType } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

// Handles the link in sign-in emails (works in a normal browser tab).
// Two shapes arrive here:
//  - ?token_hash=…&type=email  from our custom email template (supabase/templates)
//  - ?code=…                   from Supabase's default template (used when no custom
//    SMTP is set up, because the free plan can't edit templates without SMTP). The
//    PKCE code is exchanged using the verifier cookie set when the code was requested.
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url)
  const tokenHash = searchParams.get('token_hash')
  const code = searchParams.get('code')
  const type = searchParams.get('type') as EmailOtpType | null
  const rawNext = searchParams.get('next') ?? '/today'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/today'

  if (tokenHash && type) {
    const supabase = await createClient()
    const { error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash })
    if (!error) return NextResponse.redirect(`${origin}${next}`)
  } else if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(`${origin}${next}`)
  }
  return NextResponse.redirect(`${origin}/login?error=link`)
}
