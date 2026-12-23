import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { hash } from '@node-rs/argon2'
import pg from 'pg'
import WebSocket from 'ws'

const base = new URL(process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001')
const databaseUrl = new URL(process.env.DATABASE_URL ?? 'postgres://localhost/missing')
const count = Number(process.env.KRIKBUZZ_TEST_CLIENTS ?? 100)
const localHosts = ['localhost', '127.0.0.1', '[::1]']
assert.ok(localHosts.includes(base.hostname), 'The fan load test requires a loopback app URL.')
assert.ok(localHosts.includes(databaseUrl.hostname) && databaseUrl.pathname.endsWith('_test'), 'Use a dedicated local database ending in _test.')
assert.ok(Number.isInteger(count) && count >= 100 && count <= 200, 'Use 100–200 virtual fans.')

const pool = new pg.Pool({ connectionString: databaseUrl.href })
const match = '/api/matches/demo'
const run = randomUUID()
const buckets = ['0-5', '6-10', '11+']
const fans = []
const liveLatencies = []
const requestLatencies = []
const unexpected = []

async function waitFor(check, label, timeout = 30000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    assert.deepEqual(unexpected, [])
    const value = await check()
    if (value) return value
    await sleep(80)
  }
  throw new Error(`Timed out waiting for ${label}`)
}

async function api(path, { token, body, method = body ? 'POST' : 'GET', statuses = [200] } = {}) {
  const start = performance.now()
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  })
  const data = await response.json()
  requestLatencies.push(performance.now() - start)
  assert.ok(statuses.includes(response.status), `${method} ${path} returned ${response.status}`)
  return { status: response.status, data }
}

function connect(fan) {
  const url = new URL('/ws', base)
  url.protocol = 'ws:'
  url.search = new URLSearchParams({ matchId: 'demo', since: String(fan.seq), chat: '1', commentary: '1' }).toString()
  const socket = new WebSocket(url)
  const link = { socket, stopping: false, open: false }
  fan.link = link
  socket.on('open', () => { link.open = true })
  socket.on('error', (error) => { if (!link.stopping) unexpected.push(error.message) })
  socket.on('close', () => { if (!link.stopping) unexpected.push(`Fan ${fan.id} disconnected unexpectedly`) })
  socket.on('message', (raw) => {
    try {
      const event = JSON.parse(raw.toString())
      if (event.type === 'chat') {
        fan.chatMessages.add(event.message.id)
        return
      }
      if (event.type === 'commentary') {
        if (event.text) fan.commentary.add(event.seq)
        return
      }
      assert.equal(event.type, 'ball')
      assert.equal(event.seq, fan.seq + 1, `Fan ${fan.id} saw a gap or duplicate`)
      fan.seq = event.seq
      fan.deliveries++
      if (event.publishedAt === undefined) fan.replayed++
      else liveLatencies.push(Date.now() - event.publishedAt)
    } catch (error) {
      unexpected.push(error.message)
    }
  })
}

function disconnect(fan) {
  if (!fan.link) return
  fan.link.stopping = true
  fan.link.open = false
  fan.link.socket.terminate()
}

function percentile(values, fraction) {
  const ordered = values.toSorted((a, b) => a - b)
  return Math.round(ordered[Math.ceil(ordered.length * fraction) - 1])
}

