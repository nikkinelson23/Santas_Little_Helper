'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { DATE_KINDS, INTERACTION_KINDS, MONTHS, friendlyDate, nl } from '../../api'
import { CONTACT_METHOD_LABEL } from '@/lib/share-forms/questions'

type Pref = { id: string; category: string; category_name: string; value: string; details: string | null; sentiment: string | null; is_sensitive: boolean }
type ImpDate = { id: string; kind: string; label: string | null; month: number; day: number; year: number | null; next_on: string | null }
type Method = { id: string; kind: string; value: string; label: string | null; is_primary?: boolean }
type Category = { id: string; slug: string; name: string; applies_to: 'person' | 'organization' | 'both' }
type Interaction = { id: string; kind: string; status: string; occurred_at: string; summary: string | null; body: string | null; location: string | null }
type Office = { id: string; name: string }
type Profile = Record<string, any> & { id: string; preferences: Pref[]; important_dates: ImpDate[]; contact_methods: Method[] }

const PERSON_FIELDS: [string, string][] = [['first_name', 'First name'], ['last_name', 'Last name'], ['nickname', 'Goes by'], ['job_title', 'Job title'], ['company_name', 'Company'], ['relationship_type', 'Relationship'], ['how_met', 'How you met'], ['notes', 'Notes']]
const OFFICE_FIELDS: [string, string][] = [['name', 'Name'], ['address_line1', 'Address'], ['city', 'City'], ['region', 'State'], ['postal_code', 'ZIP'], ['website', 'Website'], ['best_visit_notes', 'Best time to visit'], ['notes', 'Notes']]
const today = () => new Date().toLocaleDateString('en-CA')

