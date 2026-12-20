import pg from 'pg';

export function connect(config, password, database = 'skiff_lab') {
  return new pg.Pool({
    host: '127.0.0.1', port: config.pg, user: 'skiff_lab', password, database,
    options: '-c search_path=skiff_lab -c statement_timeout=20000 -c timezone='+Intl.DateTimeFormat().resolvedOptions().timeZone, max: 5,
    connectionTimeoutMillis: 4000, idleTimeoutMillis: 5000
  })
}

export async function transaction(pool, run) {
  const db = await pool.connect()
  try {
    await db.query('BEGIN')
    const result = await run(db)
    await db.query('COMMIT')
    return result
  } catch (e) {
    await db.query('ROLLBACK')
    throw e
  } finally { db.release() }
}
