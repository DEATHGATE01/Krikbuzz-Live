import { useEffect, useRef, useState } from 'react'

const sides = ['Mumbai', 'Bengaluru'] as const
type Side = typeof sides[number]
type Scores = Record<Side, number>
const emptyScores: Scores = { Mumbai: 0, Bengaluru: 0 }
const deliveriesPerRound = 6
const contactTime = 1050
const duration = 1750
const storageKey = 'krikbuzz-batting-totals'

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

function shotRuns(elapsed: number) {
  const error = Math.abs(elapsed - contactTime)
  if (error <= 155) return 6
  if (error <= 290) return 4
  if (error <= 450) return 2
  return 0
}

export function BattingGame({ visible }: { visible: boolean }) {
  const [side, setSide] = useState<Side>('Mumbai')
  const [round, setRound] = useState<Scores>(emptyScores)
  const [totals, setTotals] = useState(savedScores)
  const [balls, setBalls] = useState(0)
  const [phase, setPhase] = useState<'select' | 'ready' | 'bowling' | 'swing' | 'passed' | 'complete'>('select')
  const [last, setLast] = useState('')
  const launchTime = useRef<number | null>(null)
  const timers = useRef<number[]>([])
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

  function start() {
    setRound(emptyScores)
    setBalls(0)
    setLast('')
    setPhase('ready')
  }

  function finishDelivery(runs: number) {
    if (launchTime.current === null) return
    clearTimers()
    const opponentRuns = [0, 1, 1, 2, 4, 6][Math.floor(Math.random() * 6)]
    const next: Scores = { ...round, [side]: round[side] + runs, [opponent]: round[opponent] + opponentRuns }
    setRound(next)
    setBalls(balls + 1)
    setLast(`You scored ${runs}. ${opponent} scored ${opponentRuns}.`)
    if (balls + 1 === deliveriesPerRound) {
      setTotals((previous) => ({ Mumbai: previous.Mumbai + next.Mumbai, Bengaluru: previous.Bengaluru + next.Bengaluru }))
      setPhase('complete')
    } else setPhase('ready')
  }

  function play() {
    const started = launchTime.current
    if (started !== null) {
      finishDelivery(shotRuns(performance.now() - started))
      return
    }
    launchTime.current = performance.now()
    setPhase('bowling')
    timers.current = [
      window.setTimeout(() => setPhase('swing'), contactTime - 150),
      window.setTimeout(() => setPhase('passed'), contactTime + 155),
      window.setTimeout(() => finishDelivery(0), duration),
    ]
  }

  const result = round[side] === round[opponent] ? 'Over tied.' : round[side] > round[opponent] ? `${side} wins the over.` : `${opponent} wins the over.`
  const status = phase === 'complete' ? result : phase === 'swing' ? 'Swing now!'
    : phase === 'bowling' ? 'Ball approaching…' : phase === 'passed' ? 'Ball past the crease…' : last

  return <section className="activity-section batting-game" id="match-play" tabIndex={-1} aria-labelledby="batting-title">
    <div className="activity-heading"><h2 id="batting-title">Batting challenge</h2><span className="prediction-over">{balls}/{deliveriesPerRound} balls</span></div>
    <p>Bat for one over. Swing as the ball reaches the crease. Both teams’ runs count toward their totals after each completed over on this device.</p>
    <div className="game-scores">
      {sides.map((team) => <div key={team}><strong>{team}</strong><b>{round[team]}</b><small>Total {totals[team]}</small></div>)}
    </div>
    {phase === 'select' ? <fieldset className="game-teams">
      <legend>Choose your team</legend>
      {sides.map((team) => <label key={team}><input type="radio" name="batting-side" checked={side === team} onChange={() => setSide(team)} /> {team}</label>)}
    </fieldset> : phase !== 'complete' && <div className={`game-pitch${inFlight ? ' in-flight' : ''}`} aria-hidden="true"><span className="game-crease" /><span className="game-ball" /></div>}
    <p className="game-status" role="status">{status}</p>
    {phase === 'select' ? <button className="primary" type="button" onClick={start}>Start batting</button>
      : phase === 'complete' ? <button className="primary" type="button" onClick={() => setPhase('select')}>Play another over</button>
        : <button className="primary" type="button" onClick={play}>{inFlight ? 'Swing' : 'Face next ball'}</button>}
  </section>
}
