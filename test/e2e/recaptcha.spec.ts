import { waitForSolved } from "@safeconduct/playwright";
import { readFileSync } from "node:fs";
import { events, expect, result, state, test } from "./fixtures.ts";

test("v2, explicit render: the site's callback gets the token, the field is filled, the signal is set", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-explicit"));
  const detail = await waitForSolved(page);
  const token = server.tokenOf(1);

  expect(detail).toEqual({ type: "recaptcha_v2", taskId: "tsk_1", provider: "fakeprovider", cost: "0.0012", ms: expect.any(Number), error: null });
  await expect(result(page)).toHaveText(`callback:${token}\ngetResponse:${token}\n`);
  await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(token);
  await expect(state(page)).toHaveAttribute("data-safeconduct", "solved");

  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request).toEqual({
    type: "recaptcha_v2",
    websiteURL: pageUrl("recaptcha-explicit"),
    websiteKey: "6LcTEST-v2-explicitxxxxxxxxxxxxxxxxxxxxx",
    userAgent: await page.evaluate(() => navigator.userAgent),
  });
  expect((await events(page)).map((e) => e.name)).toEqual(["detected", "solved"]);
});

test("after the site resets a solved widget it is solved again, with a new token", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);
  expect(await page.evaluate(() => (window as any).grecaptcha.getResponse((window as any).widgetId))).toBe(server.tokenOf(1));

  // What a site does after its server refused a login: throw the token away.
  expect(
    await page.evaluate(() => {
      (window as any).grecaptcha.reset((window as any).widgetId);
      return (window as any).grecaptcha.getResponse((window as any).widgetId);
    }),
  ).toBe("");
  await expect(result(page)).toContainText(`callback:${server.tokenOf(2)}`);
  await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(server.tokenOf(2));
  expect(server.api.tasks).toHaveLength(2);
});

test("v2, declarative widget with data-callback", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-declarative"));
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v2");
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(server.tokenOf(1));
  expect(await page.evaluate(() => (window as any).grecaptcha.getResponse())).toBe(server.tokenOf(1));
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request.websiteKey).toBe("6LcTEST-v2-declarativexxxxxxxxxxxxxxxxxx");
});

test("v2 invisible: nothing is solved until the site calls execute()", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-invisible"));
  await expect(result(page)).toHaveText("ready:yes\n");
  await expect(state(page)).toHaveAttribute("data-safeconduct", "detected");
  await page.waitForTimeout(500);
  expect(server.api.tasks).toHaveLength(0);

  await page.click("#submit");
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v2");
  await expect(result(page)).toHaveText(`ready:yes\nsubmit:execute\ncallback:${server.tokenOf(1)}\n`);
  await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue(server.tokenOf(1));
  expect(server.api.tasks[0]!.request).toMatchObject({ type: "recaptcha_v2", websiteKey: "6LcTEST-v2-invisiblexxxxxxxxxxxxxxxxxxxx", isInvisible: true });
  // The vendor's own execute() never ran: no challenge was opened.
  expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["render"]);
});

test("a widget bound to a button: the click is answered with our token through data-callback", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-button"));
  await expect(state(page)).toHaveAttribute("data-safeconduct", "detected");
  expect(server.api.tasks).toHaveLength(0);

  await page.click("#submit");
  await waitForSolved(page);
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request).toMatchObject({ type: "recaptcha_v2", websiteKey: "6LcTEST-v2-buttonxxxxxxxxxxxxxxxxxxxxxxx", isInvisible: true });
  expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual([]);
});

test("v3: execute(sitekey, { action }) resolves with our token", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-v3"));
  await page.waitForTimeout(300);
  expect(server.api.tasks).toHaveLength(0);
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);

  await page.click("#go");
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v3");
  await expect(result(page)).toHaveText(`promise:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request).toEqual({
    type: "recaptcha_v3",
    websiteURL: pageUrl("recaptcha-v3"),
    websiteKey: "6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    pageAction: "login",
    userAgent: await page.evaluate(() => navigator.userAgent),
  });

  // Every execute() is a new token.
  await page.click("#go");
  await expect(result(page)).toHaveText(`promise:${server.tokenOf(1)}\npromise:${server.tokenOf(2)}\n`);
  expect(server.api.tasks).toHaveLength(2);
});

test("Enterprise, score: grecaptcha.enterprise.execute() is solved as recaptcha_v3_enterprise", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-enterprise-v3"));
  await page.click("#go");
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v3_enterprise");
  await expect(result(page)).toHaveText(`promise:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request).toMatchObject({ type: "recaptcha_v3_enterprise", websiteKey: "6LcTEST-ent-v3xxxxxxxxxxxxxxxxxxxxxxxxxx", pageAction: "checkout" });
});

test("Enterprise, checkbox: a declarative widget loaded by enterprise.js is solved as recaptcha_v2_enterprise", async ({ page, pageUrl, server }) => {
  await page.goto(pageUrl("recaptcha-enterprise-declarative"));
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v2_enterprise");
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  expect(server.api.tasks).toHaveLength(1);
  expect(server.api.tasks[0]!.request).toMatchObject({
    type: "recaptcha_v2_enterprise",
    websiteKey: "6LcTEST-ent-v2xxxxxxxxxxxxxxxxxxxxxxxxxx",
    enterprisePayload: { s: "opaque-s-value" },
  });
});

test.describe("with only reCAPTCHA v3 switched on", () => {
  test.use({ settings: { types: ["recaptcha_v3"] } });

  test("a v2 widget is left alone", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("recaptcha-explicit"));
    await expect(page.locator("#box iframe")).toBeAttached();
    await page.waitForTimeout(800);
    expect(server.api.tasks).toHaveLength(0);
    await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  });
});

test("Google's own demo page (under /recaptcha/api2/) is a page like any other: its widget is solved; the widget's frame is left alone", async ({ page, server }) => {
  const demo = "https://www.google.com/recaptcha/api2/demo";
  const html = readFileSync(new URL("./fixtures/pages/recaptcha-declarative.html", import.meta.url), "utf8");
  await page.route(demo, (r) => r.fulfill({ contentType: "text/html", body: html }));
  await page.goto(demo);
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("recaptcha_v2");
  await expect(result(page)).toHaveText(`callback:${server.tokenOf(1)}\n`);
  expect(server.api.tasks[0]!.request.websiteURL).toBe(demo);

  // The page hook holds `grecaptcha` on the page, and is not inside the widget's frame at all.
  const trapped = () => typeof Object.getOwnPropertyDescriptor(window, "grecaptcha")?.get;
  expect(await page.evaluate(trapped)).toBe("function");
  const frame = page.frames().find((f) => f.url().includes("/recaptcha/api2/anchor"));
  expect(frame, "the widget's frame").toBeDefined();
  expect(await frame!.evaluate(trapped)).toBe("undefined");
});
