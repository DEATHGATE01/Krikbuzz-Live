import type { IncomingMessage, Server } from 'node:http'
import { isIP } from 'node:net'
import type { Duplex } from 'node:stream'
import { ipKeyGenerator } from 'express-rate-limit'
import { WebSocket, WebSocketServer } from 'ws'

const defaultLimits = {
  activePerNetwork: 256,
  activeTotal: 512,
  attemptsPerNetwork: 400,
  attemptsTotal: 1200,
  windowMs: 30_000,
}

function networkKey(request: IncomingMessage, trustLoopback: boolean, trustRender: boolean) {
  const remote = request.socket.remoteAddress ?? 'unknown'
  const forwarded = request.headers['x-forwarded-for']
  // The configured loopback proxy overwrites this header with one address.
  let address = remote
  if (trustLoopback && remote === '127.0.0.1' && typeof forwarded === 'string' && isIP(forwarded)) {
    address = forwarded
  } else if (trustRender && typeof forwarded === 'string') {
    const lastHop = forwarded.split(',').at(-1)?.trim()
    if (lastHop && isIP(lastHop)) address = lastHop
  }
  return ipKeyGenerator(address)
}

function retryLater(socket: Duplex, seconds: number) {
  socket.end(`HTTP/1.1 429 Too Many Requests\r\nRetry-After: ${seconds}\r\nCache-Control: no-store\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
}

export function protectLiveSockets(server: Server, trustLoopback: boolean, limits = defaultLimits, trustRender = false) {
  const hub = new WebSocketServer({ noServer: true, maxPayload: 4096 })
  const active = new Map<string, number>()
  const attempts = new Map<string, number>()
  let totalActive = 0
  let totalAttempts = 0
  let resetAt = 0

  const awaitingPong = new WeakSet<WebSocket>()
  const heartbeat = setInterval(() => {
    for (const client of hub.clients) {
      if (client.readyState !== WebSocket.OPEN) continue
      if (awaitingPong.has(client)) {
        client.terminate()
      } else {
        awaitingPong.add(client)
        client.ping()
      }
    }
  }, 30_000)
  heartbeat.unref()
  server.once('close', () => clearInterval(heartbeat))

  return (request: IncomingMessage, socket: Duplex, head: Buffer, attach: (client: WebSocket) => void) => {
    const network = networkKey(request, trustLoopback, trustRender)
    const current = active.get(network) ?? 0
    if (current >= limits.activePerNetwork || totalActive >= limits.activeTotal) {
      retryLater(socket, 5)
      return
    }

    const now = performance.now()
    if (now >= resetAt) {
      attempts.clear()
      totalAttempts = 0
      resetAt = now + limits.windowMs
    }
    const recent = attempts.get(network) ?? 0
    if (recent >= limits.attemptsPerNetwork || totalAttempts >= limits.attemptsTotal) {
      retryLater(socket, Math.ceil((resetAt - now) / 1000))
      return
    }
    attempts.set(network, recent + 1)
    totalAttempts += 1
    active.set(network, current + 1)
    totalActive += 1
    socket.once('close', () => {
      const remaining = (active.get(network) ?? 1) - 1
      if (remaining === 0) active.delete(network)
      else active.set(network, remaining)
      totalActive -= 1
    })

    hub.handleUpgrade(request, socket, head, (client) => {
      client.on('pong', () => awaitingPong.delete(client))
      attach(client)
    })
  }
}
