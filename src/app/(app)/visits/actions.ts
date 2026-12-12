'use server'
import { revalidatePath } from 'next/cache'
import { redirect } from 'next/navigation'
import { pageContext } from '@/features/checking-it-twice/page-context'
import type { ChecklistSection } from '@/features/checking-it-twice/domain/visit-planner'

export async function createPlan(form: FormData) {
  const officeIds = form.getAll('officeId').map(String).filter(Boolean)
  const visitOn = String(form.get('visitOn') ?? '')
  if (!officeIds.length || !/^\d{4}-\d{2}-\d{2}$/.test(visitOn)) return
  const { svc, accountId } = await pageContext()
  const plan = await svc.createVisitPlan(accountId, { visitOn, officeIds })
  redirect(`/visits/${plan.id}`)
}

export async function toggleItem(planId: string, officeId: string, key: string, section: ChecklistSection, checked: boolean) {
  const { svc, accountId } = await pageContext()
  await svc.setChecklistItem(accountId, planId, { officeId, key, section, checked })
  revalidatePath(`/visits/${planId}`)
}

export async function addItem(planId: string, officeId: string, form: FormData) {
  const label = String(form.get('label') ?? '').trim()
  if (!label) return
  const { svc, accountId } = await pageContext()
  await svc.addChecklistItem(accountId, planId, { officeId, section: 'bring', label })
  revalidatePath(`/visits/${planId}`)
}

export async function finishPlan(planId: string) {
  const { svc, accountId } = await pageContext()
  await svc.updateVisitPlan(accountId, planId, { status: 'done' })
  redirect('/visits')
}
