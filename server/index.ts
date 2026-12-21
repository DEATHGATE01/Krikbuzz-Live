import { createServer } from 'node:http'
import { resolve } from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import pg from 'pg'
import { WebSocket, WebSocketServer } from 'ws'
import { initialDeliveryCount, previewBalls, scoreMatch, type Ball } from '../src/match'
import type { PredictionWindow } from '../src/prediction-rules'
import { initializeAuth } from './auth'
import { initializePredictions, predictionRoutes, settleOver } from './predictions'

const matchId = 'demo'
const port = Number(process.env.PORT ?? 3001)
const connectionString = process.env.DATABASE_URL
if (!connectionString) throw new Error('Set DATABASE_URL to a PostgreSQL database.')

const pool = new pg.Pool({ connectionString })
const app = express()
const server = createServer(app)
const hub = new WebSocketServer({ noServer: true })
const subscribers = new Set<(ball: Ball) => void>()
const auth = await initializeAuth(pool)
app.use('/api/auth', auth.router)

function parseSince(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const since = Number(value)
  return Number.isSafeInteger(since) && since <= 2147483647 ? since : null
}

async function ballsSince(since: number) {
  const result = await pool.query<Ball>(
    `SELECT 'ball' AS type, seq, innings, runs, legal, wicket, label, commentary
     FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq`,
    [matchId, since],
  )
  return result.rows
}

