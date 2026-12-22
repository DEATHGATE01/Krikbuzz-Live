import pg from 'pg'

const email = process.argv[2]?.trim().toLowerCase()
if (!email || !process.env.DATABASE_MIGRATION_URL) {
  console.error('Set DATABASE_MIGRATION_URL and run npm run admin:grant -- <existing account email>.')
  process.exit(1)
}

const pool = new pg.Pool({ connectionString: process.env.DATABASE_MIGRATION_URL })
try {
  const result = await pool.query('UPDATE users SET role = $1 WHERE email = $2', ['admin', email])
  if (result.rowCount === 1) console.log('Granted admin access to the existing account.')
  else {
    console.error('No account was found for that email.')
    process.exitCode = 1
  }
} finally {
  await pool.end()
}
