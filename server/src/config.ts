const int = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number, got "${raw}"`);
  return n;
};

export const config = {
  port: int('PORT', 8787),
  /** Postgres connection string. Empty = embedded Postgres (PGlite) under .data/, which needs no install. */
  databaseUrl: process.env.DATABASE_URL || process.env.POSTGRES_URL || '',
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
