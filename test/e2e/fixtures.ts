// What every end-to-end test starts from: a local server (fixture pages and the
// fake API), and a headless Chromium with the built extension, with the vendors'
// script addresses and the SafeConduct site answered locally. The browser is started
// in one of the two ways the extension is used:
//   a script's   through the Playwright helper package, with a key in config.json (the default)
//   a person's   the folder loaded as it is, no key anywhere (`settings: { apiKey: "" }`):
//                the key comes from "Connect your account"

import { test as base, chromium, type BrowserContext, type Page } from "@playwright/test";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchWithSafeConduct, type SafeConductOptions, type SolveDetail } from "@safeconduct/playwright";
import { DASHBOARD_PAGE, OTHER_KEY, startServer, TEST_KEY, type TestServer } from "./server.ts";

const vendor = (name: string) => readFileSync(new URL(`./fixtures/vendor/${name}`, import.meta.url), "utf8");
const FRAME = vendor("frame.html");

/** The real addresses pages load the vendors' scripts and frames from, and what the tests answer instead. */
export const VENDOR_ROUTES: Array<{ url: RegExp; contentType: string; body: string }> = [
  { url: /^https:\/\/www\.(google\.com|recaptcha\.net)\/recaptcha\/(api|enterprise)\.js/, contentType: "text/javascript", body: vendor("recaptcha.js") },
  { url: /^https:\/\/www\.(google\.com|recaptcha\.net)\/recaptcha\/(api2|enterprise)\/anchor/, contentType: "text/html", body: FRAME },
  { url: /^https:\/\/js\.hcaptcha\.com\/1\/api\.js/, contentType: "text/javascript", body: vendor("hcaptcha.js") },
  { url: /^https:\/\/newassets\.hcaptcha\.com\/captcha\//, contentType: "text/html", body: FRAME },
  { url: /^https:\/\/challenges\.cloudflare\.com\/turnstile\/v0\/api\.js/, contentType: "text/javascript", body: vendor("turnstile.js") },
  { url: /^https:\/\/challenges\.cloudflare\.com\/cdn-cgi\//, contentType: "text/html", body: FRAME },
];

/** The SafeConduct site, where the release build opens the connect page; answered by the stand-in. */
export const SITE = "https://safeconduct.ai";
const DASHBOARD = readFileSync(DASHBOARD_PAGE, "utf8");

/** `make shots` sets this: the popup tests then also save a picture of every screen, dark and light. */
const SHOTS = process.env["SHOTS"] || "";

export interface SeenEvent {
  name: string;
  detail: SolveDetail;
}

interface Fixtures {
  server: TestServer;
  /** Extension settings for this test, over the test defaults. */
  settings: SafeConductOptions;
  /** The built extension's folder. */
  extensionDir: string;
  context: BrowserContext;
  page: Page;
  extensionId: string;
  /** The popup, opened as a page: about the tab showing `about`, or about no page in particular. */
  openPopup: (about?: Page) => Promise<Page>;
  /** The address of a fixture page. Pages are opened under the name `localhost`. */
  pageUrl: (name: string, host?: string) => string;
}

export const test = base.extend<Fixtures>({
  server: async ({}, use) => {
    const server = await startServer();
    await use(server);
    await server.close();
  },

  settings: [{}, { option: true }],
  extensionDir: ["dist", { option: true }],

  context: async ({ server, settings, extensionDir }, use) => {
    const options: SafeConductOptions = {
      apiKey: TEST_KEY,
      apiBase: server.origin,
      extensionPath: extensionDir,
      skipSites: ["skipped.localhost"],
      // Sharp pictures for `make shots`.
      launchOptions: SHOTS ? { deviceScaleFactor: 2 } : {},
      ...settings,
    };
    const context = options.apiKey === "" ? await launchUnpacked(options) : await launchWithSafeConduct(chromium, options);
    for (const route of VENDOR_ROUTES) {
      await context.route(route.url, (r) => r.fulfill({ contentType: route.contentType, body: route.body }));
    }
    await context.route(`${SITE}/**`, (r) => r.fulfill({ contentType: "text/html", body: DASHBOARD }));
    // What a page's own script can see of the signal: every safeconduct:* event, in order.
    await context.addInitScript(() => {
      const seen: unknown[] = ((window as unknown as { __events: unknown[] }).__events = []);
      for (const name of ["detected", "solving", "solved", "failed"]) {
        window.addEventListener(`safeconduct:${name}`, (e) => seen.push({ name, detail: (e as CustomEvent).detail }));
      }
    });
    await use(context);
    await context.close();
  },

  page: async ({ context }, use) => {
    await use(context.pages()[0] ?? (await context.newPage()));
  },

  extensionId: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    await use(new URL(worker.url()).host);
  },

  openPopup: async ({ context, extensionId }, use) => {
    await use(async (about) => {
      const popup = await context.newPage();
      await popup.setViewportSize({ width: 360, height: 600 });
      const address = `chrome-extension://${extensionId}/popup.html`;
      await popup.goto(address);
      if (about) {
        // A real popup is about the tab it opens over; opened as a page, it is told which.
        const tabId = await popup.evaluate(async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id, about.url());
        if (tabId === undefined) throw new Error(`no tab shows ${about.url()}`);
        await popup.goto(`${address}?tab=${tabId}`);
      }
      return popup;
    });
  },

  pageUrl: async ({ server }, use) => {
    await use((name, host = "localhost") => `http://${host}:${server.port}/pages/${name}.html`);
  },
});

import { expect } from "@playwright/test";
export { expect, OTHER_KEY, TEST_KEY };

/** The built extension loaded as a person loads it: the folder, with no key in its config.json. */
async function launchUnpacked(options: SafeConductOptions): Promise<BrowserContext> {
  const { apiKey: _none, extensionPath, launchOptions, headless: _headless, userDataDir: _dir, ...settings } = options;
  const extension = mkdtempSync(join(tmpdir(), "safeconduct-unpacked-"));
  const profile = mkdtempSync(join(tmpdir(), "safeconduct-profile-"));
  cpSync(extensionPath!, extension, { recursive: true });
  const file = join(extension, "config.json");
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), ...settings }, null, 2));
  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    ...launchOptions,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  context.on("close", () => {
    for (const dir of [extension, profile]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return context;
}

/** Sends a message to the extension from a page of the dashboard stand-in, as the real connect page does. */
export const sendFromPage = (page: Page, message: unknown, extensionId?: string): Promise<any> =>
  page.evaluate(([m, id]) => (window as any).sendToExtension(m, id), [message, extensionId] as const);

/**
 * Presses a button of the popup that opens the connect page ("Connect your account",
 * "Open the tab again") and returns that page, showing the stand-in. The tab is the
 * browser's own, opened before a test can answer for the site, so its first load
 * goes nowhere (there is no network here): its address is loaded once more.
 */
export async function openConnectPage(context: BrowserContext, popup: Page, button = "#connect"): Promise<Page> {
  const [connectPage] = await Promise.all([context.waitForEvent("page"), popup.locator(button).click()]);
  // What the extension opened, as the browser knows it (the page itself only knows it failed to load).
  const opened = () =>
    popup.evaluate(async () => {
      const { pending } = (await chrome.storage.local.get("pending")) as { pending?: { tabId?: number } };
      const tab = pending?.tabId === undefined ? undefined : await chrome.tabs.get(pending.tabId).catch(() => undefined);
      return tab?.url || tab?.pendingUrl || "";
    });
  await expect.poll(opened).toMatch(/^https?:.*\/connect\/extension\?/);
  await connectPage.goto(await opened());
  return connectPage;
}

/**
 * "Connect your account", start to end: the button in the popup, the page it opens,
 * and that page handing over a key. Returns the page; the popup is left open.
 */
export async function connect(context: BrowserContext, popup: Page, key: { apiKey?: string; name?: string } = {}): Promise<Page> {
  const connectPage = await openConnectPage(context, popup);
  const state = new URL(connectPage.url()).searchParams.get("state");
  const reply = await sendFromPage(connectPage, {
    type: "safeconduct:connect",
    v: 1,
    state,
    apiKey: key.apiKey ?? TEST_KEY,
    key: { id: "key_test_1", name: key.name ?? "Chrome on Linux" },
  });
  if (reply?.ok !== true) throw new Error(`the extension refused the connect: ${JSON.stringify(reply)}`);
  return connectPage;
}

/** With `make shots`: a picture of the popup as it is now, in the dark and the light theme. */
export async function shoot(popup: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await popup.evaluate(() => document.fonts.ready);
  for (const scheme of ["dark", "light"] as const) {
    await popup.emulateMedia({ colorScheme: scheme });
    await popup.locator("body").screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await popup.emulateMedia({ colorScheme: null });
}

export const events = (page: Page): Promise<SeenEvent[]> => page.evaluate(() => (window as unknown as { __events: SeenEvent[] }).__events);
export const result = (page: Page) => page.locator("#result");
export const state = (page: Page) => page.locator("html");
