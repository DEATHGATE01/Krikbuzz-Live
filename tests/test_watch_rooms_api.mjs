import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import pg from 'pg'
import WebSocket from 'ws'

const base = new URL(process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001')
const database = new URL(process.env.DATABASE_URL ?? 'postgres://localhost/missing')
const loopback = ['localhost', '127.0.0.1', '[::1]']
assert.ok(loopback.includes(base.hostname) && loopback.includes(database.hostname) && database.pathname.endsWith('_test'))
const db = new pg.Pool({ connectionString: database.href })
const path = '/api/matches/demo'
const accounts = []
const digest = (token) => createHash('sha256').update(token).digest('hex')

async function userFixture(name) {
  const token = randomBytes(32).toString('base64url')
  const username = `room_${name}_${randomUUID().slice(0, 8)}`
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO users (email, username, password_hash) VALUES ($1, $2, 'session fixture') RETURNING id`,
    [`${username}@example.test`, username],
  )
  const viewer = { id, username, token }
  accounts.push(viewer)
  await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, NOW() + interval '15 minutes')`, [digest(token), id])
  return viewer
}

async function request(route, { viewer, body, cookie = false, status = 200 } = {}) {
  const response = await fetch(new URL(`${path}${route}`, base), {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(viewer ? (cookie ? { Cookie: `krikbuzz_session=${viewer.token}` } : { Authorization: `Bearer ${viewer.token}` }) : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  })
  assert.ok([status].flat().includes(response.status), `${route}: ${response.status} ${await response.clone().text()}`)
  if (response.status === 429) {
    const seconds = Number(response.headers.get('retry-after'))
    assert.ok(seconds > 0 && seconds <= 3600)
  }
  return response.json()
}

let socket
try {
  const [host, relative, outsider] = await Promise.all(['host', 'relative', 'outsider'].map(userFixture))
  await request('/rooms', { status: 401 })
  await request('/rooms', { viewer: host, cookie: true, body: { name: 'Unverified' }, status: 403 })
  const { room, invite } = await request('/rooms', { viewer: host, body: { name: 'Test family stand' }, status: 201 })
  assert.deepEqual(Object.keys(room).sort(), ['id', 'name', 'owner'])
  assert.ok(room.owner)
  assert.match(invite.token, /^[A-Za-z0-9_-]{43}$/)

  const roomChat = `/rooms/${room.id}/chat`
  await request(roomChat, { status: 401 })
  await request(roomChat, { viewer: relative, status: 404 })
  assert.deepEqual((await request('/rooms', { viewer: outsider })).rooms, [])
  const joined = await request('/rooms/join', { viewer: relative, body: { token: invite.token } })
  assert.deepEqual(joined.room, { ...room, owner: false })
  await request('/rooms/join', { viewer: relative, body: { token: invite.token } })
  assert.deepEqual((await request('/rooms', { viewer: relative })).rooms, [joined.room])
  await request(`/rooms/${room.id}/invites`, { viewer: relative, body: {}, status: 404 })
  const renewed = await request(`/rooms/${room.id}/invites`, { viewer: host, body: {}, status: 201 })
  await db.query(`UPDATE watch_room_invites SET expires_at = NOW() - interval '1 second' WHERE digest = $1`, [digest(renewed.invite.token)])
  await request('/rooms/join', { viewer: outsider, body: { token: renewed.invite.token }, status: 404 })
  await request(roomChat, { viewer: outsider, body: { text: 'Outside this room' }, status: 404 })
  await request(roomChat, { viewer: outsider, status: 404 })

  const since = (await request('/balls?since=0')).balls.at(-1).seq
  const ws = new URL(`/ws?matchId=demo&chat=1&since=${since}`, base)
  ws.protocol = 'ws:'
  const publicEvents = []
  socket = new WebSocket(ws)
  socket.on('message', (raw) => {
    const event = JSON.parse(raw.toString())
    if (event.type === 'chat') publicEvents.push(event.message.text)
  })
  await once(socket, 'open')

  const privateText = `Room-only fixture ${randomUUID()}`
  const publicText = `Public fixture ${randomUUID()}`
  await request(roomChat, { viewer: host, body: { text: 'fixture moderation block' }, status: 422 })
  await request(roomChat, { viewer: host, body: { text: 'fixture moderation outage' }, status: 503 })
  assert.deepEqual((await request(roomChat, { viewer: relative })).messages, [])
  const privateMessage = await request(roomChat, { viewer: host, body: { text: privateText }, status: 201 })
  assert.equal((await request(roomChat, { viewer: relative })).messages[0].id, privateMessage.message.id)
  await request('/chat', { viewer: relative, body: { text: publicText }, status: 201 })
  const deadline = Date.now() + 5000
  while (!publicEvents.includes(publicText) && Date.now() < deadline) await sleep(50)
  assert.ok(publicEvents.includes(publicText))
  assert.ok(!publicEvents.includes(privateText))
  const { messages: publicHistory } = await request('/chat')
  assert.ok(publicHistory.some(({ text }) => text === publicText))
  assert.ok(!publicHistory.some(({ text }) => text === privateText))

  const [limitedHost, neighbor] = await Promise.all(['limited', 'neighbor'].map(userFixture))
  const creations = await Promise.all(Array.from({ length: 6 }, (_, index) => request('/rooms', {
    viewer: limitedHost, body: { name: `Quota room ${index}` }, status: [201, 429],
  })))
  assert.equal(creations.filter(({ room }) => room).length, 5)
  assert.match(creations.find(({ error }) => error).error, /Room creation limit reached/)
  const limitedRoom = creations.find(({ room }) => room)
  const inviteRoute = `/rooms/${limitedRoom.room.id}/invites`
  const invitations = await Promise.all(Array.from({ length: 16 }, () => request(inviteRoute, {
    viewer: limitedHost, body: {}, status: [201, 429],
  })))
  assert.equal(invitations.filter(({ invite }) => invite).length, 15)
  assert.match(invitations.find(({ error }) => error).error, /Invite creation limit reached/)

  await request(inviteRoute, { viewer: neighbor, body: {}, status: 404 })
  await request('/rooms/join', { viewer: neighbor, body: { token: limitedRoom.invite.token } })
  await request('/rooms', { viewer: neighbor, body: { name: 'Independent quota' }, status: 201 })
  await db.query("UPDATE watch_room_quotas SET resets_at = NOW() - INTERVAL '1 second' WHERE user_id = $1", [limitedHost.id])
  await request('/rooms', { viewer: limitedHost, body: { name: 'Fresh window' }, status: 201 })
  await request(inviteRoute, { viewer: limitedHost, body: {}, status: 201 })

  execFileSync(process.env.KRIKBUZZ_TEST_PYTHON ?? 'python', ['tests/test_watch_rooms_browser.py'], {
    env: { ...process.env, KRIKBUZZ_WATCH_FIXTURES: JSON.stringify([host, relative, outsider]) }, stdio: 'inherit',
  })
  console.log('Watch rooms passed: membership, expiring invites, per-account quotas, moderation, public socket isolation, and browser conversations.')
} finally {
  socket?.terminate()
  try { if (accounts.length) await db.query('DELETE FROM users WHERE id = ANY($1::int[])', [accounts.map(({ id }) => id)]) }
  finally { await db.end() }
}
