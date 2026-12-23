import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const base = new URL(process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001')
const replay = '/api/matches/demo/replay'
const history = '/api/matches/demo/balls?since=0'

function request(path, params = {}) {
  const url = new URL(path, base)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value))
  return fetch(url, { signal: AbortSignal.timeout(5000) })
}

async function read(path, params) {
  const response = await request(path, params)
  assert.equal(response.status, 200)
  return response.json()
}

const opening = await request(replay)
assert.equal(opening.status, 200)
assert.equal(opening.headers.get('cache-control'), 'no-store')
const { window, balls, finished } = await opening.json()
assert.deepEqual(balls, [])
assert.equal(finished, false)
const { start, end } = window
assert.ok(start > 0 && end > start)

const recorded = (await read(history)).balls.filter(({ seq }) => seq <= end)
const last = recorded.at(-1)
const firstInnings = last.innings % 2 === 1 ? last.innings : last.innings - 1
assert.equal(start, recorded.find(({ innings }) => innings === firstInnings).seq)

const step = await read(replay, { ...window, after: start - 1, through: start })
assert.deepEqual(step.balls.map(({ seq }) => seq), [start])
assert.equal(step.finished, false)
assert.equal(step.balls[0].commentary, recorded.find(({ seq }) => seq === start).commentary)
assert.ok(!('aiCommentary' in step.balls[0]))
const resumed = await read(replay, { ...window, through: start + 1 })
assert.deepEqual(resumed.balls.map(({ seq }) => seq), [start, start + 1])
const reconnect = await read(replay, { seen: start + 1 })
assert.deepEqual(reconnect.balls.map(({ seq }) => seq), [start, start + 1])
assert.equal(reconnect.window.start, start)
assert.ok(reconnect.window.end >= end)
assert.equal((await request(replay, { ...window, through: end + 1 })).status, 400)
assert.equal((await request(replay, { through: end })).status, 400)
assert.equal((await request(replay, { ...window, seen: start })).status, 400)
assert.equal((await request(replay, { seen: 2147483647 })).status, 404)
assert.equal((await request(replay, { start: start + 1, end })).status, 404)

const deadline = Date.now() + 16000
let newer
while (Date.now() < deadline) {
  newer = (await read(`/api/matches/demo/balls?since=${end}`)).balls
  if (newer.length) break
  await sleep(100)
}
assert.ok(newer?.length, 'The live match should advance beyond the saved replay')
const caughtUp = await read(replay, { ...window, after: end - 1, through: end })
assert.equal(caughtUp.finished, true)
assert.deepEqual(caughtUp.window, window)
assert.deepEqual(caughtUp.balls.map(({ seq }) => seq), [end])
const live = await read('/api/matches/demo/live-score')
assert.deepEqual(Object.keys(live).sort(), ['innings', 'overs', 'runs', 'wickets'])
assert.match(live.overs, /^\d+\.[0-5]$/)
assert.ok(live.innings >= last.innings && live.runs >= 0 && live.wickets >= 0)
console.log('Replay API passed: bounded catch-up, resume, fixed snapshot, and separate live score.')
