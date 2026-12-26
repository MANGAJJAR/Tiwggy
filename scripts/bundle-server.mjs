// Bundles the server for Vercel. The bundle sits next to the sources, so paths to schema.sql and data/ stay the same.
import { fileURLToPath } from 'node:url';
import { build } from 'rolldown';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
await build({
  input: at('server/src/vercel.ts'), platform: 'node',
  external: ['@electric-sql/pglite', 'pg-native'], // PGlite finds its own files next to itself, so it stays a normal package
  output: { file: at('server/src/vercel.bundle.mjs'), format: 'esm', codeSplitting: false, minify: false },
});
console.log('Bundled the server for Vercel.');
