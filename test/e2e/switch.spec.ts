// The one switch. On: captchas are solved everywhere (the other files). Off: nothing
// is solved and a page is left as its own scripts made it. There is no settings page.
import { waitForSolved } from "@safeconduct/playwright";
import { existsSync } from "node:fs";
import { events, expect, result, state, test } from "./fixtures.ts";

/** What a page's own script can find of the page hook: how the vendors' names are defined on `window`. */
const vendorNames = () =>
  Object.fromEntries(
    ["grecaptcha", "hcaptcha", "turnstile"].map((name) => {
      const d = Object.getOwnPropertyDescriptor(window, name);
      return [name, d ? (d.get || d.set ? "trapped" : "plain") : "absent"];
    }),
  );
/** The same for the methods of a vendor's API object, with a word on whose function each is. */
const methods = (api: string) =>
  Object.fromEntries(
    ["render", "execute", "getResponse", "reset"].map((name) => {
      const d = Object.getOwnPropertyDescriptor((window as any)[api], name);
      if (!d) return [name, "absent"];
      if (d.get || d.set) return [name, "trapped"];
      return [name, /original|retired/.test(String(d.value)) ? "plain, but the extension's function" : "plain, the vendor's"];
    }),
  );

test("on: the page hook holds the vendors' names (what the next tests find gone)", async ({ page, pageUrl }) => {
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);
  expect(await page.evaluate(vendorNames)).toEqual({ grecaptcha: "trapped", hcaptcha: "trapped", turnstile: "trapped" });
  expect(await page.evaluate(methods, "grecaptcha")).toMatchObject({ render: "trapped", execute: "trapped" });
});

test.describe("switched off (`enabled: false`)", () => {
  test.use({ settings: { enabled: false } });

  test("a page with a captcha is left as its own scripts made it", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("recaptcha-explicit"));
    // The vendor's script drew its widget; nobody answers it.
    await expect(page.locator("#box iframe")).toBeAttached();
    await page.waitForTimeout(800);

    expect(await page.evaluate(vendorNames)).toEqual({ grecaptcha: "plain", hcaptcha: "absent", turnstile: "absent" });
    expect(await page.evaluate(methods, "grecaptcha")).toEqual({
      render: "plain, the vendor's",
      execute: "plain, the vendor's",
      getResponse: "plain, the vendor's",
      reset: "plain, the vendor's",
    });
    expect(await page.evaluate(() => Object.keys(window).filter((k) => /safeconduct|^sc-/i.test(k)))).toEqual([]);

    await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
    await expect(state(page)).not.toHaveAttribute("data-safeconduct-detail", /.*/);
    expect(await events(page)).toEqual([]);
    await expect(result(page)).toHaveText("");
    await expect(page.locator('textarea[name="g-recaptcha-response"]')).toHaveValue("");
    expect(await page.evaluate(() => (window as any).grecaptcha.getResponse((window as any).widgetId))).toBe("");
    expect(await page.evaluate(() => (window as any).__vendorCalls)).toEqual(["render"]);
    expect(server.api.tasks).toHaveLength(0);
    expect(server.api.authorizations).toHaveLength(0);
  });

  test("a page without a captcha gets none of the vendors' names", async ({ page, pageUrl }) => {
    await page.goto(pageUrl("plain"));
    await page.waitForTimeout(500);
    expect(await page.evaluate(vendorNames)).toEqual({ grecaptcha: "absent", hcaptcha: "absent", turnstile: "absent" });
    expect(await page.evaluate(() => "grecaptcha" in window || "hcaptcha" in window || "turnstile" in window)).toBe(false);
    await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  });

  test("the site's own execute() gets the vendor's answer; markup widgets and widgets in frames are left alone", async ({ page, pageUrl, server }) => {
    await page.goto(pageUrl("recaptcha-v3"));
    await page.click("#go");
    await expect(result(page)).toHaveText("promise:vendor-recaptcha-v3-token\n");
    expect(await page.evaluate(methods, "grecaptcha")).toMatchObject({ execute: "plain, the vendor's" });

    await page.goto(pageUrl("turnstile-declarative"));
    await expect(page.locator('.cf-turnstile input[name="cf-turnstile-response"]')).toBeAttached();
    await page.waitForTimeout(500);
    await expect(page.locator('.cf-turnstile input[name="cf-turnstile-response"]')).toHaveValue("");
    await expect(result(page)).toHaveText("");
    await page.goto(pageUrl("frame-host"));
    await page.waitForTimeout(800);
    await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
    for (const frame of page.frames()) {
      if (!/^https?:/.test(frame.url())) continue;
      expect(Object.values(await frame.evaluate(vendorNames)), frame.url()).not.toContain("trapped");
    }
    expect(server.api.tasks).toHaveLength(0);
    expect(server.api.authorizations).toHaveLength(0);
  });

  test("the toolbar button is grey and says so", async ({ context, openPopup }) => {
    const popup = await openPopup();
    await expect.poll(() => popup.evaluate(() => chrome.action.getTitle({}))).toBe("SafeConduct Captcha Solver (off)");
    // The picture cannot be read back from the browser: watch the worker set it, and that the browser took it.
    const worker = context.serviceWorkers()[0]!;
    await worker.evaluate(() => {
      const set = chrome.action.setIcon.bind(chrome.action);
      const seen: unknown[] = ((globalThis as any).__icons = []);
      (chrome.action as any).setIcon = async (details: chrome.action.TabIconDetails) => {
        await set(details);
        seen.push(details.path);
      };
    });
    await popup.locator("#switch").check();
    await expect.poll(() => popup.evaluate(() => chrome.action.getTitle({}))).toBe("SafeConduct Captcha Solver");
    await popup.locator("#switch").uncheck();
    await expect.poll(() => popup.evaluate(() => chrome.action.getTitle({}))).toBe("SafeConduct Captcha Solver (off)");
    await expect
      .poll(() => worker.evaluate(() => (globalThis as any).__icons))
      .toEqual([
        { 16: "icons/icon-16.png", 32: "icons/icon-32.png" },
        { 16: "icons/icon-16-off.png", 32: "icons/icon-32-off.png" },
      ]);
  });
});

