import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'

const baseUrl = process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001'
assert.ok(process.env.DATABASE_URL, 'Set DATABASE_URL to the same local test database as the server.')
const id = randomUUID()
const email = `api-${id}@example.com`
const adminEmail = `admin-${id}@example.com`
const password = `Local fixture ${id}`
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

const signup = await request('/api/auth/signup', { method: 'POST', body: { email, name: 'Test Fan', password } })
assert.equal(signup.status, 201)
assert.match(signup.headers.get('set-cookie') ?? '', /HttpOnly/i)
assert.match(signup.headers.get('cache-control') ?? '', /no-store/i)
const fan = await signup.json()
assert.deepEqual(Object.keys(fan.user).sort(), ['email', 'id', 'name', 'role'])
assert.equal(fan.user.role, 'fan')
assert.match(fan.token, /^[A-Za-z0-9_-]{43}$/)

const duplicate = await request('/api/auth/signup', { method: 'POST', body: { email: email.toUpperCase(), name: 'Test Fan', password } })
assert.equal(duplicate.status, 409)
const rejected = await request('/api/auth/login', { method: 'POST', body: { email, password: 'Incorrect test password' } })
assert.equal(rejected.status, 401)
assert.equal((await rejected.json()).error, 'Email or password is incorrect.')

const login = await request('/api/auth/login', { method: 'POST', body: { email: email.toUpperCase(), password } })
assert.equal(login.status, 200)
const signedIn = await login.json()
assert.equal(signedIn.user.id, fan.user.id)
assert.notEqual(signedIn.token, fan.token)
const profile = await request('/api/auth/me', { token: signedIn.token })
assert.equal(profile.status, 200)
assert.deepEqual((await profile.json()).user, fan.user)

assert.equal((await request(simulation, { method: 'POST' })).status, 401)
assert.equal((await request(simulation, { method: 'POST', token: signedIn.token })).status, 403)

const adminAccount = await request('/api/auth/signup', { method: 'POST', body: { email: adminEmail, name: 'Test Admin', password } })
assert.equal(adminAccount.status, 201)
assert.equal((await adminAccount.json()).user.role, 'fan')
execFileSync(process.execPath, ['--import', 'tsx', 'server/grant-admin.ts', adminEmail], { stdio: 'pipe' })
const adminLogin = await request('/api/auth/login', { method: 'POST', body: { email: adminEmail, password } })
assert.equal(adminLogin.status, 200)
const admin = await adminLogin.json()
assert.equal(admin.user.role, 'admin')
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
console.log('Auth API passed: signup, duplicate email, login, session revocation, fan denial, and persisted admin simulation.')
