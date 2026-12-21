import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'

const base = new URL(process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001')
const sockets = []

async function balls(since = 0) {
  const response = await fetch(new URL(`/api/matches/demo/balls?since=${since}`, base))
  assert.equal(response.status, 200)
  return (await response.json()).balls
}

function connect(since) {
  const url = new URL('/ws', base)
  url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = new URLSearchParams({ matchId: 'demo', since: String(since), commentary: '1' }).toString()
  const socket = new WebSocket(url)
  const messages = []
  let error
  socket.on('message', (raw) => messages.push(JSON.parse(raw.toString())))
  socket.on('error', (failure) => { error = failure })
  sockets.push(socket)
  return { socket, messages, error: () => error }
}

async function waitFor(read, description) {
  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    const item = await read()
    if (item) return item
    await sleep(80)
  }
  throw Error(`Timed out waiting for ${description}`)
}

try {
  const starting = (await balls()).at(-1).seq
  const watching = connect(starting)
  const first = await waitFor(() => {
    if (watching.error()) throw watching.error()
    return watching.messages.find((message) => message.type === 'ball' && message.seq === starting + 1)
  }, 'a new ball on the live socket')
  assert.equal(first.commentaryPending, true)
  assert.equal(first.aiCommentary ?? null, null)

  const arrived = await waitFor(() => watching.messages.find((message) => message.type === 'commentary' && message.seq === first.seq), 'the matching AI line')
  assert.ok(arrived.text)
  const positions = watching.messages
  const nextBall = positions.findIndex((message) => message.type === 'ball' && message.seq === first.seq + 1)
  assert.ok(nextBall >= 0 && nextBall < positions.indexOf(arrived), 'the next ball arrived before the delayed commentary')

  const stored = (await balls(first.seq - 1))[0]
  assert.equal(stored.aiCommentary, arrived.text)
  assert.equal(stored.commentaryPending, false)
  const replay = connect(first.seq)
  const recovered = await waitFor(() => replay.messages.find((message) => message.type === 'commentary' && message.seq === first.seq), 'commentary for an already seen ball after reconnect')
  assert.equal(recovered.text, arrived.text)
  console.log('Commentary API passed: fast ball delivery, delayed AI lines, PostgreSQL persistence, and reconnect replay.')
} finally {
  for (const socket of sockets) socket.terminate()
}
