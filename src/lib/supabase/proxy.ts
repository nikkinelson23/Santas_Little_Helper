import { NextResponse, type NextRequest } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { publicEnv } from '@/lib/env.public'

const PUBLIC_PATHS = ['/', '/login', '/auth', '/offline', '/privacy', '/f/', '/api/']

function isPublic(pathname: string) {
  return PUBLIC_PATHS.some((p) => (p.endsWith('/') ? pathname.startsWith(p) : pathname === p || pathname.startsWith(`${p}/`)))
}

// Refreshes the Supabase session cookie on every request and sends signed-out
// visitors of app pages to /login. API routes do their own auth checks.
export async function updateSession(request: NextRequest) {
  // Respondents on the public QR form never have a session: skip the auth round trip
  // so the form and its submit/contact-card calls stay fast and can't fail on it.
  const path = request.nextUrl.pathname
  if (path.startsWith('/f/') || path.startsWith('/api/v1/public/')) return NextResponse.next({ request })

  let response = NextResponse.next({ request })

  const supabase = createServerClient(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll()
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value)
        response = NextResponse.next({ request })
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options)
      },
    },
  })

  // Do not put code between createServerClient and getClaims().
  const { data } = await supabase.auth.getClaims()
  const signedIn = Boolean(data?.claims?.sub)

  if (!signedIn && !isPublic(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    url.searchParams.set('next', request.nextUrl.pathname)
    return NextResponse.redirect(url)
  }

  return response
}