try {
  assert.deepEqual((await api('/api/health')).data, { status: 'ok' })
  assert.ok((await api('/api/matches')).data.matches.some(({ id }) => id === 'demo'))
  const fixtureHash = await hash(randomBytes(32))
  const { rows } = await pool.query(
    `INSERT INTO users (email, name, password_hash)
     SELECT $1 || '-' || number || '@example.test', $1 || '-' || number, $2
     FROM generate_series(1, $3::integer) AS entries(number) RETURNING id`, [run, fixtureHash, count],
  )
  for (const [index, row] of rows.entries()) {
    fans.push({
      id: row.id, token: randomBytes(32).toString('base64url'), bucket: buckets[index % 3],
      seq: 0, deliveries: 0, replayed: 0, chatMessages: new Set(), commentary: new Set(),
    })
  }
  await pool.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at)
     SELECT digest, id, NOW() + INTERVAL '15 minutes' FROM unnest($1::text[], $2::int[]) AS fixture(digest, id)`,
    [fans.map(({ token }) => createHash('sha256').update(token).digest('hex')), fans.map(({ id }) => id)],
  )

  const initial = (await api(`${match}/balls?since=0`)).data.balls.at(-1).seq
  for (const fan of fans) { fan.seq = initial; connect(fan) }
  await waitFor(() => fans.every(({ link }) => link.open), 'all WebSocket connections')

  const observer = fans.at(-1)
  const reconnecting = fans.slice(0, Math.floor(count / 4))
  const viewing = Promise.all(fans.map(async (fan) => {
    const profile = await api('/api/auth/me', { token: fan.token })
    assert.equal(profile.data.user.id, fan.id)
    const path = fan.id % 2 ? 'leaderboard' : 'predictions'
    await api(`${match}/${path}`, { token: fan.token })
  }))
  // Keep a handler attached while the websocket scenario runs in parallel.
  viewing.catch((error) => { unexpected.push(error.message) })

  const chat = await api(`${match}/chat`, {
    token: observer.token, body: { text: 'Nice bowling from the fan load test' }, statuses: [201],
  })
  const target = await waitFor(async () => {
    const { data: score } = await api(`${match}/live-score`)
    const [completedOvers, ballsInOver] = score.overs.split('.').map(Number)
    // Near the end of an innings the advertised next over can go unplayed.
    // An early delivery also leaves time for all viewers to submit before lock.
    if (score.wickets < 8 && ballsInOver >= 1 && ballsInOver <= 2) {
      const { data: { window } } = await api(`${match}/predictions`)
      if (window?.innings === score.innings && window.over === completedOvers + 2) return window
    }
    await sleep(500)
  }, 'an open prediction window with time to settle', 55_000)
  const writers = fans.slice(0, Math.floor(count / 2))
  const predictions = await Promise.all(writers.map(async (fan) => {
    const reply = await api(`${match}/predictions`, { token: fan.token, body: { ...target, bucket: fan.bucket }, statuses: [201, 409] })
    if (reply.status === 409) assert.equal(reply.data.error, 'Predictions for that over are closed.')
    return { fan, saved: reply.status === 201 }
  }))
  const accepted = predictions.filter(({ saved }) => saved).map(({ fan }) => fan)
  assert.ok(accepted.length >= writers.length * 0.9, `${accepted.length}/${writers.length} concurrent predictions were accepted`)

  await waitFor(() => fans.every(({ seq }) => seq > initial), 'first common delivery')
  await waitFor(() => fans.every(({ chatMessages }) => chatMessages.has(chat.data.message.id)), 'chat delivery to every fan')
  const commentarySeq = await waitFor(() => [...observer.commentary].find((seq) =>
    seq > initial && fans.every((fan) => fan.commentary.has(seq))), 'commentary delivery to every fan')
  const observerBefore = observer.seq
  for (const fan of reconnecting) disconnect(fan)
  await waitFor(() => observer.seq >= observerBefore + 2, 'two deliveries during disconnection')
  const resumeAt = observer.seq
  for (const fan of reconnecting) connect(fan)
  await waitFor(() => fans.every(({ seq }) => seq >= resumeAt + 1), 'all fans caught up and saw another delivery')
  assert.ok(reconnecting.every(({ replayed }) => replayed >= 2), 'Each reconnect received at least two replayed deliveries')
  await viewing

  await Promise.all(fans.slice(-10).map(({ token }) => api(`${match}/simulate`, { token, method: 'POST', statuses: [403] })))
  const settled = await waitFor(async () => {
    const { rows: scores } = await pool.query(
      'SELECT user_id, points FROM predictions WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND user_id = ANY($4::int[])',
      ['demo', target.innings, target.over, accepted.map(({ id }) => id)],
    )
    return scores.length === accepted.length && scores.every(({ points }) => points !== null) && scores
  }, 'prediction settlement', 85000)
  const { balls } = (await api(`${match}/balls?since=0`)).data
  let legalBalls = 0
  let runs = 0
  for (const ball of balls.filter((delivery) => delivery.innings === target.innings)) {
    if (Math.floor(legalBalls / 6) + 1 === target.over) runs += ball.runs
    legalBalls += Number(ball.legal)
  }
  const actual = runs <= 5 ? 0 : runs <= 10 ? 1 : 2
  const finalScores = new Map(settled.map(({ user_id: id, points }) => [id, points]))
  for (const { id, bucket } of accepted) assert.equal(finalScores.get(id), [10, 3, 0][Math.abs(actual - buckets.indexOf(bucket))])

  const { leaderboard } = (await api(`${match}/leaderboard`)).data
  assert.ok(leaderboard.some(({ userId }) => finalScores.has(userId)))
  assert.ok(leaderboard.every(({ points }, index) => index === 0 || points <= leaderboard[index - 1].points))
  assert.deepEqual(unexpected, [])
  const worstLive = Math.max(...liveLatencies)
  assert.ok(liveLatencies.length >= count)
  assert.ok(worstLive < 1000, `Slowest live delivery took ${worstLive} ms`)
  console.log(JSON.stringify({
    virtualFans: count,
    reconnected: reconnecting.length,
    websocketDeliveries: fans.reduce((sum, fan) => sum + fan.deliveries, 0),
    liveSamples: liveLatencies.length,
    chatRecipients: count,
    commentaryRecipients: count,
    commentarySeq,
    fanoutP95Ms: percentile(liveLatencies, 0.95),
    fanoutMaxMs: worstLive,
    apiRequests: requestLatencies.length,
    apiP95Ms: percentile(requestLatencies, 0.95),
    predictionsSubmitted: writers.length,
    predictionsSettled: accepted.length,
    unauthorizedAdminRequestsDenied: 10,
    sequenceGapsOrUnexpectedErrors: unexpected.length,
  }))
} finally {
  for (const fan of fans) disconnect(fan)
  try {
    if (fans.length) await pool.query('DELETE FROM users WHERE id = ANY($1::int[])', [fans.map(({ id }) => id)])
  } finally {
    await pool.end()
  }
}
