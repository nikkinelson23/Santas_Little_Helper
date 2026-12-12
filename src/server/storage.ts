import 'server-only'
import type { SupabaseClient } from '@supabase/supabase-js'

export const USER_BUCKETS = ['photos', 'voice-notes', 'attachments'] as const
export const EXPORT_BUCKET = 'exports'

export type StoredObject = { bucket: string; path: string; size: number }

/** Lists every object under `prefix` (recursively). Storage list() is one level deep. */
export async function listAllObjects(
  client: SupabaseClient,
  bucket: string,
  prefix: string,
): Promise<StoredObject[]> {
  const out: StoredObject[] = []
  const queue = [prefix.replace(/\/$/, '')]
  while (queue.length) {
    const folder = queue.shift()!
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await client.storage.from(bucket).list(folder, { limit: 1000, offset })
      if (error) throw new Error(`storage list failed for ${bucket}/${folder}: ${error.message}`)
      for (const item of data ?? []) {
        const path = `${folder}/${item.name}`
        if (item.id === null) queue.push(path) // folders have no id
        else out.push({ bucket, path, size: Number(item.metadata?.size ?? 0) })
      }
      if (!data || data.length < 1000) break
    }
  }
  return out
}

/** Deletes every object under `{accountId}/` in the given buckets. */
export async function deleteAccountObjects(admin: SupabaseClient, accountId: string, buckets: readonly string[]) {
  let deleted = 0
  for (const bucket of buckets) {
    const objects = await listAllObjects(admin, bucket, accountId)
    for (let i = 0; i < objects.length; i += 100) {
      const batch = objects.slice(i, i + 100).map((o) => o.path)
      const { error } = await admin.storage.from(bucket).remove(batch)
      if (error) throw new Error(`storage delete failed in ${bucket}: ${error.message}`)
      deleted += batch.length
    }
  }
  return deleted
}

/** Builds an object key inside the account's folder, rejecting path tricks. */
export function accountObjectPath(accountId: string, ...parts: string[]) {
  const safe = parts.map((p) => {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(p) || p === '.' || p === '..') throw new Error('invalid path segment')
    return p
  })
  return [accountId, ...safe].join('/')
}
