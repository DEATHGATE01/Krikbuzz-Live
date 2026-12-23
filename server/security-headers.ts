import type { RequestHandler } from 'express'

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "style-src-attr 'none'",
  "img-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
]
const hostAuthority = /^(?:[a-z\d.-]+|\[[a-f\d:.]+\])(?::\d{1,5})?$/i

export const securityHeaders: RequestHandler = (request, response, next) => {
  const host = request.get('host')
  // Some browsers need the WebSocket source spelled out even when it is on the same host.
  const socket = host && hostAuthority.test(host) ? ` ${request.secure ? 'wss' : 'ws'}://${host}/ws` : ''
  response.set({
    'Content-Security-Policy': [...policy, `connect-src 'self'${socket}`].join('; '),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
  })
  if (request.secure) response.set('Strict-Transport-Security', 'max-age=31536000')
  next()
}
