import { notFound } from 'next/navigation'
import { BriefingView } from '@/components/assistant/BriefingView'

export const metadata = { title: 'Pre-visit briefing' }

export default async function BriefingPage({ params }: { params: Promise<{ type: string; id: string }> }) {
  const { type, id } = await params
  if (type !== 'person' && type !== 'organization') notFound()
  return (
    <main>
      <BriefingView type={type} id={id} />
    </main>
  )
}
