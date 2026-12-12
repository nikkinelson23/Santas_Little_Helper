import { NotebookClient } from './NotebookClient'

export const metadata = { title: "Santa's Notebook" }

export default function NotebookPage() {
  return (
    <main>
      <h1>Santa&apos;s Notebook</h1>
      <p className="muted">Just finished a visit? Tell me what happened. I&apos;ll suggest updates and you approve them.</p>
      <NotebookClient />
    </main>
  )
}
