import type { Pool } from 'pg'

export const requiredSchemaVersion = 3

export async function verifyRuntimeDatabase(pool: Pool) {
  const { rows: [access] } = await pool.query<{ elevated: boolean }>(`
    SELECT has_schema_privilege(current_user, 'public', 'CREATE')
        OR has_database_privilege(current_user, current_database(), 'CREATE')
        OR EXISTS (
          SELECT FROM pg_roles
          WHERE (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR
                 rolname IN ('rds_superuser', 'pg_write_all_data', 'pg_read_all_data'))
            AND pg_has_role(current_user, oid, 'MEMBER')
        )
        OR EXISTS (
          SELECT FROM pg_class
          WHERE relnamespace = 'public'::regnamespace
            AND relkind IN ('r', 'p', 'S')
            AND pg_has_role(current_user, relowner, 'MEMBER')
        ) AS elevated
  `)
  if (access.elevated) throw new Error('DATABASE_URL must use a restricted runtime role with no schema or table ownership.')

  const { rows: [schema] } = await pool.query<{ ready: boolean }>(
    'SELECT EXISTS (SELECT FROM public.krikbuzz_schema_migrations WHERE version = $1) AS ready',
    [requiredSchemaVersion],
  ).catch((error: { code?: string }) => {
    if (error.code === '42P01' || error.code === '42501') {
      throw new Error('Run npm run db:migrate and grant access to the database runtime role.')
    }
    throw error
  })
  if (!schema.ready) throw new Error('Run npm run db:migrate before starting the server.')

  const { rows: [users] } = await pool.query<{ canAssignRoles: boolean }>(`
    SELECT has_column_privilege(current_user, 'public.users', 'role', 'UPDATE')
        OR has_column_privilege(current_user, 'public.users', 'role', 'INSERT') AS "canAssignRoles"
  `)
  if (users.canAssignRoles) throw new Error('The runtime database role must not be able to assign account roles.')
}
