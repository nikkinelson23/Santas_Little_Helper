import 'server-only'
/**
 * Wires the share-form routes to Supabase and the optional extras.
 *
 * Public routes use the admin client ONLY to call the two security-definer
 * functions (share_form_public / share_form_submit), which return nothing but
 * the form's own wording. Owner routes run as the signed-in user (RLS).
 *
 * Env (see src/lib/env.server.ts):
 *   SHARE_TOKEN_KEY, IP_HASH_SECRET            required for share forms
 *   TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY   optional bot check
 *   RESEND_API_KEY, NOTIFY_FROM_EMAIL          optional email when someone shares
 */
import { Hono } from 'hono'
import { requireUser, type AppEnv } from '@/server/context'
import { createAdminClient } from '@/lib/supabase/admin'
import { serverEnv } from '@/lib/env.server'
import { publicEnv } from '@/lib/env.public'
import { ownerShareFormRoutes, publicShareFormRoutes } from '@/server/routes/share-forms'
import { SupabaseShareFormsDb } from './supabase-db'
import { decryptToken, encryptToken, generateToken, hashIp, hashToken, shareUrl } from './tokens'
import type { ShareFormsDeps } from './types'

export async function verifyTurnstile(token: string, ip: string): Promise<boolean> {
  const secret = serverEnv.TURNSTILE_SECRET_KEY
  if (!secret) return true // bot check is optional; honeypot, size limits and rate limits still apply
  const body = new URLSearchParams({ secret, response: token, remoteip: ip })
  const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body })
  const j = (await r.json().catch(() => ({}))) as { success?: boolean }
  return j.success === true
}

/**
 * Lock-screen safe: names only the owner's own link label, never the
 * respondent or their answers. The in-app "To review" badge is the main signal.
 */
export async function notifyOwner({ accountId, inviteLabel }: { accountId?: string; inviteLabel?: string }) {
  const key = serverEnv.RESEND_API_KEY, from = serverEnv.NOTIFY_FROM_EMAIL
  if (!key || !from || !accountId) return
  const admin = createAdminClient()
  const { data: owner } = await admin.from('account_members').select('user_id')
    .eq('account_id', accountId).eq('role', 'owner').limit(1).maybeSingle()
  if (!owner) return
  const { data } = await admin.auth.admin.getUserById(owner.user_id as string)
  const to = data?.user?.email
  if (!to) return
  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      from, to, subject: 'New favorites to review',
      text: `Someone just shared their favorite things through "${inviteLabel ?? 'your share link'}".\n\nReview it in The Merry Little Ledger: ${publicEnv.siteUrl.replace(/\/$/, '')}/share`,
    }),
  })
}

function deps(db: SupabaseShareFormsDb): ShareFormsDeps {
  return { db, verifyTurnstile, notifyOwner, hashIp, generateToken, hashToken, sealToken: encryptToken, unsealToken: decryptToken, shareUrl }
}

const REQUIRED = ['SUPABASE_SECRET_KEY', 'SHARE_TOKEN_KEY', 'IP_HASH_SECRET'] as const

/** Names of required server settings that are missing (names only, never values). */
export function missingShareConfig(): string[] {
  return REQUIRED.filter((k) => !serverEnv[k])
}

/** Answer 503 with a clear message instead of a generic 500 when sharing isn't configured. */
function requireShareConfig(app: Hono<AppEnv>, paths: string[]) {
  for (const p of paths) app.use(p, async (c, next) => {
    const missing = missingShareConfig()
    if (missing.length) {
      console.error(`Share forms disabled: missing ${missing.join(', ')}`)
      return c.json({ error: 'Sharing isn\'t set up on the server yet (missing secure settings). Ask the app owner to finish setup.' }, 503)
    }
    await next()
  })
}

const PUBLIC_PATHS = ['/public/forms', '/public/forms/*']
const OWNER_PATHS = ['/share-invites', '/share-invites/*', '/share-submissions', '/share-submissions/*', '/share-options', '/contact-card']

/** Public: /public/forms/* (no login). */
export function shareFormsPublic() {
  const app = new Hono<AppEnv>()
  requireShareConfig(app, PUBLIC_PATHS)
  app.route('/', publicShareFormRoutes(() => {
    const admin = createAdminClient()
    return deps(new SupabaseShareFormsDb(admin, admin))
  }))
  return app
}

/** Owner: /share-invites/*, /share-submissions/*, /share-options (signed in). */
export function shareFormsOwner() {
  const app = new Hono<AppEnv>()
  for (const p of OWNER_PATHS) app.use(p, requireUser)
  requireShareConfig(app, OWNER_PATHS)
  app.route('/', ownerShareFormRoutes((c) => deps(new SupabaseShareFormsDb(createAdminClient(), (c as unknown as { var: AppEnv['Variables'] }).var.supabase))))
  return app
}
