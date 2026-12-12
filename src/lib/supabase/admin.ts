import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { publicEnv } from '@/lib/env.public'
import { requireServerEnv } from '@/lib/env.server'

// DANGER: this client bypasses row-level security. Use it only for
// operations that cannot run as the user (account deletion, cron cleanup),
// and always scope every query to an account id you have already verified.
export function createAdminClient() {
  return createClient(publicEnv.supabaseUrl, requireServerEnv('SUPABASE_SECRET_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  })
}
