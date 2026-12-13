import 'server-only'
import { createClient } from '@/lib/supabase/server'

/** Today's date in the user's time zone (from their profile), YYYY-MM-DD. */
export async function userToday(): Promise<string> {
  const supabase = await createClient()
  const { data } = await supabase.from('profiles').select('time_zone').maybeSingle()
  const tz = (data as { time_zone?: string } | null)?.time_zone || 'UTC'
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}
