import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { generate } from 'otplib'
import { emailCode, enrollAdmin, sessionToken, signupCookie } from './auth_fixtures.mjs'

const baseUrl = process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001'
assert.ok(process.env.DATABASE_URL, 'Use the same local test database as the app.')
const scope = randomUUID()
const password = `Local fixture ${scope}`
const match = '/api/matches/demo'
const buckets = ['0-5', '6-10', '11+']

function request(path, { body, token, headers = {}, method = body ? 'POST' : 'GET' } = {}) {
  return fetch(new URL(path, baseUrl), {
    method,
    headers: {
      ...headers,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
}

async function createUser(index) {
  const email = `${scope}-${index}@example.com`
  const username = `predict_${scope.replaceAll('-', '').slice(0, 16)}_${index}`
  const signup = await request('/api/auth/signup', { body: { username, email, password } })
  assert.equal(signup.status, 202)
  const response = await request('/api/auth/signup/verify', {
    body: { code: emailCode(email) }, headers: { Cookie: signupCookie(signup) },
  })
  assert.equal(response.status, 201)
  const { user } = await response.json()
  return { email, user, token: sessionToken(response) }
}

async function advance(token) {
  const response = await request(`${match}/simulate`, { method: 'POST', token })
  assert.equal(response.status, 200)
}

async function openWindow() {
  const response = await request(`${match}/predictions`)
  assert.equal(response.status, 200)
  return (await response.json()).window
}

async function currentOver(target) {
  const { balls } = await (await request(`${match}/balls?since=0`)).json()
  let legal = 0
  let wickets = 0
  let runs = 0
  let deliveries = 0
  for (const ball of balls.filter((item) => item.innings === target.innings)) {
    const over = Math.floor(legal / 6) + 1
    if (over > target.over) break
    if (over === target.over) {
      runs += ball.runs
      deliveries++
    }
    legal += Number(ball.legal)
    wickets += Number(ball.wicket)
  }
  return { runs, deliveries, complete: legal >= target.over * 6 || wickets === 10 }
}

const [admin, ...fans] = await Promise.all([0, 1, 2, 3].map(createUser))
const secret = enrollAdmin(admin.email)
assert.equal((await request(`${match}/simulate`, { method: 'POST', token: admin.token })).status, 401)
const login = await request('/api/auth/login', { body: { email: admin.email, password, code: await generate({ secret }) } })
assert.equal(login.status, 200)
admin.token = sessionToken(login)

let target = await openWindow()
for (let count = 0; !target && count < 20; count++) {
  await advance(admin.token)
  target = await openWindow()
}
assert.ok(target)

function predict(token, bucket) {
  return request(`${match}/predictions`, { token, body: { ...target, bucket } })
}

assert.equal((await predict(undefined, buckets[0])).status, 401)
assert.equal((await predict(fans[0].token, '12+')).status, 400)
const duplicateRace = await Promise.all([predict(fans[0].token, buckets[0]), predict(fans[0].token, buckets[0])])
assert.deepEqual(duplicateRace.map((response) => response.status).sort(), [201, 409])
const otherPicks = await Promise.all(fans.slice(1).map((fan, index) => predict(fan.token, buckets[index + 1])))
assert.deepEqual(otherPicks.map((response) => response.status), [201, 201])
const saved = await request(`${match}/predictions`, { token: fans[0].token })
assert.equal((await saved.json()).prediction?.bucket, buckets[0])
const earlyRanking = await (await request(`${match}/leaderboard`)).json()
assert.ok(!earlyRanking.leaderboard.some((leader) => fans.some((fan) => leader.userId === fan.user.id)))

let over = await currentOver(target)
for (let count = 0; over.deliveries === 0 && count < 20; count++) {
  await advance(admin.token)
  over = await currentOver(target)
}
assert.ok(over.deliveries > 0, 'The first delivery of the predicted over was published')
const locked = await predict(admin.token, buckets[0])
assert.equal(locked.status, 409)
assert.equal((await locked.json()).error, 'Predictions for that over are closed.')

for (let count = 0; !over.complete && count < 20; count++) {
  await advance(admin.token)
  over = await currentOver(target)
}
assert.ok(over.complete)
const actual = over.runs <= 5 ? 0 : over.runs <= 10 ? 1 : 2
const ranking = await (await request(`${match}/leaderboard`)).json()
for (let index = 0; index < fans.length; index++) {
  const expected = [10, 3, 0][Math.abs(actual - index)]
  const { id: userId, username } = fans[index].user
  assert.deepEqual(ranking.leaderboard.find((leader) => leader.userId === userId), { userId, username, points: expected })
}
console.log(`Predictions API passed: duplicate race, first-delivery lock, and correct/adjacent/wrong scoring for a ${over.runs}-run over.`)
