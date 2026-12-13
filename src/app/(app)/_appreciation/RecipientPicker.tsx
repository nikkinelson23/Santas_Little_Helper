'use client'
import { useMemo, useState } from 'react'
import type { Who } from './shared'

/** Type-ahead picker for one or more people and offices. Minimal typing: tap to add, tap to remove. */
export function RecipientPicker({ all, value, onChange, multiple = true, label = 'For' }: {
  all: Who[]
  value: Who[]
  onChange: (v: Who[]) => void
  multiple?: boolean
  label?: string
}) {
  const [q, setQ] = useState('')
  const chosen = new Set(value.map((v) => v.id))
  const matches = useMemo(() => {
    const t = q.trim().toLowerCase()
    return all.filter((w) => !chosen.has(w.id) && (!t || w.name.toLowerCase().includes(t))).slice(0, 6)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, all, value])

  return (
    <div>
      <label htmlFor="recipient-search">{label}</label>
      <div className="chips">
        {value.map((w) => (
          <button type="button" key={w.id} className="chip on" onClick={() => onChange(value.filter((v) => v.id !== w.id))} aria-label={`Remove ${w.name}`}>
            {w.type === 'organization' ? '🏢 ' : ''}{w.name} ✕
          </button>
        ))}
      </div>
      {(multiple || value.length === 0) && (
        <>
          <input id="recipient-search" placeholder={all.length ? 'Search people and offices' : 'Add people in The Nice List first'} value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" disabled={!all.length} />
          {q && (
            <div className="chips">
              {matches.map((w) => (
                <button type="button" key={w.id} className="chip" onClick={() => { onChange(multiple ? [...value, w] : [w]); setQ('') }}>
                  {w.type === 'organization' ? '🏢 ' : ''}{w.name}
                </button>
              ))}
              {matches.length === 0 && <span className="muted">No match</span>}
            </div>
          )}
        </>
      )}
    </div>
  )
}
