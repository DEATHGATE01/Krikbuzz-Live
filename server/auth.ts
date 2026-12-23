import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { Algorithm, hash, verify } from '@node-rs/argon2'
import { Router, json, type Request, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool, PoolClient } from 'pg'
import { signupPasswordError } from './passwords'
import { isPwnedPassword } from './pwned-passwords'
import { completeAdminSignIn } from './admin-mfa'
import { createSignupMailer } from './signup-mail'
import { securityAudit } from './security-audit'

const sessionCookie = 'krikbuzz_session'
const sessionLifetime = 12 * 60 * 60 * 1000
const signupCookie = 'krikbuzz_signup'
const signupLifetime = 10 * 60 * 1000
const hashOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/api',
}
const signupCookieOptions = { ...cookieOptions, path: '/api/auth/signup/verify' }
const signupAddress = /^[a-z0-9!#$%&'*+\/=?^_`{|}~.-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/

type User = { id: number; email: string; username: string; role: 'fan' | 'admin' }
type Account = User & { password_hash: string; password_nfc: boolean }
type SignupChallenge = { email: string; username: string; password_hash: string; code_digest: Buffer }

function parseCredentials(body: unknown) {
  if (!body || typeof body !== 'object') return null
  const { email, password } = body as Record<string, unknown>
  if (typeof email !== 'string' || typeof password !== 'string') return null
  const normalized = email.trim().toLowerCase()
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null
  if (!password) return null
  return { email: normalized, password }
}

function tokenDigest(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

function signupCodeDigest(token: string, code: string) {
  return createHmac('sha256', token).update(code).digest()
}

function readSession(request: Request) {
  const authorization = request.get('authorization')
  if (authorization !== undefined) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization)
    return bearer ? { token: bearer[1], browser: false } : null
  }
  const cookie = request.get('cookie')?.match(/(?:^|;\s*)krikbuzz_session=([A-Za-z0-9_-]{43})(?:;|$)/)
  return cookie ? { token: cookie[1], browser: true } : null
}

async function issueSession(database: Pick<PoolClient, 'query'>, userId: number, adminVerified = false) {
  const token = randomBytes(32).toString('base64url')
  const expires = new Date(Date.now() + sessionLifetime)
  await database.query('INSERT INTO sessions (token_hash, user_id, expires_at, admin_verified) VALUES ($1, $2, $3, $4)',
    [tokenDigest(token), userId, expires, adminVerified])
  return { token, expires }
}

function sendSession(response: Response, status: number, user: User, session: Awaited<ReturnType<typeof issueSession>>) {
  response.cookie(sessionCookie, session.token, { ...cookieOptions, expires: session.expires })
  response.status(status).json({ user })
}

