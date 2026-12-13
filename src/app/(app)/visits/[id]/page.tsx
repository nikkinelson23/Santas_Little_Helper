import { notFound } from 'next/navigation'
import { pageContext } from '@/features/checking-it-twice/page-context'
import { formatFriendly } from '@/features/checking-it-twice/domain/dates'
import { NotFoundError } from '@/features/checking-it-twice/service'
import { SECTION_TITLES, type ChecklistSection } from '@/features/checking-it-twice/domain/visit-planner'
import css from '@/features/checking-it-twice/ui.module.css'
import { addItem, finishPlan, toggleItem } from '../actions'

export default async function VisitPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const { svc, accountId } = await pageContext()
  const result = await svc.getVisitChecklist(accountId, id).catch((e) => {
    if (e instanceof NotFoundError) notFound()
    throw e
  })
  const { plan, checklist } = result

  return (
    <main>
      <p className={css.eyebrow}>{formatFriendly(plan.visitOn)}</p>
      <h1 className={css.title}>Visit checklist</h1>
      {checklist.totals.missingOrders > 0 && (
        <p className={css.missing}>{checklist.totals.missingOrders} {checklist.totals.missingOrders === 1 ? 'order is' : 'orders are'} not on file yet.</p>
      )}

      {checklist.stops.map((stop) => (
        <section key={stop.office.id} className="card">
          <p className={css.eyebrow}>Stop {stop.position}</p>
          <h2 className={css.section} style={{ marginTop: 0, fontSize: 24 }}>{stop.office.name}</h2>
          {stop.office.address && <p className="muted" style={{ marginTop: 0 }}>{stop.office.address}</p>}
          {(Object.keys(SECTION_TITLES) as ChecklistSection[]).map((sec) =>
            stop.sections[sec].length === 0 ? null : (
              <div key={sec}>
                <h3 className={css.section}>{SECTION_TITLES[sec]}</h3>
                {stop.sections[sec].map((item) => (
                  <form key={item.key} action={toggleItem.bind(null, plan.id, stop.office.id, item.key, sec, !item.checked)}>
                    <button type="submit" className={css.check} aria-pressed={item.checked}>
                      <span className={css.box} aria-hidden>{item.checked ? '✓' : ''}</span>
                      <span>
                        <span className={item.checked ? css.checked : undefined}>{item.label}</span>
                        {item.detail && <span className={item.missing ? css.missing : css.notes} style={{ display: 'block' }}>{item.detail}</span>}
                      </span>
                    </button>
                  </form>
                ))}
              </div>
            ),
          )}
          <form action={addItem.bind(null, plan.id, stop.office.id)} style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input name="label" placeholder="Add something to bring" aria-label={`Add something to bring to ${stop.office.name}`} style={{ flex: 1 }} />
            <button type="submit" className={css.ghost}>Add</button>
          </form>
        </section>
      ))}

      <form action={finishPlan.bind(null, plan.id)}>
        <button type="submit" style={{ width: '100%' }}>All done for this day</button>
      </form>
    </main>
  )
}
