import 'server-only'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { requireServerEnv } from '@/lib/env.server'
import { createAdminClient } from '@/lib/supabase/admin'
import { EXPORT_BUCKET, listAllObjects } from '../storage'

// Called daily by Vercel Cron (vercel.json). Vercel sends CRON_SECRET as a Bearer token.
export const cron = new Hono()

async function timingSafeEqual(a: string, b: string) {
  const enc = new TextEncoder()
  const [ha, hb] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))])
  const x = new Uint8Array(ha), y = new Uint8Array(hb)
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

cron.get('/cron/cleanup', async (c) => {
  const expected = `Bearer ${requireServerEnv('CRON_SECRET')}`
  if (!(await timingSafeEqual(c.req.header('authorization') ?? '', expected))) {
    throw new HTTPException(401, { message: 'Unauthorized' })
  }
  const admin = createAdminClient()
  // A small daily database query also keeps a Supabase Free project from
  // being paused for inactivity (Free pauses after 7 idle days).
  await admin.from('accounts').select('id', { head: true, count: 'exact' })
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
  const { data: folders } = await admin.storage.from(EXPORT_BUCKET).list('', { limit: 1000 })
  let removed = 0
  for (const folder of folders ?? []) {
    const objects = await listAllObjects(admin, EXPORT_BUCKET, folder.name)
    const old = objects.filter((o) => {
      const m = o.path.match(/export-(\d{4}-\d{2}-\d{2})T/)
      return m ? Date.parse(m[1]) < cutoff : false
    })
    if (old.length) {
      await admin.storage.from(EXPORT_BUCKET).remove(old.map((o) => o.path))
      removed += old.length
    }
  }
  return c.json({ ok: true, exports_removed: removed })
})
