import 'server-only'
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { publicEnv } from '@/lib/env.public'
import { createClient as createCookieClient } from '@/lib/supabase/server'

export type AuthedVariables = {
  supabase: SupabaseClient
  userId: string
  accountId: string
}

export type AppEnv = { Variables: AuthedVariables }

/**
 * Authenticates the request as a Supabase user, either from the session cookie
 * (the PWA) or from an `Authorization: Bearer <access token>` header (future
 * native app). The resulting client runs every query as that user, so RLS
 * applies to everything a route does with `c.var.supabase`.
 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const auth = c.req.header('authorization')
  let supabase: SupabaseClient
  let userId: string | undefined

  if (auth?.startsWith('Bearer ')) {
    const token = auth.slice('Bearer '.length).trim()
    supabase = createSupabaseClient(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data } = await supabase.auth.getClaims(token)
    userId = data?.claims?.sub
  } else {
    supabase = (await createCookieClient()) as unknown as SupabaseClient
    const { data } = await supabase.auth.getClaims()
    userId = data?.claims?.sub
  }

  if (!userId) throw new HTTPException(401, { message: 'Sign in required' })

  const { data: accountId, error } = await supabase.rpc('my_account_id')
  if (error || !accountId) throw new HTTPException(403, { message: 'No account for this user' })

  c.set('supabase', supabase)
  c.set('userId', userId)
  c.set('accountId', accountId as string)
  await next()
})
