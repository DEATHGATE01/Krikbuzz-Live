import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { signupPasswordError } from '../server/passwords.ts'
import { isPwnedPassword } from '../server/pwned-passwords.ts'

const email = 'example-fan-handle@example.com'
const validate = (password) => signupPasswordError(password, email, 'Example Fan')

assert.match(validate('🧩'.repeat(7)), /at least 8/)
assert.match(validate('e\u0301'.repeat(7)), /at least 8/)
assert.match(validate('🧩'.repeat(129)), /at most 128/)
assert.match(validate('123456789012345'), /common or too easy/)
assert.match(validate('Example-Fan-Handle'), /common or too easy/)
assert.match(signupPasswordError('match_fan', email, 'Example Fan', 'match_fan'), /common or too easy/)
assert.match(validate('password123'), /common or too easy/)
assert.match(validate(' '.repeat(15)), /common or too easy/)
assert.equal(validate('jade fern amber moth'), null)
assert.equal(validate('jade 🧩🌿茶'), null)
assert.equal(validate('🧩 café unique' + '🧩'.repeat(115)), null)
const sample = 'synthetic password used only by tests'
const hash = createHash('sha1').update(sample, 'utf8').digest('hex').toUpperCase()
const suffix = hash.slice(5)
const fakeRange = (count) => async (url, options) => {
  assert.equal(url, `https://api.pwnedpasswords.com/range/${hash.slice(0, 5)}`)
  assert.deepEqual(options.headers, { 'Add-Padding': 'true' })
  assert.equal(options.body, undefined)
  assert.equal(options.redirect, 'error')
  return new Response(`${suffix}:${count}\r\n`)
}
assert.equal(await isPwnedPassword(sample, fakeRange(5)), true)
assert.equal(await isPwnedPassword(sample, fakeRange(0)), false)
await assert.rejects(isPwnedPassword(sample, async () => new Response(null, { status: 503 })), /unavailable/)
await assert.rejects(isPwnedPassword(sample, async () => new Response('<html>not a range</html>')), /Invalid/)
console.log('Password policy passed: Unicode length, blocklists, passphrases, and k-anonymous breach screening.')
