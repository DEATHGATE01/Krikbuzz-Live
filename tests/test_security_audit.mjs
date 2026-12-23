import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as sleep } from 'node:timers/promises'
import { createSecurityAudit } from '../server/security-audit.ts'

const output = []
let clock = Date.now()
const audit = createSecurityAudit((record) => output.push(record), () => clock)
for (let attempt = 0; attempt < 6; attempt++) audit.signInFailed('192.0.2.15', 'credentials')
assert.equal(output.filter(({ level }) => level === 'warning').length, 1)
clock += 5 * 60_000
for (let attempt = 0; attempt < 5; attempt++) audit.signInFailed('192.0.2.15', 'credentials')
assert.equal(output.filter(({ level }) => level === 'warning').length, 2)
audit.watchRoomLimited('room', 1, 60)
audit.watchRoomLimited('room', 1, 60)
audit.watchRoomLimited('invite', 1, 60)
audit.watchRoomLimited('room', 2, 60)
assert.equal(output.filter(({ event }) => event === 'room_creation_limited').length, 2)
clock += 61_000
audit.watchRoomLimited('room', 1, 60)
assert.equal(output.filter(({ event }) => event === 'room_creation_limited').length, 3)

const base = new URL(process.env.KRIKBUZZ_TEST_URL)
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname))
const email = `security-fixture-${randomUUID()}@example.test`
const password = `security-fixture-password-${randomUUID()}`
const ip = '192.0.2.152'
const logPath = process.env.KRIKBUZZ_TEST_SECURITY_LOG
assert.ok(logPath)
const offset = (await readFile(logPath)).length
for (let attempt = 0; attempt < 6; attempt++) {
  const response = await fetch(new URL('/api/auth/login', base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
    body: JSON.stringify({ email, password }),
    signal: AbortSignal.timeout(3000),
  })
  assert.equal(response.status, 401)
  await response.arrayBuffer()
}

await sleep(100)
const contents = await readFile(logPath)
const latest = contents.subarray(offset).toString('utf8')
for (const secret of [email, password, ip]) assert.ok(!latest.includes(secret), 'Sensitive input appeared in security logs')
const parse = (data) => data.split(/\r?\n/).filter(line => line.startsWith('{"log":"security"')).map(line => JSON.parse(line))
const recorded = parse(latest)
const failed = recorded.filter(({ event }) => event === 'sign_in_failed')
assert.equal(failed.length, 6)
assert.ok(failed.every(({ source }) => /^[a-f0-9]{24}$/.test(source) && source === failed[0].source))
assert.ok(failed.every((event) => Object.keys(event).sort().join(',') === 'event,level,log,reason,source,time'))
const warnings = recorded.filter(({ event }) => event === 'repeated_sign_in_failures')
assert.equal(warnings.length, 1)
assert.equal(warnings[0].count, 5)
const all = parse(contents.toString('utf8'))
for (const event of ['room_creation_limited', 'invite_creation_limited', 'room_created', 'invite_created', 'admin_match_advanced']) {
  assert.ok(all.some((row) => row.event === event), `Missing ${event} event`)
}
console.log('Security audit passed for threshold warnings, deduplication, redaction, and recorded room and admin activity.')
