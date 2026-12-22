import { useEffect, useRef, useState } from 'react'
import { scoreMatch } from './match'
import type { ReplayPage, ReplayWindow } from './replay-types'
import { SiteHeader } from './site-header'

const checkpointKey = 'krikbuzz-demo-replay-checkpoint'
type ReplayRequest = { window?: ReplayWindow; after?: number; through?: number }

function savedReplay(): ReplayRequest {
  try {
    const saved = JSON.parse(localStorage.getItem(checkpointKey) ?? 'null')
    if (Number.isSafeInteger(saved?.start) && Number.isSafeInteger(saved?.end) && Number.isSafeInteger(saved?.through) &&
        saved.start > 0 && saved.start <= saved.end && saved.through >= saved.start - 1 && saved.through <= saved.end) {
      return { window: { start: saved.start, end: saved.end }, through: saved.through }
    }
  } catch { /* A fresh replay works without browser storage. */ }
  return {}
}

export function MatchReplay({ onExit }: { onExit: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [page, setPage] = useState<ReplayPage>()
  const [request, setRequest] = useState<ReplayRequest | null>(savedReplay)
  const [failedRequest, setFailedRequest] = useState<ReplayRequest>()
  const [playing, setPlaying] = useState(false)
  const [showScore, setShowScore] = useState(false)
  const cursor = page?.balls.at(-1)?.seq

  useEffect(() => { heading.current?.focus() }, [])

  useEffect(() => {
    function pauseWhenHidden() {
      if (document.hidden) setPlaying(false)
    }
    document.addEventListener('visibilitychange', pauseWhenHidden)
    return () => document.removeEventListener('visibilitychange', pauseWhenHidden)
  }, [])

  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const params = new URLSearchParams()
    if (request.window) {
      params.set('start', String(request.window.start))
      params.set('end', String(request.window.end))
    }
    if (request.after !== undefined) params.set('after', String(request.after))
    if (request.through !== undefined) params.set('through', String(request.through))

    async function load() {
      try {
        const response = await fetch(`/api/matches/demo/replay?${params}`, { signal: controller.signal })
        if (!response.ok) throw new Error('Replay unavailable')
        const next: ReplayPage = await response.json()
        if (controller.signal.aborted) return
        setPage((previous) => request?.after !== undefined && previous ? { ...next, balls: [...previous.balls, ...next.balls] } : next)
        setRequest(null)
        setFailedRequest(undefined)
        if (next.finished) setPlaying(false)
      } catch {
        if (controller.signal.aborted) return
        setFailedRequest(request ?? undefined)
        setRequest(null)
        setPlaying(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [request])

  useEffect(() => {
    if (!page) return
    try {
      localStorage.setItem(checkpointKey, JSON.stringify({ ...page.window, through: cursor ?? page.window.start - 1 }))
    } catch { /* Playback can continue without saving its position. */ }
  }, [cursor, page])

  useEffect(() => {
    if (!page || !playing || request || page.finished) return
    const after = cursor ?? page.window.start - 1
    const timer = window.setTimeout(() => setRequest({ window: page.window, after, through: after + 1 }), 1600)
    return () => window.clearTimeout(timer)
  }, [cursor, page, playing, request])

  function nextDelivery() {
    if (!page || request || page.finished) return
    const after = cursor ?? page.window.start - 1
    setRequest({ window: page.window, after, through: after + 1 })
  }

  function restart(latest: boolean) {
    setPlaying(false)
    setShowScore(false)
    setFailedRequest(undefined)
    if (latest) {
      setPage(undefined)
      setRequest({})
    } else if (page) setPage({ ...page, balls: [], finished: false })
  }

  const innings = page?.balls.at(-1)?.innings
  const current = scoreMatch(page?.balls.filter((ball) => ball.innings === innings) ?? [])

  return <>
    <SiteHeader><button type="button" onClick={onExit}>Show live match</button></SiteHeader>
    <main className="page replay-page">
      <section className="replay-intro" aria-labelledby="replay-title">
        <p className="replay-label">Spoiler-free replay</p>
        <h1 id="replay-title" ref={heading} tabIndex={-1}>Mumbai <span>vs</span> Bengaluru</h1>
        <p>Start from the first ball or resume where you left off. Live scores and match activity stay hidden while you catch up.</p>
      </section>
      <div className="replay-layout">
        <section className="panel replay-controls" aria-labelledby="replay-controls">
          <h2 id="replay-controls">Playback</h2>
          <p role="status">{failedRequest ? 'Replay could not be loaded.' : !page ? 'Preparing the replay…' : page.finished ? 'You’ve reached the end of this replay.' : page.balls.length ? `${page.balls.length} ${page.balls.length === 1 ? 'delivery' : 'deliveries'} watched` : 'Ready for the first ball.'}</p>
          {page && <div className="button-row">
            <button className="primary" type="button" disabled={page.finished || Boolean(failedRequest)} onClick={() => setPlaying(!playing)}>{playing ? 'Pause replay' : 'Play replay'}</button>
            <button type="button" disabled={Boolean(request) || page.finished || Boolean(failedRequest)} onClick={nextDelivery}>Next delivery</button>
          </div>}
          {failedRequest && <div className="button-row">
            <button type="button" onClick={() => { setRequest(failedRequest); setFailedRequest(undefined) }}>Retry replay</button>
            <button type="button" onClick={() => restart(true)}>Start a new replay</button>
          </div>}
          {page && !failedRequest && <div className="button-row">
            <button type="button" disabled={Boolean(request) || page.balls.length === 0} onClick={() => restart(false)}>Restart replay</button>
            {page.finished && <button type="button" onClick={() => restart(true)}>Start a new replay</button>}
          </div>}
          {innings !== undefined && <label className="replay-score-choice">
            <input type="checkbox" checked={showScore} onChange={(event) => setShowScore(event.target.checked)} /> Show score at this delivery
          </label>}
          {showScore && innings !== undefined && <p className="replay-score" aria-label="Score at this delivery">{current.runs}/{current.wickets} <span>after {current.overs} overs</span></p>}
        </section>
        <section className="panel replay-feed" aria-labelledby="replay-feed-title">
          <div className="panel-heading"><h2 id="replay-feed-title">Replay deliveries</h2></div>
          {!page?.balls.length && <p className="empty-feed">Deliveries appear here as you watch.</p>}
          <ol className="deliveries" aria-label="Watched deliveries">
            {page?.balls.slice().reverse().map((ball) => <li key={ball.seq} data-seq={ball.seq}>
              <span className="delivery-number">{ball.innings % 2 === 1 ? 'MUM' : 'BLR'}</span>
              <span className={`ball-chip ${ball.wicket ? 'wicket' : ball.runs >= 4 ? 'boundary' : ''}`}>{ball.label}</span>
              <div className="delivery-copy"><p>{ball.batter && !ball.commentary.startsWith(`${ball.batter} `) && <strong>{ball.batter} · </strong>}{ball.commentary}</p></div>
            </li>)}
          </ol>
        </section>
      </div>
    </main>
  </>
}
