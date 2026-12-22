import { StrictMode, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource/space-grotesk/latin-700.css'
import '@fontsource/source-sans-3/latin-400.css'
import '@fontsource/source-sans-3/latin-600.css'
import '@fontsource/source-sans-3/latin-700.css'
import { initialDeliveryCount, previewBalls, scoreMatch, type Ball, type CommentaryEvent } from './match'
import { AccountControls, type AuthMode, type User } from './account'
import { Predictions } from './predictions'
import { WatchRoomChat } from './watch-room'
import { watchInviteFromHash } from './watch-room-types'
import { AskMatch } from './ask-panel'
import { BattingGame } from './batting-game'
import { MatchCrowd } from './crowd'
import { catchUpProgressKey, MatchReplay, type CatchUp } from './match-replay'
import { SiteHeader } from './site-header'
import { mergeChatMessages, type ChatEvent, type ChatMessage } from './chat-types'
import './style.css'

function MatchPreview() {
  const [deliveryCount, setDeliveryCount] = useState(initialDeliveryCount)
  const [heldCount, setHeldCount] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [notice, setNotice] = useState('')

  const connected = heldCount === null
  const finished = deliveryCount === previewBalls.length
  const visibleCount = heldCount ?? deliveryCount

  useEffect(() => {
    if (!playing || finished) return

    const timer = window.setInterval(() => {
      setDeliveryCount((count) => Math.min(count + 1, previewBalls.length))
    }, 2000)
    return () => window.clearInterval(timer)
  }, [playing, finished])

  function toggleConnection() {
    if (connected) {
      setHeldCount(deliveryCount)
      setNotice('Connection paused. The score is held at the last received ball.')
      return
    }

    const missed = deliveryCount - heldCount
    setHeldCount(null)
    setNotice(missed === 1 ? 'Caught up on 1 delivery.' : `Caught up on ${missed} deliveries.`)
  }

  function resetPreview() {
    setDeliveryCount(initialDeliveryCount)
    setHeldCount(null)
    setPlaying(false)
    setNotice('Preview reset.')
  }

  return <MatchCentre balls={previewBalls.slice(0, visibleCount)} connected={connected} status={connected ? 'Preview connected' : 'Preview offline'}>
    <aside className="controls panel" aria-labelledby="controls-title">
      <h2 id="controls-title">Preview controls</h2>
      <p>Play sample deliveries or pause the connection to see how the scoreboard catches up.</p>
      <div className="button-row">
        <button className="primary" disabled={finished} onClick={() => setPlaying(!playing)}>{playing && !finished ? 'Pause playback' : 'Play preview'}</button>
        <button disabled={finished} onClick={() => setDeliveryCount((count) => Math.min(count + 1, previewBalls.length))}>Next ball</button>
      </div>
      <div className="button-row">
        <button onClick={toggleConnection}>{connected ? 'Go offline' : 'Reconnect'}</button>
        <button onClick={resetPreview}>Reset</button>
      </div>
      <p className="notice" role="status">{finished && connected ? 'End of sample deliveries. Reset to play again.' : notice}</p>
    </aside>
  </MatchCentre>
}

type Match = { id: string; home: string; away: string }

const matchSections = [
  { id: 'match-feed', label: 'Ball by ball' },
  { id: 'match-predictions', label: 'Predict' },
  { id: 'match-ask', label: 'Ask' },
  { id: 'match-chat', label: 'Chat' },
  { id: 'match-play', label: 'Play' },
] as const

type MatchSection = typeof matchSections[number]['id']

function matchSectionFromHash() {
  if (watchInviteFromHash(window.location.hash)) return 'match-chat'
  return matchSections.find(({ id }) => window.location.hash === `#${id}`)?.id
}

function focusMatchSection(section: MatchSection) {
  const target = document.getElementById(section)
  if (!target) return
  target.focus({ preventScroll: true })
  const { top } = target.getBoundingClientRect()
  if (section === 'match-play' || window.matchMedia('(max-width: 730px)').matches || top < 70 || top > window.innerHeight - 110) {
    target.scrollIntoView({ block: 'start' })
  }
}

function LiveMatch({ onReplay, onCatchUp }: { onReplay: () => void; onCatchUp: (seen: Ball[]) => void }) {
  const [match, setMatch] = useState<Match>()
  const [balls, setBalls] = useState<Ball[]>([])
  const [status, setStatus] = useState('Connecting…')
  const [connected, setConnected] = useState(false)
  const [authMode, setAuthMode] = useState<AuthMode | null>(null)
  const authTrigger = useRef<HTMLButtonElement>(null)
  const [viewer, setViewer] = useState<User | null>(null)
  const [liveMessages, setLiveMessages] = useState<ChatMessage[]>([])
  const [section, setSection] = useState(matchSectionFromHash)
  const watchedBalls = useRef<Ball[]>([])
  const activeActivity = !section || section === 'match-feed' ? 'match-predictions' : section

  useLayoutEffect(() => {
    if (!document.hidden && section !== 'match-play') watchedBalls.current = balls
  }, [balls, section])

  useEffect(() => {
    const updateSection = () => setSection(matchSectionFromHash())
    window.addEventListener('hashchange', updateSection)
    window.addEventListener('popstate', updateSection)
    return () => {
      window.removeEventListener('hashchange', updateSection)
      window.removeEventListener('popstate', updateSection)
    }
  }, [])

  useEffect(() => {
    if (section) focusMatchSection(section)
  }, [section])

  useEffect(() => {
    const requests = new AbortController()
    let socket: WebSocket | undefined
    let retry: number | undefined
    let cursor = 0
    let wasLive = false
    let catchingUp = false
    let selectedMatch: Match

    function catchUpIfWatched() {
      if (requests.signal.aborted || !wasLive || !watchedBalls.current.length) return false
      if (!catchingUp) {
        catchingUp = true
        onCatchUp(watchedBalls.current)
      }
      return true
    }

    function subscribe() {
      const url = new URL('/ws', window.location.href)
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      url.search = new URLSearchParams({ matchId: selectedMatch.id, since: String(cursor), chat: '1', commentary: '1' }).toString()
      const connection = new WebSocket(url)
      socket = connection
      connection.onopen = () => {
        if (requests.signal.aborted) return
        wasLive = true
        setConnected(true)
        setStatus('Live')
      }
      connection.onmessage = (event) => {
        if (requests.signal.aborted || catchingUp) return
        const update = JSON.parse(event.data) as Ball | ChatEvent | CommentaryEvent
        if (update.type === 'chat') {
          setLiveMessages((messages) => mergeChatMessages(messages, [update.message]))
          return
        }
        if (update.type === 'commentary') {
          setBalls((previous) => previous.map((ball) => ball.seq === update.seq && ball.innings === update.innings
            ? { ...ball, aiCommentary: update.text, commentaryPending: false }
            : ball))
          return
        }
        const ball = update
        if (ball.type !== 'ball' || ball.seq <= cursor) return
        if (ball.seq !== cursor + 1) {
          connection.close()
          return
        }
        cursor = ball.seq
        setBalls((previous) => previous.at(-1)?.innings === ball.innings ? [...previous, ball] : [ball])
      }
      connection.onclose = () => {
        if (requests.signal.aborted) return
        if (catchUpIfWatched()) return
        setConnected(false)
        setStatus('Reconnecting…')
        retry = window.setTimeout(subscribe, 1000)
      }
    }

    async function loadMatch() {
      try {
        const listResponse = await fetch('/api/matches', { signal: requests.signal })
        if (!listResponse.ok) throw new Error('Unable to load matches')
        const { matches }: { matches: Match[] } = await listResponse.json()
        const demo = matches.find((item) => item.id === 'demo')
        if (!demo) throw new Error('Demo match unavailable')
        const historyResponse = await fetch(`/api/matches/${demo.id}/balls?since=0`, { signal: requests.signal })
        if (!historyResponse.ok) throw new Error('Unable to load deliveries')
        const history: { balls: Ball[] } = await historyResponse.json()
        if (requests.signal.aborted) return
        const latest = history.balls.at(-1)
        selectedMatch = demo
        cursor = latest?.seq ?? 0
        setMatch(demo)
        setBalls(history.balls.filter((ball) => ball.innings === latest?.innings))
        subscribe()
      } catch {
        if (requests.signal.aborted) return
        setStatus('Match unavailable. Retrying…')
        retry = window.setTimeout(() => void loadMatch(), 3000)
      }
    }

    window.addEventListener('offline', catchUpIfWatched)
    void loadMatch()
    return () => {
      requests.abort()
      window.removeEventListener('offline', catchUpIfWatched)
      window.clearTimeout(retry)
      socket?.close()
    }
  }, [onCatchUp])

  const score = scoreMatch(balls)
  const latest = score.timeline.at(-1)
  const predictionRevision = `${viewer?.id}:${connected}:${latest?.innings}:${latest?.over}:${Math.floor(score.legalBalls / 6)}:${score.wickets === 10}`

  function openAuth(mode: AuthMode, trigger: HTMLButtonElement) {
    authTrigger.current = trigger
    setAuthMode(mode)
  }

  function dismissAuth() {
    setAuthMode(null)
    authTrigger.current?.focus({ preventScroll: true })
  }

  function navigateTo(id: MatchSection) {
    if (matchSectionFromHash() !== id) window.history.pushState(null, '', `#${id}`)
    if (section === id) focusMatchSection(id)
    else setSection(id)
  }

  return <MatchCentre match={match} balls={balls} connected={connected} status={status} section={section ?? 'match-feed'} onNavigate={navigateTo} onReplay={onReplay} crowd={
    <MatchCrowd matchId={match?.id ?? 'demo'} signedIn={viewer !== null} onLogin={(trigger) => openAuth('login', trigger)} />
  } header={
    <AccountControls mode={authMode} onOpen={openAuth} onModeChange={setAuthMode} onDismiss={dismissAuth} onSessionChange={setViewer} />
  }>
    <aside className="match-sidebar" aria-label="Match activity">
      <div hidden={activeActivity !== 'match-predictions'}>
        <Predictions matchId={match?.id ?? 'demo'} revision={predictionRevision} viewerId={viewer?.id} onLogin={(trigger) => openAuth('login', trigger)} />
      </div>
      <div hidden={activeActivity !== 'match-ask'}><AskMatch matchId={match?.id ?? 'demo'} /></div>
      <div hidden={activeActivity !== 'match-chat'}>
        <WatchRoomChat key={viewer?.id ?? 'guest'} matchId={match?.id ?? 'demo'} viewerId={viewer?.id} visible={activeActivity === 'match-chat'} connected={connected} liveMessages={liveMessages} onLogin={(trigger) => openAuth('login', trigger)} />
      </div>
      <div hidden={activeActivity !== 'match-play'}><BattingGame visible={activeActivity === 'match-play'} /></div>
    </aside>
  </MatchCentre>
}

function MatchCentre({ match, balls, connected, status, section, onNavigate, onReplay, crowd, header, children }: {
  match?: Match
  balls: Ball[]
  connected: boolean
  status: string
  section?: MatchSection
  onNavigate?: (id: MatchSection) => void
  onReplay?: () => void
  crowd?: ReactNode
  header?: ReactNode
  children?: ReactNode
}) {
  const score = scoreMatch(balls)
  const innings = balls.at(-1)?.innings ?? 1
  const home = match?.home ?? 'Mumbai'
  const away = match?.away ?? 'Bengaluru'
  const batting = innings % 2 === 1 ? home : away
  const currentOver = score.timeline.at(-1)?.over
  const overDeliveries = score.timeline.filter((ball) => ball.over === currentOver)
  const gameActive = section === 'match-play'
  const chatActive = section === 'match-chat'
  const matchPage = useRef<HTMLElement>(null)

  useEffect(() => {
    const page = matchPage.current
    const viewport = window.visualViewport
    if (!chatActive || !page || !viewport) return

    const fitChatViewport = () => {
      const unzoomed = viewport.scale === 1
      page.style.setProperty('--chat-viewport-top', unzoomed ? `${Math.max(0, viewport.offsetTop)}px` : '0px')
      page.style.setProperty('--chat-viewport-height', unzoomed ? `${viewport.height}px` : '100dvh')
    }

    fitChatViewport()
    viewport.addEventListener('resize', fitChatViewport)
    viewport.addEventListener('scroll', fitChatViewport)
    return () => {
      viewport.removeEventListener('resize', fitChatViewport)
      viewport.removeEventListener('scroll', fitChatViewport)
      page.style.removeProperty('--chat-viewport-top')
      page.style.removeProperty('--chat-viewport-height')
    }
  }, [chatActive])

  return (
    <>
      <SiteHeader>{header ?? <a className="preview-label" href="/">Live match</a>}</SiteHeader>

      <main ref={matchPage} className={`page${chatActive ? ' match-with-chat' : ''}`}>
        <section className="scoreboard" aria-labelledby="scoreboard-title" hidden={gameActive}>
          <div className="match-heading">
            <div>
              <p className="match-format">T20 demo match</p>
              <h1>{home} <span>vs</span> {away}</h1>
            </div>
            <div className="match-heading-actions">
              <p className={`status ${connected ? '' : 'offline'}`} role="status">
                <span className="status-dot" aria-hidden="true" />
                {status}
              </p>
              {onReplay && <button id="open-spoiler-replay" className="spoiler-toggle" type="button" onClick={onReplay}>Spoiler-free replay</button>}
            </div>
          </div>
          <div className="board-main">
            <h2 id="scoreboard-title">Scoreboard</h2>
            <div className="batting">{batting} batting <small>Innings {innings % 2 === 0 ? 2 : 1}</small></div>
            <p className="score" aria-label={`${batting} score ${score.runs} for ${score.wickets}`}>{score.runs}<span>/{score.wickets}</span></p>
            <dl className="score-metrics">
              <div><dt>Overs</dt><dd>{score.overs} <span>/ 20</span></dd></div>
              <div><dt>Run rate</dt><dd>{score.runRate}</dd></div>
            </dl>
          </div>
          <div className="board-over">
            <h3>Over {(currentOver ?? 0) + 1}</h3>
            <ol aria-label="Deliveries in this over">
              {overDeliveries.map((ball) => (
                <li key={ball.seq} className={`ball-chip ${ball.wicket ? 'wicket' : ball.runs >= 4 ? 'boundary' : ''}`} title={ball.commentary}>{ball.label}</li>
              ))}
            </ol>
          </div>
        </section>

        {!gameActive && crowd}
        {section && <div className="match-toolbar">
          <nav className="match-nav" aria-label="Match sections">
            {matchSections.map(({ id, label }) => <a key={id} href={`#${id}`} aria-current={section === id ? 'location' : undefined} onClick={(event) => {
              if (onNavigate && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
                event.preventDefault()
                onNavigate(id)
              }
            }}>{label}</a>)}
          </nav>
          {chatActive && <div className="chat-score-strip" role="group" aria-label="Live score while chatting">
            {balls.length > 0 ? <>
              <span>{batting} batting</span>
              <strong>{score.runs}/{score.wickets}</strong>
              <span>{score.overs} overs</span>
            </> : <span>Waiting for the score…</span>}
          </div>}
        </div>}

        <div className={`columns ${children ? '' : 'single-column'}${gameActive ? ' game-columns' : ''}`}>
          <section className="feed panel" id="match-feed" tabIndex={-1} aria-labelledby="feed-title">
            <div className="panel-heading">
              <h2 id="feed-title">Ball by ball</h2>
              <span>Latest first</span>
            </div>
            {balls.length === 0 && <p className="empty-feed">Waiting for the first delivery.</p>}
            <ol className={`deliveries${section ? ' live-deliveries' : ''}`} aria-label="Delivery history" tabIndex={section && balls.length > 0 ? 0 : undefined}>
              {score.timeline.slice().reverse().map((ball, index) => (
                <li key={ball.seq} data-seq={ball.seq} className={index === 0 ? 'latest-delivery' : undefined}>
                  <span className="delivery-number">{ball.delivery}</span>
                  <span className={`ball-chip ${ball.wicket ? 'wicket' : ball.runs >= 4 ? 'boundary' : ''}`} aria-hidden="true">{ball.label}</span>
                  <div className="delivery-copy">
                    <p>{ball.batter && <span className="delivery-batter">{ball.batter} · </span>}{ball.commentary}</p>
                    {ball.aiCommentary ? <p className="delivery-ai"><strong>AI commentary</strong> {ball.aiCommentary}</p>
                      : ball.commentaryPending && <p className="delivery-ai">AI commentary pending</p>}
                  </div>
                </li>
              ))}
            </ol>
          </section>

          {children}
        </div>
      </main>
    </>
  )
}

const replayPreference = 'krikbuzz-spoiler-free'
const catchUpKey = 'krikbuzz-tab-catch-up'

function storedReplayMode() {
  try { return localStorage.getItem(replayPreference) === '1' }
  catch { return false }
}

function storedCatchUp(): CatchUp | undefined {
  try {
    const seen = Number(sessionStorage.getItem(catchUpKey))
    if (Number.isSafeInteger(seen) && seen > 0) return { seen }
  } catch { /* The current tab can catch up without storage. */ }
}

function App() {
  const [replay, setReplay] = useState(() => new URLSearchParams(window.location.search).get('replay') === '1' || storedReplayMode())
  const [catchUp, setCatchUp] = useState(storedCatchUp)
  const restoringLiveFocus = useRef(false)

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === replayPreference && event.newValue === '1') setReplay(true)
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  useEffect(() => {
    const url = new URL(window.location.href)
    if (replay) {
      url.searchParams.set('replay', '1')
      if (!watchInviteFromHash(url.hash)) url.hash = ''
    } else url.searchParams.delete('replay')
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, '', url)
    try {
      if (replay) localStorage.setItem(replayPreference, '1')
      else localStorage.removeItem(replayPreference)
    } catch { /* The current tab can still switch modes. */ }
  }, [replay])

  useEffect(() => {
    if (!replay && !catchUp && restoringLiveFocus.current) {
      restoringLiveFocus.current = false
      document.getElementById('open-spoiler-replay')?.focus()
    }
  }, [replay, catchUp])

  const startCatchUp = useCallback((watched: Ball[]) => {
    const seen = watched.at(-1)?.seq
    if (seen === undefined) return
    try {
      sessionStorage.removeItem(catchUpProgressKey)
      sessionStorage.setItem(catchUpKey, String(seen))
    } catch { /* The current tab can catch up without storage. */ }
    setCatchUp({ seen, watched })
  }, [])

  function showLive() {
    restoringLiveFocus.current = true
    try {
      sessionStorage.removeItem(catchUpKey)
      sessionStorage.removeItem(catchUpProgressKey)
    } catch { /* The current tab can still return to live. */ }
    setCatchUp(undefined)
    setReplay(false)
  }

  return replay || catchUp ? <MatchReplay catchUp={catchUp} onExit={showLive} />
    : <LiveMatch onReplay={() => setReplay(true)} onCatchUp={startCatchUp} />
}

const preview = new URLSearchParams(window.location.search).has('preview')
createRoot(document.getElementById('root')!).render(<StrictMode>{preview ? <MatchPreview /> : <App />}</StrictMode>)
