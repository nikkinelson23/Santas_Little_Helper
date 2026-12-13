import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'
import { remindersFor } from './server'

/** For server components and server actions: the user's client, account and service. */
export async function pageContext() {
  const supabase = (await createClient()) as unknown as SupabaseClient
  const { data: accountId } = await supabase.rpc('my_account_id')
  if (!accountId) redirect('/login')
  return { supabase, accountId: accountId as string, svc: remindersFor(supabase) }
}
