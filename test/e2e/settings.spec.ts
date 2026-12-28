// 0.3: Settings in the popup (the policy and the captcha types), what config.json
// locks there, a captcha whose type is switched off, and the note in the page's
// corner. A person's browser unless a test says otherwise.
import { waitForSolved } from "@safeconduct/playwright";
import type { BrowserContext, Page } from "@playwright/test";
import { connect, expect, shoot, test } from "./fixtures.ts";

const view = (popup: Page) => popup.locator("body");

/** A connected person's popup, about `about` when given. */
async function connected(context: BrowserContext, openPopup: (about?: Page) => Promise<Page>, about?: Page): Promise<Page> {
  const setup = await openPopup();
  await connect(context, setup);
  await setup.close();
  return openPopup(about);
}

/** The note's text as the browser's accessibility tree has it: a closed shadow root is out of the page's reach, not out of the browser's. */
async function noteText(context: BrowserContext, page: Page): Promise<string> {
  const cdp = await context.newCDPSession(page);
  try {
    const { nodes } = (await cdp.send("Accessibility.getFullAXTree")) as { nodes: Array<{ name?: { value?: unknown }; role?: { value?: unknown } }> };
    return nodes.map((n) => String(n.name?.value ?? "")).filter(Boolean).join(" | ");
  } finally {
    await cdp.detach();
  }
}

test.describe("a person's browser", () => {
  test.use({ settings: { apiKey: "", retries: 0 } });

  test("the footer says what routing is in force: the key's own policy from the API, all six types", async ({ context, openPopup, server }) => {
    const popup = await connected(context, openPopup);
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#routing")).toHaveText("Balanced (key) · 6 of 6 types");
    await expect(popup.locator("#gear")).toBeVisible();
    await expect(popup.locator("#gear")).not.toHaveClass(/dot/);
    // The account: the balance on one line, the key under it.
    await expect(popup.locator("#balance-tile #key-name")).toHaveText("Chrome on Linux");
    await expect(popup.locator("#balance-tile #keys")).toHaveText("Keys ↗");

    // An API before 0.3's names no policy: then just the key's setting.
    server.api.script.keyPolicy = null;
    const older = await openPopup();
    await expect(older.locator("#routing")).toHaveText("Key's setting · 6 of 6 types");
    await older.locator("#routing").click();
    await expect(older.locator("#key-policy")).toHaveCount(0);
  });

  test("Settings: a policy chosen goes with every task; Back to defaults sends none again", async ({ context, openPopup, page, pageUrl, server }) => {
    server.api.script.keyPolicy = "pinned";
    const popup = await connected(context, openPopup);
    await popup.locator("#gear").click();
    await expect(popup.locator("#settings-back")).toBeFocused();
    await expect(popup.locator("#foot")).toBeHidden();
    await expect(popup.locator("#policy-key")).toBeChecked();
    await expect(popup.locator("#key-policy")).toHaveText("Pinned");
    await expect(popup.locator("#type-settings .opt")).toHaveCount(6);
    await expect(popup.locator("#type-settings img.ico").first()).toHaveJSProperty("naturalWidth", 48);
    await expect(popup.locator("#settings-saved")).toHaveText("All values are the defaults.");
    await shoot(popup, "16-settings");

    await popup.locator("label[for=policy-cheapest]").click();
    await expect(popup.locator("#policy-cheapest")).toBeChecked();
    await expect(popup.locator("#gear")).toHaveClass(/dot/);
    await expect(popup.locator("#settings-saved")).toContainText("You changed settings here.");
    expect(await popup.evaluate(() => chrome.storage.local.get("choices"))).toEqual({ choices: { policy: "cheapest" } });
    await popup.keyboard.press("Escape");
    await expect(popup.locator("#routing")).toHaveText("Cheapest · 6 of 6 types");

    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    expect(server.api.tasks.at(-1)!.request.routing).toEqual({ policy: "cheapest" });

    await popup.locator("#routing").click();
    await popup.locator("#settings-reset").click();
    await expect(popup.locator("#policy-key")).toBeChecked();
    await expect(popup.locator("#gear")).not.toHaveClass(/dot/);
    expect(await popup.evaluate(() => chrome.storage.local.get("choices"))).toEqual({});
    await page.goto(pageUrl("recaptcha-explicit"));
    await waitForSolved(page);
    expect(server.api.tasks.at(-1)!.request.routing).toBeUndefined();
  });

  test("a type switched off: found, nothing sent, nothing charged; Turn on solves it without a reload", async ({ context, openPopup, page, pageUrl, server }) => {
    const setup = await connected(context, openPopup);
    await setup.locator("#gear").click();
    await setup.locator("label[for=type-turnstile]").click();
    await expect(setup.locator("#type-turnstile")).not.toBeChecked();
    await expect(setup.locator("#type-settings .opt.off")).toHaveCount(1);
    await setup.close();

    await page.goto(pageUrl("turnstile-explicit"));
    const popup = await openPopup(page);
    await expect(view(popup)).toHaveAttribute("data-view", "skipped");
    await expect(popup.locator("#status-label")).toHaveText("Found, not solved");
    await expect(popup.locator("#skipped")).toContainText("Turnstile is switched off in Settings. Nothing was sent or charged.");
    await expect(popup.locator("#routing")).toHaveText("Balanced (key) · 5 of 6 types");
    expect(server.api.tasks).toHaveLength(0);
    await expect(page.locator("html")).not.toHaveAttribute("data-safeconduct", /.+/);
    await shoot(popup, "17-skipped");

    await popup.locator("#turn-on").click();
    await waitForSolved(page);
    expect(server.api.tasks).toHaveLength(1);
    expect(await popup.evaluate(() => chrome.storage.local.get("choices"))).toEqual({});
    await expect(view(popup)).toHaveAttribute("data-view", "solved");
  });

  test("the note in the page's corner: solving, then solved; the page cannot read it; it goes by itself", async ({ context, openPopup, page, pageUrl, server }) => {
    await connected(context, openPopup);
    server.api.script.readyOnPoll = 2;
    await page.goto(pageUrl("turnstile-explicit"));
    const host = page.locator("safeconduct-note");
    await expect(host).toHaveCount(1);
    await waitForSolved(page);
    await expect.poll(() => noteText(context, page)).toContain("Captcha solved");
    expect(await noteText(context, page)).toContain("Turnstile · Fake Provider");
    // Closed: the page's scripts see a host element and nothing in it.
    expect(await page.evaluate(() => {
      const el = document.querySelector("safeconduct-note")!;
      return { shadow: el.shadowRoot, text: el.textContent, inBody: document.body.innerText.includes("Captcha solved") };
    })).toEqual({ shadow: null, text: "", inBody: false });
    // In the corner, over the page.
    const box = (await host.boundingBox())!;
    const size = page.viewportSize()!;
    expect(box.x + box.width).toBeGreaterThan(size.width - 40);
    expect(box.y + box.height).toBeGreaterThan(size.height - 40);
    // A solved note goes after four seconds.
    await expect(host).toHaveCount(0, { timeout: 8000 });
  });

  test("the note says why a solve failed, and stays until it is closed", async ({ context, openPopup, page, pageUrl, server }) => {
    await connected(context, openPopup);
    server.api.script.noBalance = true;
    await page.goto(pageUrl("turnstile-explicit"));
    await expect(page.locator("html")).toHaveAttribute("data-safeconduct", "failed");
    await expect.poll(() => noteText(context, page)).toContain("Captcha not solved");
    expect(await noteText(context, page)).toContain("Your balance is too low for this solve.");
    await page.waitForTimeout(4500);
    await expect(page.locator("safeconduct-note")).toHaveCount(1);
  });
});

