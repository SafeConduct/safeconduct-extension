// The Puppeteer helper, with puppeteer-core driving the same Chromium binary.
import { chromium } from "@playwright/test";
import { launchWithSafeConduct, SolveFailedError, waitForSolved } from "@safeconduct/puppeteer";
import puppeteer, { type Browser, type Page } from "puppeteer-core";
import { expect, test as base, VENDOR_ROUTES } from "./fixtures.ts";
import { TEST_KEY } from "./server.ts";

const test = base.extend<{ browser2: Browser; page2: Page }>({
  browser2: async ({ server }, use) => {
    const browser = await launchWithSafeConduct(puppeteer, {
      apiKey: TEST_KEY,
      apiBase: server.origin,
      extensionPath: "dist",
      retries: 0,
      launchOptions: { executablePath: chromium.executablePath(), args: ["--no-sandbox"] },
    });
    await use(browser);
    await browser.close();
  },
  page2: async ({ browser2 }, use) => {
    const page = await browser2.newPage();
    // The vendors' addresses are answered locally, as in the Playwright tests.
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const route = VENDOR_ROUTES.find((r) => r.url.test(request.url()));
      if (route) void request.respond({ contentType: route.contentType, body: route.body });
      else void request.continue();
    });
    await use(page);
  },
});

test("launchWithSafeConduct and waitForSolved with Puppeteer", async ({ page2, pageUrl, server }) => {
  await page2.goto(pageUrl("turnstile-explicit"));
  const detail = await waitForSolved(page2);
  expect(detail).toMatchObject({ type: "turnstile", taskId: "tsk_1", provider: "fakeprovider", cost: "0.0012", error: null });
  expect(await page2.$eval("#result", (el) => el.textContent)).toContain(`callback:${server.tokenOf(1)}`);
  expect(server.api.authorizations[0]).toBe(`Bearer ${TEST_KEY}`);
});

test("waitForSolved rejects when the solve failed", async ({ page2, pageUrl, server }) => {
  server.api.script.failTasks = 1;
  await page2.goto(pageUrl("hcaptcha-explicit"));
  const error = await waitForSolved(page2).catch((e) => e);
  expect(error).toBeInstanceOf(SolveFailedError);
  expect(error.code).toBe("SOLVE_FAILED");
});
