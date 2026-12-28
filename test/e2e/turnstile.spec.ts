import { waitForSolved } from "@safeconduct/playwright";
import { events, expect, result, state, test } from "./fixtures.ts";

test("explicit render with a callback, action and cData", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("turnstile-explicit"));
  const detail = await waitForSolved(page);
  const token = server.tokenOf(1);
  expect(detail).toMatchObject({ type: "turnstile", taskId: "tsk_1", provider: "fakeprovider", cost: "0.0012", error: null });
  await expect(result(page)).toHaveText(`callback:${token}\ngetResponse:${token}\n`);
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(token);
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request).toEqual({
    type: "turnstile",
    websiteURL: pageUrl("turnstile-explicit"),
    websiteKey: "0x4AAAAAAATESTexplicit",
    pageAction: "login",
    data: "order-7",
    userAgent: await page.evaluate(() => navigator.userAgent),
  });
});

test("declarative widget with data-callback", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("turnstile-declarative"));
  await waitForSolved(page);
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  await expect(page.locator('input[name="cf-turnstile-response"]')).toHaveValue(server.tokenOf(1));
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request.websiteKey).toBe("0x4AAAAAAATESTdeclarative");
});

test("execution: execute: solved when the site calls turnstile.execute()", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("turnstile-execute"));
  await expect(result(page)).toHaveText("ready:yes\n");
  await page.waitForTimeout(500);
  expect(server.api.tasks).toHaveLength(0);

  await page.click("#submit");
  await waitForSolved(page);
  await expect(result(page)).toHaveText(`ready:yes\ncallback:${server.tokenOf(1)}\n`);
  expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["render"]);
});

test("a widget inside a frame from another site: solved there, signalled on the top page", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("frame-host"));
  const detail = await waitForSolved(page);
  expect(detail).toMatchObject({ type: "turnstile", taskId: "tsk_1", provider: "fakeprovider", error: null });
  await expect(state(page)).toHaveAttribute("data-safeconduct", "solved");
  expect((await events(page)).map((e) => e.name)).toEqual(["detected", "solved"]);

  const inner = page.frameLocator("#inner");
  await expect(inner.locator("#result")).toContainText(`callback:${server.tokenOf(1)}`);
  await expect(inner.locator('input[name="cf-turnstile-response"]')).toHaveValue(server.tokenOf(1));
  // The page showing the captcha is the frame's, not the top page's.
  expect(server.api.tasks[0]!.request.websiteURL).toBe(pageUrl("turnstile-explicit", "frames.localhost"));
});

test("a vendor API set with Object.defineProperty, in place of our trap, is still wrapped", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("turnstile-defined"));
  await expect(result(page)).toHaveText("ready:yes\n");
  await page.waitForTimeout(600);
  await page.click("#render");
  await waitForSolved(page);
  // No frame and no data-sitekey: only the wrapped render() can have told the extension about this widget.
  await expect(result(page)).toHaveText(`ready:yes\ncallback:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request.websiteKey).toBe("0x4AAAAAAATESTdefined");
});

// Cloudflare's "Just a moment..." page is the site's own check, not a captcha of its page.
// Turnstile's loader there stops when the name `turnstile` is already on window, and the
// check reloads the page, again and again (seen on a live site, 18 Dec 2026). The extension
// steps aside on that page: nothing on window, nothing solved, nothing sent.
test("Cloudflare's check page: left alone, so it cannot loop", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("cloudflare-check"));
  await expect(result(page)).toContainText("turnstile in window:false\n");
  await expect(result(page)).toContainText('options:{"cType":"managed","cRay":"probe","cOgUHash":""}\n');
  await page.waitForTimeout(1500);
  expect(server.api.tasks).toHaveLength(0);
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(await page.evaluate(() => Object.getOwnPropertyDescriptor(window, "_cf_chl_opt")?.get)).toBeUndefined();
});