test.describe("a script's browser: config.json sets the policy and the types", () => {
  test.use({ settings: { policy: "fastest", types: ["recaptcha_v2", "turnstile"], retries: 0 } });

  test("what config.json sets wins over a choice kept in the profile, and Settings shows it locked", async ({ openPopup, page, pageUrl, server }) => {
    const popup = await openPopup();
    // A choice made earlier in this profile, by hand or by an older version.
    await popup.evaluate(() => chrome.storage.local.set({ choices: { policy: "cheapest", types: ["hcaptcha"] } }));
    await expect(popup.locator("#routing")).toHaveText("Fastest · 2 of 6 types");
    await popup.locator("#routing").click();
    await expect(popup.locator("#policy-locked")).toHaveText('Set in config.json ("policy"). Change it there.');
    await expect(popup.locator("#types-locked")).toHaveText('Set in config.json ("types"). Change it there.');
    await expect(popup.locator("#policy-fastest")).toBeChecked();
    await expect(popup.locator("#policy-fastest")).toBeDisabled();
    await expect(popup.locator("#type-hcaptcha")).not.toBeChecked();
    await expect(popup.locator("#type-hcaptcha")).toBeDisabled();
    await shoot(popup, "18-settings-locked");

    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    expect(server.api.tasks.at(-1)!.request.routing).toEqual({ policy: "fastest" });

    // hCaptcha is off in the file: found, nothing sent, and no button to switch it on here.
    await page.goto(pageUrl("hcaptcha-explicit"));
    const about = await openPopup(page);
    await expect(about.locator("#skipped")).toContainText("hCaptcha is switched off in config.json.");
    await expect(about.locator("#turn-on")).toHaveCount(0);
    expect(server.api.tasks).toHaveLength(1);
  });

  test("the note shows for a script's browser too", async ({ page, pageUrl }) => {
    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    await expect(page.locator("safeconduct-note")).toHaveCount(1);
  });
});

test.describe("a script's browser with \"notice\": false", () => {
  test.use({ settings: { notice: false } });

  test("no note, and nothing of the extension added to the page", async ({ page, pageUrl }) => {
    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => document.querySelectorAll("safeconduct-note").length)).toBe(0);
  });
});
