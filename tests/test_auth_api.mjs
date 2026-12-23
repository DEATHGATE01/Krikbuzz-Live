import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { hash } from '@node-rs/argon2'
import { generate } from 'otplib'
import pg from 'pg'
import { emailCode, enrollAdmin, sessionToken, signupCookie } from './auth_fixtures.mjs'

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

function startSignup(body) {
  return request('/api/auth/signup', { method: 'POST', body })
}

function verifySignup(cookie, code) {
  return request('/api/auth/signup/verify', { method: 'POST', body: { code }, headers: { Cookie: cookie } })
}

const start = await startSignup({ email, username: username.toUpperCase(), password })
assert.equal(start.status, 202)
const generic = await start.json()
assert.deepEqual(generic, { verificationRequired: true })
assert.ok(start.headers.getSetCookie().every(cookie => !cookie.startsWith('krikbuzz_session=')))
assert.match(start.headers.get('set-cookie') ?? '', /HttpOnly/i)
const pendingLogin = await request('/api/auth/login', { method: 'POST', body: { email, password } })
assert.equal(pendingLogin.status, 401)
const cookie = signupCookie(start)
const code = emailCode(email)
assert.equal((await verifySignup('', code)).status, 400)
const attempts = await Promise.all([verifySignup(cookie, code), verifySignup(cookie, code)])
assert.deepEqual(attempts.map(response => response.status).sort(), [201, 400])
const signup = attempts.find(response => response.ok)
assert.equal(signup.status, 201)
assert.match(signup.headers.get('set-cookie') ?? '', /HttpOnly/i)
assert.match(signup.headers.get('cache-control') ?? '', /no-store/i)
const fan = await signup.json()
assert.deepEqual(Object.keys(fan), ['user'])
assert.deepEqual(Object.keys(fan.user).sort(), ['email', 'id', 'role', 'username'])
assert.equal(fan.user.username, username)
assert.equal(fan.user.role, 'fan')
const fanToken = sessionToken(signup)

const duplicate = await startSignup({ email: email.toUpperCase(), username: `other_${username}`, password })
assert.equal(duplicate.status, start.status)
assert.deepEqual(await duplicate.json(), generic)
assert.ok(duplicate.headers.getSetCookie().every(cookie => !cookie.startsWith('krikbuzz_session=')))
const registered = await verifySignup(signupCookie(duplicate), emailCode(email))
assert.equal(registered.status, 409)
assert.ok(registered.headers.getSetCookie().every(cookie => !cookie.startsWith('krikbuzz_session=')))

const otherEmail = `duplicate-${id}@example.com`
const duplicateUsername = await startSignup({ email: otherEmail, username, password })
assert.equal(duplicateUsername.status, start.status)
assert.deepEqual(await duplicateUsername.json(), generic)
const usedUsername = await verifySignup(signupCookie(duplicateUsername), emailCode(otherEmail))
assert.equal(usedUsername.status, 409)
assert.match((await usedUsername.json()).error, /username is already taken/)
const rejected = await request('/api/auth/login', { method: 'POST', body: { email, password: 'Incorrect test password' } })
assert.equal(rejected.status, 401)
assert.equal((await rejected.json()).error, 'Email or password is incorrect.')

const login = await request('/api/auth/login', { method: 'POST', body: { email: email.toUpperCase(), password: password.normalize('NFC') } })
assert.equal(login.status, 200)
const signedIn = await login.json()
assert.deepEqual(Object.keys(signedIn), ['user'])
assert.equal(signedIn.user.id, fan.user.id)
const loginToken = sessionToken(login)
assert.notEqual(loginToken, fanToken)
const profile = await request('/api/auth/me', { headers: { Cookie: `krikbuzz_session=${loginToken}` } })
assert.equal(profile.status, 200)
assert.deepEqual((await profile.json()).user, fan.user)

assert.equal((await request(simulation, { method: 'POST' })).status, 401)
assert.equal((await request(simulation, { method: 'POST', token: loginToken })).status, 403)

const adminFixture = new pg.Pool({ connectionString: process.env.DATABASE_URL })
try {
  await adminFixture.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [adminEmail, await hash(password)])
} finally {
  await adminFixture.end()
}
const secret = enrollAdmin(adminEmail)
const challenge = await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } })
assert.equal(challenge.status, 202)
assert.deepEqual(await challenge.json(), { mfaRequired: true })
assert.equal(challenge.headers.get('set-cookie'), null)
const adminCredentials = { email: adminEmail, password, code: await generate({ secret }) }
const completed = await Promise.all([1, 2].map(() =>
  request('/api/auth/login', { method: 'POST', body: adminCredentials })))
assert.deepEqual(completed.map(response => response.status).sort(), [200, 401])
assert.equal(completed.find(response => response.status === 401).headers.get('set-cookie'), null)
const adminLogin = completed.find(response => response.ok)
const admin = await adminLogin.json()
assert.deepEqual(Object.keys(admin), ['user'])
assert.equal(admin.user.role, 'admin')
assert.match(admin.user.username, /^fan_[0-9a-f]{24}$/)
const adminCookie = adminLogin.headers.get('set-cookie')?.split(';', 1)[0]
assert.ok(adminCookie)
assert.equal((await request(simulation, { method: 'POST', headers: { Cookie: adminCookie } })).status, 403)

const simulated = await Promise.all([1, 2].map(() => request(simulation, {
  method: 'POST', headers: { Cookie: adminCookie, 'X-Krikbuzz-Request': '1' },
})))
assert.ok(simulated.every((response) => response.status === 200))
const emitted = await Promise.all(simulated.map((response) => response.json()))
const sequences = emitted.map(({ ball }) => ball.seq).sort((a, b) => a - b)
assert.ok(sequences[1] > sequences[0])
const history = await request(`/api/matches/demo/balls?since=${sequences[0] - 1}`)
const persisted = (await history.json()).balls.map(({ seq }) => seq)
assert.ok(sequences.every((seq) => persisted.includes(seq)))

assert.equal((await request('/api/auth/logout', { method: 'POST', token: loginToken })).status, 204)
assert.equal((await request('/api/auth/me', { token: loginToken })).status, 401)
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
  const rotated = enrollAdmin(adminEmail, true)
  assert.notEqual(rotated, secret)
  assert.equal((await request('/api/auth/me', { headers: { Cookie: adminCookie } })).status, 401)
  const { rows: history } = await db.query(
    'SELECT action, target_id FROM admin_security_audit WHERE target_id = $1 ORDER BY id', [admin.user.id],
  )
  assert.deepEqual(history, [
    { action: 'admin_granted', target_id: admin.user.id },
    { action: 'admin_mfa_rotated', target_id: admin.user.id },
  ])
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
console.log('Auth API passed: uniform signup responses, email verification and replay rejection, account uniqueness, cookie-only sessions, and admin MFA.')
