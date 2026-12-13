import { loadPeopleAndOffices } from '../_appreciation/people'
import { userToday } from '../_appreciation/today'
import { BrightClient } from './BrightClient'

export const metadata = { title: 'Making Spirits Bright' }

export default async function BrightPage() {
  const [people, today] = await Promise.all([loadPeopleAndOffices(), userToday()])
  return <BrightClient people={people} today={today} />
}
