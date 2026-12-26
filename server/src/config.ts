const int = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
};

/**
 * Vercel lets you put a prefix before the names a connected database gets, such as STORAGE_DATABASE_URL, so those count there.
 * Anywhere else such a name may belong to another project, and TEST_DATABASE_URL is only ever for the tests.
 */
export function findDatabaseUrl(env: Record<string, string | undefined>): string {
  const prefixed = env.VERCEL && Object.keys(env).sort().find((name) => /^(?!TEST_).*_(DATABASE|POSTGRES)_URL$/.test(name) && /^postgres(ql)?:\/\//.test(env[name] ?? ''));
  return env.DATABASE_URL || env.POSTGRES_URL || (prefixed ? env[prefixed]! : '');
}

export const config = {
  port: int('PORT', 8787),
  /** Postgres connection string. Empty = embedded Postgres (PGlite) under .data/, which needs no install. */
  databaseUrl: findDatabaseUrl(process.env),
  pgliteDir: process.env.PGLITE_DIR ?? '.data/pg',
  production: process.env.NODE_ENV === 'production',

  /** An order above this total (rupees) needs a second, separate confirmation. */
  highValueThreshold: 2000,
  confirmationTtlMs: int('CONFIRMATION_TTL_SECONDS', 600) * 1000,
  maxQuantityPerDish: 20,

  sessionTtlMs: 30 * 24 * 3600_000,
  evalTokenTtlMs: 7 * 24 * 3600_000,

  /** Divides every simulator stage: 1 = realistic demo speed, 10 = ten times faster. */
  simulatorSpeed: int('SIMULATOR_SPEED', 1),
  simulatorTickMs: 1000,
};
