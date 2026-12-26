import { expect, it } from 'vitest';
import { findDatabaseUrl } from '../server/src/config.ts';

it('finds the database under the plain names and under a prefix chosen in Vercel', () => {
  const url = 'postgresql://u:p@host/db';
  expect(findDatabaseUrl({ DATABASE_URL: url, OTHER_DATABASE_URL: 'postgres://other/db' })).toBe(url);
  expect(findDatabaseUrl({ POSTGRES_URL: url })).toBe(url);
  expect(findDatabaseUrl({ VERCEL: '1', STORAGE_DATABASE_URL: url })).toBe(url);
  expect(findDatabaseUrl({ VERCEL: '1', tiwggy_POSTGRES_URL: url })).toBe(url);
  expect(findDatabaseUrl({ VERCEL: '1', CACHE_DATABASE_URL: 'redis://host', DATABASE_URL_UNPOOLED: url })).toBe('');
  expect(findDatabaseUrl({ VERCEL: '1', TEST_DATABASE_URL: url })).toBe(''); // the tests' own database
  expect(findDatabaseUrl({ OTHER_PROJECT_DATABASE_URL: url })).toBe('');
  expect(findDatabaseUrl({})).toBe('');
});