export async function initializeAuth(pool: Pool) {
  await pool.query('DELETE FROM sessions WHERE expires_at <= NOW()')
  await pool.query('DELETE FROM signup_challenges WHERE expires_at <= NOW()')
  const fallbackHash = await hash(randomBytes(32), hashOptions)
  const sendSignupCode = createSignupMailer()
  const router = Router()
  const attempts = (limit = 10) => rateLimit({
    windowMs: 60_000,
    limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many attempts. Try again in a minute.' },
  })

  router.use((_request, response, next) => {
    response.set('Cache-Control', 'no-store')
    next()
  })

  router.post('/signup', attempts(), json({ limit: '4kb' }), async (request, response) => {
    const credentials = parseCredentials(request.body)
    if (!credentials || !signupAddress.test(credentials.email)) {
      response.status(400).json({ error: 'Enter a valid email and password.' })
      return
    }
    const requestedUsername: unknown = request.body.username
    const enteredUsername = typeof requestedUsername === 'string' ? requestedUsername.trim() : ''
    if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(enteredUsername)) {
      response.status(400).json({ error: 'Use 3–30 letters, numbers, or underscores for your username. Start with a letter or number.' })
      return
    }
    const username = enteredUsername.toLowerCase()
    const password = credentials.password.normalize('NFC')
    const passwordError = signupPasswordError(password, credentials.email, username)
    if (passwordError) {
      response.status(400).json({ error: passwordError })
      return
    }
    if (!sendSignupCode) {
      response.status(503).json({ error: 'Signup emails are temporarily unavailable. Try again later.' })
      return
    }
    let breached: boolean
    try {
      breached = await isPwnedPassword(password)
    } catch {
      response.status(503).json({ error: 'Password safety check is temporarily unavailable. Try again shortly.' })
      return
    }
    if (breached) {
      response.status(400).json({ error: 'This password has appeared in a known data breach. Choose a different password.' })
      return
    }
    const passwordHash = await hash(password, hashOptions)
    const token = randomBytes(32).toString('base64url')
    const code = String(randomInt(1_000_000)).padStart(6, '0')
    await pool.query('DELETE FROM signup_challenges WHERE expires_at <= NOW()')
    const challenge = await pool.query(`
      INSERT INTO signup_challenges (email, username, password_hash, token_hash, code_digest)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (email) DO UPDATE SET username = EXCLUDED.username, password_hash = EXCLUDED.password_hash,
        token_hash = EXCLUDED.token_hash, code_digest = EXCLUDED.code_digest,
        sent_at = EXCLUDED.sent_at, expires_at = EXCLUDED.expires_at, attempts = 0
      WHERE signup_challenges.sent_at <= NOW() - INTERVAL '1 minute'
    `, [credentials.email, username, passwordHash, tokenDigest(token), signupCodeDigest(token, code)])
    if (challenge.rowCount) {
      try {
        await sendSignupCode(credentials.email, code)
      } catch {
        console.error('Could not deliver a signup verification email.')
      }
    }
    response.cookie(signupCookie, token, { ...signupCookieOptions, maxAge: signupLifetime })
    response.status(202).json({ verificationRequired: true })
  })

  router.post('/signup/verify', attempts(30), json({ limit: '1kb' }), async (request, response) => {
    const token = /(?:^|;\s*)krikbuzz_signup=([A-Za-z0-9_-]{43})(?:;|$)/.exec(request.get('cookie') ?? '')?.[1]
    const code: unknown = request.body?.code
    const invalid = () => response.status(400).json({ error: 'That code is invalid or expired.' })
    if (!token || typeof code !== 'string' || !/^\d{6}$/.test(code)) {
      invalid()
      return
    }
    const database = await pool.connect()
    try {
      await database.query('BEGIN')
      const { rows: [challenge] } = await database.query<SignupChallenge>(`
        UPDATE signup_challenges SET attempts = attempts + 1
        WHERE token_hash = $1 AND expires_at > NOW() AND attempts < 5
        RETURNING email, username, password_hash, code_digest
      `, [tokenDigest(token)])
      if (!challenge || !timingSafeEqual(challenge.code_digest, signupCodeDigest(token, code))) {
        await database.query('COMMIT')
        invalid()
        return
      }
      await database.query('DELETE FROM signup_challenges WHERE token_hash = $1', [tokenDigest(token)])
      const created = await database.query<User>(
        `INSERT INTO users (email, username, password_hash, password_nfc) VALUES ($1, $2, $3, TRUE)
         ON CONFLICT DO NOTHING RETURNING id, email, username, role`,
        [challenge.email, challenge.username, challenge.password_hash],
      )
      const user = created.rows[0]
      if (!user) {
        const accounts = await database.query('SELECT 1 FROM users WHERE email = $1', [challenge.email])
        await database.query('COMMIT')
        response.clearCookie(signupCookie, signupCookieOptions).status(409).json({
          error: accounts.rowCount ? 'Use Log in to access your account.' : 'That username is already taken. Go back to choose another.',
        })
        return
      }
      const session = await issueSession(database, user.id)
      await database.query('COMMIT')
      response.clearCookie(signupCookie, signupCookieOptions)
      sendSession(response, 201, user, session)
    } catch (error) {
      await database.query('ROLLBACK')
      throw error
    } finally {
      database.release()
    }
  })

  router.post('/login', attempts(), json({ limit: '4kb' }), async (request, response) => {
    const credentials = parseCredentials(request.body)
    if (!credentials) {
      securityAudit.signInFailed(request.ip, 'credentials')
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }
    const accounts = await pool.query<Account>('SELECT id, email, username, role, password_hash, password_nfc FROM users WHERE email = $1', [credentials.email])
    const account = accounts.rows[0]
    const password = account?.password_nfc ? credentials.password.normalize('NFC') : credentials.password
    const valid = await verify(account?.password_hash ?? fallbackHash, password)
    if (!account || !valid) {
      securityAudit.signInFailed(request.ip, 'credentials')
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }
    const { id, email, username, role } = account
    if (role === 'admin') {
      const result = await completeAdminSignIn(pool, id, request.body?.code, (database) => issueSession(database, id, true))
      switch (result.status) {
        case 'verified':
          sendSession(response, 200, { id, email, username, role }, result.session)
          return
        case 'required':
          response.status(202).json({ mfaRequired: true })
          return
        case 'unenrolled':
          response.status(403).json({ error: 'An operator must set up your authenticator before you can sign in.' })
          return
        case 'limited':
          response.set('Retry-After', '300').status(429).json({ error: 'Too many authenticator attempts. Try again in five minutes.' })
          return
        case 'unavailable':
          response.status(503).json({ error: 'Admin sign-in is temporarily unavailable.' })
          return
        case 'invalid':
          securityAudit.signInFailed(request.ip, 'admin_mfa', id)
          response.status(401).json({ error: 'Authenticator code is incorrect or expired.' })
          return
      }
    }
    const session = await issueSession(pool, id)
    sendSession(response, 200, { id, email, username, role }, session)
  })

  async function findUser(request: Request) {
    const session = readSession(request)
    if (!session) return null
    const result = await pool.query<User>(
      `SELECT u.id, u.email, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()
         AND (u.role = 'fan' OR s.admin_verified)`, [tokenDigest(session.token)],
    )
    return result.rows[0] ?? null
  }

  function permitsWrite(request: Request) {
    return !readSession(request)?.browser || request.get('X-Krikbuzz-Request') === '1'
  }

  router.get('/me', async (request, response) => {
    const user = await findUser(request)
    if (!user) {
      response.status(401).json({ error: 'Log in first.' })
      return
    }
    response.json({ user })
  })

  router.post('/logout', async (request, response) => {
    if (!permitsWrite(request)) {
      response.status(403).json({ error: 'The request could not be verified.' })
      return
    }
    const session = readSession(request)
    if (session) await pool.query('DELETE FROM sessions WHERE token_hash = $1', [tokenDigest(session.token)])
    response.clearCookie(sessionCookie, cookieOptions).status(204).end()
  })

  async function requireAdmin(request: Request, response: Response) {
    const user = await findUser(request)
    if (!user) {
      response.status(401).json({ error: 'Log in first.' })
      return null
    }
    if (user.role !== 'admin' || !permitsWrite(request)) {
      response.status(403).json({ error: 'Admin access is required.' })
      return null
    }
    return user
  }

  return { router, requireAdmin, findUser, permitsWrite }
}
