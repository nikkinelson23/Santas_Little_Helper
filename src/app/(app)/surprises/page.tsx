import { loadPeopleAndOffices } from '../_appreciation/people'
import { userToday } from '../_appreciation/today'
import { SurprisesClient } from './SurprisesClient'

export const metadata = { title: 'Little Surprises' }

export default async function SurprisesPage() {
  const [people, today] = await Promise.all([loadPeopleAndOffices(), userToday()])
  return <SurprisesClient people={people} today={today} />
}
