import { Router } from 'express'
import type { Pool } from 'pg'
import type { Ball } from '../src/match'
import type { LiveScore, ReplayPage, ReplayWindow } from '../src/replay-types'

function readIndex(value: unknown) {
  if (typeof value !== 'string' || !/^\d{1,10}$/.test(value)) return null
  const index = Number(value)
  return index <= 2147483647 ? index : null
}

export function replayRoutes(pool: Pool, matchId: string) {
  const router = Router()
  router.get('/replay', async (request, response) => {
    const { start, end, after, through, seen } = request.query
    const first = readIndex(start)
    const last = readIndex(end)
    const cursor = readIndex(after)
    const revealed = readIndex(through)
    const watched = readIndex(seen)
    const hasWindow = start !== undefined || end !== undefined
    if ((hasWindow && (first === null || last === null || first < 1 || last < first)) ||
        (seen !== undefined && (watched === null || watched < 1 || hasWindow)) ||
        (!hasWindow && (after !== undefined || through !== undefined)) ||
        (after !== undefined && cursor === null) || (through !== undefined && revealed === null)) {
      response.status(400).json({ error: 'Invalid replay position.' })
      return
    }

    const { rows: [window] } = hasWindow
      ? await pool.query<ReplayWindow>(
        `SELECT opening.seq AS start, final.seq AS "end" FROM balls opening
         JOIN balls final ON final.match_id = opening.match_id AND final.seq = $3
         WHERE opening.match_id = $1 AND opening.seq = $2 AND opening.innings % 2 = 1
           AND (final.innings = opening.innings OR final.innings - 1 = opening.innings)
           AND NOT EXISTS (SELECT 1 FROM balls earlier WHERE earlier.match_id = opening.match_id
                           AND earlier.innings = opening.innings AND earlier.seq < opening.seq)`, [matchId, first, last],
      )
      : await pool.query<ReplayWindow>(
        `WITH anchor AS (
           SELECT seq, innings - (1 - innings % 2) AS first_innings
           FROM balls WHERE match_id = $1 AND ($2::integer IS NULL OR seq = $2) ORDER BY seq DESC LIMIT 1
         )
         SELECT opening.seq AS start, COALESCE(ending.seq, anchor.seq) AS "end" FROM anchor
         JOIN LATERAL (SELECT seq FROM balls WHERE match_id = $1 AND innings = anchor.first_innings
                       ORDER BY seq LIMIT 1) opening ON true
         LEFT JOIN LATERAL (SELECT seq FROM balls WHERE match_id = $1 AND innings BETWEEN anchor.first_innings AND anchor.first_innings + 1
                            ORDER BY innings DESC, seq DESC LIMIT 1) ending ON $2::integer IS NOT NULL`, [matchId, watched],
      )
    if (!window) { response.status(404).json({ error: 'This replay is unavailable.' }); return }

    const beforeStart = window.start - 1
    const from = cursor ?? beforeStart
    const to = revealed ?? watched ?? beforeStart
    if (from < beforeStart || to < from || to > window.end) {
      response.status(400).json({ error: 'Invalid replay position.' })
      return
    }

    const balls = to === from ? [] : (await pool.query<Ball>(
      `SELECT 'ball' AS type, seq, innings, runs, legal, wicket, label, commentary, batter
       FROM balls WHERE match_id = $1 AND seq > $2 AND seq <= $3 ORDER BY seq`, [matchId, from, to],
    )).rows
    const page: ReplayPage = { window, balls, finished: to === window.end }
    response.set('Cache-Control', 'no-store').json(page)
  })

  router.get('/live-score', async (_request, response) => {
    const { rows: [score] } = await pool.query<Omit<LiveScore, 'overs'> & { legalBalls: number }>(
      `WITH latest AS (SELECT innings FROM balls WHERE match_id = $1 ORDER BY seq DESC LIMIT 1)
       SELECT innings, sum(runs)::int AS runs, (count(*) FILTER (WHERE wicket))::int AS wickets,
              (count(*) FILTER (WHERE legal))::int AS "legalBalls"
       FROM balls WHERE match_id = $1 AND innings = (SELECT innings FROM latest) GROUP BY innings`, [matchId],
    )
    if (!score) { response.status(404).json({ error: 'Live score unavailable.' }); return }
    const { innings, runs, wickets, legalBalls } = score
    const snapshot: LiveScore = { innings, runs, wickets, overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}` }
    response.set('Cache-Control', 'no-store').json(snapshot)
  })
  return router
}
