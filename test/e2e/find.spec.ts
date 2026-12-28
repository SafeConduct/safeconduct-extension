// The sitekey finder: the popup lists the captchas of the page it is about, with
// what the API needs to solve them, to copy. It reads the page when the popup asks
// and solves nothing by itself, so it works the same switched off and without a key.
import { waitForSolved } from "@safeconduct/playwright";
import type { Page } from "@playwright/test";
import { expect, shoot, test } from "./fixtures.ts";

const view = (popup: Page) => popup.locator("body");
/** The finder's list as the popup shows it. */
const rows = (popup: Page) =>
  popup.locator("#found .cap").evaluateAll((caps) =>
    caps.map((cap) => ({
      title: cap.querySelector(".kind")?.textContent,
      sitekey: cap.querySelector(".sk")?.textContent,
      notes: Array.from(cap.querySelectorAll(".mut"), (n) => n.textContent),
    })),
  );
const one = (title: string, sitekey: string, notes: string[] = []) => [{ title, sitekey, notes }];
const MAYBE_V3 = "Could also be reCAPTCHA v3: the two look the same until the page runs the check.";

/** What the popup's buttons put on the clipboard, in order. */
async function watchClipboard(popup: Page): Promise<() => Promise<string[]>> {
  await popup.evaluate(() => {
    const copied: string[] = ((window as unknown as { __copied: string[] }).__copied = []);
    navigator.clipboard.writeText = async (text: string) => void copied.push(text);
  });
  return () => popup.evaluate(() => (window as unknown as { __copied: string[] }).__copied);
}

