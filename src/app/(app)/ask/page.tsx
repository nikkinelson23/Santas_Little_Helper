import { AskBox } from '@/components/assistant/AskBox'

export const metadata = { title: 'Ask' }

export default function AskPage() {
  return (
    <main>
      <h1>Ask</h1>
      <p className="muted">Answers come only from what you&apos;ve saved.</p>
      <AskBox />
    </main>
  )
}
