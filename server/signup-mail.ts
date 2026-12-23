import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import nodemailer from 'nodemailer'

type SignupMailer = (email: string, code: string) => Promise<void>

export function createSignupMailer(): SignupMailer | null {
  const endpoint = process.env.SIGNUP_SMTP_URL
  const from = process.env.SIGNUP_FROM_EMAIL
  const directory = process.env.DEV_SIGNUP_OUTBOX
  if (!endpoint && directory && process.env.NODE_ENV !== 'production' && process.env.HOST === '127.0.0.1') {
    return async (email, code) => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const name = createHash('sha256').update(email).digest('hex')
      await writeFile(join(directory, `${name}.json`), JSON.stringify({ email, code }), { mode: 0o600 })
    }
  }
  if (!endpoint || !from) return null

  const url = URL.parse(endpoint)
  if (!url?.hostname || !['smtp:', 'smtps:'].includes(url.protocol)) {
    throw new Error('SIGNUP_SMTP_URL must be an SMTP or SMTPS URL.')
  }
  const secure = url.protocol === 'smtps:'
  const transport = nodemailer.createTransport({
    host: url.hostname,
    port: url.port ? Number(url.port) : secure ? 465 : 587,
    secure,
    requireTLS: !secure,
    auth: url.username ? { user: decodeURIComponent(url.username), pass: decodeURIComponent(url.password) } : undefined,
    connectionTimeout: 5000,
    greetingTimeout: 5000,
    socketTimeout: 8000,
    disableFileAccess: true,
    disableUrlAccess: true,
  })
  return async (email, code) => {
    await transport.sendMail({
      from,
      to: { address: email, name: '' },
      subject: 'Your Krikbuzz signup code',
      text: `Your Krikbuzz signup code is ${code}. It expires in 10 minutes. If you did not request a Krikbuzz account, ignore this email.`,
    })
  }
}