test.describe("switched off", () => {
  test.use({ settings: { enabled: false } });

  test("the page's captcha is listed with its sitekey, and the page is left as the site made it", async ({ openPopup, page, pageUrl, server }) => {
    await page.goto(pageUrl("recaptcha-declarative"));
    await expect(page.locator("iframe[title=reCAPTCHA]")).toBeVisible();
    const popup = await openPopup(page);
    await expect(view(popup)).toHaveAttribute("data-view", "off");
    await expect(popup.locator("#found > .mut").first()).toHaveText("Sitekeys on this page");
    expect(await rows(popup)).toEqual(one("reCAPTCHA v2", "6LcTEST-v2-declarativexxxxxxxxxxxxxxxxxx"));
    // Nothing was solved, signalled or asked of the API.
    expect(await page.locator("html").getAttribute("data-safeconduct")).toBeNull();
    expect(await page.locator("textarea[name=g-recaptcha-response]").inputValue()).toBe("");
    expect(server.api.tasks).toHaveLength(0);
    await shoot(popup, "13-found-off");
  });

  test("Copy takes the sitekey, Copy as API request the body for the API", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("recaptcha-enterprise-declarative"));
    await expect(page.locator("iframe[title=reCAPTCHA]")).toBeVisible();
    const popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("reCAPTCHA v2 Enterprise", "6LcTEST-ent-v2xxxxxxxxxxxxxxxxxxxxxxxxxx"));
    const copied = await watchClipboard(popup);
    const copy = popup.locator("#found .cap button.btn");
    await expect(copy).toHaveText("Copy sitekey");
    await copy.click();
    await expect(copy).toHaveText("Copied");
    const request = popup.locator("#found .cap button.link");
    await expect(request).toHaveText("Copy as API request");
    await expect(request).toHaveAttribute("title", "The JSON body for POST /v1/tasks/solve, for this captcha.");
    await request.click();
    await expect(request).toHaveText("Copied");
    const [key, body] = await copied();
    expect(key).toBe("6LcTEST-ent-v2xxxxxxxxxxxxxxxxxxxxxxxxxx");
    // The widget's data-s goes with it: an Enterprise page hands one out per load.
    expect(JSON.parse(body!)).toEqual({
      type: "recaptcha_v2_enterprise",
      websiteURL: pageUrl("recaptcha-enterprise-declarative"),
      websiteKey: "6LcTEST-ent-v2xxxxxxxxxxxxxxxxxxxxxxxxxx",
      enterprisePayload: { s: "opaque-s-value" },
    });
    // The buttons go back to their words.
    await expect(copy).toHaveText("Copy sitekey", { timeout: 5000 });
    // A sitekey of forty characters stands on one line.
    expect((await popup.locator("#found .sk").boundingBox())!.height).toBeLessThanOrEqual(20);
    // Big enough to hit.
    for (const button of [copy, request]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  });

  test("a widget the site made through the vendor's API is found by its frame: Turnstile's sits in a closed shadow root", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("turnstile-explicit"));
    await expect(page.locator("input[name=cf-turnstile-response]")).toBeAttached();
    const popup = await openPopup(page);
    // What the site passed to render() (the action, the cData) was not seen: the hook is off.
    expect(await rows(popup)).toEqual(one("Turnstile", "0x4AAAAAAATESTexplicit"));
  });

  test("hCaptcha, also in reCAPTCHA's markup; an invisible reCAPTCHA says it may be v3", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("hcaptcha-explicit"));
    await expect(page.locator("iframe").first()).toBeAttached();
    let popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("hCaptcha", "10000000-aaaa-4bbb-8ccc-000000000001"));
    await popup.close();

    await page.goto(pageUrl("hcaptcha-compat-declarative"));
    await expect(page.locator("iframe").first()).toBeAttached();
    popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("hCaptcha", "10000000-aaaa-4bbb-8ccc-000000000004"));
    await popup.close();

    await page.goto(pageUrl("recaptcha-invisible"));
    await expect(page.locator("#result")).toContainText("ready:yes");
    popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("reCAPTCHA v2 · invisible", "6LcTEST-v2-invisiblexxxxxxxxxxxxxxxxxxxx", [MAYBE_V3]));
  });

  test("reCAPTCHA v3 is known by its loader's address before the page runs anything", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("recaptcha-v3"));
    const popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("reCAPTCHA v3", "6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"));
  });

  test("a captcha in a frame from another site: listed with the frame's address", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("frame-host"));
    await expect(page.frameLocator("#inner").locator("input[name=cf-turnstile-response]")).toBeAttached();
    const popup = await openPopup(page);
    expect(await rows(popup)).toEqual(one("Turnstile", "0x4AAAAAAATESTexplicit", ["In a frame from frames.localhost. The request names the frame's address."]));
    const copied = await watchClipboard(popup);
    await popup.locator("#found .cap button.link").click();
    expect(JSON.parse((await copied())[0]!).websiteURL).toBe(pageUrl("turnstile-explicit", "frames.localhost"));
  });

  test("no captcha, or a sitekey nobody filled in: no list", async ({ openPopup, page, pageUrl }) => {
    for (const name of ["plain", "sitekey-placeholder", "sitekey-template"]) {
      await page.goto(pageUrl(name));
      const popup = await openPopup(page);
      await expect(view(popup)).toHaveAttribute("data-view", "off");
      await expect(popup.locator("#found"), name).toHaveCount(0);
      await popup.close();
    }
  });

  test("a sitekey that only stands in the page's code is listed as that; a reCAPTCHA one without a version or a request", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("sitekey-in-code"));
    const popup = await openPopup(page);
    const IN_CODE = "Read from the page's code: the widget is not on the page yet.";
    expect(await rows(popup)).toEqual([
      { title: "Turnstile", sitekey: "0x4AAAAAAATESTincode00", notes: [IN_CODE] },
      { title: "reCAPTCHA", sitekey: "6LcTEST-in-codexxxxxxxxxxxxxxxxxxxxxxxxx", notes: [`${IN_CODE} Whether it is v2 or v3 shows once it is.`] },
    ]);
    // Turnstile has one type, so its request can be copied; which reCAPTCHA it is, is not known.
    await expect(popup.locator("#found .cap").nth(0).locator("button")).toHaveText(["Copy sitekey", "Copy as API request"]);
    await expect(popup.locator("#found .cap").nth(1).locator("button")).toHaveText(["Copy sitekey"]);
  });

  test("a long list is cut at five, and says how many more", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("many-sitekeys"));
    const popup = await openPopup(page);
    expect((await rows(popup)).map((r) => r.sitekey)).toEqual([1, 2, 3, 4, 5].map((n) => `0x4AAAAAAATESTmany${n}`));
    await expect(popup.locator("#found-more")).toHaveText("and 2 more");
    // The popup stays as wide as it is: a sitekey breaks its line instead.
    expect(await popup.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  });
});

test.describe("not connected", () => {
  test.use({ settings: { apiKey: "" } });

  test("the list is there before there is an account", async ({ openPopup, page, pageUrl, server }) => {
    await page.goto(pageUrl("turnstile-declarative"));
    await expect(page.locator("input[name=cf-turnstile-response]")).toBeAttached();
    const popup = await openPopup(page);
    await expect(view(popup)).toHaveAttribute("data-view", "first");
    expect(await rows(popup)).toEqual(one("Turnstile", "0x4AAAAAAATESTdeclarative"));
    await expect(popup.locator("#connect")).toBeVisible();
    expect(server.api.authorizations).toHaveLength(0);
    await shoot(popup, "14-found-first");
  });
});

