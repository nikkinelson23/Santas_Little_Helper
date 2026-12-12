#!/usr/bin/env node
// Uploads <dir>/<bucket>/<path> files back into Supabase Storage (upsert).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createClient } from '@supabase/supabase-js'

const [, , dir = 'backups/files'] = process.argv
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } })
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]))
let n = 0
for (const file of walk(dir)) {
  const [bucket, ...rest] = relative(dir, file).split(/[\\/]/)
  const { error } = await supabase.storage.from(bucket).upload(rest.join('/'), readFileSync(file), { upsert: true })
  if (error) console.error(`fail ${bucket}/${rest.join('/')}: ${error.message}`); else n++
}
console.log(`✓ Uploaded ${n} files`)