export function ProfileClient({ type, id }: { type: 'person' | 'office'; id: string }) {
  const router = useRouter()
  const isPerson = type === 'person'
  const base = isPerson ? `/people/${id}` : `/organizations/${id}`
  const [p, setP] = useState<Profile | null>(null)
  const [cats, setCats] = useState<Category[]>([])
  const [history, setHistory] = useState<Interaction[]>([])
  const [offices, setOffices] = useState<Office[]>([])
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState<Record<string, string>>({})

  const load = useCallback(async () => {
    const r = await nl<{ person?: Profile; organization?: Profile }>(base)
    setP((r.person ?? r.organization)!)
    const h = await nl<{ interactions: Interaction[] }>(`/interactions?${isPerson ? 'person' : 'organization'}=${id}`)
    setHistory(h.interactions)
  }, [base, id, isPerson])

  useEffect(() => {
    load().catch((e) => setMsg({ ok: false, text: e.message }))
    nl<{ items: Category[] }>('/preference-categories').then((r) => setCats(r.items)).catch(() => {})
    if (isPerson) nl<{ organizations: Office[] }>('/organizations').then((r) => setOffices(r.organizations)).catch(() => {})
  }, [load, isPerson])

  const run = async (fn: () => Promise<unknown>, ok = 'Saved.') => {
    setMsg(null)
    try { await fn(); await load(); setMsg({ ok: true, text: ok }); return true } catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false }
  }

  const fields = isPerson ? PERSON_FIELDS : OFFICE_FIELDS
  function startEdit() {
    setForm(Object.fromEntries(fields.map(([k]) => [k, p?.[k] ?? ''])))
    setEditing(true)
  }
  async function saveEdit(e: React.FormEvent) {
    e.preventDefault()
    const body = Object.fromEntries(fields.map(([k]) => [k, form[k]?.trim() ? form[k].trim() : null]))
    if (!isPerson && !body.name) return setMsg({ ok: false, text: 'Add the office name' })
    if (await run(() => nl(base, { method: 'PATCH', body }))) setEditing(false)
  }

  async function archive() {
    await run(() => nl(base, { method: 'DELETE' }), 'Archived.')
    router.push('/nice-list')
  }

  const usableCats = useMemo(() => cats.filter((c) => c.applies_to === 'both' || c.applies_to === (isPerson ? 'person' : 'organization')), [cats, isPerson])
  const grouped = useMemo(() => {
    const m = new Map<string, Pref[]>()
    for (const f of p?.preferences ?? []) m.set(f.category_name, [...(m.get(f.category_name) ?? []), f])
    return [...m.entries()]
  }, [p])

  if (!p) return <main>{msg ? <p className="error">{msg.text}</p> : <p className="muted">Loading…</p>}</main>
  const title = isPerson ? p.display_name ?? 'Unnamed' : p.name
  const subtitle = isPerson ? [p.job_title, p.company_name].filter(Boolean).join(' · ') : [p.address_line1, p.city].filter(Boolean).join(', ')

  return (
    <main>
      <p className="small"><Link href="/nice-list">← The Nice List</Link></p>
      <h1 style={{ marginBottom: 4 }}>{title}</h1>
      {subtitle && <p className="muted" style={{ marginTop: 0 }}>{subtitle}</p>}
      {p.archived_at && <p className="note warn">Archived. <button className="small secondary" onClick={() => run(() => nl(base, { method: 'PATCH', body: { archived: false } }), 'Restored.')}>Restore</button></p>}

      <div className="row" style={{ marginBottom: 12 }}>
        <Link className="button small" href={`/briefing/${isPerson ? 'person' : 'organization'}/${id}`}>Pre-visit summary</Link>
        <Link className="button small secondary" href="/surprises" style={{ background: 'transparent', color: 'inherit', border: '1px solid var(--color-border)' }}>Gift ideas</Link>
        <Link className="button small secondary" href="/bright" style={{ background: 'transparent', color: 'inherit', border: '1px solid var(--color-border)' }}>Log a kindness</Link>
      </div>

      {isPerson && <QuickContact methods={p.contact_methods} preferred={p.preferred_contact_method ?? null}
        onPreferred={(v) => run(() => nl(base, { method: 'PATCH', body: { preferred_contact_method: v || null } }), 'Saved.')} />}

      {msg && <p className={msg.ok ? 'ok' : 'error'} role="status">{msg.text}</p>}

      <section className="card">
        <div className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
          <h2 style={{ margin: 0 }}>Details</h2>
          {!editing && <button className="small secondary" onClick={startEdit}>Edit</button>}
        </div>
        {editing ? (
          <form onSubmit={saveEdit}>
            {fields.map(([k, label]) => (
              <div key={k}>
                <label htmlFor={`f-${k}`}>{label}</label>
                {k === 'notes' || k === 'how_met'
                  ? <textarea id={`f-${k}`} rows={3} value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} style={{ width: '100%', font: 'inherit', padding: 12, borderRadius: 10, border: '1px solid var(--color-border)' }} />
                  : <input id={`f-${k}`} value={form[k] ?? ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />}
              </div>
            ))}
            <div className="row"><button type="submit">Save</button><button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button></div>
          </form>
        ) : (
          <dl style={{ margin: '8px 0 0' }}>
            {fields.filter(([k]) => p[k] && k !== 'first_name' && k !== 'last_name' && k !== 'name').map(([k, label]) => (
              <div key={k} style={{ marginBottom: 8 }}><dt className="small muted">{label}</dt><dd style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{p[k]}</dd></div>
            ))}
            {p.contact_methods.map((m) => (
              <div key={m.id} style={{ marginBottom: 8 }}>
                <dt className="small muted">{m.label || m.kind}</dt>
                <dd style={{ margin: 0 }}>
                  {m.kind === 'phone' ? <a href={`tel:${m.value}`}>{m.value}</a> : m.kind === 'email' ? <a href={`mailto:${m.value}`}>{m.value}</a> : m.value}{' '}
                  <button className="small secondary" aria-label={`Remove ${m.value}`} onClick={() => run(() => nl(`/contact-methods/${m.id}`, { method: 'DELETE' }), 'Removed.')}>×</button>
                </dd>
              </div>
            ))}
          </dl>
        )}
        <AddContactMethod onAdd={(body) => run(() => nl(`${base}/contact-methods`, { method: 'POST', body }))} />
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Favorite Things</h2>
        {grouped.length === 0 && <p className="muted">Nothing yet. Coffee order, favorite treats, hobbies, kids’ and pets’ names…</p>}
        {grouped.map(([cat, items]) => (
          <div key={cat} style={{ marginBottom: 10 }}>
            <div className="small muted">{cat}</div>
            <ul className="list">
              {items.map((f) => <PrefRow key={f.id} f={f} onSave={(value) => run(() => nl(`/preferences/${f.id}`, { method: 'PATCH', body: { value } }))} onDelete={() => run(() => nl(`/preferences/${f.id}`, { method: 'DELETE' }), 'Removed.')} />)}
            </ul>
          </div>
        ))}
        <AddPreference cats={usableCats} onAdd={(body) => run(() => nl(`${base}/preferences`, { method: 'POST', body }))} />
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Birthdays and anniversaries</h2>
        {p.important_dates.length === 0 && <p className="muted">No dates yet.</p>}
        <ul className="list">
          {p.important_dates.map((d) => (
            <li key={d.id} className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
              <span><strong>{d.kind === 'custom' ? d.label : DATE_KINDS[d.kind] ?? d.kind}</strong> · {MONTHS[d.month - 1]} {d.day}{d.year ? `, ${d.year}` : ''}{d.next_on ? <span className="small muted"> · next {friendlyDate(d.next_on)}</span> : null}</span>
              <button className="small secondary" aria-label="Remove date" onClick={() => run(() => nl(`/dates/${d.id}`, { method: 'DELETE' }), 'Removed.')}>×</button>
            </li>
          ))}
        </ul>
        <AddDate isPerson={isPerson} onAdd={(body) => run(() => nl(`${base}/dates`, { method: 'POST', body }))} />
      </section>

      {isPerson ? (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>Offices</h2>
          <ul className="list">
            {(p.organizations ?? []).map((o: any) => (
              <li key={o.affiliation_id} className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
                <span><Link href={`/nice-list/office/${o.organization_id}`}>{o.name}</Link>{o.role_title ? <span className="muted"> · {o.role_title}</span> : null}</span>
                <button className="small secondary" aria-label={`Remove from ${o.name}`} onClick={() => run(() => nl(`/affiliations/${o.affiliation_id}`, { method: 'DELETE' }), 'Removed.')}>×</button>
              </li>
            ))}
          </ul>
          <AddAffiliation offices={offices.filter((o) => !(p.organizations ?? []).some((a: any) => a.organization_id === o.id))} onAdd={(body) => run(() => nl(`${base}/organizations`, { method: 'POST', body }))} />
        </section>
      ) : (
        <section className="card">
          <h2 style={{ marginTop: 0 }}>People here</h2>
          {(p.people ?? []).length === 0 && <p className="muted">Add people from their own profile.</p>}
          <ul className="list">
            {(p.people ?? []).map((x: any) => (
              <li key={x.person_id}>
                <Link href={`/nice-list/person/${x.person_id}`}><strong>{x.display_name}</strong></Link>{x.role_title ? <span className="muted"> · {x.role_title}</span> : null}
                {(x.dietary_and_allergies ?? []).length > 0 && <div className="small" style={{ color: 'var(--slh-cranberry)' }}>{x.dietary_and_allergies.map((d: any) => d.value).join(', ')}</div>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="card">
        <h2 style={{ marginTop: 0 }}>History</h2>
        <LogInteraction onAdd={(body) => run(() => nl('/interactions', { method: 'POST', body: { ...body, [isPerson ? 'person_ids' : 'organization_ids']: [id] } }))} />
        {history.length === 0 && <p className="muted">No visits or conversations logged yet.</p>}
        <ul className="list">
          {history.map((h) => (
            <li key={h.id}>
              <div className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
                <span><strong>{INTERACTION_KINDS[h.kind] ?? h.kind}</strong> · {friendlyDate(h.occurred_at)}{h.status === 'planned' ? ' · planned' : ''}</span>
                <button className="small secondary" aria-label="Delete entry" onClick={() => run(() => nl(`/interactions/${h.id}`, { method: 'DELETE' }), 'Removed.')}>×</button>
              </div>
              {h.summary && <div>{h.summary}</div>}
              {h.body && <div className="small muted" style={{ whiteSpace: 'pre-wrap' }}>{h.body}</div>}
            </li>
          ))}
        </ul>
      </section>

      <section className="card">
        <h2 style={{ marginTop: 0 }}>Follow up</h2>
        <AddFollowUp name={title} onAdd={(body) => run(() => nl('/reminders', { method: 'POST', body: { ...body, kind: 'follow_up', [isPerson ? 'contactId' : 'officeId']: id } }), 'Reminder added to Checking It Twice.')} />
      </section>

      {!p.archived_at && <p style={{ textAlign: 'center' }}><button className="small secondary" onClick={archive}>Archive {isPerson ? 'this person' : 'this office'}</button></p>}
    </main>
  )
}

function PrefRow({ f, onSave, onDelete }: { f: Pref; onSave: (v: string) => Promise<boolean>; onDelete: () => void }) {
  const [edit, setEdit] = useState(false)
  const [v, setV] = useState(f.value)
  return (
    <li className="row" style={{ justifyContent: 'space-between', marginTop: 0 }}>
      {edit ? (
        <form className="row" style={{ flex: 1, marginTop: 0 }} onSubmit={async (e) => { e.preventDefault(); if (v.trim() && (await onSave(v.trim()))) setEdit(false) }}>
          <input className="small" style={{ flex: 1 }} value={v} onChange={(e) => setV(e.target.value)} aria-label="Edit favorite" autoFocus />
          <button className="small" type="submit">Save</button>
          <button className="small secondary" type="button" onClick={() => { setV(f.value); setEdit(false) }}>Cancel</button>
        </form>
      ) : (
        <>
          <span style={{ color: f.is_sensitive ? 'var(--slh-cranberry)' : undefined }}>{f.sentiment === 'dislikes' || f.sentiment === 'avoid' ? 'Not a fan: ' : ''}{f.value}{f.details ? <span className="small muted"> · {f.details}</span> : null}</span>
          <span className="row" style={{ marginTop: 0 }}>
            <button className="small secondary" onClick={() => setEdit(true)}>Edit</button>
            <button className="small secondary" aria-label={`Remove ${f.value}`} onClick={onDelete}>×</button>
          </span>
        </>
      )}
    </li>
  )
}

function AddPreference({ cats, onAdd }: { cats: Category[]; onAdd: (b: object) => Promise<boolean> }) {
  const [category, setCategory] = useState('')
  const [value, setValue] = useState('')
  const [dislike, setDislike] = useState(false)
  const cat = category || cats[0]?.slug || 'other'
  return (
    <form className="row" onSubmit={async (e) => { e.preventDefault(); if (value.trim() && (await onAdd({ category: cat, value: value.trim(), sentiment: dislike ? 'dislikes' : 'likes' }))) { setValue(''); setDislike(false) } }}>
      <select aria-label="Category" value={cat} onChange={(e) => setCategory(e.target.value)} style={{ flex: '1 1 160px' }}>
        {cats.map((c) => <option key={c.id} value={c.slug}>{c.name}</option>)}
      </select>
      <input aria-label="Favorite" placeholder="e.g. Oat-milk latte" value={value} onChange={(e) => setValue(e.target.value)} style={{ flex: '2 1 200px' }} />
      <label className="inline small"><input type="checkbox" checked={dislike} onChange={(e) => setDislike(e.target.checked)} /> Not a fan</label>
      <button type="submit" className="small" disabled={!value.trim()}>Add</button>
    </form>
  )
}

function AddDate({ isPerson, onAdd }: { isPerson: boolean; onAdd: (b: object) => Promise<boolean> }) {
  const [kind, setKind] = useState(isPerson ? 'birthday' : 'office_anniversary')
  const [month, setMonth] = useState(1)
  const [day, setDay] = useState('')
  const [year, setYear] = useState('')
  const [label, setLabel] = useState('')
  const kinds = Object.entries(DATE_KINDS).filter(([k]) => (isPerson ? k !== 'office_anniversary' : k === 'office_anniversary' || k === 'custom'))
  return (
    <form className="row" onSubmit={async (e) => {
      e.preventDefault()
      const ok = await onAdd({ kind, month, day: Number(day), year: year ? Number(year) : null, label: kind === 'custom' ? label : undefined })
      if (ok) { setDay(''); setYear(''); setLabel('') }
    }}>
      <select aria-label="Kind of date" value={kind} onChange={(e) => setKind(e.target.value)} style={{ flex: '1 1 140px' }}>
        {kinds.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      {kind === 'custom' && <input aria-label="Name of date" placeholder="Name" value={label} onChange={(e) => setLabel(e.target.value)} style={{ flex: '1 1 120px' }} />}
      <select aria-label="Month" value={month} onChange={(e) => setMonth(Number(e.target.value))} style={{ flex: '1 1 120px' }}>
        {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
      </select>
      <input aria-label="Day" type="number" min={1} max={31} placeholder="Day" value={day} onChange={(e) => setDay(e.target.value)} style={{ width: 80 }} />
      <input aria-label="Year (optional)" type="number" min={1900} max={2200} placeholder="Year" value={year} onChange={(e) => setYear(e.target.value)} style={{ width: 96 }} />
      <button type="submit" className="small" disabled={!day || (kind === 'custom' && !label.trim())}>Add</button>
    </form>
  )
}

function AddContactMethod({ onAdd }: { onAdd: (b: object) => Promise<boolean> }) {
  const [kind, setKind] = useState('phone')
  const [value, setValue] = useState('')
  return (
    <form className="row" onSubmit={async (e) => { e.preventDefault(); if (value.trim() && (await onAdd({ kind, value: value.trim() }))) setValue('') }}>
      <select aria-label="Contact type" value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 120 }}>
        <option value="phone">Phone</option><option value="email">Email</option><option value="website">Website</option><option value="social">Social</option>
      </select>
      <input aria-label="Contact detail" placeholder="Add phone, email…" value={value} onChange={(e) => setValue(e.target.value)} style={{ flex: 1 }} />
      <button type="submit" className="small" disabled={!value.trim()}>Add</button>
    </form>
  )
}

function AddAffiliation({ offices, onAdd }: { offices: Office[]; onAdd: (b: object) => Promise<boolean> }) {
  const [org, setOrg] = useState('')
  const [role, setRole] = useState('')
  if (offices.length === 0) return <p className="small muted">Add an office to The Nice List to link it here.</p>
  return (
    <form className="row" onSubmit={async (e) => { e.preventDefault(); if (org && (await onAdd({ organization_id: org, role_title: role || undefined }))) { setOrg(''); setRole('') } }}>
      <select aria-label="Office" value={org} onChange={(e) => setOrg(e.target.value)} style={{ flex: '2 1 160px' }}>
        <option value="">Add to an office…</option>
        {offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <input aria-label="Role" placeholder="Role (optional)" value={role} onChange={(e) => setRole(e.target.value)} style={{ flex: '1 1 120px' }} />
      <button type="submit" className="small" disabled={!org}>Add</button>
    </form>
  )
}

function LogInteraction({ onAdd }: { onAdd: (b: object) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [kind, setKind] = useState('visit')
  const [date, setDate] = useState(today())
  const [summary, setSummary] = useState('')
  const [body, setBody] = useState('')
  if (!open) return <p style={{ marginTop: 0 }}><button className="small" onClick={() => setOpen(true)}>+ Log a visit or conversation</button></p>
  return (
    <form onSubmit={async (e) => {
      e.preventDefault()
      const occurred = new Date(`${date}T12:00:00`).toISOString()
      const ok = await onAdd({ kind, status: date > today() ? 'planned' : 'completed', occurred_at: occurred, summary: summary || undefined, body: body || undefined })
      if (ok) { setSummary(''); setBody(''); setOpen(false) }
    }}>
      <div className="row">
        <select aria-label="Kind" value={kind} onChange={(e) => setKind(e.target.value)} style={{ flex: 1 }}>
          {Object.entries(INTERACTION_KINDS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input aria-label="Date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <label htmlFor="i-sum">What happened</label>
      <input id="i-sum" placeholder="Dropped off bagels" value={summary} onChange={(e) => setSummary(e.target.value)} />
      <label htmlFor="i-body">Notes (optional)</label>
      <textarea id="i-body" rows={3} value={body} onChange={(e) => setBody(e.target.value)} style={{ width: '100%', font: 'inherit', padding: 12, borderRadius: 10, border: '1px solid var(--color-border)' }} />
      <div className="row"><button type="submit" className="small">Save</button><button type="button" className="small secondary" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>
  )
}

function AddFollowUp({ name, onAdd }: { name: string; onAdd: (b: object) => Promise<boolean> }) {
  const [title, setTitle] = useState('')
  const [dueOn, setDueOn] = useState(() => { const d = new Date(); d.setDate(d.getDate() + 7); return d.toLocaleDateString('en-CA') })
  return (
    <form className="row" onSubmit={async (e) => { e.preventDefault(); if (await onAdd({ title: title.trim() || `Follow up with ${name}`, dueOn })) setTitle('') }}>
      <input aria-label="Reminder" placeholder={`Follow up with ${name}`} value={title} onChange={(e) => setTitle(e.target.value)} style={{ flex: '2 1 200px' }} />
      <input aria-label="Due date" type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
      <button type="submit" className="small">Remind me</button>
    </form>
  )
}

// Call / text / email in one tap, with their preferred way first.
const PREF_OPTIONS = ['text', 'call', 'call_or_text', 'email', 'no_preference'] as const
function QuickContact({ methods, preferred, onPreferred }: { methods: Method[]; preferred: string | null; onPreferred: (v: string) => void }) {
  const pick = (kind: string) => methods.find((m) => m.kind === kind && m.is_primary) ?? methods.find((m) => m.kind === kind)
  const phone = pick('phone'), email = pick('email')
  const digits = phone ? phone.value.replace(/[^0-9+]/g, '') : ''
  const actions = [
    phone && { key: 'call', label: 'Call', href: `tel:${digits}` },
    phone && { key: 'text', label: 'Text', href: `sms:${digits}` },
    email && { key: 'email', label: 'Email', href: `mailto:${email.value}` },
  ].filter(Boolean) as { key: string; label: string; href: string }[]
  const isPreferred = (k: string) => preferred === k || (preferred === 'call_or_text' && (k === 'call' || k === 'text'))
  actions.sort((a, b) => Number(isPreferred(b.key)) - Number(isPreferred(a.key)))
  return (
    <div className="row" style={{ marginBottom: 12, alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
      {actions.map((a) => (
        <a key={a.key} className={`button small${isPreferred(a.key) ? '' : ' secondary'}`} href={a.href}
          style={isPreferred(a.key) ? undefined : { background: 'transparent', color: 'inherit', border: '1px solid var(--color-border)' }}>
          {a.label}
        </a>
      ))}
      <label className="small muted" style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
        Prefers
        <select value={preferred ?? ''} onChange={(e) => onPreferred(e.target.value)} aria-label="Preferred contact method" style={{ width: 'auto' }}>
          <option value="">Not set</option>
          {preferred && !PREF_OPTIONS.includes(preferred as (typeof PREF_OPTIONS)[number]) && <option value={preferred}>{CONTACT_METHOD_LABEL[preferred] ?? preferred}</option>}
          {PREF_OPTIONS.map((o) => <option key={o} value={o}>{CONTACT_METHOD_LABEL[o]}</option>)}
        </select>
      </label>
    </div>
  )
}
