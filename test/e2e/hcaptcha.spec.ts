import { waitForSolved } from "@safeconduct/playwright";
import { expect, result, test } from "./fixtures.ts";

test("explicit render with a callback", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("hcaptcha-explicit"));
  const detail = await waitForSolved(page);
  const token = server.tokenOf(1);
  expect(detail).toMatchObject({ type: "hcaptcha", taskId: "tsk_1", provider: "fakeprovider", cost: "0.0012", error: null });
  await expect(result(page)).toHaveText(`callback:${token}\ngetResponse:${token}\n`);
  await expect(page.locator('textarea[name="h-captcha-response"]')).toHaveValue(token);
  await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(token);
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request).toEqual({
    type: "hcaptcha",
    websiteURL: pageUrl("hcaptcha-explicit"),
    websiteKey: "10000000-aaaa-4bbb-8ccc-000000000001",
    userAgent: await page.evaluate(() => navigator.userAgent),
  });
});

test("declarative widget with data-callback", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("hcaptcha-declarative"));
  await waitForSolved(page);
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  await expect(page.locator('textarea[name="h-captcha-response"]')).toHaveValue(server.tokenOf(1));
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request.websiteKey).toBe("10000000-aaaa-4bbb-8ccc-000000000002");
});

test("invisible: execute({ async: true }) resolves with { response }", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("hcaptcha-invisible"));
  await expect(result(page)).toHaveText("ready:yes\n");
  await page.waitForTimeout(500);
  expect(server.api.tasks).toHaveLength(0);

  await page.click("#submit");
  await waitForSolved(page);
  await expect(result(page)).toHaveText(`ready:yes\npromise:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request).toMatchObject({ type: "hcaptcha", websiteKey: "10000000-aaaa-4bbb-8ccc-000000000003" });
  expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["render"]);
});
