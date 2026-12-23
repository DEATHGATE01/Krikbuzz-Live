import pg from 'pg'
import { generateSecret } from 'otplib'
import { adminMfaKey, encryptAdminSecret } from './admin-mfa'
import { securityAudit } from './security-audit'

const email = process.argv[2]?.trim().toLowerCase()
const rotate = process.argv[3] === '--rotate'
const key = adminMfaKey()
if (!email || !process.env.DATABASE_MIGRATION_URL || !key || process.argv.length !== (rotate ? 4 : 3)) {
  console.error('Set DATABASE_MIGRATION_URL and ADMIN_MFA_KEY, then run npm run admin:grant -- <existing account email> [--rotate].')
  process.exit(1)
}

const database = new pg.Client({ connectionString: process.env.DATABASE_MIGRATION_URL })
await database.connect()
try {
  await database.query('BEGIN')
  const { rows: [user] } = await database.query<{ id: number }>(
    "UPDATE users SET role = 'admin' WHERE email = $1 RETURNING id", [email],
  )
  if (!user) throw new Error('No account was found for that email.')
  const previous = await database.query('SELECT 1 FROM admin_factors WHERE user_id = $1', [user.id])
  const action = previous.rowCount ? 'admin_mfa_rotated' : 'admin_granted'
  const secret = generateSecret()
  const result = await database.query(`
    INSERT INTO admin_factors (user_id, secret) VALUES ($1, $2)
    ON CONFLICT (user_id) DO UPDATE
    SET secret = EXCLUDED.secret, last_step = NULL, attempts = 0, attempt_window = NOW()
    WHERE $3::boolean
  `, [user.id, encryptAdminSecret(secret, user.id, key), rotate])
  if (result.rowCount === 0) throw new Error('This admin already has an authenticator. Use --rotate to replace it.')
  await database.query('DELETE FROM sessions WHERE user_id = $1', [user.id])
  await database.query('INSERT INTO admin_security_audit (action, target_id) VALUES ($1, $2)', [action, user.id])
  await database.query('COMMIT')
  securityAudit.record({ event: action, targetId: user.id })
  console.log('Admin access requires an authenticator. Add this setup key as a time-based account:')
  console.log(secret)
} catch (error) {
  await database.query('ROLLBACK')
  // Database errors can include connection or statement details.
  console.error(error instanceof Error && !('code' in error) ? error.message : 'Could not configure admin access.')
  process.exitCode = 1
} finally {
  await database.end()
}
