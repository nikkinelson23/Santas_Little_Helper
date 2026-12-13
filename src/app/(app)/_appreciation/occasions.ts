import 'server-only'
import { createClient } from '@/lib/supabase/server'

export type Occasion = { id: string; on: string; daysAway: number; label: string; who: string; href: string }

const LABELS: Record<string, string> = { birthday: 'Birthday', anniversary: 'Anniversary', work_anniversary: 'Work anniversary', office_anniversary: 'Office anniversary' }

/** Birthdays, anniversaries and other dates from The Nice List in the next `days` days. */
export async function upcomingOccasions(today: string, days = 60): Promise<Occasion[]> {
  const supabase = await createClient()
  const { data } = await supabase
    .from('important_dates')
    .select('id, kind, label, month, day, person_id, organization_id, people(display_name, archived_at), organizations(name, archived_at)')
    .limit(1000)
  const t = new Date(`${today}T00:00:00Z`)
  const out: Occasion[] = []
  for (const d of (data ?? []) as any[]) {
    const who = d.people ?? d.organizations
    if (!who || who.archived_at) continue
    let next = new Date(Date.UTC(t.getUTCFullYear(), d.month - 1, d.day))
    if (next < t) next = new Date(Date.UTC(t.getUTCFullYear() + 1, d.month - 1, d.day))
    const daysAway = Math.round((next.getTime() - t.getTime()) / 86400000)
    if (daysAway > days) continue
    out.push({
      id: d.id,
      on: next.toISOString().slice(0, 10),
      daysAway,
      label: d.kind === 'custom' ? d.label ?? 'Date' : LABELS[d.kind] ?? d.kind,
      who: d.people?.display_name ?? d.organizations?.name ?? 'Someone',
      href: d.person_id ? `/nice-list/person/${d.person_id}` : `/nice-list/office/${d.organization_id}`,
    })
  }
  return out.sort((a, b) => a.daysAway - b.daysAway)
}
