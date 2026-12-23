import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'

const base = new URL(process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001')
const database = new URL(process.env.DATABASE_URL ?? 'postgres://localhost/missing')
const localHosts = ['localhost', '127.0.0.1', '[::1]']
assert.ok(localHosts.includes(base.hostname) && localHosts.includes(database.hostname) && database.pathname.endsWith('_test'))
const db = new pg.Pool({ connectionString: database.href })
const match = '/api/matches/demo'
const seed = randomUUID()
const fixtureIds = []

function request(path, { token, body, method = body ? 'POST' : 'GET' } = {}) {
  return fetch(new URL(`${match}${path}`, base), {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(5000),
  })
}

async function fixture(role) {
  const token = randomBytes(32).toString('base64url')
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO users (email, password_hash, role) VALUES ($1, 'bearer fixture', $2) RETURNING id`, [`${role}-${seed}@example.test`, role],
  )
  fixtureIds.push(id)
  await db.query(
    `INSERT INTO sessions (token_hash, user_id, expires_at, admin_verified)
     VALUES ($1, $2, NOW() + interval '5 minutes', $3)`,
    [createHash('sha256').update(token).digest('hex'), id, role === 'admin'],
  )
  return token
}

try {
  const admin = await fixture('admin')
  const fan = await fixture('fan')
  const first = (await (await request('/crowd')).json()).matchBreak
  if (first && Date.parse(first.endsAt) > Date.now()) await sleep(Date.parse(first.endsAt) - Date.now() + 50)
  let prompt
  for (let delivery = 0; delivery < 180; delivery++) {
    const { matchBreak } = await (await request('/crowd')).json()
    if (matchBreak && Date.parse(matchBreak.endsAt) - Date.now() > 8000) {
      prompt = matchBreak
      break
    }
    assert.equal((await request('/simulate', { token: admin, method: 'POST' })).status, 200)
  }
  assert.ok(prompt, 'The simulator should open a question automatically at a break')
  const before = await (await request('/crowd')).json()
  assert.equal((await request('/crowd', { body: { reaction: 'cheer' } })).status, 401)
  assert.equal((await request('/crowd', { token: fan, body: { reaction: 'invalid' } })).status, 400)
  const reactions = await Promise.all(['cheer', 'cheer'].map((reaction) => request('/crowd', { token: fan, body: { reaction } })))
  assert.deepEqual(reactions.map((response) => response.status).sort(), [204, 409])
  const answer = { breakSeq: prompt.seq, option: 1 }
  assert.equal((await request('/crowd', { token: fan, body: answer })).status, 204)
  assert.equal((await request('/crowd', { token: fan, body: answer })).status, 409)
  const personal = await (await request('/crowd', { token: fan })).json()
  const shared = await (await request('/crowd')).json()
  assert.equal(personal.myReaction, 'cheer')
  assert.equal(personal.matchBreak.myVote, 1)
  assert.equal(shared.myReaction, null)
  assert.equal(shared.matchBreak.myVote, null)
  assert.equal(shared.counts.cheer, (before.counts.cheer ?? 0) + 1)
  assert.equal(shared.matchBreak.totals[1], before.matchBreak.totals[1] + 1)
  await sleep(2300)
  assert.equal((await (await request('/crowd')).json()).seq, before.seq)
  await sleep(Math.max(0, Date.parse(prompt.endsAt) - Date.now()) + 100)
  assert.equal((await request('/crowd', { token: admin, body: answer })).status, 409)
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && (await (await request('/crowd')).json()).seq === before.seq) await sleep(100)
  assert.ok((await (await request('/crowd')).json()).seq > before.seq, 'Scoring should resume after the break')
  console.log('Crowd API passed: automatic break, simulator pause and resume, shared reactions, and one vote per fan.')
} finally {
  try { await db.query('DELETE FROM users WHERE id = ANY($1::int[])', [fixtureIds]) }
  finally { await db.end() }
}
