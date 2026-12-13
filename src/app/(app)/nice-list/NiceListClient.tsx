'use client'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useState } from 'react'
import { nl } from './api'

type Person = { id: string; display_name: string | null; job_title: string | null; company_name: string | null }
type Office = { id: string; name: string; city: string | null; kind: string | null }
type Hit = { entity_type: 'person' | 'organization'; entity_id: string; title: string; subtitle: string | null; snippet: string | null }

const href = (type: 'person' | 'organization', id: string) => `/nice-list/${type === 'person' ? 'person' : 'office'}/${id}`

export function NiceListClient() {
  const router = useRouter()
  const [tab, setTab] = useState<'people' | 'offices'>('people')
  const [people, setPeople] = useState<Person[] | null>(null)
  const [offices, setOffices] = useState<Office[] | null>(null)
  const [q, setQ] = useState('')
  const [hits, setHits] = useState<Hit[] | null>(null)
  const [adding, setAdding] = useState<null | 'person' | 'office'>(null)
  const [first, setFirst] = useState('')
  const [last, setLast] = useState('')
  const [name, setName] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const [p, o] = await Promise.all([nl<{ people: Person[] }>('/people'), nl<{ organizations: Office[] }>('/organizations')])
    setPeople(p.people); setOffices(o.organizations)
  }, [])
  useEffect(() => { load().catch((e) => setErr(e.message)) }, [load])

  useEffect(() => {
    const term = q.trim()
    if (term.length < 2) { setHits(null); return }
    const t = setTimeout(() => {
      nl<{ results: Hit[] }>(`/search?q=${encodeURIComponent(term)}`).then((r) => setHits(r.results)).catch(() => setHits([]))
    }, 250)
    return () => clearTimeout(t)
  }, [q])

  async function add(e: React.FormEvent) {
    e.preventDefault()
    setErr(''); setBusy(true)
    try {
      if (adding === 'person') {
        const r = await nl<{ person: { id: string } }>('/people', { method: 'POST', body: { first_name: first || undefined, last_name: last || undefined } })
        router.push(`/nice-list/person/${r.person.id}`)
      } else {
        const r = await nl<{ organization: { id: string } }>('/organizations', { method: 'POST', body: { name } })
        router.push(`/nice-list/office/${r.organization.id}`)
      }
    } catch (e) {
      setErr((e as Error).message); setBusy(false)
    }
  }

  return (
    <main>
      <h1>The Nice List</h1>
      <input type="search" aria-label="Search The Nice List" placeholder="Search names, offices, favorites, notes…" value={q} onChange={(e) => setQ(e.target.value)} />

      {hits ? (
        <div className="card" style={{ marginTop: 12 }}>
          {hits.length === 0 && <p className="muted">No matches for “{q.trim()}”.</p>}
          <ul className="list">
            {hits.map((h) => (
              <li key={`${h.entity_type}-${h.entity_id}`}>
                <Link href={href(h.entity_type, h.entity_id)}><strong>{h.title}</strong></Link>
                <div className="small muted">{h.entity_type === 'organization' ? 'Office' : 'Person'}{h.subtitle ? ` · ${h.subtitle}` : ''}</div>
                {h.snippet && <div className="small">{h.snippet}</div>}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <div className="seg" role="tablist">
            <button role="tab" aria-selected={tab === 'people'} className={`chip ${tab === 'people' ? 'on' : ''}`} onClick={() => setTab('people')}>People {people ? `(${people.length})` : ''}</button>
            <button role="tab" aria-selected={tab === 'offices'} className={`chip ${tab === 'offices' ? 'on' : ''}`} onClick={() => setTab('offices')}>Offices {offices ? `(${offices.length})` : ''}</button>
          </div>
          <div className="row" style={{ marginBottom: 12 }}>
            <button className="small" onClick={() => setAdding('person')}>+ Add a person</button>
            <button className="small secondary" onClick={() => setAdding('office')}>+ Add an office</button>
          </div>

          {adding && (
            <form className="card" onSubmit={add}>
              <h2 style={{ marginTop: 0 }}>{adding === 'person' ? 'Add a person' : 'Add an office'}</h2>
              {adding === 'person' ? (
                <>
                  <label htmlFor="nl-first">First name</label>
                  <input id="nl-first" value={first} onChange={(e) => setFirst(e.target.value)} autoFocus />
                  <label htmlFor="nl-last">Last name</label>
                  <input id="nl-last" value={last} onChange={(e) => setLast(e.target.value)} />
                </>
              ) : (
                <>
                  <label htmlFor="nl-name">Office or business name</label>
                  <input id="nl-name" value={name} onChange={(e) => setName(e.target.value)} required autoFocus />
                </>
              )}
              <p className="small muted">Only a name is needed. Add the little things on the next screen.</p>
              <div className="row">
                <button type="submit" disabled={busy || (adding === 'person' ? !first.trim() && !last.trim() : !name.trim())}>Save</button>
                <button type="button" className="secondary" onClick={() => setAdding(null)}>Cancel</button>
              </div>
            </form>
          )}

          {err && <p className="error" role="alert">{err}</p>}

          <div className="card">
            {tab === 'people' && (
              <>
                {people === null && <p className="muted">Loading…</p>}
                {people?.length === 0 && <p className="muted">No one here yet. Add the first person you want to remember.</p>}
                <ul className="list">
                  {people?.map((p) => (
                    <li key={p.id}>
                      <Link href={href('person', p.id)}><strong>{p.display_name ?? 'Unnamed'}</strong></Link>
                      {(p.job_title || p.company_name) && <div className="small muted">{[p.job_title, p.company_name].filter(Boolean).join(' · ')}</div>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {tab === 'offices' && (
              <>
                {offices === null && <p className="muted">Loading…</p>}
                {offices?.length === 0 && <p className="muted">No offices yet.</p>}
                <ul className="list">
                  {offices?.map((o) => (
                    <li key={o.id}>
                      <Link href={href('organization', o.id)}><strong>{o.name}</strong></Link>
                      {o.city && <div className="small muted">{o.city}</div>}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
          <p className="small muted" style={{ textAlign: 'center' }}><Link href="/share">Send a Favorite Things questionnaire</Link></p>
        </>
      )}
    </main>
  )
}
