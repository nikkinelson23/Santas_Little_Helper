// Small fetch helper for The Nice List screens. Calls /api/v1 (RLS-scoped to the signed-in account).
export async function nl<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/v1${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok) {
    // Validation errors carry field messages (zod flattenError); show the first one.
    const d = data?.details
    const first = d ? [...(d.formErrors ?? []), ...Object.values(d.fieldErrors ?? {}).flat()][0] : undefined
    throw new Error((first as string | undefined) ?? data?.error ?? `Something went wrong (${res.status})`)
  }
  return data as T
}

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export const DATE_KINDS: Record<string, string> = {
  birthday: 'Birthday', anniversary: 'Anniversary', work_anniversary: 'Work anniversary', office_anniversary: 'Office anniversary', custom: 'Other date',
}

export const INTERACTION_KINDS: Record<string, string> = {
  visit: 'Visit', conversation: 'Conversation', call: 'Call', meal: 'Meal', event: 'Event', message: 'Message', delivery: 'Delivery', other: 'Other',
}

export function friendlyDate(iso: string | null | undefined) {
  if (!iso) return ''
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}
