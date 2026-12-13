import { loadPeopleAndOffices } from '../_appreciation/people'
import { userToday } from '../_appreciation/today'
import { upcomingOccasions } from '../_appreciation/occasions'
import { SurprisesClient } from './SurprisesClient'

export const metadata = { title: 'Little Surprises' }

export default async function SurprisesPage() {
  const [people, today] = await Promise.all([loadPeopleAndOffices(), userToday()])
  const occasions = await upcomingOccasions(today).catch(() => [])
  return <SurprisesClient people={people} today={today} occasions={occasions} />
}
