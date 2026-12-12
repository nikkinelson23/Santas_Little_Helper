'use client'
import { useState } from 'react'

export function AccountActions() {
  const [exporting, setExporting] = useState(false)
  const [exportMsg, setExportMsg] = useState<string | null>(null)
  const [confirm, setConfirm] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteMsg, setDeleteMsg] = useState<string | null>(null)

  async function runExport() {
    setExporting(true); setExportMsg(null)
    const res = await fetch('/api/v1/export', { method: 'POST' })
    setExporting(false)
    if (!res.ok) { setExportMsg((await res.json().catch(() => ({}))).error ?? 'Export failed'); return }
    const { url } = await res.json()
    window.location.href = url
    setExportMsg('Your download has started. The link works for 1 hour.')
  }

  async function runDelete() {
    setDeleting(true); setDeleteMsg(null)
    const res = await fetch('/api/v1/account/delete', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm }),
    })
    setDeleting(false)
    if (!res.ok) { setDeleteMsg((await res.json().catch(() => ({}))).error ?? 'Deletion failed'); return }
    window.location.href = '/'
  }

  return (
    <>
      <div className="card">
        <h2>Export your data</h2>
        <p className="muted">Download everything (contacts, notes, dates, gifts, photos and voice notes) as a ZIP with JSON and CSV files.</p>
        <button onClick={runExport} disabled={exporting}>{exporting ? 'Preparing…' : 'Download my data'}</button>
        {exportMsg && <p className="muted">{exportMsg}</p>}
      </div>
      <div className="card">
        <h2>Delete account</h2>
        <p className="muted">Permanently deletes your account, every record, every file and your login. This cannot be undone. Export first if you want a copy.</p>
        <label htmlFor="confirm">Type DELETE MY ACCOUNT to confirm</label>
        <input id="confirm" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
        <p><button className="danger" onClick={runDelete} disabled={deleting || confirm !== 'DELETE MY ACCOUNT'}>{deleting ? 'Deleting…' : 'Delete everything'}</button></p>
        {deleteMsg && <p className="error">{deleteMsg}</p>}
      </div>
    </>
  )
}
