import type { Pool } from 'pg'
import type { Ball, CommentaryEvent } from '../src/match'
import { classifyWithOpenRouter } from './openrouter'

type DeliveryFacts = Pick<Ball, 'batter' | 'batterRuns' | 'extras' | 'runs' | 'legal' | 'wicket' | 'label'>
type CommentaryJob = DeliveryFacts & { seq: number; innings: number; attempts: number; lease: Date }

const workerConcurrency = 3
const retryLimit = 3

function runsLabel(count: number) {
  return `${count} ${count === 1 ? 'run' : 'runs'}`
}

export function commentaryOptions(ball: DeliveryFacts) {
  const batter = ball.batter ?? 'The batter'
  const batterRuns = ball.batterRuns ?? 0
  const extras = ball.extras ?? 0
  if (ball.wicket) return [`Wicket! ${batter} is out.`, `A wicket falls as ${batter} is dismissed.`, `The fielding side gets a wicket. ${batter} is out.`]
  if (ball.label === 'Wd' || ball.label === 'Nb') {
    const delivery = ball.label === 'Wd' ? 'Wide' : 'No-ball'
    const summary = batterRuns ? `${runsLabel(batterRuns)} off the bat plus ${runsLabel(extras)} in extras` : `${runsLabel(extras)} in extras`
    return [`${delivery} called. ${summary} added.`, `${delivery}. The batting side picks up ${summary}.`, `${delivery}, with ${summary}.`]
  }
  if (!ball.runs) return [`Dot ball to ${batter}.`, `${batter} gets no run from that delivery.`, `No run. ${batter} faces a dot ball.`]
  if (extras) return [`${batter} adds ${runsLabel(batterRuns)} off the bat and the team gets ${runsLabel(extras)} in extras.`, `The batting side adds ${runsLabel(ball.runs)} including ${runsLabel(extras)} in extras.`]
  return [`${runsLabel(batterRuns)} off ${batter}’s bat.`, `${batter} adds ${runsLabel(batterRuns)}.`, `The score moves on by ${runsLabel(batterRuns)} from ${batter}’s bat.`]
}

export async function generateCommentary(ball: DeliveryFacts) {
  const options = commentaryOptions(ball)
  const value = await classifyWithOpenRouter({
    name: 'ball_commentary',
    policy: 'Choose a natural cricket commentary line for this delivery from the allowed values. Use only the provided ball facts. Return the chosen value exactly.',
    input: {
      batter: ball.batter ?? '', batterRuns: String(ball.batterRuns ?? 0), extras: String(ball.extras ?? 0),
      runs: String(ball.runs), legal: String(ball.legal), wicket: String(ball.wicket), outcome: ball.label,
    },
    valueSchema: { type: 'string', enum: options },
  })
  if (typeof value !== 'string' || !options.includes(value)) throw Error('Commentary did not match the delivery facts')
  return value.charAt(0).toUpperCase() + value.slice(1)
}

export async function completedCommentary(pool: Pool, matchId: string, since: number) {
  const { rows } = await pool.query<CommentaryEvent>(
    `SELECT 'commentary' AS type, seq, innings, ai_commentary AS text FROM balls
     WHERE match_id = $1 AND seq <= $2 AND innings = (SELECT MAX(innings) FROM balls WHERE match_id = $1)
       AND (ai_commentary IS NOT NULL OR commentary_attempts >= $3) ORDER BY seq`, [matchId, since, retryLimit],
  )
  return rows
}

export function startCommentaryWorker(pool: Pool, matchId: string, publish: (event: CommentaryEvent) => void) {
  let inFlight = 0

  async function processJob(job: CommentaryJob) {
    let text: string
    try {
      text = await generateCommentary(job)
    } catch {
      const attempts = job.attempts + 1
      const exhausted = attempts >= retryLimit
      const result = await pool.query(
        `UPDATE balls SET commentary_attempts = $4, commentary_next_at = CASE WHEN $5 THEN NULL
           ELSE clock_timestamp() + $6 * interval '1 second' END
         WHERE match_id = $1 AND seq = $2 AND commentary_next_at = $3`,
        [matchId, job.seq, job.lease, attempts, exhausted, attempts === 1 ? 5 : 15],
      )
      if (exhausted && result.rowCount) publish({ type: 'commentary', seq: job.seq, innings: job.innings, text: null })
      return
    }
    const result = await pool.query(
      `UPDATE balls SET ai_commentary = $4, commentary_next_at = NULL
       WHERE match_id = $1 AND seq = $2 AND commentary_next_at = $3`, [matchId, job.seq, job.lease, text],
    )
    if (result.rowCount) publish({ type: 'commentary', seq: job.seq, innings: job.innings, text })
  }

  async function fillWorker() {
    try {
      const available = workerConcurrency - inFlight
      if (available === 0) return
      const result = await pool.query<CommentaryJob>(
        `WITH candidates AS (
           SELECT seq FROM balls WHERE match_id = $1 AND commentary_next_at <= clock_timestamp()
           ORDER BY commentary_next_at, seq LIMIT $2 FOR UPDATE SKIP LOCKED
         ) UPDATE balls b SET commentary_next_at = date_trunc('milliseconds', clock_timestamp()) + interval '30 seconds'
           FROM candidates c WHERE b.match_id = $1 AND b.seq = c.seq
           RETURNING b.seq, b.innings, b.batter, b.batter_runs AS "batterRuns", b.extras, b.runs, b.legal,
             b.wicket, b.label, b.commentary_attempts AS attempts, b.commentary_next_at AS lease`, [matchId, available],
      )
      for (const job of result.rows) {
        inFlight++
        void processJob(job)
          .catch(() => console.error('Could not update a delivery commentary job.'))
          .finally(() => { inFlight-- })
      }
    } catch {
      console.error('Could not read commentary jobs. Retrying.')
    } finally {
      setTimeout(() => void fillWorker(), 500).unref()
    }
  }

  void fillWorker()
}
