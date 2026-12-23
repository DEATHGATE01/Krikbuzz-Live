import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { requiredSchemaVersion } from './database'

const connectionString = process.env.DATABASE_MIGRATION_URL
const runtimeRole = process.env.DATABASE_RUNTIME_ROLE ?? 'krikbuzz_runtime'
if (!connectionString) throw new Error('Set DATABASE_MIGRATION_URL to the schema owner connection.')

const database = new pg.Client({ connectionString })
await database.connect()
try {
  await database.query('BEGIN')
  try {
    await database.query('SET LOCAL search_path TO public')
    await database.query("SELECT pg_advisory_xact_lock(hashtext('krikbuzz-schema-migrations'))")
    const { rows: [role] } = await database.query<{ separate: boolean }>(
      'SELECT EXISTS (SELECT FROM pg_roles WHERE rolname = $1 AND rolcanlogin AND rolname <> current_user) AS separate',
      [runtimeRole],
    )
    if (!role.separate) throw new Error('Create the runtime login role before migrating. It must differ from the migration role.')

    await database.query(`
      CREATE TABLE IF NOT EXISTS krikbuzz_schema_migrations (
        version integer PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      );
    `)
    const migrations = [
      '001-initial.sql', '002-admin-mfa.sql', '003-signup-verification.sql',
      '004-watch-room-quotas.sql', '005-admin-security-audit.sql',
    ]
    for (const [index, file] of migrations.entries()) {
      const version = index + 1
      const applied = await database.query('SELECT 1 FROM krikbuzz_schema_migrations WHERE version = $1', [version])
      if (applied.rowCount === 0) {
        await database.query(await readFile(new URL(file, new URL('./migrations/', import.meta.url)), 'utf8'))
        await database.query('INSERT INTO krikbuzz_schema_migrations (version) VALUES ($1)', [version])
      }
    }

    const grantee = pg.escapeIdentifier(runtimeRole)
    const { rows: [{ name }] } = await database.query<{ name: string }>('SELECT current_database() AS name')
    await database.query(`
      REVOKE CREATE ON SCHEMA public FROM PUBLIC, ${grantee};
      GRANT CONNECT ON DATABASE ${pg.escapeIdentifier(name)} TO ${grantee};
      GRANT USAGE ON SCHEMA public TO ${grantee};
      GRANT SELECT ON krikbuzz_schema_migrations, matches TO ${grantee};
      GRANT SELECT (id, email, username, role, password_hash, password_nfc),
            INSERT (email, username, password_hash, password_nfc) ON users TO ${grantee};
      GRANT SELECT, INSERT, DELETE ON sessions TO ${grantee};
      GRANT SELECT, INSERT, UPDATE, DELETE ON signup_challenges TO ${grantee};
      GRANT SELECT, INSERT, UPDATE ON watch_room_quotas TO ${grantee};
      GRANT SELECT ON admin_factors TO ${grantee};
      GRANT UPDATE (last_step, attempts, attempt_window) ON admin_factors TO ${grantee};
      GRANT SELECT, INSERT ON balls, predictions, chat_messages, chat_attempts, watch_rooms,
        watch_room_members, watch_room_invites, watch_room_messages, match_reactions, match_breaks,
        match_break_votes TO ${grantee};
      GRANT UPDATE (ai_commentary, commentary_next_at, commentary_attempts) ON balls TO ${grantee};
      GRANT UPDATE (points) ON predictions TO ${grantee};
      GRANT UPDATE (attempts) ON chat_attempts TO ${grantee};
    `)
    await database.query('COMMIT')
    console.log(`Krikbuzz database schema is ready at version ${requiredSchemaVersion}.`)
  } catch (error) {
    await database.query('ROLLBACK')
    throw error
  }
} finally {
  await database.end()
}
