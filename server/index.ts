import { createServer } from 'node:http'
import { resolve } from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import pg from 'pg'
import { WebSocket } from 'ws'
import { initialDeliveryCount, previewBalls, scoreMatch, type Ball, type CommentaryEvent } from '../src/match'
import type { PredictionWindow } from '../src/prediction-rules'
import type { ChatEvent } from '../src/chat-types'
import { initializeAuth } from './auth'
import { askRoutes } from './ask'
import { advanceBatting, attributeDelivery, openingPair } from './batting'
import { chatRoutes } from './chat'
import { completedCommentary, startCommentaryWorker } from './commentary'
import { initializeCrowd } from './crowd'
import { predictionRoutes, settleOver } from './predictions'
import { verifyRuntimeDatabase } from './database'
import { replayRoutes } from './replay'
import { securityHeaders } from './security-headers'
import { protectLiveSockets } from './live-sockets'
import { securityAudit } from './security-audit'
import { watchRoomRoutes } from './watch-rooms'

const matchId = 'demo'
const port = Number(process.env.PORT ?? 3001)
const host = process.env.HOST ?? '0.0.0.0'
const trustLoopbackProxy = host === '127.0.0.1' && process.env.TRUST_LOOPBACK_PROXY === '1'
const trustRenderProxy = Boolean(process.env.RENDER_SERVICE_ID)
const connectionString = process.env.DATABASE_URL
const commentaryEnabled = process.env.AI_COMMENTARY_ENABLED === '1' && Boolean(process.env.OPENROUTER_API_KEY)
if (!connectionString) throw new Error('Set DATABASE_URL to a PostgreSQL database.')

const pool = new pg.Pool({ connectionString })
await verifyRuntimeDatabase(pool)
const app = express()
// The staging reverse proxy overwrites forwarding headers and reaches Node over loopback only.
if (trustLoopbackProxy) app.set('trust proxy', 'loopback')
else if (trustRenderProxy) app.set('trust proxy', 1)
app.disable('x-powered-by')
app.use(securityHeaders)
const server = createServer(app)
const upgradeLiveSocket = protectLiveSockets(server, trustLoopbackProxy, undefined, trustRenderProxy)
const subscribers = new Set<(ball: Ball) => void>()
const chatSubscribers = new Set<(event: ChatEvent) => void>()
const commentarySubscribers = new Set<(event: CommentaryEvent) => void>()
const auth = await initializeAuth(pool)
const ballFields = `'ball' AS type, seq, innings, runs, legal, wicket, label, commentary, batter, batter_runs AS "batterRuns", extras,
  ai_commentary AS "aiCommentary", (commentary_next_at IS NOT NULL AND $2::boolean) AS "commentaryPending"`
app.use('/api/auth', auth.router)

function parseSince(value: unknown): number | null {
  if (value === undefined || value === null) return 0
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const since = Number(value)
  return Number.isSafeInteger(since) && since <= 2147483647 ? since : null
}

async function ballsSince(since: number) {
  const result = await pool.query<Ball>(
    `SELECT ${ballFields}
     FROM balls WHERE match_id = $1 AND seq > $3 ORDER BY seq`,
    [matchId, commentaryEnabled, since],
  )
  return result.rows
}

async function loadCurrentBalls(database: Pick<pg.PoolClient, 'query'> = pool) {
  const result = await database.query<Ball>(
    `SELECT ${ballFields}
     FROM balls WHERE match_id = $1 AND innings = (SELECT MAX(innings) FROM balls WHERE match_id = $1) ORDER BY seq`,
    [matchId, commentaryEnabled],
  )
  return result.rows
}

