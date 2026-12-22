import { useEffect, useRef, useState } from 'react'

const sides = ['Mumbai', 'Bengaluru'] as const
type Side = typeof sides[number]
type Scores = Record<Side, number>
type Dismissal = 'early' | 'late' | 'missed'
type DeliveryResult = { runs: 2 | 4 | 6; dismissal?: never } | { runs: 0; dismissal: Dismissal }
const emptyScores: Scores = { Mumbai: 0, Bengaluru: 0 }
const deliveriesPerRound = 6
const contactTime = 1050
const duration = 1750
const storageKey = 'krikbuzz-batting-totals'
const dismissalMessages: Record<Dismissal, string> = {
  early: 'Out! Too early.',
  late: 'Out! Too late.',
  missed: 'Out! Missed the ball.',
}

function savedScores(): Scores {
  try {
    const raw: Partial<Scores> | null = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    const scoreFor = (side: Side) => {
      const value = raw?.[side]
      return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
    }
    return { Mumbai: scoreFor('Mumbai'), Bengaluru: scoreFor('Bengaluru') }
  } catch { return emptyScores }
}

function shotResult(elapsed: number): DeliveryResult {
  if (elapsed >= duration) return { runs: 0, dismissal: 'missed' }
  const timing = elapsed - contactTime
  const error = Math.abs(timing)
  if (error <= 155) return { runs: 6 }
  if (error <= 290) return { runs: 4 }
  if (error <= 450) return { runs: 2 }
  return { runs: 0, dismissal: timing < 0 ? 'early' : 'late' }
}

export function BattingGame({ visible }: { visible: boolean }) {
  const [side, setSide] = useState<Side>('Mumbai')
  const [round, setRound] = useState<Scores>(emptyScores)
  const [totals, setTotals] = useState(savedScores)
  const [balls, setBalls] = useState(0)
  const [phase, setPhase] = useState<'select' | 'ready' | 'bowling' | 'swing' | 'passed' | 'complete'>('select')
  const [last, setLast] = useState('')
  const [shot, setShot] = useState<DeliveryResult>()
  const launchTime = useRef<number | null>(null)
  const timers = useRef<number[]>([])
  const field = useRef<HTMLButtonElement>(null)
  const nextRound = useRef<HTMLButtonElement>(null)
  const opponent = side === 'Mumbai' ? 'Bengaluru' : 'Mumbai'
  const inFlight = phase === 'bowling' || phase === 'swing' || phase === 'passed'

  function clearTimers() {
    timers.current.forEach(window.clearTimeout)
    timers.current = []
    launchTime.current = null
  }

  useEffect(() => () => clearTimers(), [])

  useEffect(() => {
    if (!visible && launchTime.current !== null) {
      clearTimers()
      setPhase('ready')
    }
  }, [visible])

  useEffect(() => {
    try { localStorage.setItem(storageKey, JSON.stringify(totals)) } catch { /* The current game still works. */ }
  }, [totals])

  useEffect(() => {
    if (!visible) return
    if (phase === 'ready' && balls === 0) field.current?.focus({ preventScroll: true })
    if (phase === 'complete') nextRound.current?.focus({ preventScroll: true })
  }, [balls, phase, visible])

  function start() {
    setRound(emptyScores)
    setBalls(0)
    setLast('')
    setShot(undefined)
    setPhase('ready')
  }

  function finishDelivery(delivery: DeliveryResult) {
    if (launchTime.current === null) return
    clearTimers()
    const { runs, dismissal } = delivery
    const opponentRuns = [0, 1, 1, 2, 4, 6][Math.floor(Math.random() * 6)]
    const next: Scores = { ...round, [side]: round[side] + runs, [opponent]: round[opponent] + opponentRuns }
    setRound(next)
    setBalls(balls + 1)
    setLast(`You scored ${runs}. ${opponent} scored ${opponentRuns}.`)
    setShot(delivery)
    if (dismissal || balls + 1 === deliveriesPerRound) {
      setTotals((previous) => ({ Mumbai: previous.Mumbai + next.Mumbai, Bengaluru: previous.Bengaluru + next.Bengaluru }))
      setPhase('complete')
    } else setPhase('ready')
  }

  function play() {
    const started = launchTime.current
    if (started !== null) {
      finishDelivery(shotResult(performance.now() - started))
      return
    }
    if (phase !== 'ready') return
    launchTime.current = performance.now()
    setShot(undefined)
    setPhase('bowling')
    timers.current = [
      window.setTimeout(() => setPhase('swing'), contactTime - 150),
      window.setTimeout(() => setPhase('passed'), contactTime + 155),
      window.setTimeout(() => finishDelivery({ runs: 0, dismissal: 'missed' }), duration),
    ]
  }

  const dismissal = shot?.dismissal
  const result = round[side] === round[opponent] ? 'Over tied.' : round[side] > round[opponent] ? `${side} wins the over.` : `${opponent} wins the over.`
  const finalMessage = dismissal ? dismissalMessages[dismissal] : result
  const status = phase === 'complete' ? finalMessage : phase === 'swing' ? 'Swing now!'
    : phase === 'bowling' ? 'Ball approaching…' : phase === 'passed' ? 'Ball past the crease…' : last

  return <section className="activity-section batting-game" id="match-play" tabIndex={-1} aria-labelledby="batting-title">
    <div className="activity-heading"><h2 id="batting-title">Batting challenge</h2><span className="prediction-over">{balls}/{deliveriesPerRound} balls</span></div>
    <p>Bat up to six balls. Swing too early, too late, or miss and you’re out. Earned runs count toward both team totals.</p>
    <div className="game-stage" data-phase={phase} data-out={phase === 'complete' && dismissal ? true : undefined}>
      <div className="game-art" aria-hidden="true">
        <span className="game-far-wicket" />
        <span className="game-crease" />
        <span className="game-stumps" />
        <span key={`bat-${balls}`} className={`game-bat${shot && shot.dismissal !== 'missed' ? ' game-bat-hit' : ''}`} />
        {inFlight && <span className="game-delivery" />}
        {shot?.runs ? <span key={`shot-${balls}`} className="game-shot" /> : null}
      </div>
      <div className="game-message" id="batting-feedback" role="status">
        {status && <span>{status}</span>}
      </div>
      {phase === 'select' ? <div className="game-menu">
        <fieldset className="game-teams">
          <legend>Choose your team</legend>
          {sides.map((team) => <label key={team}><input type="radio" name="batting-side" checked={side === team} onChange={() => setSide(team)} /> {team}</label>)}
        </fieldset>
        <button className="primary" type="button" onClick={start}>Start batting</button>
      </div> : phase === 'complete' ? <div className="game-menu">
        <button ref={nextRound} className="primary" type="button" aria-describedby={dismissal ? 'batting-feedback' : undefined} onClick={() => setPhase('select')}>{dismissal ? 'Play again' : 'Play another over'}</button>
      </div> : <button ref={field} className="game-field" type="button" aria-label={inFlight ? 'Swing' : 'Face next ball'} onClick={play}>
        <span>{inFlight ? 'Tap to swing' : 'Face next ball'}</span>
      </button>}
      <div className="game-scores" role="group" aria-label="Team scores">
        {sides.map((team) => <div key={team} className={team === side ? 'game-own-team' : undefined}>
          <strong>{team}</strong><b>{round[team]}</b><small>Total {totals[team]}</small>
        </div>)}
      </div>
    </div>
  </section>
}
