import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import pg from 'pg'

const base = process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001'
const database = new URL(process.env.DATABASE_URL ?? 'postgres://localhost/missing')
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(database.hostname) && database.pathname.endsWith('_test'))
const db = new pg.Pool({ connectionString: database.href })
const path = '/api/matches/demo/chat'
const seed = randomUUID()
const password = `Local chat fixture ${seed}`
const fans = []

function request(route, body, token) {
  return fetch(new URL(route, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

try {
  const passwordHash = await hash(password)
  for (const [index, name] of ['Chat Fixture Mumbai', 'Chat Fixture Bengaluru'].entries()) {
    const email = `chat-${seed}-${index}@example.test`
    const { rows } = await db.query('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id, username', [email, name, passwordHash])
    fans.push({ ...rows[0], email, name, password })
  }
  const login = await request('/api/auth/login', { email: fans[0].email, password })
  assert.equal(login.status, 200)
  const { token } = await login.json()
  assert.equal((await request(path, { text: 'Guest chat' })).status, 401)
  assert.equal((await request(path, { text: '  ' }, token)).status, 400)
  assert.equal((await request('/api/matches/unknown/chat', { text: 'Wrong match' }, token)).status, 404)

  const accepted = await request(path, { text: `  Nice bowling ${seed}  ` }, token)
  assert.equal(accepted.status, 201)
  const { message } = await accepted.json()
  assert.equal(message.text, `Nice bowling ${seed}`)
  assert.deepEqual(message.author, { id: fans[0].id, username: fans[0].username, name: fans[0].name })
  assert.equal((await request(path, { text: 'fixture moderation block' }, token)).status, 422)
  assert.equal((await request(path, { text: 'fixture moderation outage' }, token)).status, 503)

  const burst = await Promise.all([0, 1, 2].map((index) => request(path, { text: `Fan update ${seed} ${index}` }, token)))
  assert.deepEqual(burst.map((response) => response.status).sort(), [201, 201, 429])
  assert.equal(burst.find((response) => response.status === 429).headers.get('retry-after'), '10')

  const recent = await (await request(path)).json()
  const published = recent.messages.filter(({ author }) => author.id === fans[0].id)
  assert.equal(published.length, 3)
  assert.ok(published.some(({ id }) => id === message.id))
  assert.ok(published.every(({ text }) => text.includes(seed)))
  console.log('Chat API passed: auth, validation, match isolation, moderation rejection and outage, and concurrent rate limiting.')

  execFileSync(process.env.KRIKBUZZ_TEST_PYTHON ?? 'python', ['tests/test_chat_browser.py'], {
    env: { ...process.env, KRIKBUZZ_CHAT_FIXTURES: JSON.stringify(fans) }, stdio: 'inherit',
  })
} finally {
  try {
    if (fans.length) await db.query('DELETE FROM users WHERE id = ANY($1::int[])', [fans.map(({ id }) => id)])
  } finally {
    await db.end()
  }
}