async function insertBall(ball: Ball, database: Pick<pg.PoolClient, 'query'> = pool) {
  await database.query(
    `INSERT INTO balls (match_id, seq, innings, runs, legal, wicket, label, commentary, batter, batter_runs, extras, commentary_next_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, CASE WHEN $12 THEN NOW() ELSE NULL END)`,
    [matchId, ball.seq, ball.innings, ball.runs, ball.legal, ball.wicket, ball.label, ball.commentary,
      ball.batter, ball.batterRuns, ball.extras, commentaryEnabled],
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
  const admin = await auth.requireAdmin(request, response)
  if (!admin) return
  if (request.params.id !== matchId) {
    response.status(404).json({ error: 'Match not found.' })
    return
  }
  const ball = await withMatchState(publishDelivery)
  securityAudit.record({ event: 'admin_match_advanced', actorId: admin.id })
  response.json({ ball })
})
app.use(`/api/matches/${matchId}`, predictionRoutes({
  pool, matchId, getWindow: predictionWindow, withMatchState,
  findUser: auth.findUser, permitsWrite: auth.permitsWrite,
}))
app.use(`/api/matches/${matchId}`, chatRoutes({
  pool, matchId, findUser: auth.findUser, permitsWrite: auth.permitsWrite,
  publish: (event) => { for (const subscriber of chatSubscribers) subscriber(event) },
}))
app.use(`/api/matches/${matchId}`, askRoutes(loadCurrentBalls))
app.use(`/api/matches/${matchId}`, replayRoutes(pool, matchId))
app.use(`/api/matches/${matchId}`, watchRoomRoutes({ pool, matchId, findUser: auth.findUser, permitsWrite: auth.permitsWrite }))
app.use(`/api/matches/${matchId}`, (request, response, next) => crowd.router(request, response, next))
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
  const url = URL.parse(request.url ?? '/', 'http://localhost')
  const since = parseSince(url?.searchParams.get('since'))
  if (!url || url.pathname !== '/ws' || url.searchParams.get('matchId') !== matchId || since === null) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n')
    return
  }
  upgradeLiveSocket(request, socket, head, (client) => void attachClient(client, since, {
    chat: url.searchParams.get('chat') === '1', commentary: url.searchParams.get('commentary') === '1',
  }))
})

async function attachClient(client: WebSocket, since: number, subscriptions: { chat: boolean; commentary: boolean }) {
  const pending: Ball[] = []
  const pendingCommentary: CommentaryEvent[] = []
  let replaying = true
  let cursor = since

  function sendEvent(event: Ball | ChatEvent | CommentaryEvent) {
    if (client.readyState !== WebSocket.OPEN) return false
    if (client.bufferedAmount > 1024 * 1024) {
      client.terminate()
      return false
    }
    client.send(JSON.stringify(event))
    return true
  }

  function send(ball: Ball) {
    if (ball.seq > cursor && sendEvent(ball)) cursor = ball.seq
  }

  function receive(ball: Ball) {
    if (replaying) pending.push(ball)
    else send(ball)
  }

  function receiveCommentary(event: CommentaryEvent) {
    if (replaying) pendingCommentary.push(event)
    else sendEvent(event)
  }

  subscribers.add(receive)
  if (subscriptions.chat) chatSubscribers.add(sendEvent)
  if (subscriptions.commentary) commentarySubscribers.add(receiveCommentary)
  client.once('close', () => {
    subscribers.delete(receive)
    chatSubscribers.delete(sendEvent)
    commentarySubscribers.delete(receiveCommentary)
  })
  client.on('error', () => client.terminate())
  try {
    for (const ball of await ballsSince(since)) send(ball)
    for (const ball of pending) send(ball)
    replaying = false
    for (const event of pendingCommentary) sendEvent(event)
  } catch (error) {
    console.error('Unable to replay match deliveries:', error)
    client.close(1011, 'Replay temporarily unavailable')
  }
  if (subscriptions.commentary && since > 0 && client.readyState === WebSocket.OPEN) {
    try {
      for (const event of await completedCommentary(pool, matchId, since)) sendEvent(event)
    } catch {
      console.error('Could not replay completed commentary.')
    }
  }
}

const latest = await pool.query<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM balls WHERE match_id = $1', [matchId])
let seq = latest.rows[0].seq
let seededBatting = openingPair
for (const sample of previewBalls.slice(0, initialDeliveryCount)) {
  const ball = attributeDelivery(sample, seededBatting)
  if (ball.seq > seq) {
    await insertBall(ball)
    seq = ball.seq
  }
  seededBatting = advanceBatting(seededBatting, ball)
}

const currentInnings = await loadCurrentBalls()
const currentScore = scoreMatch(currentInnings)
let innings = currentInnings[0].innings
let batting = currentInnings.reduce(advanceBatting, openingPair)
let legalBalls = currentScore.legalBalls
let wickets = currentScore.wickets
let deliveries = currentInnings.length
let latestOver = (currentScore.timeline.at(-1)?.over ?? 0) + 1
let overRuns = currentScore.timeline.filter((ball) => ball.over === Math.floor(legalBalls / 6)).reduce((total, ball) => total + ball.runs, 0)
let matchQueue = Promise.resolve()
const crowd = await initializeCrowd({ pool, matchId, currentSeq: () => seq, findUser: auth.findUser, permitsWrite: auth.permitsWrite })

