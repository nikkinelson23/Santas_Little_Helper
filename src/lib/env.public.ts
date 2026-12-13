// Values that are safe to ship to the browser. Supabase's publishable key is
// designed to be public: row-level security decides what it can read.
// Defaults for the live beta project (merry-little-ledger). Both values are public
// by design: they ship to every browser, and row-level security protects the data.
// Env vars override them (local dev, CI, other deployments). Never put the secret key here.
const LIVE_SUPABASE_URL = 'https://ozfrommkovjwupgodbas.supabase.co'
const LIVE_SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_fRcdIx6mtvZoXV_xyVUCWA_tEV5L_V4'

export const publicEnv = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || LIVE_SUPABASE_URL,
  supabasePublishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || LIVE_SUPABASE_PUBLISHABLE_KEY,
  siteUrl: process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000',
}

export function assertPublicEnv() {
  if (!publicEnv.supabaseUrl || !publicEnv.supabasePublishableKey) {
    throw new Error(
      'Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY. See docs/SETUP.md.',
    )
  }
}
