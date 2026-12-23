import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'

export const activitySections = [
  { id: 'match-predictions', label: 'Predict' },
  { id: 'match-ask', label: 'Ask' },
  { id: 'match-chat', label: 'Chat' },
] as const

export type ActivitySection = typeof activitySections[number]['id']

export function MatchActivity({ active, batting, score, overs, onNavigate, onDismiss, children }: {
  active?: ActivitySection
  batting: string
  score?: string
  overs: string
  onNavigate: (section: ActivitySection) => void
  onDismiss: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const open = active !== undefined

  useLayoutEffect(() => {
    const modal = dialog.current
    if (!modal) return
    if (active) {
      if (!modal.open) modal.showModal()
      document.getElementById(active)?.focus({ preventScroll: true })
      body.current?.scrollTo(0, 0)
    } else if (modal.open) modal.close()
  }, [active])

  useEffect(() => {
    const modal = dialog.current
    const viewport = window.visualViewport
    if (!open || !modal || !viewport) return
    const fitViewport = () => {
      const unzoomed = viewport.scale === 1
      modal.style.setProperty('--activity-top', unzoomed ? `${Math.max(0, viewport.offsetTop)}px` : '0px')
      modal.style.setProperty('--activity-height', unzoomed ? `${viewport.height}px` : '100dvh')
    }
    fitViewport()
    viewport.addEventListener('resize', fitViewport)
    viewport.addEventListener('scroll', fitViewport)
    return () => {
      viewport.removeEventListener('resize', fitViewport)
      viewport.removeEventListener('scroll', fitViewport)
      modal.style.removeProperty('--activity-top')
      modal.style.removeProperty('--activity-height')
    }
  }, [open])

  return <dialog ref={dialog} className="activity-overlay" aria-label="Match activity" onCancel={(event) => {
    event.preventDefault()
    onDismiss()
  }} onClick={(event) => { if (event.target === event.currentTarget) onDismiss() }}>
    <div className="activity-overlay-header">
      <div className="activity-live-score" role="group" aria-label="Live score">
        {score ? <><span>{batting} batting</span><strong>{score}</strong><span>{overs} overs</span></>
          : <span>Waiting for the score…</span>}
      </div>
      <button type="button" className="activity-close" aria-label="Close match activity" onClick={onDismiss}>×</button>
    </div>
    <nav className="activity-overlay-nav" aria-label="Activity panels">
      {activitySections.map(({ id, label }) => <a key={id} href={`#${id}`} aria-current={active === id ? 'location' : undefined} onClick={(event) => {
        if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
          event.preventDefault()
          onNavigate(id)
        }
      }}>{label}</a>)}
    </nav>
    <div ref={body} className="activity-overlay-body">{children}</div>
  </dialog>
}
