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
