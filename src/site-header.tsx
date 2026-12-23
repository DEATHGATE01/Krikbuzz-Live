import type { ReactNode } from 'react'

export function SiteHeader({ children }: { children: ReactNode }) {
  return <header className="site-header">
    <div className="header-inner">
      <span className="brand"><span className="brand-mark" aria-hidden="true">K</span> Krikbuzz<span>Live</span></span>
      {children}
    </div>
  </header>
}
