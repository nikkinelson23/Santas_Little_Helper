import Link from 'next/link'
import { MakersMark } from '@/components/brand/MakersMark'

export const metadata = { title: 'More' }

const SECTIONS = [
  { href: '/nice-list', title: 'The Nice List', blurb: 'People and offices, searchable, with their history.' },
  { href: '/nice-list', title: 'Favorite Things', blurb: 'Preferences, interests, birthdays and anniversaries, on each profile.' },
  { href: '/notebook', title: 'The Little Ledger', blurb: 'Typed or spoken notes. Review suggestions before anything is saved.' },
  { href: '/surprises', title: 'Little Surprises', blurb: 'Gift ideas, gift history and upcoming occasions.' },
  { href: '/today', title: 'Checking It Twice', blurb: 'Reminders, follow-ups and visit planning.' },
  { href: '/bright', title: 'Making Spirits Bright', blurb: 'Thoughtful gestures and acts of kindness.' },
  { href: '/settings', title: 'The Workshop', blurb: 'Account, privacy, export and data.' },
]

export default function MorePage() {
  return (
    <main>
      <h1>More</h1>
      <p className="muted tagline">Making a list. Making someone&apos;s day.</p>
      <ul className="list card">
        {SECTIONS.map((s) => (
          <li key={s.title}>
            <Link href={s.href}><strong>{s.title}</strong></Link>
            <div className="small muted">{s.blurb}</div>
          </li>
        ))}
      </ul>
      <ul className="list card">
        <li><Link href="/share"><strong>Favorite Things questionnaires</strong></Link><div className="small muted">Share a link or QR code. You review every answer.</div></li>
        <li><Link href="/ask"><strong>Ask</strong></Link><div className="small muted">Search everything you&apos;ve saved in plain words.</div></li>
        <li><Link href="/visits"><strong>Office visits</strong></Link><div className="small muted">Plan a visit day and get a pre-visit summary.</div></li>
      </ul>
      <p className="muted small" style={{ textAlign: 'center', fontStyle: 'italic' }}>Remember the little things that mean the big things.</p>
      <MakersMark />
    </main>
  )
}
