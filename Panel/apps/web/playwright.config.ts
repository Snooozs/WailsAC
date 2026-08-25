import { defineConfig } from "@playwright/test";

const WEB_PORT = 3000;
const API_PORT = 3001;
const isCI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  // Deliberately 0, including on CI: several specs mutate real state (redeeming a one-time code,
  // saving a configuration). A retry of those re-runs against already-mutated state and fails
  // with a *different*, misleading error than the original - the first failure is the honest one.
  retries: 0,
  reporter: isCI ? [["line"], ["html", { open: "never" }]] : "list",
  // Next.js in dev mode compiles each route lazily on first visit, which can exceed the default
  // 5s expect timeout on a cold CI runner. CI runs a production build instead (see webServer
  // below), but the wider margin keeps a slow runner from being reported as a real failure.
  expect: { timeout: isCI ? 15_000 : 5_000 },
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    storageState: "./e2e/.auth/user.json",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: isCI ? "npm start" : "npm run dev",
      cwd: "../server",
      port: API_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
    {
      command: isCI ? "npm start" : "npm run dev",
      port: WEB_PORT,
      reuseExistingServer: !isCI,
      timeout: 120_000,
    },
  ],
});
