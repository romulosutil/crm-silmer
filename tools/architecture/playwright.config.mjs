import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  reporter: 'list',
  use: {
    baseURL: 'http://127.0.0.1:4400',
    browserName: 'chromium',
    headless: true,
  },
  webServer: {
    command: 'node src/serve.mjs',
    url: 'http://127.0.0.1:4400',
    reuseExistingServer: !process.env.CI,
  },
});
