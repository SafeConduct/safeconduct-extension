// The sitekey decides the vendor, and a sitekey that cannot be one is never sent.
import { SolveFailedError, waitForSolved } from "@safeconduct/playwright";
import { events, expect, result, state, test } from "./fixtures.ts";

test.describe("hCaptcha in reCAPTCHA compatibility mode", () => {
  test('class="g-recaptcha" markup with an hCaptcha key: solved once, as hcaptcha, both fields filled', async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("hcaptcha-compat-declarative"));
    const detail = await waitForSolved(page);
    const token = server.tokenOf(1);
    expect(detail.type).toBe("hcaptcha");
    await expect(result(page)).toHaveText(`callback:${token}\n`);
    await expect(page.locator('textarea[name="h-captcha-response"]')).toHaveValue(token);
    await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(token);
    expect(await page.evaluate(() => [(window as any).grecaptcha.getResponse(), (window as any).hcaptcha.getResponse()])).toEqual([token, token]);

    await page.waitForTimeout(500);
    expect(server.api.tasks).toHaveLength(1);
    expect(server.api.tasks[0]!.request).toEqual({
      type: "hcaptcha",
      websiteURL: pageUrl("hcaptcha-compat-declarative"),
      websiteKey: "10000000-aaaa-4bbb-8ccc-000000000004",
      userAgent: await page.evaluate(() => navigator.userAgent),
    });
    expect((await events(page)).map((e) => `${e.name}:${e.detail.type}`)).toEqual(["detected:hcaptcha", "solved:hcaptcha"]);
  });

  test("grecaptcha.render() with an hCaptcha key: solved once, as hcaptcha, answered under both names", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("hcaptcha-compat-explicit"));
    const detail = await waitForSolved(page);
    const token = server.tokenOf(1);
    expect(detail.type).toBe("hcaptcha");
    await expect(result(page)).toHaveText(`callback:${token}\ngrecaptcha.getResponse:${token}\nhcaptcha.getResponse:${token}\n`);
    await expect(page.locator('textarea[name="h-captcha-response"]')).toHaveValue(token);
    await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(token);
    await page.waitForTimeout(500);
    expect(server.api.tasks).toHaveLength(1);
    expect(server.api.tasks[0]!.request).toMatchObject({ type: "hcaptcha", websiteKey: "10000000-aaaa-4bbb-8ccc-000000000005" });
  });

  test("grecaptcha.execute(widgetId) on an hCaptcha widget: the string id is not taken for a v3 sitekey", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("hcaptcha-compat-invisible"));
    await expect(result(page)).toHaveText("ready:yes\n");
    await page.click("#submit");
    const detail = await waitForSolved(page);
    expect(detail.type).toBe("hcaptcha");
    await expect(result(page)).toHaveText(`ready:yes\npromise:${server.tokenOf(1)}\n`);
    expect(server.api.tasks).toHaveLength(1);
    expect(server.api.tasks[0]!.request).toMatchObject({ type: "hcaptcha", websiteKey: "10000000-aaaa-4bbb-8ccc-000000000006" });
    expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["render"]);
  });
});

test.describe("a sitekey that cannot be one", () => {
  test("an unrendered template in the markup: failed with INVALID_SITEKEY, and the API is never called", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("sitekey-template"));
    const error = await waitForSolved(page).catch((e) => e);
    expect(error).toBeInstanceOf(SolveFailedError);
    expect(error.detail).toEqual({
      type: "hcaptcha",
      taskId: null,
      provider: null,
      cost: null,
      ms: null,
      error: { code: "INVALID_SITEKEY", message: expect.stringContaining("nothing was sent") },
    });
    await expect(state(page)).toHaveAttribute("data-safeconduct", "failed");
    await page.waitForTimeout(800);
    expect((await events(page)).map((e) => e.name)).toEqual(["failed"]);
    await expect(result(page)).toHaveText("");
    expect(server.api.authorizations).toHaveLength(0);
  });

  test("a placeholder given to render() and to execute(): failed, never sent, and the vendor's execute() runs", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("sitekey-placeholder"));
    await expect(result(page)).toHaveText("rendered:yes\n");
    const error = await waitForSolved(page).catch((e) => e);
    expect(error.code).toBe("INVALID_SITEKEY");
    expect(error.detail.type).toBe("turnstile");

    await page.click("#go");
    await expect(result(page)).toHaveText("rendered:yes\npromise:vendor-recaptcha-v3-token\n");
    const seen = await events(page);
    expect(seen.map((e) => `${e.name}:${e.detail.type}:${e.detail.error?.code}`)).toEqual([
      "failed:turnstile:INVALID_SITEKEY",
      "failed:recaptcha_v3:INVALID_SITEKEY",
    ]);
    expect(server.api.authorizations).toHaveLength(0);
  });
});
