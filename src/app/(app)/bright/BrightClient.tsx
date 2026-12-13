'use client'
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { GESTURE_KINDS, GESTURE_KIND_LABELS, type Gesture, type GestureKind, type GestureSuggestion, type PolicyFinding, type RepeatMatch, type SuggestionResponse } from '@/lib/appreciation/types'
import { RecipientPicker } from '../_appreciation/RecipientPicker'
import { api, KIND_ICONS, kindLabel, money, parseMoney, recipientKey, toRecipient, uploadGiftPhoto, type Who } from '../_appreciation/shared'

type Check = { repeats: RepeatMatch[]; policyFindings: PolicyFinding[]; budgets: { budget: { name: string }; remainingCents: number; overBudget: boolean }[] }

export function BrightClient({ people, today }: { people: Who[]; today: string }) {
  const names = new Map(people.map((p) => [p.id, p.name]))
  const [kind, setKind] = useState<GestureKind>('coffee_delivery')
  const [title, setTitle] = useState(GESTURE_KIND_LABELS.coffee_delivery)
  const [titleTouched, setTitleTouched] = useState(false)
  const [who, setWho] = useState<Who[]>([])
  const [planned, setPlanned] = useState(false)
  const [date, setDate] = useState(today)
  const [cost, setCost] = useState('')
  const [description, setDescription] = useState('')
  const [occasion, setOccasion] = useState('')
  const [notes, setNotes] = useState('')
  const [response, setResponse] = useState('')
  const [photo, setPhoto] = useState<File | null>(null)
  const [separate, setSeparate] = useState(false)
  const [check, setCheck] = useState<Check | null>(null)
  const [blocked, setBlocked] = useState<PolicyFinding[] | null>(null)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [upcoming, setUpcoming] = useState<Gesture[]>([])
  const [recent, setRecent] = useState<Gesture[]>([])
  const [ideas, setIdeas] = useState<SuggestionResponse | null>(null)
  const [ideasFor, setIdeasFor] = useState<Who[]>([])
  const [ideasBudget, setIdeasBudget] = useState('')
  const [loadingIdeas, setLoadingIdeas] = useState(false)

  const load = useCallback(async () => {
    const [p, d] = await Promise.all([api<{ gestures: Gesture[] }>('/gestures?status=planned&limit=50'), api<{ gestures: Gesture[] }>('/gestures?status=done&limit=30')])
    setUpcoming([...p.gestures].sort((a, b) => (a.plannedFor ?? '9').localeCompare(b.plannedFor ?? '9')))
    setRecent(d.gestures)
  }, [])
  useEffect(() => { load().catch(() => {}) }, [load])

  // Gentle, live heads-up about repeats, gift policies and budgets while the form is filled in.
  useEffect(() => {
    if (!title.trim() || who.length === 0) { setCheck(null); return }
    const t = setTimeout(() => {
      api<Check>('/gestures/check', { method: 'POST', body: { kind, title, description: description || undefined, costCents: parseMoney(cost), recipients: who.map(toRecipient), occasionLabel: occasion || undefined } })
        .then(setCheck).catch(() => setCheck(null))
    }, 400)
    return () => clearTimeout(t)
  }, [kind, title, description, cost, who, occasion])

  function pickKind(k: GestureKind) {
    setKind(k)
    if (!titleTouched) setTitle(GESTURE_KIND_LABELS[k])
  }

  function reset() {
    setTitleTouched(false); setTitle(GESTURE_KIND_LABELS[kind]); setWho([]); setCost(''); setDescription(''); setOccasion('')
    setNotes(''); setResponse(''); setPhoto(null); setSeparate(false); setBlocked(null); setCheck(null); setPlanned(false); setDate(today)
  }

  async function save(overridePolicy = false) {
    setSaving(true); setMsg(null)
    try {
      const base = { kind, title, costCents: parseMoney(cost), description: description || undefined, occasionLabel: occasion || undefined }
      if (planned && separate && who.length > 1) {
        await api('/plans', { method: 'POST', body: { title: `${title} (${who.length})`, plannedFor: date, items: who.map((w) => ({ ...base, recipients: [toRecipient(w)] })) } })
      } else {
        const res = await api<{ gesture: Gesture }>('/gestures', {
          method: 'POST',
          body: { ...base, status: planned ? 'planned' : 'done', recipients: who.map(toRecipient), notes: notes || undefined, recipientResponse: response || undefined, ...(planned ? { plannedFor: date } : { occurredOn: date }), overridePolicy },
        })
        if (photo) {
          try {
            const up = await uploadGiftPhoto(photo)
            await api(`/gestures/${res.gesture.id}/photos`, { method: 'POST', body: up })
          } catch (e) {
            setMsg({ ok: false, text: `Saved, but the photo didn't upload: ${(e as Error).message}` })
          }
        }
      }
      setMsg((m) => m ?? { ok: true, text: planned ? 'Planned. It will show under Coming up.' : 'Saved. Nicely done.' })
      reset()
      await load()
    } catch (e) {
      const err = e as Error & { status?: number; data?: { policyFindings?: PolicyFinding[] } }
      if (err.status === 409 && err.data?.policyFindings) setBlocked(err.data.policyFindings)
      else setMsg({ ok: false, text: err.message })
    } finally {
      setSaving(false)
    }
  }

  async function act(g: Gesture, action: 'done' | 'cancel' | 'reschedule', value?: string) {
    if (action === 'done') await api(`/gestures/${g.id}/complete`, { method: 'POST', body: {} })
    if (action === 'cancel') await api(`/gestures/${g.id}`, { method: 'PATCH', body: { status: 'cancelled' } })
    if (action === 'reschedule' && value) await api(`/gestures/${g.id}`, { method: 'PATCH', body: { plannedFor: value } })
    await load()
  }

  async function getIdeas() {
    if (!ideasFor[0]) return
    setLoadingIdeas(true); setIdeas(null)
    try {
      const w = ideasFor[0]
      setIdeas(await api<SuggestionResponse>('/suggestions', { method: 'POST', body: { ...(w.type === 'person' ? { personId: w.id } : { organizationId: w.id }), budgetCents: parseMoney(ideasBudget) } }))
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message })
    } finally {
      setLoadingIdeas(false)
    }
  }

  function applySuggestion(s: GestureSuggestion) {
    setKind(s.kind); setTitle(s.title); setTitleTouched(true); setWho(ideasFor); setPlanned(true)
    setCost(s.estCostCents != null ? (s.estCostCents / 100).toFixed(2) : '')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function saveSuggestionAsIdea(s: GestureSuggestion) {
    const w = ideasFor[0]!
    await api('/gift-ideas', { method: 'POST', body: { ...(w.type === 'person' ? { personId: w.id } : { organizationId: w.id }), title: s.title, description: s.why, estCostCents: s.estCostCents ?? undefined, source: ideas?.source === 'ai' ? 'ai_suggestion' : 'manual' } })
    setMsg({ ok: true, text: `Saved "${s.title}" to Little Surprises.` })
  }

  const whoNames = (g: Gesture) => g.recipients.map((r) => names.get(recipientKey(r)) ?? 'Someone').join(', ')

  return (
    <main>
      <h1>Making Spirits Bright</h1>
      <p className="muted">Little gestures, remembered.</p>

      <section className="card">
        <h2>What did you do?</h2>
        <div className="chips" role="radiogroup" aria-label="Kind of gesture">
          {GESTURE_KINDS.map((k) => (
            <button type="button" key={k} role="radio" aria-checked={kind === k} className={`chip${kind === k ? ' on' : ''}`} onClick={() => pickKind(k)}>{kindLabel(k)}</button>
          ))}
        </div>

        <RecipientPicker all={people} value={who} onChange={setWho} />

        <label htmlFor="g-title">What</label>
        <input id="g-title" value={title} onChange={(e) => { setTitle(e.target.value); setTitleTouched(true) }} />

        <div className="row">
          <div className="seg" role="radiogroup" aria-label="Done or planned">
            <button type="button" role="radio" aria-checked={!planned} className={`chip${!planned ? ' on' : ''}`} onClick={() => setPlanned(false)}>Done</button>
            <button type="button" role="radio" aria-checked={planned} className={`chip${planned ? ' on' : ''}`} onClick={() => setPlanned(true)}>Planned</button>
          </div>
          <input type="date" aria-label={planned ? 'Planned for' : 'Date'} value={date} onChange={(e) => setDate(e.target.value)} />
        </div>
        {planned && who.length > 1 && (
          <label className="inline"><input type="checkbox" checked={separate} onChange={(e) => setSeparate(e.target.checked)} /> A separate one for each ({who.length})</label>
        )}

        <details>
          <summary>More details (optional)</summary>
          <label htmlFor="g-cost">Cost</label>
          <input id="g-cost" inputMode="decimal" placeholder="$0.00" value={cost} onChange={(e) => setCost(e.target.value)} />
          <label htmlFor="g-occasion">Occasion</label>
          <input id="g-occasion" placeholder="Birthday, holidays, new baby…" value={occasion} onChange={(e) => setOccasion(e.target.value)} />
          <label htmlFor="g-desc">Description</label>
          <input id="g-desc" value={description} onChange={(e) => setDescription(e.target.value)} />
          {!planned && (<>
            <label htmlFor="g-resp">How it landed</label>
            <input id="g-resp" placeholder="Their response" value={response} onChange={(e) => setResponse(e.target.value)} />
          </>)}
          <label htmlFor="g-notes">Notes</label>
          <input id="g-notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
          {!(planned && separate) && (<>
            <label htmlFor="g-photo">Photo</label>
            <input id="g-photo" type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
          </>)}
        </details>

        {check?.repeats[0] && (
          <p className="note">🔁 Similar to “{check.repeats[0].title}”{check.repeats[0].date ? ` on ${check.repeats[0].date}` : ''}. Still lovely, just so you know.</p>
        )}
        {check?.policyFindings.map((f, i) => <p key={i} className={f.severity === 'block' ? 'note warn' : 'note'}>📋 {f.message}</p>)}
        {check?.budgets.filter((b) => b.overBudget).map((b, i) => <p key={i} className="note">💰 This goes {money(-b.remainingCents)} over “{b.budget.name}”.</p>)}

        {blocked ? (
          <div className="note warn">
            <p>A gift policy says no:</p>
            <ul>{blocked.map((f, i) => <li key={i}>{f.message}</li>)}</ul>
            <button type="button" className="secondary" onClick={() => setBlocked(null)}>Change it</button>{' '}
            <button type="button" className="danger" onClick={() => save(true)} disabled={saving}>Save anyway</button>
          </div>
        ) : (
          <p><button type="button" onClick={() => save()} disabled={saving || !title.trim()}>{saving ? 'Saving…' : planned ? 'Plan it' : 'Save'}</button></p>
        )}
        {msg && <p className={msg.ok ? 'ok' : 'error'}>{msg.text}</p>}
      </section>

      <section className="card">
        <h2>Need an idea?</h2>
        <RecipientPicker all={people} value={ideasFor} onChange={(v) => { setIdeasFor(v); setIdeas(null) }} multiple={false} label="For whom" />
        <label htmlFor="i-budget">Budget (optional)</label>
        <input id="i-budget" inputMode="decimal" placeholder="$25" value={ideasBudget} onChange={(e) => setIdeasBudget(e.target.value)} />
        <p><button type="button" className="secondary" onClick={getIdeas} disabled={!ideasFor[0] || loadingIdeas}>{loadingIdeas ? 'Thinking…' : 'Suggest something thoughtful'}</button></p>
        {ideas && (
          <>
            <p className="muted">{ideas.source === 'ai' ? 'Suggested from what you’ve saved.' : 'From your saved ideas, favorites and dates.'}</p>
            {ideas.notes.map((n, i) => <p key={i} className="muted small">{n}</p>)}
            {ideas.suggestions.length === 0 && <p className="muted">Nothing yet. Add a few favorites or gift ideas for them first.</p>}
            <ul className="list">
              {ideas.suggestions.map((s, i) => (
                <li key={i}>
                  <strong>{KIND_ICONS[s.kind]} {s.title}</strong>{s.estCostCents != null && <span className="muted"> · about {money(s.estCostCents)}</span>}
                  <div className="small">{s.why}</div>
                  <div className="small muted">Based on: {s.basedOn.map((b) => b.label).join('; ')}</div>
                  {s.repeatWarning && <div className="small note">🔁 Similar to “{s.repeatWarning.title}” ({s.repeatWarning.date})</div>}
                  {s.withinBudget === false && <div className="small note">💰 Over budget</div>}
                  {s.policyNotes.map((f, j) => <div key={j} className="small note">📋 {f.message}</div>)}
                  <div className="row">
                    <button type="button" className="secondary small" onClick={() => applySuggestion(s)}>Plan it</button>
                    <button type="button" className="secondary small" onClick={() => saveSuggestionAsIdea(s)}>Save idea</button>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="card">
        <h2>Coming up</h2>
        {upcoming.length === 0 && <p className="muted">Nothing planned.</p>}
        <ul className="list">
          {upcoming.map((g) => (
            <li key={g.id}>
              <strong>{KIND_ICONS[g.kind]} {g.title}</strong>
              <div className="small muted">{whoNames(g)}{g.plannedFor ? ` · ${g.plannedFor}` : ''}{g.costCents != null ? ` · ${money(g.costCents)}` : ''}</div>
              <div className="row">
                <button type="button" className="small" onClick={() => act(g, 'done')}>Done</button>
                <input type="date" aria-label="Reschedule" className="small" defaultValue={g.plannedFor ?? ''} onChange={(e) => act(g, 'reschedule', e.target.value)} />
                <button type="button" className="secondary small" onClick={() => act(g, 'cancel')}>Skip</button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2>Recently</h2>
        {recent.length === 0 && <p className="muted">Your gestures will gather here.</p>}
        <ul className="list">
          {recent.map((g) => (
            <li key={g.id}>
              <strong>{KIND_ICONS[g.kind]} {g.title}</strong>
              <div className="small muted">{whoNames(g)} · {g.occurredOn}{g.occasionLabel ? ` · ${g.occasionLabel}` : ''}</div>
              {g.recipientResponse && <div className="small">“{g.recipientResponse}”</div>}
            </li>
          ))}
        </ul>
        <p className="small"><Link href="/bright/limits">Budgets and gift policies</Link></p>
      </section>
    </main>
  )
}
