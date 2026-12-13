'use client'
import { useCallback, useEffect, useState } from 'react'
import type { BudgetStatus, ExpenseReport, Gesture, GiftIdea, RepeatMatch } from '@/lib/appreciation/types'
import type { Occasion } from '../_appreciation/occasions'
import Link from 'next/link'
import { RecipientPicker } from '../_appreciation/RecipientPicker'
import { api, KIND_ICONS, money, parseMoney, recipientKey, type Who } from '../_appreciation/shared'

export function SurprisesClient({ people, today, occasions = [] }: { people: Who[]; today: string; occasions?: Occasion[] }) {
  const names = new Map(people.map((p) => [p.id, p.name]))
  const [tab, setTab] = useState<'ideas' | 'history'>('ideas')
  const [filter, setFilter] = useState<Who[]>([])
  const [ideas, setIdeas] = useState<GiftIdea[]>([])
  const [history, setHistory] = useState<Gesture[]>([])
  const [q, setQ] = useState('')
  const [spending, setSpending] = useState<ExpenseReport | null>(null)
  const [budgets, setBudgets] = useState<BudgetStatus[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  // New idea
  const [forWho, setForWho] = useState<Who[]>([])
  const [title, setTitle] = useState('')
  const [cost, setCost] = useState('')
  const [occasion, setOccasion] = useState('')
  const [url, setUrl] = useState('')
  const [repeats, setRepeats] = useState<RepeatMatch[]>([])

  const subjectQuery = (w?: Who) => (w ? (w.type === 'person' ? `personId=${w.id}` : `organizationId=${w.id}`) : '')

  const load = useCallback(async () => {
    const sq = subjectQuery(filter[0])
    const [i, h, s, b] = await Promise.all([
      api<{ giftIdeas: GiftIdea[] }>(`/gift-ideas?${sq}`),
      api<{ gestures: Gesture[] }>(`/gestures?limit=100&${sq}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
      api<{ spending: ExpenseReport }>('/spending'),
      api<{ budgets: BudgetStatus[] }>('/budgets/status'),
    ])
    setIdeas(i.giftIdeas); setHistory(h.gestures); setSpending(s.spending); setBudgets(b.budgets)
  }, [filter, q])
  useEffect(() => { load().catch(() => {}) }, [load])

  async function addIdea() {
    setMsg(null)
    try {
      const w = forWho[0]
      const res = await api<{ idea: GiftIdea; repeats: RepeatMatch[] }>('/gift-ideas', {
        method: 'POST',
        body: { ...(w ? (w.type === 'person' ? { personId: w.id } : { organizationId: w.id }) : {}), title, estCostCents: parseMoney(cost), occasionLabel: occasion || undefined, url: url || undefined },
      })
      setRepeats(res.repeats)
      setTitle(''); setCost(''); setOccasion(''); setUrl('')
      setMsg({ ok: true, text: 'Saved.' })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }

  async function give(idea: GiftIdea, planned: boolean) {
    try {
      const kind = /birthday/i.test(idea.occasionLabel ?? '') ? 'birthday_gift' : /holiday|christmas|hanukkah/i.test(idea.occasionLabel ?? '') ? 'holiday_gift' : 'other'
      await api(`/gift-ideas/${idea.id}/use`, { method: 'POST', body: { kind, status: planned ? 'planned' : 'done', ...(planned ? { plannedFor: today } : { occurredOn: today }), overridePolicy: true } })
      setMsg({ ok: true, text: planned ? 'Added to Coming up in Making Spirits Bright.' : 'Marked as given.' })
      await load()
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    }
  }

  async function archive(idea: GiftIdea) {
    await api(`/gift-ideas/${idea.id}`, { method: 'PATCH', body: { status: 'archived' } })
    await load()
  }

  const whoOf = (pid: string | null, oid: string | null) => (pid ? names.get(pid) : oid ? names.get(oid) : null) ?? 'Anyone'
  const whoNames = (g: Gesture) => g.recipients.map((r) => names.get(recipientKey(r)) ?? 'Someone').join(', ')

  return (
    <main>
      <h1>Little Surprises</h1>
      <p className="muted">Gift ideas, and the ways you’ve shown you care.</p>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Upcoming occasions</h2>
        {occasions.length === 0 && <p className="muted">No birthdays or anniversaries in the next 60 days. Add dates on a Nice List profile.</p>}
        <ul className="list">
          {occasions.slice(0, 12).map((o) => (
            <li key={o.id}>
              <Link href={o.href}><strong>{o.who}</strong></Link> · {o.label}
              <span className="small muted"> · {o.daysAway === 0 ? 'today' : o.daysAway === 1 ? 'tomorrow' : `in ${o.daysAway} days`}</span>
            </li>
          ))}
        </ul>
      </section>

      <RecipientPicker all={people} value={filter} onChange={setFilter} multiple={false} label="Show for" />

      <div className="seg" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'ideas'} className={`chip${tab === 'ideas' ? ' on' : ''}`} onClick={() => setTab('ideas')}>Gift ideas</button>
        <button type="button" role="tab" aria-selected={tab === 'history'} className={`chip${tab === 'history' ? ' on' : ''}`} onClick={() => setTab('history')}>History</button>
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}

      {tab === 'ideas' && (
        <>
          <section className="card">
            <h2>Save an idea</h2>
            <RecipientPicker all={people} value={forWho} onChange={setForWho} multiple={false} label="For (optional)" />
            <label htmlFor="idea-title">Idea</label>
            <input id="idea-title" placeholder="Hand-thrown mug from the Saturday market" value={title} onChange={(e) => setTitle(e.target.value)} />
            <details>
              <summary>More (optional)</summary>
              <label htmlFor="idea-cost">About how much</label>
              <input id="idea-cost" inputMode="decimal" placeholder="$0.00" value={cost} onChange={(e) => setCost(e.target.value)} />
              <label htmlFor="idea-occ">For an occasion</label>
              <input id="idea-occ" placeholder="Birthday" value={occasion} onChange={(e) => setOccasion(e.target.value)} />
              <label htmlFor="idea-url">Link</label>
              <input id="idea-url" type="url" placeholder="https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            </details>
            <p><button type="button" onClick={addIdea} disabled={!title.trim()}>Save idea</button></p>
            {repeats[0] && <p className="note">🔁 Heads-up: similar to “{repeats[0].title}” given {repeats[0].date}.</p>}
          </section>

          <section className="card">
            <h2>Ideas</h2>
            {ideas.length === 0 && <p className="muted">No ideas saved yet.</p>}
            <ul className="list">
              {ideas.map((i) => (
                <li key={i.id}>
                  <strong>🎁 {i.url ? <a href={i.url} target="_blank" rel="noreferrer noopener">{i.title}</a> : i.title}</strong>
                  <div className="small muted">
                    {whoOf(i.personId, i.organizationId)}{i.occasionLabel ? ` · ${i.occasionLabel}` : ''}{i.estCostCents != null ? ` · about ${money(i.estCostCents)}` : ''}{i.status !== 'idea' ? ` · ${i.status}` : ''}
                  </div>
                  {i.status === 'idea' && (
                    <div className="row">
                      <button type="button" className="small" onClick={() => give(i, false)}>Gave it</button>
                      <button type="button" className="secondary small" onClick={() => give(i, true)}>Plan it</button>
                      <button type="button" className="secondary small" onClick={() => archive(i)}>Archive</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {tab === 'history' && (
        <section className="card">
          <h2>History</h2>
          <input aria-label="Search history" placeholder="Search (e.g. candle)" value={q} onChange={(e) => setQ(e.target.value)} />
          {history.length === 0 && <p className="muted">Nothing here yet.</p>}
          <ul className="list">
            {history.map((g) => (
              <li key={g.id}>
                <strong>{KIND_ICONS[g.kind]} {g.title}</strong>
                <div className="small muted">
                  {g.direction === 'received' ? 'From ' : ''}{whoNames(g)} · {g.occurredOn ?? g.plannedFor ?? ''}{g.status !== 'done' ? ` · ${g.status}` : ''}{g.occasionLabel ? ` · ${g.occasionLabel}` : ''}{g.costCents != null ? ` · ${money(g.costCents)}` : ''}
                </div>
                {g.recipientResponse && <div className="small">“{g.recipientResponse}”</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {spending && (spending.gestureCount > 0 || budgets.length > 0) && (
        <section className="card">
          <h2>Spending this year</h2>
          <p>{money(spending.totalCents)} across {spending.gestureCount} gesture{spending.gestureCount === 1 ? '' : 's'}.</p>
          {budgets.map((b) => (
            <p key={b.budget.id} className="small">{b.budget.name}: {b.overBudget ? `${money(-b.remainingCents)} over` : `${money(b.remainingCents)} left`}</p>
          ))}
          <p className="small"><a href="/api/v1/appreciation/spending?format=csv">Download CSV</a></p>
        </section>
      )}
    </main>
  )
}
