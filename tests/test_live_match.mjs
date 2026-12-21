import assert from 'node:assert/strict'
import { once } from 'node:events'
import WebSocket from 'ws'

const base = process.env.KRIKBUZZ_TEST_URL ?? 'http://127.0.0.1:3001'
const clientCount = Number(process.env.KRIKBUZZ_TEST_CLIENTS ?? 50)
const openSockets = new Set()

async function api(path) {
  const response = await fetch(new URL(path, base))
  assert.equal(response.status, 200, path)
  return response.json()
}

function deliveries(since, count) {
  const url = new URL('/ws', base)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.search = new URLSearchParams({ matchId: 'demo', since: String(since) }).toString()
  const socket = new WebSocket(url)
  openSockets.add(socket)

  return new Promise((resolve, reject) => {
    const items = []
    const timeout = setTimeout(() => {
      socket.terminate()
      reject(new Error(`Received ${items.length} of ${count} required deliveries`))
    }, 15000)

    socket.on('message', (data) => {
      const event = JSON.parse(data.toString())
      items.push({ event, receivedAt: Date.now() })
      if (items.length === count) {
        clearTimeout(timeout)
        socket.close()
        resolve(items)
      }
    })
    socket.once('error', reject)
    socket.once('close', () => {
      clearTimeout(timeout)
      openSockets.delete(socket)
      if (items.length < count) reject(new Error('Socket closed before all required deliveries arrived'))
    })
  })
}

try {
  assert.deepEqual(await api('/api/health'), { status: 'ok' })
  assert.ok((await api('/api/matches')).matches.some(({ id }) => id === 'demo'))
  const { balls } = await api('/api/matches/demo/balls?since=0')
  const latest = balls.at(-1).seq
  const result = await Promise.all(Array.from({ length: clientCount }, () => deliveries(latest, 3)))
  const expected = [latest + 1, latest + 2, latest + 3]
  let slowest = 0
  for (const received of result) {
    assert.deepEqual(received.map(({ event }) => event.seq), expected)
    for (const { event, receivedAt } of received) {
      assert.equal(event.type, 'ball')
      if (event.publishedAt !== undefined) slowest = Math.max(slowest, receivedAt - event.publishedAt)
    }
  }
  if (new URL(base).hostname === '127.0.0.1') {
    assert.ok(result.every((items) => items.some(({ event }) => event.publishedAt !== undefined)))
    assert.ok(slowest < 1000, `Slowest local live delivery took ${slowest} ms`)
  }

  const { balls: persisted } = await api(`/api/matches/demo/balls?since=${latest}`)
  assert.deepEqual(persisted.slice(0, 3).map((ball) => ball.seq), expected)
  const replayAndLive = await deliveries(latest, persisted.length + 1)
  assert.deepEqual(replayAndLive.map(({ event }) => event.seq), [...persisted.map((ball) => ball.seq), persisted.at(-1).seq + 1])
  console.log(`${clientCount} clients received 3 deliveries each; slowest measured local fan-out: ${slowest} ms. REST history and WebSocket replay agreed.`)
} finally {
  const closePromises = Array.from(openSockets, (socket) => {
    const closed = once(socket, 'close').catch(() => undefined)
    socket.terminate()
    return closed
  })
  await Promise.all(closePromises)
}
