// "A Simply Nikki Creation" with a discreet golden mustard-seed maker's mark.
export function MustardSeed({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false" style={{ verticalAlign: '-2px' }}>
      <path d="M8 9.2c0-2.6 1.4-4.6 3.8-5.4-.3 2.4-1.7 4-3.8 5.4z" fill="#B79A5D" opacity="0.75" />
      <circle cx="7.2" cy="11" r="3.2" fill="#B79A5D" />
      <circle cx="6.2" cy="10" r="0.9" fill="#F7F0E3" opacity="0.55" />
    </svg>
  )
}

/** Tiny, centered footer shown on every public and signed-in page. */
export function SiteFooter({ className }: { className?: string }) {
  return (
    <footer className={`site-footer${className ? ` ${className}` : ''}`}>
      <MustardSeed size={11} /> <span>A Simply Nikki Creation</span>
    </footer>
  )
}

