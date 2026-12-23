import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function sessionToken(response) {
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('krikbuzz_session=')) ?? ''
  const token = /^krikbuzz_session=([A-Za-z0-9_-]{43});/.exec(cookie)?.[1]
  assert.ok(token, 'Expected a session cookie')
  return token
}

export function signupCookie(response) {
  const cookie = response.headers.getSetCookie().find(value => value.startsWith('krikbuzz_signup='))
  assert.ok(cookie, 'Expected a signup challenge cookie')
  return cookie.split(';', 1)[0]
}

export function emailCode(email) {
  assert.ok(process.env.KRIKBUZZ_TEST_MAIL, 'Set the local signup test outbox.')
  const name = createHash('sha256').update(email.toLowerCase()).digest('hex')
  return JSON.parse(readFileSync(join(process.env.KRIKBUZZ_TEST_MAIL, `${name}.json`), 'utf8')).code
}

export function enrollAdmin(email, rotate = false) {
  const args = ['--import', 'tsx', 'server/grant-admin.ts', email]
  if (rotate) args.push('--rotate')
  const output = execFileSync(process.execPath, args, { encoding: 'utf8' })
  const secret = output.trim().split(/\r?\n/).at(-1)
  assert.ok(/^[A-Z2-7]{26,}$/.test(secret ?? ''), 'Expected a fixture authenticator setup key')
  return secret
}
