import 'server-only'
import { createClient } from '@/lib/supabase/server'
import type { Who } from './shared'

/** People and offices from The Nice List, for recipient pickers. Empty if that feature isn't installed yet. */
export async function loadPeopleAndOffices(): Promise<Who[]> {
  const supabase = await createClient()
  const [people, orgs] = await Promise.all([
    supabase.from('people').select('id, display_name').order('display_name').limit(1000),
    supabase.from('organizations').select('id, name').order('name').limit(500),
  ])
  return [
    ...((people.data ?? []) as { id: string; display_name: string | null }[]).map((p) => ({ id: p.id, name: p.display_name ?? 'Unnamed', type: 'person' as const })),
    ...((orgs.data ?? []) as { id: string; name: string }[]).map((o) => ({ id: o.id, name: o.name, type: 'organization' as const })),
  ]
}
