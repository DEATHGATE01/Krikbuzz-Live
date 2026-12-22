import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

export function sessionToken(response) {
  const cookie = response.headers.get('set-cookie') ?? ''
  const token = /^krikbuzz_session=([A-Za-z0-9_-]{43});/.exec(cookie)?.[1]
  assert.ok(token, 'Expected a session cookie')
  return token
}

export function enrollAdmin(email) {
  const output = execFileSync(process.execPath, ['--import', 'tsx', 'server/grant-admin.ts', email], { encoding: 'utf8' })
  const secret = output.trim().split(/\r?\n/).at(-1)
  assert.ok(/^[A-Z2-7]{26,}$/.test(secret ?? ''), 'Expected a fixture authenticator setup key')
  return secret
}
