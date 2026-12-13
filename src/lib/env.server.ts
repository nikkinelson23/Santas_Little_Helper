import 'server-only'
import { z } from 'zod'

// Server-only secrets. Importing this file from a Client Component fails the
// build (server-only), so these values can never reach the browser bundle.
const schema = z.object({
  SUPABASE_SECRET_KEY: z.string().min(20).optional(),
  ANTHROPIC_API_KEY: z.string().min(10).optional(),
  DEEPGRAM_API_KEY: z.string().optional(),
  SLH_MODEL: z.string().optional(),
  SLH_MODEL_EXTRACTION: z.string().optional(),
  CRON_SECRET: z.string().min(16).optional(),
  AI_DAILY_CALL_LIMIT: z.coerce.number().int().positive().default(200),
  // Share forms (favorite-things questionnaires)
  SHARE_TOKEN_KEY: z.string().optional(),          // 32 random bytes, base64: openssl rand -base64 32
  IP_HASH_SECRET: z.string().min(16).optional(),   // openssl rand -hex 32
  TURNSTILE_SITE_KEY: z.string().optional(),       // optional bot check (Cloudflare Turnstile)
  TURNSTILE_SECRET_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),           // optional: email me when someone shares
  NOTIFY_FROM_EMAIL: z.string().optional(),
})

// The Supabase <-> Vercel integration may inject the legacy service-role key name
// instead of SUPABASE_SECRET_KEY; accept either.
export const serverEnv = schema.parse({
  ...process.env,
  SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || undefined,
})

export function requireServerEnv<K extends keyof typeof serverEnv>(key: K): NonNullable<(typeof serverEnv)[K]> {
  const value = serverEnv[key]
  if (value === undefined || value === '') {
    throw new Error(`Missing server environment variable ${String(key)}. See docs/SETUP.md.`)
  }
  return value as NonNullable<(typeof serverEnv)[K]>
}
