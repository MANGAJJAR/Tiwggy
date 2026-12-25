import { defineConfig } from 'vitest/config';
// Tests never call the weather service; the ones about weather set their own.
export default defineConfig({ test: { include: ['tests/**/*.test.ts'], testTimeout: 30_000, env: { TWIGGY_WEATHER: 'off' } } });
