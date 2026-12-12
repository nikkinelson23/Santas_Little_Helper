#!/usr/bin/env node
// Downloads every object from the private buckets into <dir>/<bucket>/<path>.
// Needs SUPABASE_URL and SUPABASE_SECRET_KEY (server secret; run only on your
// own machine or in GitHub Actions secrets, never in the browser).
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { createClient } from '@supabase/supabase-js'

const [, , outDir = 'backups/files'] = process.argv
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
const BUCKETS = ['photos', 'voice-notes', 'attachments']

async function walk(bucket, prefix) {
  const out = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.storage.from(bucket).list(prefix, { limit: 1000, offset })
    if (error) throw error
    for (const item of data) {
      const path = prefix ? `${prefix}/${item.name}` : item.name
      if (item.id === null) out.push(...(await walk(bucket, path)))
      else out.push(path)
    }
    if (data.length < 1000) break
  }
  return out
}

let n = 0
for (const bucket of BUCKETS) {
  for (const path of await walk(bucket, '')) {
    const { data, error } = await supabase.storage.from(bucket).download(path)
    if (error) { console.error(`skip ${bucket}/${path}: ${error.message}`); continue }
    const target = join(outDir, bucket, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, Buffer.from(await data.arrayBuffer()))
    n++
  }
}
console.log(`✓ Downloaded ${n} files`)
