import { useEffect, useRef, useState } from 'react'
import { scoreMatch, type Ball } from './match'
import type { LiveScore, ReplayPage, ReplayWindow } from './replay-types'
import { SiteHeader } from './site-header'

const checkpointKey = 'krikbuzz-demo-replay-checkpoint'
export const catchUpProgressKey = 'krikbuzz-tab-catch-up-progress'
export type CatchUp = { seen: number; watched?: Ball[] }
type ReplayRequest = { window?: ReplayWindow; after?: number; through?: number; seen?: number }

function savedReplay(catchUp?: CatchUp): ReplayRequest {
  try {
    const stored = catchUp ? sessionStorage.getItem(catchUpProgressKey) : localStorage.getItem(checkpointKey)
    const saved = JSON.parse(stored ?? 'null')
    if (Number.isSafeInteger(saved?.start) && Number.isSafeInteger(saved?.end) && Number.isSafeInteger(saved?.through) &&
        saved.start > 0 && saved.start <= saved.end && saved.through >= saved.start - 1 && saved.through <= saved.end) {
      return { window: { start: saved.start, end: saved.end }, through: saved.through }
    }
  } catch { /* A fresh replay works without browser storage. */ }
  return catchUp ? { seen: catchUp.seen } : {}
}

function LiveScoreReveal() {
  const [revealed, setRevealed] = useState(false)
  const [score, setScore] = useState<LiveScore>()
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!revealed) return
    const controller = new AbortController()
    let timer: number | undefined
    async function load() {
      try {
        const response = await fetch('/api/matches/demo/live-score', { signal: controller.signal })
        if (!response.ok) throw new Error('Score unavailable')
        const current: LiveScore = await response.json()
        if (controller.signal.aborted) return
        setScore(current)
        setError(false)
      } catch {
        if (!controller.signal.aborted) setError(true)
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(() => void load(), 3000)
      }
    }
    void load()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [revealed])

  function toggle() {
    setScore(undefined)
    setError(false)
    setRevealed(!revealed)
  }

  return <div className="live-score-reveal">
    <button type="button" onClick={toggle} aria-expanded={revealed} aria-controls="revealed-live-score">{revealed ? 'Hide live score' : 'Reveal live score'}</button>
    <div id="revealed-live-score" hidden={!revealed}>
      {revealed && <div className="replay-scorecard live-scorecard" role="group" aria-label="Live score">
        <strong>Live score</strong>
        {score && <><span>{score.innings % 2 === 1 ? 'Mumbai' : 'Bengaluru'} batting</span>
          <p className="replay-score">{score.runs}/{score.wickets} <span>after {score.overs} overs</span></p></>}
        {error ? <p>Score unavailable. Retrying…</p> : !score && <p>Loading live score…</p>}
      </div>}
    </div>
  </div>
}

export function MatchReplay({ catchUp, onExit }: { catchUp?: CatchUp; onExit: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const [page, setPage] = useState<ReplayPage>()
  const [request, setRequest] = useState<ReplayRequest | null>(() => savedReplay(catchUp))
  const [failedRequest, setFailedRequest] = useState<ReplayRequest>()
  const [playing, setPlaying] = useState(false)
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
    if (request.seen !== undefined) params.set('seen', String(request.seen))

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
    if (!catchUp || page || !failedRequest) return
    function retry() {
      setFailedRequest(undefined)
      setRequest(failedRequest ?? null)
    }
    const timer = window.setTimeout(retry, 2500)
    window.addEventListener('online', retry)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', retry)
    }
  }, [catchUp, failedRequest, page])

  useEffect(() => {
    if (!page) return
    try {
      const storage = catchUp ? sessionStorage : localStorage
      storage.setItem(catchUp ? catchUpProgressKey : checkpointKey, JSON.stringify({ ...page.window, through: cursor ?? page.window.start - 1 }))
    } catch { /* Playback can continue without saving its position. */ }
  }, [catchUp, cursor, page])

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
    setFailedRequest(undefined)
    if (latest) {
      setPage(undefined)
      setRequest({})
    } else if (page) setPage({ ...page, balls: [], finished: false })
  }

  const watched = page?.balls ?? catchUp?.watched ?? []
  const innings = watched.at(-1)?.innings
  const current = scoreMatch(watched.filter((ball) => ball.innings === innings))
  const playbackStatus = !page ? catchUp ? 'Waiting to reconnect…' : failedRequest ? 'Replay could not be loaded.' : 'Preparing the replay…'
    : failedRequest ? 'Replay could not be loaded.' : page.finished ? catchUp ? 'You’re caught up to this point.' : 'You’ve reached the end of this replay.'
    : page.balls.length ? `${page.balls.length} ${page.balls.length === 1 ? 'delivery' : 'deliveries'} watched` : 'Ready for the first ball.'

  return <>
    <SiteHeader><button type="button" onClick={onExit}>Go live</button></SiteHeader>
    <main className="page replay-page">
      <section className="replay-intro" aria-labelledby="replay-title">
        <p className="replay-label">{catchUp ? 'Catch up after a disconnect' : 'Spoiler-free replay'}</p>
        <h1 id="replay-title" ref={heading} tabIndex={-1}>Mumbai <span>vs</span> Bengaluru</h1>
        <p>{catchUp ? 'Replay the deliveries you missed. The score updates as you watch.' : 'Start from the first ball or resume where you left off. The score reflects what you’ve watched.'}</p>
      </section>
      <div className="replay-layout">
        <section className="panel replay-controls" aria-labelledby="replay-controls">
          <h2 id="replay-controls">Playback</h2>
          <p role="status">{playbackStatus}</p>
          {innings !== undefined && <div className="replay-scorecard" role="group" aria-label="Replay score">
            <span>{innings % 2 === 1 ? 'Mumbai' : 'Bengaluru'} batting</span>
            <p className="replay-score">{current.runs}/{current.wickets} <span>after {current.overs} overs</span></p>
          </div>}
          {page && <div className="button-row">
            <button className="primary" type="button" disabled={page.finished || Boolean(failedRequest)} onClick={() => setPlaying(!playing)}>{playing ? 'Pause replay' : 'Play replay'}</button>
            <button type="button" disabled={Boolean(request) || page.finished || Boolean(failedRequest)} onClick={nextDelivery}>Next delivery</button>
          </div>}
          {failedRequest && <div className="button-row">
            <button type="button" onClick={() => { setRequest(failedRequest); setFailedRequest(undefined) }}>Retry replay</button>
            {!catchUp && <button type="button" onClick={() => restart(true)}>Start a new replay</button>}
          </div>}
          {page && !failedRequest && !catchUp && <div className="button-row">
            <button type="button" disabled={Boolean(request) || page.balls.length === 0} onClick={() => restart(false)}>Restart replay</button>
            {page.finished && <button type="button" onClick={() => restart(true)}>Start a new replay</button>}
          </div>}
          {catchUp && page?.finished && cursor !== undefined && !failedRequest && <div className="button-row">
            <button type="button" disabled={Boolean(request)} onClick={() => setRequest({ seen: cursor })}>Check for newer deliveries</button>
          </div>}
          <LiveScoreReveal />
        </section>
        <section className="panel replay-feed" aria-labelledby="replay-feed-title">
          <div className="panel-heading"><h2 id="replay-feed-title">Replay deliveries</h2></div>
          {!watched.length && <p className="empty-feed">Deliveries appear here as you watch.</p>}
          <ol className="deliveries" aria-label="Watched deliveries">
            {watched.slice().reverse().map((ball) => <li key={ball.seq} data-seq={ball.seq}>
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
