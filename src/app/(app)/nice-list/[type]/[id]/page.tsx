import { notFound } from 'next/navigation'
import { ProfileClient } from './ProfileClient'

export const metadata = { title: 'The Nice List' }

export default async function ProfilePage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id } = await params
  if ((type !== 'person' && type !== 'office') || !/^[0-9a-f-]{36}$/i.test(id)) notFound()
  return <ProfileClient type={type} id={id} />
}
