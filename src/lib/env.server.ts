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
})

export const serverEnv = schema.parse(process.env)

export function requireServerEnv<K extends keyof typeof serverEnv>(key: K): NonNullable<(typeof serverEnv)[K]> {
  const value = serverEnv[key]
  if (value === undefined || value === '') {
    throw new Error(`Missing server environment variable ${String(key)}. See docs/SETUP.md.`)
  }
  return value as NonNullable<(typeof serverEnv)[K]>
}
