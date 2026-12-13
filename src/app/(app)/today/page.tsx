import Link from 'next/link'
import { pageContext } from '@/features/checking-it-twice/page-context'
import { formatFriendly } from '@/features/checking-it-twice/domain/dates'
import type { ViewItem, ViewName } from '@/features/checking-it-twice/domain/views'
import css from '@/features/checking-it-twice/ui.module.css'
import { addDays } from '@/features/checking-it-twice/domain/dates'
import { addReminder, completeReminder, dismissReminder, snoozeReminder } from './actions'

const TABS: { key: ViewName; label: string; empty: string }[] = [
  { key: 'today', label: 'Today', empty: 'Nothing on the list today. Enjoy the quiet.' },
  { key: 'week', label: 'This Week', empty: 'A calm week ahead.' },
  { key: 'month', label: 'This Month', empty: 'Nothing else this month.' },
  { key: 'upcoming', label: 'Upcoming', empty: 'Nothing further out yet.' },
]

function when(i: ViewItem) {
  if (i.daysUntilDue === 0) return 'Today'
  if (i.daysUntilDue === 1) return 'Tomorrow'
  if (i.overdue) return `Carried over from ${formatFriendly(i.reminder.dueOn)}`
  return formatFriendly(i.reminder.dueOn)
}

export default async function TodayPage({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const { view: v } = await searchParams
  const view: ViewName = TABS.some((t) => t.key === v) ? (v as ViewName) : 'today'
  const { svc, accountId } = await pageContext()
  await svc.refresh(accountId) // cheap and idempotent; keeps birthdays and check-ins current between cron runs
  const [views, briefing] = await Promise.all([svc.views(accountId), view === 'today' ? svc.dailyBriefing(accountId) : null])
  const items = views[view]
  const tab = TABS.find((t) => t.key === view)!

  return (
    <main>
      <p className={css.eyebrow}>{formatFriendly(views.date)}</p>
      <h1 className={css.title}>Checking It Twice</h1>

      {briefing && briefing.mode !== 'empty' && (
        <section className={css.briefing} aria-label="Daily briefing">
          <h2>{briefing.headline}</h2>
          <ul>
            {briefing.items.slice(0, 5).map((i, n) => (
              <li key={n}>{i.text}</li>
            ))}
          </ul>
          {briefing.mode === 'plain' && <p className={css.note}>Built from your own notes and dates.</p>}
        </section>
      )}

      <nav className={css.tabs} aria-label="When">
        {TABS.map((t) => (
          <Link key={t.key} href={`/today?view=${t.key}`} className={`${css.tab} ${t.key === view ? css.tabActive : ''}`} aria-current={t.key === view ? 'page' : undefined}>
            {t.label} <span className={css.count}>{views[t.key].length}</span>
          </Link>
        ))}
      </nav>

      {items.length === 0 && <p className={css.empty}>{tab.empty}</p>}
      {items.map((i) => (
        <article key={i.reminder.id} className={css.item}>
          <div className={css.itemTop}>
            <span className={css.itemTitle}>{i.reminder.title}</span>
            <span className={`${css.when} ${i.daysUntilDue <= 0 ? css.whenToday : ''}`}>{when(i)}</span>
          </div>
          {i.leadTimeActive && <p className={css.notes}>A little heads-up, it's {formatFriendly(i.reminder.dueOn)}.</p>}
          {i.reminder.notes && <p className={css.notes}>{i.reminder.notes}</p>}
          <div className={css.actions}>
            <form action={completeReminder.bind(null, i.reminder.id)}><button type="submit">Done</button></form>
            <form action={snoozeReminder.bind(null, i.reminder.id, 'tomorrow')}><button type="submit" className={css.ghost}>Tomorrow</button></form>
            <form action={snoozeReminder.bind(null, i.reminder.id, 'next_week')}><button type="submit" className={css.ghost}>Next week</button></form>
            <form action={dismissReminder.bind(null, i.reminder.id)}><button type="submit" className={css.ghost}>Not needed</button></form>
          </div>
        </article>
      ))}

      <form action={addReminder} className="card" aria-label="Add a reminder">
        <label htmlFor="r-title" style={{ marginTop: 0 }}>Add a reminder or follow-up</label>
        <div className="row">
          <input id="r-title" name="title" placeholder="Send Priya a thank-you card" required maxLength={200} style={{ flex: '2 1 200px' }} />
          <input name="dueOn" type="date" aria-label="Due date" defaultValue={addDays(views.date, 1)} min={views.date} required />
          <button type="submit" className="small">Add</button>
        </div>
      </form>

      <p className="muted" style={{ textAlign: 'center' }}>
        <Link href="/visits">Plan office visits</Link>
      </p>
    </main>
  )
}
