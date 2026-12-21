import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import pg from 'pg'

const baseUrl = process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001'
assert.ok(process.env.DATABASE_URL, 'Set DATABASE_URL to the same local test database as the server.')
const id = randomUUID()
const email = `api-${id}@example.com`
const adminEmail = `admin-${id}@example.com`
const password = ` cafe\u0301 local fixture ${id} `
const username = `fan_${id.replaceAll('-', '').slice(0, 16)}`
const simulation = '/api/matches/demo/simulate'

function request(path, { method = 'GET', body, token, headers = {} } = {}) {
  return fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...headers,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

const signup = await request('/api/auth/signup', { method: 'POST', body: { email, username: username.toUpperCase(), password } })
assert.equal(signup.status, 201)
assert.match(signup.headers.get('set-cookie') ?? '', /HttpOnly/i)
assert.match(signup.headers.get('cache-control') ?? '', /no-store/i)
const fan = await signup.json()
assert.deepEqual(Object.keys(fan.user).sort(), ['email', 'id', 'role', 'username'])
assert.equal(fan.user.username, username)
assert.equal(fan.user.role, 'fan')
assert.match(fan.token, /^[A-Za-z0-9_-]{43}$/)

const duplicate = await request('/api/auth/signup', { method: 'POST', body: { email: email.toUpperCase(), username: `other_${username}`, password } })
assert.equal(duplicate.status, 409)
const duplicateUsername = await request('/api/auth/signup', {
  method: 'POST', body: { email: `duplicate-${id}@example.com`, username, password },
})
assert.equal(duplicateUsername.status, 409)
assert.match((await duplicateUsername.json()).error, /username is already taken/)
const rejected = await request('/api/auth/login', { method: 'POST', body: { email, password: 'Incorrect test password' } })
assert.equal(rejected.status, 401)
assert.equal((await rejected.json()).error, 'Email or password is incorrect.')

const login = await request('/api/auth/login', { method: 'POST', body: { email: email.toUpperCase(), password: password.normalize('NFC') } })
assert.equal(login.status, 200)
const signedIn = await login.json()
assert.equal(signedIn.user.id, fan.user.id)
assert.notEqual(signedIn.token, fan.token)
const profile = await request('/api/auth/me', { token: signedIn.token })
assert.equal(profile.status, 200)
assert.deepEqual((await profile.json()).user, fan.user)

assert.equal((await request(simulation, { method: 'POST' })).status, 401)
assert.equal((await request(simulation, { method: 'POST', token: signedIn.token })).status, 403)

const adminFixture = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  await adminFixture.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [adminEmail, await hash(password)])
} finally {
  await adminFixture.end()
}
execFileSync(process.execPath, ['--import', 'tsx', 'server/grant-admin.ts', adminEmail], { stdio: 'pipe' })
const adminLogin = await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } })
assert.equal(adminLogin.status, 200)
const admin = await adminLogin.json()
assert.equal(admin.user.role, 'admin')
assert.match(admin.user.username, /^fan_[0-9a-f]{24}$/)
const adminCookie = adminLogin.headers.get('set-cookie')?.split(';', 1)[0]
assert.ok(adminCookie)
assert.equal((await request(simulation, { method: 'POST', headers: { Cookie: adminCookie } })).status, 403)

const simulated = await Promise.all([1, 2].map(() => request(simulation, { method: 'POST', token: admin.token })))
assert.ok(simulated.every((response) => response.status === 200))
const emitted = await Promise.all(simulated.map((response) => response.json()))
const sequences = emitted.map(({ ball }) => ball.seq).sort((a, b) => a - b)
assert.ok(sequences[1] > sequences[0])
const history = await request(`/api/matches/demo/balls?since=${sequences[0] - 1}`)
const persisted = (await history.json()).balls.map(({ seq }) => seq)
assert.ok(sequences.every((seq) => persisted.includes(seq)))

assert.equal((await request('/api/auth/logout', { method: 'POST', token: signedIn.token })).status, 204)
assert.equal((await request('/api/auth/me', { token: signedIn.token })).status, 401)
const pwnedFixture = process.env.KRIKBUZZ_TEST_PWNED_FIXTURE === '1'
const blockedPassword = pwnedFixture ? 'synthetic pwned test phrase' : 'password123'
const passwordCheck = await request('/api/auth/signup', {
  method: 'POST', body: { email: `blocked-${id}@example.com`, username: `blocked_${username}`, password: blockedPassword },
})
assert.equal(passwordCheck.status, 400)
assert.match((await passwordCheck.json()).error, pwnedFixture ? /known data breach/ : /common or too easy/)

const legacyEmail = `legacy-${id}@example.com`
const legacyPassword = 'e\u0301 sunset'
const db = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  await db.query('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3)', [legacyEmail, 'Legacy fan', await hash(legacyPassword)])
  const legacyLogin = await request('/api/auth/login', { method: 'POST', body: { email: legacyEmail, password: legacyPassword } })
  assert.equal(legacyLogin.status, 200)
  const legacyUser = (await legacyLogin.json()).user
  assert.match(legacyUser.username, /^fan_[0-9a-f]{24}$/)
  assert.ok(!Object.hasOwn(legacyUser, 'name'))
} finally {
  await db.query('DELETE FROM users WHERE email = $1', [legacyEmail])
  await db.end()
}
console.log('Auth API passed: signup, duplicate email and username, login, session revocation, fan denial, and persisted admin simulation.')
