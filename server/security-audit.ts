import { createHmac, randomBytes } from 'node:crypto'
import { ipKeyGenerator } from 'express-rate-limit'

type AuditEvent =
  | { event: 'admin_granted' | 'admin_mfa_rotated'; targetId: number }
  | { event: 'admin_match_advanced'; actorId: number }
  | { event: 'sign_in_failed'; source: string; reason: 'credentials' | 'admin_mfa'; actorId?: number }
  | { event: 'repeated_sign_in_failures'; source: string; count: number }
  | { event: 'room_created' | 'invite_created'; actorId: number; roomId: string }
  | { event: 'room_creation_limited' | 'invite_creation_limited'; actorId: number; retryAfter: number }

type AuditRecord = AuditEvent & {
  log: 'security'
  time: string
  level: 'info' | 'warning'
}

const failureWindow = 5 * 60_000
const failureThreshold = 5
const trackedSources = 8192

export function createSecurityAudit(emit = (record: AuditRecord) => console.error(JSON.stringify(record)), now = Date.now) {
  const key = randomBytes(32)
  const failures = new Map<string, { count: number; resetsAt: number }>()
  const quotaAlerts = new Map<string, number>()

  function track<T>(entries: Map<string, T>, subject: string, value: T) {
    entries.delete(subject)
    entries.set(subject, value)
    if (entries.size > trackedSources) entries.delete(entries.keys().next().value!)
  }

  function record(event: AuditEvent, level: AuditRecord['level'] = 'info') {
    emit({ log: 'security', time: new Date(now()).toISOString(), level, ...event })
  }

  function signInFailed(ip: string | undefined, reason: 'credentials' | 'admin_mfa', actorId?: number) {
    const network = ip ? ipKeyGenerator(ip) : 'unknown'
    const source = createHmac('sha256', key).update(network).digest('hex').slice(0, 24)
    record({ event: 'sign_in_failed', source, reason, actorId })
    const time = now()
    const previous = failures.get(source)
    const window = previous && previous.resetsAt > time ? previous : { count: 0, resetsAt: time + failureWindow }
    window.count += 1
    track(failures, source, window)
    if (window.count === failureThreshold) {
      record({ event: 'repeated_sign_in_failures', source, count: window.count }, 'warning')
    }
  }

  function watchRoomLimited(action: 'room' | 'invite', actorId: number, retryAfter: number) {
    const subject = `${action}:${actorId}`
    const time = now()
    if ((quotaAlerts.get(subject) ?? 0) > time) return
    track(quotaAlerts, subject, time + retryAfter * 1000)
    record({ event: action === 'room' ? 'room_creation_limited' : 'invite_creation_limited', actorId, retryAfter }, 'warning')
  }

  return { record, signInFailed, watchRoomLimited }
}

export const securityAudit = createSecurityAudit()
