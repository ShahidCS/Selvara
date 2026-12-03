import { defineConfig, devices } from "@playwright/test";

const PORT = 3100;
/* The production screens (NEXT_PUBLIC_API_MODE=http) for the "api" project (e2e/api): `next dev` in API mode, whose /api the tests answer from
   the real server code over in-memory stand-ins (e2e/api/apiServer.ts). No database, no Supabase, no secret. */
const API_PORT = 3101;
const executablePath = process.env.PW_CHROMIUM_PATH || undefined;

export default defineConfig({
  testDir: "./e2e",
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 2,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "off",
    viewport: { width: 1280, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      testIgnore: /\/api\//,
      use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 900 }, launchOptions: { executablePath } },
    },
    {
      name: "api",
      testDir: "./e2e/api",
      testMatch: /\.api\.spec\.ts$/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${API_PORT}`, viewport: { width: 1280, height: 900 }, launchOptions: { executablePath } },
    },
  ],
  webServer: [
    {
      command: `npm run build && npm start -- -p ${PORT}`,
      url: `http://localhost:${PORT}`,
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
    {
      command: `npx next dev -p ${API_PORT}`,
      env: { NEXT_PUBLIC_API_MODE: "http", NEXT_PUBLIC_API_BASE_URL: "/api" },
      url: `http://localhost:${API_PORT}/login`,
      reuseExistingServer: !process.env.CI,
      timeout: 300_000,
    },
  ],
});