async function insertBall(ball: Ball, database: Pick<pg.PoolClient, 'query'> = pool) {
  await database.query(
    `INSERT INTO balls (match_id, seq, innings, runs, legal, wicket, label, commentary)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [matchId, ball.seq, ball.innings, ball.runs, ball.legal, ball.wicket, ball.label, ball.commentary],
  )
}

app.get('/api/health', (_request, response) => response.json({ status: 'ok' }))
app.get('/api/matches', async (_request, response) => {
  const result = await pool.query('SELECT id, home, away FROM matches ORDER BY id')
  response.json({ matches: result.rows })
})
app.get('/api/matches/:id/balls', async (request, response) => {
  if (request.params.id !== matchId) {
    response.status(404).json({ error: 'Match not found.' })
    return
  }
  const since = parseSince(request.query.since)
  if (since === null) {
    response.status(400).json({ error: 'since must be a non-negative integer.' })
    return
  }
  response.json({ balls: await ballsSince(since) })
})
app.post('/api/matches/:id/simulate', async (request, response) => {
  if (!await auth.requireAdmin(request, response)) return
  if (request.params.id !== matchId) {
    response.status(404).json({ error: 'Match not found.' })
    return
  }
  const ball = await withMatchState(publishDelivery)
  response.json({ ball })
})
app.use(`/api/matches/${matchId}`, predictionRoutes({
  pool, matchId, getWindow: predictionWindow, withMatchState,
  findUser: auth.findUser, permitsWrite: auth.permitsWrite,
}))
app.use('/api', (_request, response) => response.status(404).json({ error: 'Route not found.' }))
app.use(express.static(resolve('dist')))
app.use((error: { status?: number; name?: string }, _request: Request, response: Response, next: NextFunction) => {
  if (response.headersSent) { next(error); return }
  if (error.status === 400 || error.status === 413) {
    response.status(error.status).json({ error: 'Invalid request body.' })
    return
  }
  console.error('Request failed:', error.name ?? 'Unknown error')
  response.status(500).json({ error: 'Something went wrong. Try again.' })
})

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', 'http://localhost')
  const since = parseSince(url.searchParams.get('since'))
  if (url.pathname !== '/ws' || url.searchParams.get('matchId') !== matchId || since === null) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return
  }
  hub.handleUpgrade(request, socket, head, (client) => void attachClient(client, since))
})

async function attachClient(client: WebSocket, since: number) {
  const pending: Ball[] = []
  let replaying = true
  let cursor = since

  function send(ball: Ball) {
    if (ball.seq <= cursor || client.readyState !== WebSocket.OPEN) return
    if (client.bufferedAmount > 1024 * 1024) {
      client.terminate()
      return
    }
    client.send(JSON.stringify(ball))
    cursor = ball.seq
  }

  function receive(ball: Ball) {
    if (replaying) pending.push(ball)
    else send(ball)
  }

  subscribers.add(receive)
  client.once('close', () => subscribers.delete(receive))
  client.on('error', () => client.terminate())
  try {
    for (const ball of await ballsSince(since)) send(ball)
    for (const ball of pending) send(ball)
    replaying = false
  } catch (error) {
    console.error('Unable to replay match deliveries:', error)
    client.close(1011, 'Replay temporarily unavailable')
  }
}

await pool.query(`
  CREATE TABLE IF NOT EXISTS matches (id text PRIMARY KEY, home text NOT NULL, away text NOT NULL);
  CREATE TABLE IF NOT EXISTS balls (
    match_id text REFERENCES matches (id),
    seq integer CHECK (seq > 0),
    innings integer NOT NULL CHECK (innings > 0),
    runs integer NOT NULL CHECK (runs >= 0),
    legal boolean NOT NULL,
    wicket boolean NOT NULL,
    label text NOT NULL,
    commentary text NOT NULL,
    PRIMARY KEY (match_id, seq)
  );
  INSERT INTO matches VALUES ('demo', 'Mumbai', 'Bengaluru') ON CONFLICT DO NOTHING;
`)
await initializePredictions(pool)

const latest = await pool.query<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM balls WHERE match_id = $1', [matchId])
let seq = latest.rows[0].seq
for (const ball of previewBalls.slice(seq, initialDeliveryCount)) {
  await insertBall(ball)
  seq = ball.seq
}

const currentInnings = await pool.query<Ball>(
  `SELECT 'ball' AS type, seq, innings, runs, legal, wicket, label, commentary
   FROM balls WHERE match_id = $1 AND innings = (SELECT MAX(innings) FROM balls WHERE match_id = $1) ORDER BY seq`,
  [matchId],
)
const currentScore = scoreMatch(currentInnings.rows)
let innings = currentInnings.rows[0].innings
let legalBalls = currentScore.legalBalls
let wickets = currentScore.wickets
let deliveries = currentInnings.rows.length
let latestOver = (currentScore.timeline.at(-1)?.over ?? 0) + 1
let overRuns = currentScore.timeline.filter((ball) => ball.over === Math.floor(legalBalls / 6)).reduce((total, ball) => total + ball.runs, 0)
let matchQueue = Promise.resolve()

function withMatchState<T>(operation: () => Promise<T>) {
  const queued = matchQueue.then(operation)
  matchQueue = queued.then(() => undefined, () => undefined)
  return queued
}

function predictionWindow(): PredictionWindow | null {
  if (legalBalls === 120 || wickets === 10) return { innings: innings + 1, over: 1 }
  return latestOver < 20 ? { innings, over: latestOver + 1 } : null
}

async function publishDelivery() {
  const nextInnings = legalBalls === 120 || wickets === 10
  const index = nextInnings ? 0 : deliveries % previewBalls.length
  const sample = previewBalls[index]
  const ball: Ball = {
    ...sample,
    seq: seq + 1,
    innings: nextInnings ? innings + 1 : innings,
    commentary: `${sample.wicket ? 'Wicket' : sample.label === 'Wd' ? 'Wide' : sample.label === 'Nb' ? 'No-ball' : 'Delivery'} · ${sample.runs} ${sample.runs === 1 ? 'run' : 'runs'}.`,
  }

  const over = Math.floor((nextInnings ? 0 : legalBalls) / 6) + 1
  const nextLegal = (nextInnings ? 0 : legalBalls) + Number(ball.legal)
  const nextWickets = (nextInnings ? 0 : wickets) + Number(ball.wicket)
  const total = (nextInnings ? 0 : overRuns) + ball.runs
  const closesOver = (ball.legal && nextLegal % 6 === 0) || nextWickets === 10

  if (closesOver) {
    const database = await pool.connect()
    try {
      await database.query('BEGIN')
      await insertBall(ball, database)
      await settleOver(database, matchId, ball.innings, over, total)
      await database.query('COMMIT')
    } catch (error) {
      await database.query('ROLLBACK')
      throw error
    } finally {
      database.release()
    }
  } else await insertBall(ball)

  seq = ball.seq
  innings = ball.innings
  deliveries = (nextInnings ? 0 : deliveries) + 1
  legalBalls = nextLegal
  wickets = nextWickets
  latestOver = over
  overRuns = closesOver ? 0 : total
  const publishedBall = { ...ball, publishedAt: Date.now() }
  for (const subscriber of subscribers) subscriber(publishedBall)
  return publishedBall
}

async function simulate() {
  try {
    await withMatchState(publishDelivery)
  } catch (error) {
    console.error('Unable to publish a demo delivery:', error)
  } finally {
    setTimeout(() => void simulate(), 2000)
  }
}

server.listen(port, process.env.HOST ?? '0.0.0.0', () => {
  console.log(`Krikbuzz Live is listening on port ${port}.`)
  setTimeout(() => void simulate(), 2000)
})
