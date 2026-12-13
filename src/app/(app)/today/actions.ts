'use server'
import { revalidatePath } from 'next/cache'
import { pageContext } from '@/features/checking-it-twice/page-context'

export async function completeReminder(id: string) {
  const { svc, accountId } = await pageContext()
  await svc.complete(accountId, id)
  revalidatePath('/today')
}
export async function snoozeReminder(id: string, snooze: 'tomorrow' | 'next_week') {
  const { svc, accountId } = await pageContext()
  await svc.reschedule(accountId, id, { snooze })
  revalidatePath('/today')
}
export async function dismissReminder(id: string) {
  const { svc, accountId } = await pageContext()
  await svc.dismiss(accountId, id)
  revalidatePath('/today')
}
export async function addReminder(formData: FormData) {
  const title = String(formData.get('title') ?? '').trim()
  const dueOn = String(formData.get('dueOn') ?? '')
  if (!title || !/^\d{4}-\d{2}-\d{2}$/.test(dueOn)) return
  const { svc, accountId } = await pageContext()
  await svc.createReminder(accountId, { kind: 'custom', title: title.slice(0, 200), dueOn })
  revalidatePath('/today')
}
