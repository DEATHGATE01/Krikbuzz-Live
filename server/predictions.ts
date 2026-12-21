import { Router, json, type Request } from 'express'
import type { Pool, PoolClient } from 'pg'
import { buckets, bucketFor, type Bucket, type Leader, type PredictionWindow } from '../src/prediction-rules'

export async function initializePredictions(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS predictions (
      match_id text REFERENCES matches (id),
      innings integer CHECK (innings > 0),
      over_number integer CHECK (over_number BETWEEN 1 AND 20),
      user_id integer REFERENCES users (id) ON DELETE CASCADE,
      bucket text NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      points integer CHECK (points IN (0, 3, 10)),
      PRIMARY KEY (match_id, innings, over_number, user_id)
    );
  `)
}

export async function settleOver(database: PoolClient, matchId: string, innings: number, over: number, runs: number) {
  await database.query(
    `UPDATE predictions
     SET points = CASE
       WHEN bucket = $4 THEN 10
       WHEN abs(array_position(ARRAY['0-5', '6-10', '11+'], bucket) - array_position(ARRAY['0-5', '6-10', '11+'], $4)) = 1 THEN 3
       ELSE 0
     END
     WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND points IS NULL`,
    [matchId, innings, over, bucketFor(runs)],
  )
}

export function predictionRoutes({ pool, matchId, getWindow, withMatchState, findUser, permitsWrite }: {
  pool: Pool
  matchId: string
  getWindow: () => PredictionWindow | null
  withMatchState: <T>(operation: () => Promise<T>) => Promise<T>
  findUser: (request: Request) => Promise<{ id: number } | null>
  permitsWrite: (request: Request) => boolean
}) {
  const router = Router({ mergeParams: true })

  router.get('/predictions', async (request, response) => {
    response.set('Cache-Control', 'no-store')
    const user = await findUser(request)
    const window = getWindow()
    const existing = user && window ? await pool.query<{ bucket: Bucket }>(
      'SELECT bucket FROM predictions WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND user_id = $4',
      [matchId, window.innings, window.over, user.id],
    ) : null
    response.json({ window, prediction: existing?.rows[0] ?? null, signedIn: Boolean(user) })
  })

  router.post('/predictions', json({ limit: '2kb' }), async (request, response) => {
    const user = await findUser(request)
    if (!user) { response.status(401).json({ error: 'Log in to make a prediction.' }); return }
    if (!permitsWrite(request)) { response.status(403).json({ error: 'The request could not be verified.' }); return }
    const { innings, over, bucket } = request.body ?? {}
    if (!Number.isSafeInteger(innings) || innings <= 0 || !Number.isSafeInteger(over) || over < 1 || over > 20 || !buckets.includes(bucket)) {
      response.status(400).json({ error: 'Use a valid innings, over, and runs bucket.' })
      return
    }

    const result = await withMatchState(async () => {
      const window = getWindow()
      if (!window || window.innings !== innings || window.over !== over) return 'closed'
      const inserted = await pool.query(
        `INSERT INTO predictions (match_id, innings, over_number, user_id, bucket)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [matchId, innings, over, user.id, bucket],
      )
      return inserted.rowCount === 1 ? 'saved' : 'duplicate'
    })

    if (result !== 'saved') {
      response.status(409).json({ error: result === 'closed' ? 'Predictions for that over are closed.' : 'You already predicted this over.' })
      return
    }
    response.status(201).json({ prediction: { innings, over, bucket } })
  })

  router.get('/leaderboard', async (_request, response) => {
    response.set('Cache-Control', 'no-store')
    const result = await pool.query<Leader>(
      `SELECT u.id AS "userId", u.name, u.username, SUM(p.points)::int AS points
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1 AND p.points IS NOT NULL
       GROUP BY u.id, u.name ORDER BY points DESC, u.name, u.id LIMIT 20`, [matchId],
    )
    response.json({ leaderboard: result.rows })
  })

  return router
}
