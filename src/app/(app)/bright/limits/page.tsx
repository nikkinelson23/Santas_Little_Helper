import { loadPeopleAndOffices } from '../../_appreciation/people'
import { LimitsClient } from './LimitsClient'

export const metadata = { title: 'Budgets and gift policies' }

export default async function LimitsPage() {
  return <LimitsClient people={await loadPeopleAndOffices()} />
}
