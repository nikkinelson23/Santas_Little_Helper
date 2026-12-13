import Link from 'next/link'
import { pageContext } from '@/features/checking-it-twice/page-context'
import { addDays, formatFriendly } from '@/features/checking-it-twice/domain/dates'
import css from '@/features/checking-it-twice/ui.module.css'
import { createPlan } from './actions'

export default async function VisitsPage() {
  const { svc, accountId, supabase } = await pageContext()
  const { date } = await svc.views(accountId)
  const [plans, { data: offices }] = await Promise.all([
    svc.listVisitPlans(accountId, date, 60),
    supabase.from('organizations').select('id, name, city').is('archived_at', null).order('name'),
  ])
  const upcoming = plans.filter((p) => p.status === 'planned')

  return (
    <main>
      <p className={css.eyebrow}>Checking it twice</p>
      <h1 className={css.title}>Office visits</h1>

      {upcoming.map((p) => (
        <Link key={p.id} href={`/visits/${p.id}`} className={css.item} style={{ display: 'block', textDecoration: 'none', color: 'inherit' }}>
          <div className={css.itemTop}>
            <span className={css.itemTitle}>{p.title ?? `${p.stops.length} ${p.stops.length === 1 ? 'stop' : 'stops'}`}</span>
            <span className={css.when}>{formatFriendly(p.visitOn)}</span>
          </div>
        </Link>
      ))}

      <form action={createPlan} className="card">
        <h2 className={css.section} style={{ marginTop: 0 }}>Plan a visit day</h2>
        <label htmlFor="visitOn">Day</label>
        <input id="visitOn" name="visitOn" type="date" defaultValue={addDays(date, 1)} min={date} required />
        <p className={css.eyebrow} style={{ marginTop: 16 }}>Offices</p>
        {(offices ?? []).length === 0 && <p className="muted">Add an office to your Nice List first.</p>}
        {(offices ?? []).map((o) => (
          <label key={o.id} className={css.officePick} style={{ fontWeight: 400, margin: 0 }}>
            <input type="checkbox" name="officeId" value={o.id} />
            <span>{o.name}{o.city ? <span className="muted"> · {o.city}</span> : null}</span>
          </label>
        ))}
        <button type="submit" style={{ marginTop: 16, width: '100%' }}>Make my checklist</button>
      </form>
    </main>
  )
}
