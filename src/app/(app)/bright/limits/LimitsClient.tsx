'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type { BudgetStatus, Policy } from '@/lib/appreciation/types'
import { RecipientPicker } from '../../_appreciation/RecipientPicker'
import { api, money, parseMoney, type Who } from '../../_appreciation/shared'

/** Optional spending budgets and gift policies (e.g. an office that caps gifts at $25). */
export function LimitsClient({ people }: { people: Who[] }) {
  const names = new Map(people.map((p) => [p.id, p.name]))
  const [budgets, setBudgets] = useState<BudgetStatus[]>([])
  const [policies, setPolicies] = useState<Policy[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  const [bName, setBName] = useState('')
  const [bWho, setBWho] = useState<Who[]>([])
  const [bPeriod, setBPeriod] = useState<'month' | 'quarter' | 'year'>('year')
  const [bAmount, setBAmount] = useState('')

  const [pName, setPName] = useState('')
  const [pWho, setPWho] = useState<Who[]>([])
  const [pMax, setPMax] = useState('')
  const [pYear, setPYear] = useState('')
  const [pWords, setPWords] = useState('')
  const [pBlock, setPBlock] = useState(false)

  const load = useCallback(async () => {
    const [b, p] = await Promise.all([api<{ budgets: BudgetStatus[] }>('/budgets/status'), api<{ policies: Policy[] }>('/policies')])
    setBudgets(b.budgets); setPolicies(p.policies)
  }, [])
  useEffect(() => { load().catch(() => {}) }, [load])

  async function run(fn: () => Promise<unknown>, ok: string) {
    setMsg(null)
    try { await fn(); setMsg({ ok: true, text: ok }); await load() } catch (e) { setMsg({ ok: false, text: (e as Error).message }) }
  }

  const addBudget = () => run(async () => {
    const w = bWho[0]
    await api('/budgets', { method: 'POST', body: {
      name: bName || (w ? `${w.name} budget` : 'Appreciation budget'),
      scope: w ? w.type : 'overall', ...(w ? (w.type === 'person' ? { personId: w.id } : { organizationId: w.id }) : {}),
      period: bPeriod, amountCents: parseMoney(bAmount) ?? 0,
    } })
    setBName(''); setBWho([]); setBAmount('')
  }, 'Budget saved.')

  const addPolicy = () => run(async () => {
    const w = pWho[0]
    await api('/policies', { method: 'POST', body: {
      name: pName || (w ? `${w.name} gift policy` : 'My gift limits'),
      appliesTo: w ? w.type : 'all', ...(w ? (w.type === 'person' ? { personId: w.id } : { organizationId: w.id }) : {}),
      maxPerGestureCents: parseMoney(pMax), maxPerRecipientPerYearCents: parseMoney(pYear),
      disallowedKeywords: pWords.split(',').map((s) => s.trim()).filter(Boolean), enforcement: pBlock ? 'block' : 'warn',
    } })
    setPName(''); setPWho([]); setPMax(''); setPYear(''); setPWords(''); setPBlock(false)
  }, 'Policy saved.')

  return (
    <main>
      <p className="small"><Link href="/bright">← Making Spirits Bright</Link></p>
      <h1>Budgets and gift policies</h1>
      <p className="muted">Both are optional. They show a gentle note when a gesture goes past a limit.</p>
      {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}

      <section className="card">
        <h2>Budgets</h2>
        <ul className="list">
          {budgets.map((b) => (
            <li key={b.budget.id}>
              <strong>{b.budget.name}</strong> <span className="muted small">· {money(b.budget.amountCents)} per {b.budget.period}</span>
              <div className="small">{money(b.spentCents)} spent{b.plannedCents ? `, ${money(b.plannedCents)} planned` : ''} · {b.overBudget ? `${money(-b.remainingCents)} over` : `${money(b.remainingCents)} left`}</div>
              <button type="button" className="secondary small" onClick={() => run(() => api(`/budgets/${b.budget.id}`, { method: 'DELETE' }), 'Removed.')}>Remove</button>
            </li>
          ))}
        </ul>
        <RecipientPicker all={people} value={bWho} onChange={setBWho} multiple={false} label="For (leave empty for everything)" />
        <label htmlFor="b-amount">Amount</label>
        <input id="b-amount" inputMode="decimal" placeholder="$300" value={bAmount} onChange={(e) => setBAmount(e.target.value)} />
        <div className="seg" role="radiogroup" aria-label="Period">
          {(['month', 'quarter', 'year'] as const).map((p) => (
            <button type="button" key={p} role="radio" aria-checked={bPeriod === p} className={`chip${bPeriod === p ? ' on' : ''}`} onClick={() => setBPeriod(p)}>Per {p}</button>
          ))}
        </div>
        <label htmlFor="b-name">Name (optional)</label>
        <input id="b-name" value={bName} onChange={(e) => setBName(e.target.value)} />
        <p><button type="button" onClick={addBudget} disabled={!parseMoney(bAmount)}>Add budget</button></p>
      </section>

      <section className="card">
        <h2>Gift policies</h2>
        <ul className="list">
          {policies.map((p) => (
            <li key={p.id}>
              <strong>{p.name}</strong> <span className="muted small">· {p.appliesTo === 'all' ? 'Everyone' : names.get((p.personId ?? p.organizationId)!) ?? 'Someone'} · {p.enforcement === 'block' ? 'firm' : 'reminder'}</span>
              <div className="small">
                {[p.maxPerGestureCents != null && `Up to ${money(p.maxPerGestureCents)} per gesture`, p.maxPerRecipientPerYearCents != null && `${money(p.maxPerRecipientPerYearCents)} a year`, p.disallowedKeywords.length > 0 && `No ${p.disallowedKeywords.join(', ')}`].filter(Boolean).join(' · ')}
              </div>
              <button type="button" className="secondary small" onClick={() => run(() => api(`/policies/${p.id}`, { method: 'DELETE' }), 'Removed.')}>Remove</button>
            </li>
          ))}
        </ul>
        <RecipientPicker all={people} value={pWho} onChange={setPWho} multiple={false} label="Applies to (leave empty for everyone)" />
        <label htmlFor="p-max">Most per gesture</label>
        <input id="p-max" inputMode="decimal" placeholder="$25" value={pMax} onChange={(e) => setPMax(e.target.value)} />
        <label htmlFor="p-year">Most per person per year</label>
        <input id="p-year" inputMode="decimal" placeholder="$100" value={pYear} onChange={(e) => setPYear(e.target.value)} />
        <label htmlFor="p-words">Not allowed (comma separated)</label>
        <input id="p-words" placeholder="gift card, alcohol" value={pWords} onChange={(e) => setPWords(e.target.value)} />
        <label className="inline"><input type="checkbox" checked={pBlock} onChange={(e) => setPBlock(e.target.checked)} /> Firm limit (ask before saving anything over it)</label>
        <label htmlFor="p-name">Name (optional)</label>
        <input id="p-name" value={pName} onChange={(e) => setPName(e.target.value)} />
        <p><button type="button" onClick={addPolicy} disabled={!pMax && !pYear && !pWords.trim()}>Add policy</button></p>
      </section>
    </main>
  )
}
