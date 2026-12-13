import { GESTURE_KIND_LABELS, type GestureKind, type Recipient } from '@/lib/appreciation/types'

export type Who = { id: string; name: string; type: 'person' | 'organization' }

export const KIND_ICONS: Record<GestureKind, string> = {
  coffee_delivery: '☕', breakfast_delivery: '🥐', lunch_delivery: '🥪', office_treats: '🧁', birthday_gift: '🎁',
  thank_you_card: '✉️', flowers: '💐', holiday_gift: '🎄', congratulations: '🎉', personal_check_in: '💬', other: '✨',
}
export const kindLabel = (k: GestureKind) => `${KIND_ICONS[k]} ${GESTURE_KIND_LABELS[k]}`

export const toRecipient = (w: Who): Recipient => (w.type === 'person' ? { personId: w.id } : { organizationId: w.id })
export const recipientKey = (r: Recipient) => (r.personId ?? r.organizationId)!

export function money(cents: number | null | undefined, currency = 'USD') {
  if (cents == null) return ''
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100)
}
/** "12.50" or "$12" -> 1250; empty -> undefined */
export function parseMoney(s: string): number | undefined {
  const n = Number(s.replace(/[^0-9.]/g, ''))
  return s.trim() === '' || Number.isNaN(n) ? undefined : Math.round(n * 100)
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const res = await fetch(`/api/v1/appreciation${path}`, {
    method: init?.method ?? 'GET',
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
    body: init?.body ? JSON.stringify(init.body) : undefined,
  })
  const data = res.status === 204 ? null : await res.json().catch(() => null)
  if (!res.ok) throw Object.assign(new Error(data?.message ?? data?.error ?? 'Something went wrong'), { status: res.status, data })
  return data as T
}

/** Shrinks a photo in the browser (max 1600px, JPEG) to keep storage small, then uploads it privately. */
export async function uploadGiftPhoto(file: File): Promise<{ path: string; contentType: string }> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  const blob: Blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read photo'))), 'image/jpeg', 0.82))
  const res = await fetch('/api/v1/files/upload-url', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ bucket: 'photos', content_type: 'image/jpeg', folder: 'gifts' }),
  })
  if (!res.ok) throw new Error('Photo upload is not available right now')
  const { path, signed_url } = await res.json()
  const put = await fetch(signed_url, { method: 'PUT', headers: { 'content-type': 'image/jpeg' }, body: blob })
  if (!put.ok) throw new Error('Photo upload failed')
  return { path, contentType: 'image/jpeg' }
}