async function refreshMatchState(database: pg.PoolClient) {
  const latest = await database.query<{ seq: number }>('SELECT COALESCE(MAX(seq), 0) AS seq FROM balls WHERE match_id = $1', [matchId])
  const balls = await loadCurrentBalls(database)
  const score = scoreMatch(balls)
  seq = latest.rows[0].seq
  innings = balls[0].innings
  batting = balls.reduce(advanceBatting, openingPair)
  legalBalls = score.legalBalls
  wickets = score.wickets
  deliveries = balls.length
  latestOver = (score.timeline.at(-1)?.over ?? 0) + 1
  overRuns = score.timeline.filter((ball) => ball.over === Math.floor(legalBalls / 6)).reduce((total, ball) => total + ball.runs, 0)
}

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
  const database = await pool.connect()
  let ball: Ball
  let closesOver: boolean
  try {
    await database.query('BEGIN')
    // All instances use one database lock, including during a rolling deploy.
    await database.query("SELECT pg_advisory_xact_lock(hashtext('krikbuzz-demo-match-publisher'))")
    await refreshMatchState(database)
  const nextInnings = legalBalls === 120 || wickets === 10
  const index = nextInnings ? 0 : deliveries % previewBalls.length
  const sample = previewBalls[index]
  const battingBeforeDelivery = nextInnings ? openingPair : batting
  ball = attributeDelivery({
    ...sample,
    seq: seq + 1,
    innings: nextInnings ? innings + 1 : innings,
    commentaryPending: commentaryEnabled,
    commentary: `${sample.wicket ? 'Wicket' : sample.label === 'Wd' ? 'Wide' : sample.label === 'Nb' ? 'No-ball' : 'Delivery'} · ${sample.runs} ${sample.runs === 1 ? 'run' : 'runs'}.`,
  }, battingBeforeDelivery)

  const over = Math.floor((nextInnings ? 0 : legalBalls) / 6) + 1
  const nextLegal = (nextInnings ? 0 : legalBalls) + Number(ball.legal)
  const nextWickets = (nextInnings ? 0 : wickets) + Number(ball.wicket)
  const total = (nextInnings ? 0 : overRuns) + ball.runs
  closesOver = (ball.legal && nextLegal % 6 === 0) || nextWickets === 10

    await insertBall(ball, database)
    if (closesOver) await settleOver(database, matchId, ball.innings, over, total)
    await database.query('COMMIT')

  seq = ball.seq
  innings = ball.innings
  deliveries = (nextInnings ? 0 : deliveries) + 1
  legalBalls = nextLegal
  wickets = nextWickets
  batting = advanceBatting(battingBeforeDelivery, ball)
  latestOver = over
  overRuns = closesOver ? 0 : total
  } catch (error) {
    await database.query('ROLLBACK')
    throw error
  } finally {
    database.release()
  }
  if (ball.legal && closesOver && wickets < 10) {
    const breakKind = legalBalls === 30 ? 'strategic'
      : legalBalls === 60 ? 'drinks'
      : legalBalls === 48 && innings % 2 === 0 ? 'rain' : null
    if (breakKind) {
      try { await crowd.startBreak(ball.seq, breakKind) }
      catch { console.error('Could not start the match break.') }
    }
  }
  const publishedBall = { ...ball, publishedAt: Date.now() }
  for (const subscriber of subscribers) subscriber(publishedBall)
  return publishedBall
}

async function simulate() {
  try {
    await withMatchState(async () => {
      if (crowd.delayRemaining() === 0) await publishDelivery()
    })
  } catch (error) {
    console.error('Unable to publish a demo delivery:', error)
  } finally {
    setTimeout(() => void simulate(), Math.max(2000, crowd.delayRemaining()))
  }
}

server.listen(port, host, () => {
  console.log(`Krikbuzz Live is listening on port ${port}.`)
  setTimeout(() => void simulate(), 2000)
  if (commentaryEnabled) startCommentaryWorker(pool, matchId, (event) => {
    for (const subscriber of commentarySubscribers) subscriber(event)
  })
})