test("switched on: the list is folded into the page's tile, behind a button that remembers", async ({ openPopup, page, pageUrl }) => {
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);
  let popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  const toggle = popup.locator("#status #sitekeys");
  await expect(toggle).toHaveText("Sitekeys");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(popup.locator("#found")).toHaveCount(0);
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(24);
  // The button does not make the tile taller: the popup is as tall as it was without it.
  const row = await popup.locator("#status .row").first().boundingBox();
  expect(row!.height).toBeLessThanOrEqual(21);

  // By keyboard: the list opens inside the tile, and the button keeps the focus.
  await toggle.focus();
  await popup.keyboard.press("Enter");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(toggle).toBeFocused();
  expect(await rows(popup)).toEqual(one("reCAPTCHA v2", "6LcTEST-v2-explicitxxxxxxxxxxxxxxxxxxxxx"));
  await expect(popup.locator("#status #found")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-controls", "found");
  await shoot(popup, "15-found-solved");
  await popup.close();

  // It stays open the next time, here and on another page, until it is folded again.
  popup = await openPopup(page);
  expect(await rows(popup)).toEqual(one("reCAPTCHA v2", "6LcTEST-v2-explicitxxxxxxxxxxxxxxxxxxxxx"));
  await popup.locator("#sitekeys").click();
  await expect(popup.locator("#sitekeys")).toHaveAttribute("aria-expanded", "false");
  await expect(popup.locator("#found")).toHaveCount(0);
  await popup.close();
  popup = await openPopup(page);
  await expect(popup.locator("#sitekeys")).toHaveAttribute("aria-expanded", "false");
  await expect(popup.locator("#found")).toHaveCount(0);
});

test("switched on: what the site passed to the vendor is known, and the page's tile agrees with the list", async ({ openPopup, page, pageUrl }) => {
  // Turnstile rendered by the site: its action and cData come from the render() call.
  await page.goto(pageUrl("turnstile-explicit"));
  await waitForSolved(page);
  let popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  await popup.locator("#sitekeys").click();
  expect(await rows(popup)).toEqual(one("Turnstile · action “login” · cData “order-7”", "0x4AAAAAAATESTexplicit"));
  const copied = await watchClipboard(popup);
  await popup.locator("#found .cap button.link").click();
  expect(JSON.parse((await copied())[0]!)).toEqual({
    type: "turnstile",
    websiteURL: pageUrl("turnstile-explicit"),
    websiteKey: "0x4AAAAAAATESTexplicit",
    pageAction: "login",
    data: "order-7",
  });
  await popup.close();

  // reCAPTCHA v3: found before the page asks for a token, and the tile says so instead of "No captcha".
  await page.goto(pageUrl("recaptcha-v3"));
  popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  expect(await rows(popup)).toEqual(one("reCAPTCHA v3", "6LcTEST-v3xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"));
  await expect(popup.locator("#status-label")).toHaveText("Captcha found");
  await expect(popup.locator("#status-detail")).toHaveText("reCAPTCHA v3");
  // The page runs its check: the action it names is now known, and the open popup shows it.
  await page.locator("#go").click();
  await waitForSolved(page);
  await expect(popup.locator("#found .kind")).toHaveText("reCAPTCHA v3 · action “login”");
  await popup.close();

  // An invisible v2 that the page was seen running without an action: v2, no doubt left.
  await page.goto(pageUrl("recaptcha-invisible"));
  await expect(page.locator("#result")).toContainText("ready:yes");
  popup = await openPopup(page);
  expect(await rows(popup)).toEqual(one("reCAPTCHA v2 · invisible", "6LcTEST-v2-invisiblexxxxxxxxxxxxxxxxxxxx", [MAYBE_V3]));
  await page.locator("#submit").click();
  await waitForSolved(page);
  await expect(popup.locator("#found .cap .mut")).toHaveCount(0);
});

test("a sitekey in the page's code is no captcha on the page: the tile says none, the list is one click away", async ({ openPopup, page, pageUrl, server }) => {
  await page.goto(pageUrl("sitekey-in-code"));
  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  await expect(popup.locator("#status-label")).toHaveText("No captcha on this page");
  await popup.locator("#sitekeys").click();
  expect((await rows(popup)).map((r) => r.title)).toEqual(["Turnstile", "reCAPTCHA"]);
  // Nothing was solved for it.
  expect(await page.locator("html").getAttribute("data-safeconduct")).toBeNull();
  expect(server.api.tasks).toHaveLength(0);
});

test("a page without a captcha: no list, and the tile says so", async ({ openPopup, page, pageUrl }) => {
  await page.goto(pageUrl("plain"));
  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  await expect(popup.locator("#status-label")).toHaveText("No captcha on this page");
  await expect(popup.locator("#sitekeys")).toHaveCount(0);
  await expect(popup.locator("#found")).toHaveCount(0);
});

test("a popup that is about no page lists nothing and still draws", async ({ openPopup }) => {
  const popup = await openPopup();
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  await expect(popup.locator("#found")).toHaveCount(0);
});
