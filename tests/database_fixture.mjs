import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import pg from 'pg'
import { verifyRuntimeDatabase } from '../server/database.ts'

const [operation, requestedRole] = process.argv.slice(2)
const databaseUrl = new URL(process.env.DATABASE_URL)
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(databaseUrl.hostname))
assert.ok(databaseUrl.pathname.endsWith('_test'))
const role = requestedRole ?? `krikbuzz_test_${randomBytes(10).toString('hex')}`
assert.match(role, /^krikbuzz_test_[a-f0-9]{20}$/)

const owner = new pg.Pool({ connectionString: databaseUrl.href })
async function removeRole() {
  await owner.query(`DROP OWNED BY "${role}"; DROP ROLE "${role}";`)
}

try {
  if (operation === 'cleanup') {
    await removeRole()
  } else {
    assert.equal(operation, 'setup')
    const password = randomBytes(32).toString('hex')
    await owner.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`)
    try {
      const args = ['--import', 'tsx', 'server/migrate.ts']
      const env = { ...process.env, DATABASE_MIGRATION_URL: databaseUrl.href, DATABASE_RUNTIME_ROLE: role }
      for (let attempt = 0; attempt < 2; attempt++) {
        execFileSync(process.execPath, args, { env, stdio: ['ignore', 'ignore', 'inherit'] })
      }
      await assert.rejects(verifyRuntimeDatabase(owner), /restricted runtime role/)

      databaseUrl.username = role
      databaseUrl.password = password
      const runtime = new pg.Pool({ connectionString: databaseUrl.href })
      try {
        await verifyRuntimeDatabase(runtime)
        const { rows: [access] } = await runtime.query(`
          SELECT has_table_privilege('public.users', 'DELETE') AS delete_users,
                 has_table_privilege('public.matches', 'INSERT') AS write_matches,
                 has_table_privilege('public.balls', 'TRUNCATE') AS truncate_balls,
                 has_table_privilege('public.krikbuzz_schema_migrations', 'INSERT') AS write_migrations,
                 has_column_privilege('public.users', 'role', 'UPDATE') AS promote_users,
                 has_column_privilege('public.users', 'role', 'INSERT') AS create_admins
        `)
        assert.ok(Object.values(access).every(value => value === false))
      } finally {
        await runtime.end()
      }
      console.log(JSON.stringify({ role, url: databaseUrl.href }))
    } catch (error) {
      await removeRole()
      throw error
    }
  }
} finally {
  await owner.end()
}
