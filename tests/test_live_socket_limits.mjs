import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import WebSocket from 'ws'
import { protectLiveSockets } from '../server/live-sockets.ts'

async function withGateway(trustLoopback, limits, test, trustRender = false) {
  const server = createServer()
  const attached = []
  const upgrade = protectLiveSockets(server, trustLoopback, limits, trustRender)
  server.on('upgrade', (request, socket, head) => {
    upgrade(request, socket, head, (client) => attached.push(client))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = `ws://127.0.0.1:${server.address().port}/ws`

  function open(address) {
    return new Promise((resolve, reject) => {
      const client = new WebSocket(url, { headers: { 'X-Forwarded-For': address }, handshakeTimeout: 3000 })
      client.once('error', reject)
      client.once('open', () => resolve({ status: 101, client }))
      client.once('unexpected-response', (_request, response) => {
        response.resume()
        resolve({ status: response.statusCode, retryAfter: Number(response.headers['retry-after']) })
        client.terminate()
      })
    })
  }

  try {
    await test(open, attached)
  } finally {
    for (const client of attached) client.terminate()
    await new Promise((resolve) => server.close(resolve))
  }
}

function assertLimited(response) {
  assert.equal(response.status, 429)
  assert.ok(response.retryAfter > 0)
}

const connectionLimits = { activePerNetwork: 2, activeTotal: 3, attemptsPerNetwork: 10, attemptsTotal: 20, windowMs: 3000 }
await withGateway(true, connectionLimits, async (open, attached) => {
  const first = await open('2001:db8:1:aa00::1')
  assert.equal(first.status, 101)
  assert.equal((await open('2001:db8:1:aaff::2')).status, 101)
  assertLimited(await open('2001:db8:1:aa00::3'))
  assert.equal((await open('2001:db8:2::1')).status, 101)
  assertLimited(await open('2001:db8:2::2'))

  const closed = once(attached[0], 'close')
  first.client.close()
  await closed
  assert.equal((await open('2001:db8:1:aa00::3')).status, 101)
})

await withGateway(false, { ...connectionLimits, activePerNetwork: 1 }, async (open) => {
  assert.equal((await open('192.0.2.10')).status, 101)
  assertLimited(await open('192.0.2.20'))
})

await withGateway(false, { ...connectionLimits, activePerNetwork: 1 }, async (open) => {
  assert.equal((await open('198.51.100.1, 203.0.113.10')).status, 101)
  assert.equal((await open('198.51.100.1, 203.0.113.20')).status, 101)
  assertLimited(await open('198.51.100.2, 203.0.113.10'))
}, true)

await withGateway(true, { ...connectionLimits, attemptsPerNetwork: 2, attemptsTotal: 3 }, async (open, attached) => {
  async function visit(address) {
    const response = await open(address)
    assert.equal(response.status, 101)
    const closed = once(attached.at(-1), 'close')
    response.client.close()
    await closed
  }
  await visit('192.0.2.10')
  await visit('192.0.2.10')
  assertLimited(await open('192.0.2.10'))
  await visit('192.0.2.20')
  assertLimited(await open('192.0.2.30'))
  await sleep(connectionLimits.windowMs)
  await visit('192.0.2.10')
})

console.log('Live socket limits passed for shared networks, reconnects, trusted proxy addresses and handshake windows.')
