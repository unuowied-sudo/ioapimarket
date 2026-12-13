import { defineConfig, devices } from '@playwright/test';
export default defineConfig({
 testDir: './e2e', fullyParallel: true, forbidOnly: Boolean(process.env.CI),
 retries: process.env.CI ? 1 : 0, reporter: process.env.CI ? 'github' : 'list',
 use: { baseURL:'http://127.0.0.1:4173', trace:'retain-on-failure', screenshot:'only-on-failure' },
 projects: [
  {name:'chromium-desktop',use:{...devices['Desktop Chrome']}},
  {name:'chromium-mobile',use:{...devices['iPhone 13'],browserName:'chromium'}}
 ],
 webServer: {
  command:'HOST=127.0.0.1 PORT=4173 NODE_ENV=test node src/server.js',
  url:'http://127.0.0.1:4173/health', reuseExistingServer:!process.env.CI, timeout:30000
 }
});
