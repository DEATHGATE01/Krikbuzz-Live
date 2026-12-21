import { createHash, randomBytes } from 'node:crypto'
import { Algorithm, hash, verify } from '@node-rs/argon2'
import { Router, json, type Request, type Response } from 'express'
import { rateLimit } from 'express-rate-limit'
import type { Pool, PoolClient } from 'pg'
import { signupPasswordError } from './passwords'
import { isPwnedPassword } from './pwned-passwords'

const sessionCookie = 'krikbuzz_session'
const sessionLifetime = 12 * 60 * 60 * 1000
const hashOptions = { algorithm: Algorithm.Argon2id, memoryCost: 19456, timeCost: 2, parallelism: 1 }
const cookieOptions = {
  httpOnly: true,
  sameSite: 'strict' as const,
  secure: process.env.NODE_ENV === 'production',
  path: '/api',
}

type User = { id: number; email: string; name: string; username: string; role: 'fan' | 'admin' }
type Account = User & { password_hash: string; password_nfc: boolean }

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

function readSession(request: Request) {
  const authorization = request.get('authorization')
  if (authorization !== undefined) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(authorization)
    return bearer ? { token: bearer[1], browser: false } : null
  }
  const cookie = request.get('cookie')?.match(/(?:^|;\s*)krikbuzz_session=([A-Za-z0-9_-]{43})(?:;|$)/)
  return cookie ? { token: cookie[1], browser: true } : null
}

async function issueSession(database: Pick<PoolClient, 'query'>, userId: number) {
  const token = randomBytes(32).toString('base64url')
  const expires = new Date(Date.now() + sessionLifetime)
  await database.query('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [tokenDigest(token), userId, expires])
  return { token, expires }
}

function sendSession(response: Response, status: number, user: User, session: Awaited<ReturnType<typeof issueSession>>) {
  response.cookie(sessionCookie, session.token, { ...cookieOptions, expires: session.expires })
  response.status(status).json({ token: session.token, user })
}

export async function initializeAuth(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      email text NOT NULL UNIQUE,
      name text NOT NULL,
      password_hash text NOT NULL,
      role text NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin'))
    );
    ALTER TABLE users ADD COLUMN IF NOT EXISTS password_nfc boolean NOT NULL DEFAULT FALSE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS username text CHECK (username ~ '^[a-z0-9][a-z0-9_]{2,29}$');
    UPDATE users SET username = 'fan_' || id::text WHERE username IS NULL;
    ALTER TABLE users ALTER COLUMN username SET DEFAULT ('fan_' || left(replace(gen_random_uuid()::text, '-', ''), 24));
    ALTER TABLE users ALTER COLUMN username SET NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS users_username_key ON users (username);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash text PRIMARY KEY,
      user_id integer NOT NULL REFERENCES users (id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL
    );
    CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);
    DELETE FROM sessions WHERE expires_at <= NOW();
  `)
  const fallbackHash = await hash(randomBytes(32), hashOptions)
  const router = Router()
  const attempts = () => rateLimit({
    windowMs: 60_000,
    limit: 10,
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
    const name = typeof request.body?.name === 'string' ? request.body.name.trim() : ''
    if (!credentials || !name || name.length > 80) {
      response.status(400).json({ error: 'Enter a name, a valid email, and a password.' })
      return
    }
    const requestedUsername: unknown = request.body.username
    const enteredUsername = typeof requestedUsername === 'string' ? requestedUsername.trim() : null
    if (requestedUsername !== undefined && (enteredUsername === null || !/^[A-Za-z0-9][A-Za-z0-9_]{2,29}$/.test(enteredUsername))) {
      response.status(400).json({ error: 'Use 3–30 letters, numbers, or underscores for your username. Start with a letter or number.' })
      return
    }
    const username = enteredUsername?.toLowerCase() ?? null
    const password = credentials.password.normalize('NFC')
    const passwordError = signupPasswordError(password, credentials.email, name, username)
    if (passwordError) {
      response.status(400).json({ error: passwordError })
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
    const database = await pool.connect()
    try {
      await database.query('BEGIN')
      const created = await database.query<User>(
        username === null
          ? `INSERT INTO users (email, name, password_hash, password_nfc) VALUES ($1, $2, $3, TRUE)
             ON CONFLICT (email) DO NOTHING RETURNING id, email, name, username, role`
          : `INSERT INTO users (email, name, password_hash, password_nfc, username) VALUES ($1, $2, $3, TRUE, $4)
             ON CONFLICT (email) DO NOTHING RETURNING id, email, name, username, role`,
        username === null ? [credentials.email, name, passwordHash] : [credentials.email, name, passwordHash, username],
      )
      const user = created.rows[0]
      if (!user) {
        await database.query('ROLLBACK')
        response.status(409).json({ error: 'An account already exists with that email.' })
        return
      }
      const session = await issueSession(database, user.id)
      await database.query('COMMIT')
      sendSession(response, 201, user, session)
    } catch (error) {
      await database.query('ROLLBACK')
      if (typeof error === 'object' && error !== null && 'constraint' in error && error.constraint === 'users_username_key') {
        response.status(409).json({ error: 'That username is already taken. Choose another.' })
        return
      }
      throw error
    } finally {
      database.release()
    }
  })

  router.post('/login', attempts(), json({ limit: '4kb' }), async (request, response) => {
    const credentials = parseCredentials(request.body)
    if (!credentials) {
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }
    const accounts = await pool.query<Account>('SELECT id, email, name, username, role, password_hash, password_nfc FROM users WHERE email = $1', [credentials.email])
    const account = accounts.rows[0]
    const password = account?.password_nfc ? credentials.password.normalize('NFC') : credentials.password
    const valid = await verify(account?.password_hash ?? fallbackHash, password)
    if (!account || !valid) {
      response.status(401).json({ error: 'Email or password is incorrect.' })
      return
    }
    const { id, email, name, username, role } = account
    const session = await issueSession(pool, id)
    sendSession(response, 200, { id, email, name, username, role }, session)
  })

  async function findUser(request: Request) {
    const session = readSession(request)
    if (!session) return null
    const result = await pool.query<User>(
      `SELECT u.id, u.email, u.name, u.username, u.role FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > NOW()`, [tokenDigest(session.token)],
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
      return false
    }
    if (user.role !== 'admin' || !permitsWrite(request)) {
      response.status(403).json({ error: 'Admin access is required.' })
      return false
    }
    return true
  }

  return { router, requireAdmin, findUser, permitsWrite }
}
