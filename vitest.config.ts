import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@shared': resolve('src/shared') } },
  // git and the real tools are slow to start on Windows.
  test: { testTimeout: 30_000, include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'] },
});
