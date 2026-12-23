import { useEffect, useState } from 'react'
import { breakQuestions, reactions, type CrowdSnapshot, type Reaction } from './crowd-types'

const emptyCrowd: CrowdSnapshot = { seq: 0, counts: {}, myReaction: null, matchBreak: null }

export function MatchCrowd({ matchId, signedIn, onLogin }: {
  matchId: string
  signedIn: boolean
  onLogin: (trigger: HTMLButtonElement) => void
}) {
  const path = `/api/matches/${matchId}/crowd`
  const [snapshot, setSnapshot] = useState(emptyCrowd)
  const [online, setOnline] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [dismissed, setDismissed] = useState<number>()
  const [refresh, setRefresh] = useState(0)
  const [now, setNow] = useState(Date.now)
  const breakEndsAt = snapshot.matchBreak?.endsAt

  useEffect(() => {
    if (!breakEndsAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [breakEndsAt])

  useEffect(() => {
    const controller = new AbortController()
    let loading = false
    async function load() {
      if (loading || document.hidden) return
      loading = true
      try {
        const response = await fetch(path, { signal: controller.signal })
        if (!response.ok) throw new Error('Crowd activity unavailable')
        const data = await response.json() as CrowdSnapshot
        if (!controller.signal.aborted) {
          setSnapshot(data)
          setOnline(true)
        }
      } catch {
        if (!controller.signal.aborted) setOnline(false)
      } finally {
        loading = false
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 2200)
    document.addEventListener('visibilitychange', load)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', load)
    }
  }, [path, signedIn, refresh])

  async function submit(trigger: HTMLButtonElement, action: { reaction: Reaction } | { breakSeq: number; option: number }) {
    if (!signedIn) { onLogin(trigger); return }
    if (pending) return
    setPending(true)
    setError('')
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Krikbuzz-Request': '1' },
        body: JSON.stringify(action),
      })
      if (!response.ok) setError((await response.json()).error ?? 'Could not send. Try again.')
      setRefresh((value) => value + 1)
    } catch {
      setError('Could not send. Try again.')
    } finally {
      setPending(false)
    }
  }

  const total = Object.values(snapshot.counts).reduce((sum, count) => sum + count, 0)
  const matchBreak = snapshot.matchBreak
  const question = matchBreak && breakQuestions[matchBreak.kind]
  const secondsLeft = breakEndsAt ? Math.max(0, Math.ceil((Date.parse(breakEndsAt) - now) / 1000)) : 0
  const breakOpen = secondsLeft > 0 && matchBreak?.correct === null
  const voteTotal = matchBreak?.totals.reduce((sum, count) => sum + count, 0) ?? 0

  return <>
    <section className="crowd-meter" aria-label="Cheer meter">
      <div className="crowd-heading">
        <h2>Cheer meter</h2>
        <span>{online ? `${total} ${total === 1 ? 'reaction' : 'reactions'}` : 'Connecting…'}</span>
        <div className="crowd-bars" aria-hidden="true">
          {reactions.map(({ id }) => <span key={id} className={`react-${id}`} style={{ flexBasis: total ? `${((snapshot.counts[id] ?? 0) / total) * 100}%` : '0%' }} />)}
        </div>
      </div>
      <div className="reaction-buttons">
        {reactions.map(({ id, label, emoji }) => <button key={id} type="button" aria-label={`${label}, ${snapshot.counts[id] ?? 0}`} aria-pressed={snapshot.myReaction === id} disabled={pending || !online || snapshot.myReaction !== null} onClick={(event) => void submit(event.currentTarget, { reaction: id })}>
          <span aria-hidden="true">{emoji}</span><span>{snapshot.counts[id] ?? 0}</span>
        </button>)}
      </div>
      {error && <p className="chat-error" role="alert">{error}</p>}
    </section>
    {matchBreak && question && dismissed !== matchBreak.seq && <section className="break-prompt" aria-labelledby="break-question">
      <div className="break-summary">
        <div>
          <p><span role="status">{question.label} · {question.kind === 'poll' ? 'Fan poll' : 'Cricket trivia'}</span>{breakOpen && <span aria-hidden="true"> · {secondsLeft}s left</span>}</p>
          <h2 id="break-question">{question.question}</h2>
        </div>
        <button className="break-dismiss" type="button" aria-label="Dismiss break question" onClick={() => setDismissed(matchBreak.seq)}>×</button>
      </div>
      <div className="break-options">
        {question.options.map((option, index) => <button key={option} type="button" disabled={!breakOpen || pending || matchBreak.myVote !== null} aria-pressed={matchBreak.myVote === index} onClick={(event) => void submit(event.currentTarget, { breakSeq: matchBreak.seq, option: index })}>
          <span>{option}</span>
          {question.kind === 'poll' && voteTotal > 0 && <small>{Math.round((matchBreak.totals[index] ?? 0) * 100 / voteTotal)}%</small>}
        </button>)}
      </div>
      {!breakOpen && <p>{matchBreak.correct !== null ? `Answer: ${question.options[matchBreak.correct]}` : 'Voting closed.'}</p>}
      {breakOpen && matchBreak.myVote !== null && <p>Your answer is in.</p>}
    </section>}
  </>
}
