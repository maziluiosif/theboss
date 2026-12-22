import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: process.env.SCREENSHOTS ? 'tests/demo' : 'tests/e2e',
  timeout: 40_000,
  use: { actionTimeout: 8_000 },
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 3,
  reporter: 'list',
});
