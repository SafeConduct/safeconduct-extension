import { defineConfig } from "@playwright/test";

// End-to-end tests: the built extension in Playwright's Chromium, against local
// fixtures only. Run them with `make e2e` (in the container, without network).
export default defineConfig({
  testDir: "test/e2e",
  testMatch: "*.spec.ts",
  timeout: 45_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  workers: 2,
  forbidOnly: !!process.env["CI"],
  retries: 0,
  reporter: [["list"]],
  outputDir: "test-results",
});
