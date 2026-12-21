import { Router, json, type Request } from 'express'
import type { Pool } from 'pg'
import { breakQuestions, reactions, type BreakKind, type CrowdSnapshot, type MatchBreak, type Reaction } from '../src/crowd-types'

const breakDurationMs = 12000
const resultDurationMs = 12000
const answers: Partial<Record<BreakKind, number>> = { drinks: 1, rain: 2 }

type BreakRecord = { seq: number; kind: BreakKind; endsAt: Date }

export async function initializeCrowd({ pool, matchId, currentSeq, findUser, permitsWrite }: {
  pool: Pool
  matchId: string
  currentSeq: () => number
  findUser: (request: Request) => Promise<{ id: number } | null>
  permitsWrite: (request: Request) => boolean
}) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS match_reactions (
      match_id text NOT NULL,
      seq integer NOT NULL,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reaction text NOT NULL CHECK (reaction IN ('cheer', 'fire', 'clap', 'tense')),
      PRIMARY KEY (match_id, seq, user_id),
      FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS match_breaks (
      match_id text NOT NULL,
      seq integer NOT NULL,
      kind text NOT NULL CHECK (kind IN ('strategic', 'drinks', 'rain')),
      ends_at timestamptz NOT NULL,
      PRIMARY KEY (match_id, seq),
      FOREIGN KEY (match_id, seq) REFERENCES balls(match_id, seq) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS match_break_votes (
      match_id text NOT NULL,
      seq integer NOT NULL,
      user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      option integer NOT NULL CHECK (option BETWEEN 0 AND 2),
      PRIMARY KEY (match_id, seq, user_id),
      FOREIGN KEY (match_id, seq) REFERENCES match_breaks(match_id, seq) ON DELETE CASCADE
    );
  `)
  const previous = await pool.query<BreakRecord>(
    'SELECT seq, kind, ends_at AS "endsAt" FROM match_breaks WHERE match_id = $1 ORDER BY seq DESC LIMIT 1', [matchId],
  )
  let currentBreak = previous.rows[0] as BreakRecord | undefined

  function delayRemaining() {
    return Math.max(0, (currentBreak?.endsAt.getTime() ?? 0) - Date.now())
  }

  async function startBreak(seq: number, kind: BreakKind) {
    if (delayRemaining() > 0) return
    const inserted = await pool.query<BreakRecord>(
      `INSERT INTO match_breaks (match_id, seq, kind, ends_at)
       VALUES ($1, $2, $3, statement_timestamp() + ($4::integer * interval '1 millisecond'))
       ON CONFLICT DO NOTHING RETURNING seq, kind, ends_at AS "endsAt"`, [matchId, seq, kind, breakDurationMs],
    )
    if (inserted.rows[0]) currentBreak = inserted.rows[0]
  }

  async function breakSnapshot(userId: number | null): Promise<MatchBreak | null> {
    const round = currentBreak
    if (!round || round.endsAt.getTime() + resultDurationMs <= Date.now()) return null
    const votes = await pool.query<{ option: number; total: number; picked: boolean }>(
      `SELECT option, count(*)::int AS total, bool_or(user_id = $3) AS picked
       FROM match_break_votes WHERE match_id = $1 AND seq = $2 GROUP BY option`, [matchId, round.seq, userId],
    )
    return {
      seq: round.seq, kind: round.kind, endsAt: round.endsAt.toISOString(),
      totals: breakQuestions[round.kind].options.map((_, index) => votes.rows.find(({ option }) => option === index)?.total ?? 0),
      myVote: votes.rows.find(({ picked }) => picked)?.option ?? null,
      correct: round.endsAt.getTime() <= Date.now() ? answers[round.kind] ?? null : null,
    }
  }

  const router = Router()
  router.get('/crowd', async (request, response) => {
    const userId = (await findUser(request))?.id ?? null
    const seq = currentSeq()
    const [results, matchBreak] = await Promise.all([
      pool.query<{ reaction: Reaction; total: number; picked: boolean }>(
        `SELECT reaction, count(*)::int AS total, bool_or(seq = $2 AND user_id = $3) AS picked
         FROM match_reactions WHERE match_id = $1 AND seq BETWEEN ($2::integer - 5) AND $2 GROUP BY reaction`, [matchId, seq, userId],
      ),
      breakSnapshot(userId),
    ])
    const snapshot: CrowdSnapshot = {
      seq, matchBreak,
      counts: Object.fromEntries(results.rows.map(({ reaction, total }) => [reaction, total])),
      myReaction: results.rows.find(({ picked }) => picked)?.reaction ?? null,
    }
    response.set('Cache-Control', 'no-store').json(snapshot)
  })

  router.post('/crowd', json({ limit: '1kb' }), async (request, response) => {
    const user = await findUser(request)
    if (!user) { response.status(401).json({ error: 'Log in to join the crowd.' }); return }
    if (!permitsWrite(request)) { response.status(403).json({ error: 'The request could not be verified.' }); return }
    const { reaction, breakSeq, option } = request.body ?? {}
    if (reactions.some(({ id }) => id === reaction) && breakSeq === undefined && option === undefined) {
      const result = await pool.query(
        `INSERT INTO match_reactions (match_id, seq, user_id, reaction) VALUES ($1, $2, $3, $4)
         ON CONFLICT DO NOTHING`, [matchId, currentSeq(), user.id, reaction],
      )
      if (!result.rowCount) { response.status(409).json({ error: 'You’ve already reacted to this delivery.' }); return }
      response.status(204).end()
      return
    }
    const round = currentBreak
    if (reaction !== undefined || typeof breakSeq !== 'number' || !Number.isSafeInteger(breakSeq) ||
        typeof option !== 'number' || !Number.isInteger(option) || option < 0 || option > 2) {
      response.status(400).json({ error: 'Choose a valid reaction or answer.' })
      return
    }
    if (!round || round.seq !== breakSeq || delayRemaining() === 0) {
      response.status(409).json({ error: 'This break question has closed.' })
      return
    }
    const result = await pool.query(
      `INSERT INTO match_break_votes (match_id, seq, user_id, option)
       SELECT match_id, seq, $3, $4 FROM match_breaks
       WHERE match_id = $1 AND seq = $2 AND ends_at > statement_timestamp()
       ON CONFLICT DO NOTHING`, [matchId, breakSeq, user.id, option],
    )
    if (!result.rowCount) { response.status(409).json({ error: 'Your answer was already recorded or voting has closed.' }); return }
    response.status(204).end()
  })

  return { router, startBreak, delayRemaining }
}
