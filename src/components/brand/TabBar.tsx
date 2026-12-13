'use client'
import Link from 'next/link'
import { usePathname } from 'next/navigation'

const TABS = [
  { href: '/today', label: 'Today', match: ['/today', '/visits'] },
  { href: '/nice-list', label: 'Nice List', match: ['/nice-list', '/briefing'] },
  { href: '/notebook', label: 'Ledger', match: ['/notebook'], raised: true },
  { href: '/surprises', label: 'Surprises', match: ['/surprises', '/bright'] },
  { href: '/more', label: 'More', match: ['/more', '/settings', '/share', '/ask'] },
]

export function TabBar() {
  const path = usePathname() ?? ''
  return (
    <nav className="tabbar" aria-label="Main">
      {TABS.map((t) => {
        const active = t.match.some((m) => path === m || path.startsWith(`${m}/`))
        return (
          <Link key={t.href} href={t.href} className={`${t.raised ? 'raised' : ''} ${active ? 'active' : ''}`} aria-current={active ? 'page' : undefined}>
            {t.raised ? <span className="raised-dot" aria-hidden="true">✎</span> : null}
            {t.label}
          </Link>
        )
      })}
    </nav>
  )
}
