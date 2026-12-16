'use client'
// The contact card people can save after filling in the QR form.
// It downloads from the form's own link, so editing it here never changes the QR code.
import { useEffect, useState } from 'react'
import { api, type ContactCard } from '../share/api'

const EMPTY: ContactCard = { fullName: '', organization: '', title: '', phone: '', email: '', website: '', helperUrl: '', note: '', enabled: true }
const FIELDS: [keyof ContactCard, string, string, string?][] = [
  ['fullName', 'Name', 'Your name as it should appear'],
  ['organization', 'Business', ''],
  ['title', 'Title', ''],
  ['phone', 'Phone', '', 'tel'],
  ['email', 'Email', '', 'email'],
  ['website', 'Website', '', 'url'],
  ['helperUrl', 'Little Helper link', 'Leave blank to use your permanent QR link', 'url'],
  ['note', 'Note on the card', ''],
]

export function ContactCardEditor() {
  const [card, setCard] = useState<ContactCard>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api.contactCard().then((r) => { if (r.card) setCard(r.card) }).catch(() => setMsg({ ok: false, text: "Couldn't load your contact card." })).finally(() => setLoaded(true))
  }, [])

  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null)
    try {
      const r = await api.saveContactCard(card)
      setCard(r.card)
      setMsg({ ok: true, text: 'Saved. Your QR code stays the same.' })
    } catch (err) { setMsg({ ok: false, text: (err as Error).message || "Couldn't save." }) } finally { setBusy(false) }
  }
  async function usePermanentLink() {
    try {
      const r = await api.permanent(card.fullName.split(' ')[0] ?? '')
      if (r.url) setCard((c) => ({ ...c, helperUrl: r.url! }))
    } catch { setMsg({ ok: false, text: "Couldn't get your permanent QR link." }) }
  }

  return (
    <div className="card">
      <h2>Your contact card</h2>
      <p className="muted small">After someone fills in your QR form they can tap “Add to My Contacts” to save this card. Only what you enter here is shared.</p>
      {loaded && (
        <form onSubmit={save}>
          {FIELDS.map(([k, label, placeholder, type]) => (
            <div key={k}>
              <label htmlFor={`cc-${k}`}>{label}</label>
              <input id={`cc-${k}`} type={type ?? 'text'} value={String(card[k] ?? '')} placeholder={placeholder}
                onChange={(e) => setCard({ ...card, [k]: e.target.value })} />
              {k === 'helperUrl' && !card.helperUrl && <button type="button" className="small secondary" onClick={usePermanentLink}>Use my permanent QR link</button>}
            </div>
          ))}
          <label className="row" style={{ gap: 8, alignItems: 'center' }}>
            <input type="checkbox" checked={card.enabled} onChange={(e) => setCard({ ...card, enabled: e.target.checked })} style={{ width: 'auto' }} />
            <span>Offer “Add to My Contacts” after the form</span>
          </label>
          {msg && <p className={msg.ok ? 'ok' : 'error'} role="status">{msg.text}</p>}
          <div className="row"><button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save contact card'}</button></div>
        </form>
      )}
    </div>
  )
}
