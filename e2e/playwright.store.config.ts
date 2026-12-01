import { defineConfig } from "@playwright/test";

// The Google Play screenshots (apps/android/play/images/<language>/phone-N.png), taken from the
// demo catalog as the Android app shows it: 1080 × 1920 (Play refuses screens taller than 2:1).
//   E2E_SEED=1 npx playwright test -c e2e/playwright.store.config.ts
const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:5173";

export default defineConfig({
  testDir: ".",
  outputDir: "./.results-store",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  globalSetup: "./global-setup.ts",
  use: { baseURL },
  projects: [
    { name: "setup", testMatch: /tests\/auth\.setup\.ts/ },
    {
      name: "store",
      dependencies: ["setup"],
      testMatch: /store\/.*\.spec\.ts/,
      use: {
        viewport: { width: 360, height: 640 },
        deviceScaleFactor: 3,
        isMobile: true,
        hasTouch: true,
        storageState: "e2e/.auth/admin.json"
      }
    }
  ],
  webServer: [
    { command: "npm run dev -w @videocat/server", url: "http://127.0.0.1:4000/api/health", reuseExistingServer: true, timeout: 120_000 },
    { command: "npm run dev -w @videocat/web", url: baseURL, reuseExistingServer: true, timeout: 120_000 }
  ]
});
