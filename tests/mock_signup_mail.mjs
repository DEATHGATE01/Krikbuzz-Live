import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import nodemailer from 'nodemailer'

const directory = process.env.KRIKBUZZ_TEST_MAIL
assert.ok(directory, 'Use an isolated signup mail directory for regression tests.')

nodemailer.createTransport = (config) => {
  assert.equal(config.host, 'signup-fixture.invalid')
  assert.equal(config.secure, true)
  return {
    async sendMail({ to, text }) {
      const email = to.address
      const code = /signup code is (\d{6})\./.exec(text)?.[1]
      assert.ok(code, 'Signup email must contain a six-digit code')
      const name = createHash('sha256').update(email).digest('hex')
      await writeFile(join(directory, `${name}.json`), JSON.stringify({ email, code }), { mode: 0o600 })
    },
  }
}
