#!/usr/bin/env node
// Fails the build if anything that looks like a server secret ended up in the
// browser bundle (.next/static) or if a NEXT_PUBLIC_ variable is misnamed.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const root = '.next/static'
const patterns = [
  [/sb_secret_[A-Za-z0-9_-]{10,}/, 'Supabase secret key'],
  [/sk-ant-[A-Za-z0-9_-]{10,}/, 'Anthropic API key'],
  [/"role"\s*:\s*"service_role"/, 'Supabase service_role JWT payload'],
  [/SUPABASE_SECRET_KEY|ANTHROPIC_API_KEY|CRON_SECRET|DEEPGRAM_API_KEY/, 'server env var name referenced in client code'],
]

for (const [name] of Object.entries(process.env)) {
  if (name.startsWith('NEXT_PUBLIC_') && /SECRET|SERVICE|PRIVATE|ANTHROPIC|TOKEN/i.test(name)) {
    console.error(`✗ ${name} looks secret but is exposed to the browser (NEXT_PUBLIC_).`)
    process.exit(1)
  }
}

function walk(dir) {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? walk(p) : [p]
  })
}

let files
try { files = walk(root).filter((f) => /\.(js|css|html|json|map)$/.test(f)) } catch {
  console.error('Run `pnpm build` first.'); process.exit(1)
}
let bad = 0
for (const f of files) {
  const text = readFileSync(f, 'utf8')
  for (const [re, label] of patterns) {
    if (re.test(text)) { console.error(`✗ ${label} found in ${f}`); bad++ }
  }
}
if (bad) process.exit(1)
console.log(`✓ No server secrets in ${files.length} client files`)
