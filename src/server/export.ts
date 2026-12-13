import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'
import { strToU8, zipSync, type Zippable } from 'fflate'
import { listAllObjects, USER_BUCKETS } from './storage'

const MAX_FILE_BYTES_IN_ZIP = 200 * 1024 * 1024

type ExportJson = {
  tables: Record<string, Record<string, unknown>[]>
  [key: string]: unknown
}

export function toCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return ''
  const columns = Array.from(new Set(rows.flatMap((r) => Object.keys(r))))
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return ''
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v)
    // Neutralise spreadsheet formula injection, then quote.
    const guarded = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s
    return `"${guarded.replace(/"/g, '""')}"`
  }
  return [columns.map(cell).join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n') + '\r\n'
}

/**
 * Builds a ZIP with data.json, one CSV per table and (up to a size cap) the
 * account's photos, voice notes and attachments. Runs as the signed-in user,
 * so RLS limits it to data that user can already see.
 */
export async function buildAccountExport(userClient: SupabaseClient, accountId: string) {
  const { data, error } = await userClient.rpc('export_my_account')
  if (error) throw new Error(`export failed: ${error.message}`)
  const json = data as ExportJson

  const files: Zippable = {
    'data.json': strToU8(JSON.stringify(json, null, 2)),
    'README.txt': strToU8(
      [
        "The Merry Little Ledger data export",
        `Exported at: ${new Date().toISOString()}`,
        '',
        'data.json  - everything in one file (machine-readable, re-importable)',
        'csv/       - one spreadsheet per table',
        'files/     - your photos, voice notes and attachments',
        'files-not-included.json - files skipped because the export exceeded the size cap',
      ].join('\n'),
    ),
  }
  for (const [table, rows] of Object.entries(json.tables ?? {})) {
    files[`csv/${table}.csv`] = strToU8(toCsv(rows))
  }

  let total = 0
  const skipped: { bucket: string; path: string; size: number }[] = []
  for (const bucket of USER_BUCKETS) {
    const objects = await listAllObjects(userClient, bucket, accountId)
    for (const obj of objects) {
      if (total + obj.size > MAX_FILE_BYTES_IN_ZIP) {
        skipped.push(obj)
        continue
      }
      const { data: blob, error: dlError } = await userClient.storage.from(bucket).download(obj.path)
      if (dlError || !blob) {
        skipped.push(obj)
        continue
      }
      const bytes = new Uint8Array(await blob.arrayBuffer())
      total += bytes.byteLength
      files[`files/${bucket}/${obj.path.slice(accountId.length + 1)}`] = [bytes, { level: 0 }]
    }
  }
  if (skipped.length) files['files-not-included.json'] = strToU8(JSON.stringify(skipped, null, 2))

  return zipSync(files, { level: 6 })
}
