import { expect, it } from 'vitest';
import { findDatabaseUrl } from '../server/src/config.ts';

it('finds the database under the plain names and under a prefix chosen in Vercel', () => {
  const url = 'postgresql://u:p@host/db';
  expect(findDatabaseUrl({ DATABASE_URL: url, OTHER_DATABASE_URL: 'postgres://other/db' })).toBe(url);
  expect(findDatabaseUrl({ POSTGRES_URL: url })).toBe(url);
  expect(findDatabaseUrl({ STORAGE_DATABASE_URL: url })).toBe(url);
  expect(findDatabaseUrl({ tiwggy_POSTGRES_URL: url })).toBe(url);
  expect(findDatabaseUrl({ CACHE_DATABASE_URL: 'redis://host', DATABASE_URL_UNPOOLED: url })).toBe('');
  expect(findDatabaseUrl({})).toBe('');
});
