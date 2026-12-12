'use client'
import { createBrowserClient } from '@supabase/ssr'
import { publicEnv } from '@/lib/env.public'

// Browser client: uses only the publishable key. Every query runs as the
// signed-in user and is filtered by row-level security.
export function createClient() {
  return createBrowserClient(publicEnv.supabaseUrl, publicEnv.supabasePublishableKey)
}
