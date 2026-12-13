// PostgreSQL: a pool, transactions, and the migrations (plain SQL files, run in name order).
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;
/** Anything that runs a query: the pool, or a transaction's client. */
export type Queryable = Pick<pg.Pool, 'query'>;

export function connect(databaseUrl: string): Db {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 5 });
  pool.on('error', () => {}); // an idle client dropped by the server is replaced on the next query
  return pool;
}

export async function transaction<T>(db: Db, work: (tx: Tx) => Promise<T>): Promise<T> {
  const tx = await db.connect();
  try {
    await tx.query('BEGIN');
    const result = await work(tx);
    await tx.query('COMMIT');
    return result;
  } catch (error) {
    await tx.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    tx.release();
  }
}

const MIGRATIONS = path.join(import.meta.dirname, '..', 'migrations');

/** Runs the migrations not run yet, each in its own transaction. Returns their names. */
export async function migrate(db: Db): Promise<string[]> {
  await db.query(
    'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, run_at timestamptz NOT NULL)',
  );
  const done = new Set(
    (await db.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name),
  );
  const ran: string[] = [];
  for (const name of (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(name)) continue;
    const sql = await readFile(path.join(MIGRATIONS, name), 'utf8');
    await transaction(db, async (tx) => {
      await tx.query(sql);
      await tx.query('INSERT INTO schema_migrations (name, run_at) VALUES ($1, now())', [name]);
    });
    ran.push(name);
  }
  return ran;
}
