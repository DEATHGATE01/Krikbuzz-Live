import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { verify } from 'otplib'
import type { Pool } from 'pg'

export function adminMfaKey() {
  const key = process.env.ADMIN_MFA_KEY
  return key && /^[a-f\d]{64}$/i.test(key) ? Buffer.from(key, 'hex') : null
}

export function encryptAdminSecret(secret: string, userId: number, key: Buffer) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(String(userId)))
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted])
}

function decryptAdminSecret(value: Buffer, userId: number, key: Buffer) {
  const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12))
  decipher.setAAD(Buffer.from(String(userId)))
  decipher.setAuthTag(value.subarray(12, 28))
  return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString('utf8')
}

type Factor = { secret: Buffer; last_step: number | null }

export async function completeAdminSignIn<T>(
  pool: Pool, userId: number, code: unknown,
  issue: (database: Pick<Pool, 'query'>) => Promise<T>,
) {
  const key = adminMfaKey()
  if (!key) return { status: 'unavailable' } as const
  if (code === undefined) {
    const factor = await pool.query('SELECT 1 FROM admin_factors WHERE user_id = $1', [userId])
    return { status: factor.rowCount ? 'required' : 'unenrolled' } as const
  }
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return { status: 'invalid' } as const

  const database = await pool.connect()
  try {
    await database.query('BEGIN')
    // The UPDATE takes the row lock and evaluates the limit again after a concurrent attempt.
    const { rows: [factor] } = await database.query<Factor>(`
      UPDATE admin_factors
      SET attempts = CASE WHEN attempt_window <= NOW() - INTERVAL '5 minutes' THEN 1 ELSE attempts + 1 END,
          attempt_window = CASE WHEN attempt_window <= NOW() - INTERVAL '5 minutes' THEN NOW() ELSE attempt_window END
      WHERE user_id = $1 AND (attempts < 5 OR attempt_window <= NOW() - INTERVAL '5 minutes')
      RETURNING secret, last_step
    `, [userId])
    if (!factor) {
      const existing = await database.query('SELECT 1 FROM admin_factors WHERE user_id = $1', [userId])
      await database.query('COMMIT')
      return { status: existing.rowCount ? 'limited' : 'unenrolled' } as const
    }
    const verification = await verify({
      secret: decryptAdminSecret(factor.secret, userId, key),
      token: code,
      epochTolerance: 15,
    })
    if (!verification.valid || !('timeStep' in verification) ||
        (factor.last_step !== null && verification.timeStep <= factor.last_step)) {
      await database.query('COMMIT')
      return { status: 'invalid' } as const
    }
    await database.query('UPDATE admin_factors SET last_step = $2, attempts = 0, attempt_window = NOW() WHERE user_id = $1',
      [userId, verification.timeStep])
    const session = await issue(database)
    await database.query('COMMIT')
    return { status: 'verified', session } as const
  } catch (error) {
    await database.query('ROLLBACK')
    throw error
  } finally {
    database.release()
  }
}
