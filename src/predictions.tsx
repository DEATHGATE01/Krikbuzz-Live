import { useEffect, useState, type FormEvent } from 'react'
import { buckets, type Bucket, type Leader, type PredictionStatus, type PredictionWindow } from './prediction-rules'

function overKey(window: PredictionWindow | null | undefined) {
  return window ? `${window.innings}:${window.over}` : ''
}

export function Predictions({ matchId, revision, viewerId, onLogin }: {
  matchId: string
  revision: string
  viewerId: number | undefined
  onLogin: (trigger: HTMLButtonElement) => void
}) {
  const path = `/api/matches/${matchId}`
  const [state, setState] = useState<{ viewerId: number | undefined; data: PredictionStatus }>()
  const [leaders, setLeaders] = useState<Leader[]>()
  const [selection, setSelection] = useState<{ key: string; bucket: Bucket }>()
  const [receipt, setReceipt] = useState<{ key: string; bucket: Bucket }>()
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const options = { signal: controller.signal }
    void Promise.all([fetch(`${path}/predictions`, options), fetch(`${path}/leaderboard`, options)])
      .then(async ([prediction, leaderboard]) => {
        if (!prediction.ok || !leaderboard.ok) throw new Error('Unavailable')
        const state: PredictionStatus = await prediction.json()
        const ranking: { leaderboard: Leader[] } = await leaderboard.json()
        if (controller.signal.aborted) return
        setState({ viewerId, data: state })
        setLeaders(ranking.leaderboard)
        setLoadError('')
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadError('Predictions could not be refreshed.')
      })
    return () => controller.abort()
  }, [path, revision, retry, viewerId])

  const data = state?.viewerId === viewerId ? state?.data : undefined
  const window = data?.window
  const key = `${viewerId ?? 'guest'}:${overKey(window)}`
  const picked = selection?.key === key ? selection.bucket : undefined
  const saved = data?.signedIn ? data.prediction?.bucket ?? (receipt?.key === key ? receipt.bucket : undefined) : undefined

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!window || !picked || busy) return
    setError('')
    setBusy(true)
    try {
      const response = await fetch(`${path}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Krikbuzz-Request': '1' },
        body: JSON.stringify({ ...window, bucket: picked }),
      })
      const result = await response.json()
      if (!response.ok) {
        setError(result.error ?? 'Could not save your prediction.')
        if (response.status === 401 || response.status === 409) setRetry((value) => value + 1)
        return
      }
      setReceipt({ key, bucket: picked })
    } catch {
      setError('Could not save your prediction. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <section className="activity-section prediction-panel" id="match-predictions" tabIndex={-1} aria-labelledby="prediction-title">
        <div className="activity-heading">
          <h2 id="prediction-title">Predict the over</h2>
          {window && <span className="prediction-over">Over {window.over}</span>}
        </div>
        {!data && !loadError && <p>Loading predictions…</p>}
        {loadError && <p role="alert">{loadError} <button type="button" onClick={() => setRetry((value) => value + 1)}>Retry</button></p>}
        {data && !window && <p>Predictions reopen for the next innings.</p>}
        {window && !data?.signedIn && <>
          <p>Guess how many runs the next over will bring.</p>
          <button className="primary" type="button" onClick={(event) => onLogin(event.currentTarget)}>Log in to predict</button>
        </>}
        {window && data?.signedIn && (saved ? (
          <p className="prediction-saved" role="status">Prediction saved · {saved} runs</p>
        ) : (
          <form onSubmit={(event) => void submit(event)}>
            <fieldset disabled={busy || Boolean(loadError)}>
              <legend>Runs in the next over</legend>
              <div className="bucket-options">
                {buckets.map((bucket) => <label key={bucket}>
                  <input type="radio" name="bucket" value={bucket} checked={picked === bucket} onChange={() => setSelection({ key, bucket })} />
                  <span>{bucket}</span>
                </label>)}
              </div>
            </fieldset>
            <button className="primary" type="submit" disabled={!picked || busy || Boolean(loadError)}>{busy ? 'Saving…' : 'Submit prediction'}</button>
          </form>
        ))}
        {error && <p className="auth-error" role="alert">{error}</p>}
      </section>
      <section className="activity-section leaderboard-panel" aria-labelledby="leaderboard-title">
        <h2 id="leaderboard-title">Leaderboard</h2>
        {!leaders && !loadError && <p>Loading leaderboard…</p>}
        {leaders?.length === 0 && <p>Scores appear after the first predicted over ends.</p>}
        {leaders && leaders.length > 0 && <ol className="ranking" aria-label="Fan rankings" tabIndex={leaders.length > 4 ? 0 : undefined}>
          {leaders.map((leader) => <li key={leader.userId}>
            <div className="ranking-row"><span>{leader.name} <small className="ranking-username">@{leader.username}</small></span><strong>{leader.points} pts</strong></div>
          </li>)}
        </ol>}
      </section>
    </>
  )
}
