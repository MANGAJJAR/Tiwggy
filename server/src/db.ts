import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import pg from 'pg';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Db extends Queryable {
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Taken while creating tables or loading the dataset, so several copies starting at once do it one after another. */
export const SETUP_LOCK = 'select pg_advisory_xact_lock(70411)';

/** Real Postgres when a URL is given; otherwise PGlite, the same Postgres engine embedded in-process. */
export async function openDb(opts: { url?: string; dir?: string }): Promise<Db> {
  const schema = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
  if (opts.url) {
    const pool = new pg.Pool({ connectionString: opts.url, max: process.env.VERCEL ? 3 : 10 }); // many small copies share one database there
    pool.on('error', (err) => console.error('Idle Postgres connection failed:', err.message));
    // The tables are only touched when the schema changed: altering them takes locks that would hold up running orders.
    const version = createHash('sha256').update(schema).digest('hex');
    const current = await pool.query('select value from setup where key = $1', ['schema']).then((r) => r.rows[0]?.value, () => null);
    if (current !== version) {
      await pool.query(`${SETUP_LOCK}; create table if not exists setup (key text primary key, value text not null); ${schema};
        insert into setup values ('schema', '${version}') on conflict (key) do update set value = excluded.value`);
    }
    return {
      query: async (sql, params) => pool.query(sql, params as any[]) as any,
      async tx(fn) {
        const client = await pool.connect();
        try {
          await client.query('begin');
          const out = await fn({ query: (sql, params) => client.query(sql, params as any[]) as any });
          await client.query('commit');
          return out;
        } catch (err) {
          await client.query('rollback').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  if (opts.dir) mkdirSync(opts.dir, { recursive: true });
  const { PGlite } = await import('@electric-sql/pglite'); // only where it is used: it is large, and a hosted copy never needs it
  const lite = await PGlite.create(opts.dir);
  await lite.exec(schema);
  return {
    query: (sql, params) => lite.query(sql, params as any[]) as any,
    tx: (fn) => lite.transaction((t) => fn({ query: (sql, params) => t.query(sql, params as any[]) as any })) as any,
    close: () => lite.close(),
  };
}
