import 'server-only'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireServerEnv } from '@/lib/env.server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buildRemindersRouter } from '@/features/checking-it-twice/routes'
import { remindersFor } from '@/features/checking-it-twice/server'
import { requireUser } from '../context'

// Checking It Twice: reminders, follow-ups, visit plans, daily briefing.
export const reminders = buildRemindersRouter(requireUser)

async function timingSafeEqual(a: string, b: string) {
  const enc = new TextEncoder()
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))])
  const x = new Uint8Array(ha), y = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

// Daily (Vercel Hobby allows one run a day). Regenerates birthdays, occasions,
// reconnects and check-ins for every member. Uses the admin client, so every
// query is filtered to the account and user it is acting for.
export const remindersCron = new Hono()
remindersCron.get('/cron/reminders', async (c) => {
  const expected = `Bearer ${requireServerEnv('CRON_SECRET')}`
  if (!(await timingSafeEqual(c.req.header('authorization') ?? '', expected))) {
    throw new HTTPException(401, { message: 'Unauthorized' })
  }
  const admin = createAdminClient()
  const { data: members, error } = await admin.from('account_members').select('account_id, user_id')
  if (error) throw new HTTPException(500, { message: error.message })
  let ok = 0
  const failed: string[] = []
  for (const m of members ?? []) {
    try {
      await remindersFor(admin, { userId: m.user_id }).refresh(m.account_id)
      ok++
    } catch (e) {
      console.error('reminder refresh failed', m.account_id, (e as Error).message)
      failed.push(m.account_id)
    }
  }
  return c.json({ ok: true, refreshed: ok, failed: failed.length })
})