test("the popup's switch: off stops open pages at once, on solves again after a reload", async ({ context, openPopup, page, pageUrl, server }) => {
  // An open page with an invisible captcha: found, and waiting for the site to ask.
  await page.goto(pageUrl("recaptcha-v3"));
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(await page.evaluate(vendorNames)).toMatchObject({ grecaptcha: "trapped" });
  const other = await context.newPage();
  await other.goto(pageUrl("turnstile-execute"));
  await expect(state(other)).toHaveAttribute("data-safeconduct", "detected");

  const popup = await openPopup();
  await expect(popup.locator("#switch")).toBeChecked();
  await expect(popup.locator("#power-word")).toHaveText("On");
  await popup.locator("#switch").uncheck();
  await expect(popup.locator("body")).toHaveAttribute("data-view", "off");
  await expect(popup.locator("#power-word")).toHaveText("Off");
  expect(await popup.evaluate(() => chrome.storage.local.get("enabled"))).toEqual({ enabled: false });

  // The open pages are let go of without a reload.
  await expect.poll(() => page.evaluate(vendorNames)).toEqual({ grecaptcha: "plain", hcaptcha: "absent", turnstile: "absent" });
  await expect.poll(() => other.evaluate(vendorNames)).toMatchObject({ turnstile: "plain" });
  await page.click("#go");
  await expect(result(page)).toHaveText("promise:vendor-recaptcha-v3-token\n");
  await other.click("#submit");
  await other.waitForTimeout(500);
  expect(server.api.tasks).toHaveLength(0);

  // New pages are not touched either.
  await page.goto(pageUrl("hcaptcha-explicit"));
  await expect(page.locator("#box iframe")).toBeAttached();
  await page.waitForTimeout(500);
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(await page.evaluate(vendorNames)).toEqual({ grecaptcha: "plain", hcaptcha: "plain", turnstile: "absent" });
  expect(server.api.tasks).toHaveLength(0);

  // On again: the page that was loaded while it was off needs a reload, then it is solved.
  await popup.locator("#switch").check();
  await expect(popup.locator("body")).toHaveAttribute("data-view", /^(idle|solved)$/);
  await page.reload();
  const detail = await waitForSolved(page);
  expect(detail.type).toBe("hcaptcha");
  expect(server.api.tasks).toHaveLength(1);
});

test("there is no settings page any more", async ({ context, extensionId, openPopup }) => {
  for (const file of ["options.html", "options.js", "pages.css"]) expect(existsSync(`dist/${file}`), file).toBe(false);
  const tab = await context.newPage();
  const loaded = await tab.goto(`chrome-extension://${extensionId}/options.html`).then(
    (response) => `loaded ${response?.status()}`,
    (err) => String(err.message),
  );
  expect(loaded).toMatch(/ERR_FILE_NOT_FOUND|ERR_BLOCKED/);
  const popup = await openPopup();
  expect(await popup.evaluate(() => chrome.runtime.getManifest().options_ui ?? chrome.runtime.getManifest().options_page ?? null)).toBeNull();
  await expect(popup.getByText("Settings")).toHaveCount(0);
});

test("what version 0.1's settings page saved in the profile is removed; only the switch carries over", async ({ context, openPopup, page, pageUrl, server }) => {
  const popup = await openPopup();
  await popup.evaluate(() => chrome.storage.local.set({ settings: { apiKey: "test-key-typed-into-0.1", enabled: false, retries: 5 } }));
  // The next start of the background worker: stop it, and the popup's first question starts it again.
  const cdp = await context.newCDPSession(popup);
  await cdp.send("ServiceWorker.enable");
  await cdp.send("ServiceWorker.stopAllWorkers");
  await popup.close();

  const again = await openPopup();
  // (The solvers' names, which the popup has read by now or not, are beside the point.)
  const kept = () =>
    again.evaluate(async () => {
      const { providers: _names, ...rest } = await chrome.storage.local.get(null);
      return rest;
    });
  await expect.poll(kept).toEqual({ enabled: false });
  await expect(again.locator("body")).toHaveAttribute("data-view", "off");
  await page.goto(pageUrl("turnstile-explicit"));
  await page.waitForTimeout(800);
  await expect(state(page)).not.toHaveAttribute("data-safeconduct", /.*/);
  expect(server.api.tasks).toHaveLength(0);
});
