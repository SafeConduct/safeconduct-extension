// "Connect your account": the popup's button opens the connect page on the
// SafeConduct site, and that page hands a key to the extension. The site is a
// stand-in here (answered under its real address), sending what the real page sends.
import { waitForSolved } from "@safeconduct/playwright";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EXTENSION_ID } from "../../scripts/variant.ts";
import { connect, expect, openConnectPage, OTHER_KEY, sendFromPage, SITE, state, test, TEST_KEY } from "./fixtures.ts";

const view = (popup: import("@playwright/test").Page) => popup.locator("body");
/** What the profile keeps, but for the solvers' names: a connected popup reads those from the public list whenever it likes. */
const stored = (popup: import("@playwright/test").Page) =>
  popup.evaluate(async () => {
    const { providers: _names, ...kept } = await chrome.storage.local.get(null);
    return kept;
  });

test.describe("a person's browser: no key anywhere", () => {
  test.use({ settings: { apiKey: "" } });

  test("the button opens the connect page with the extension's id, a new state, a name for the key and v=1", async ({ context, openPopup, extensionId }) => {
    const popup = await openPopup();
    await expect(view(popup)).toHaveAttribute("data-view", "first");
    const connectPage = await openConnectPage(context, popup);

    // The id is the same in every browser that loads the folder: the manifest's key fixes it.
    expect(extensionId).toBe(EXTENSION_ID);
    const url = new URL(connectPage.url());
    expect(url.origin + url.pathname).toBe(`${SITE}/connect/extension`);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      ext: extensionId,
      state: expect.stringMatching(/^[0-9a-f]{32}$/),
      // The toolbox's browser: Chrome for Testing, which calls itself Chromium, on Linux.
      name: expect.stringMatching(/^(Chrome|Chromium) on Linux$/),
      v: "1",
    });
    await expect(view(popup)).toHaveAttribute("data-view", "waiting");
    expect((await stored(popup))["pending"]).toMatchObject({ state: url.searchParams.get("state"), startedAt: expect.any(Number) });

    // Pressing it again later starts over with another state.
    await popup.evaluate(() => chrome.storage.local.remove("pending"));
    const second = await openConnectPage(context, popup);
    expect(new URL(second.url()).searchParams.get("state")).not.toBe(url.searchParams.get("state"));
  });

  test("ping, then connect: the key is kept, the popup updates by itself, captchas are solved with it", async ({ context, openPopup, page, pageUrl, server }) => {
    const popup = await openPopup();
    const connectPage = await openConnectPage(context, popup);
    const state = new URL(connectPage.url()).searchParams.get("state")!;

    // Before any key is made, the page checks that it reaches the extension.
    const version = JSON.parse(readFileSync("package.json", "utf8")).version;
    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state })).toEqual({ ok: true, name: "SafeConduct Captcha Solver", version, closes: true });
    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state: "0".repeat(32) })).toEqual({ ok: false, error: "STATE_MISMATCH" });
    await expect(view(popup)).toHaveAttribute("data-view", "waiting");

    const hello = { type: "safeconduct:connect", v: 1, state, apiKey: TEST_KEY, key: { id: "key_test_1", name: "Chrome on Linux" } };
    expect(await sendFromPage(connectPage, { ...hello, key: { id: "key_test_1" } })).toEqual({ ok: false, error: "BAD_MESSAGE" });
    expect(await sendFromPage(connectPage, { ...hello, apiKey: "" })).toEqual({ ok: false, error: "BAD_MESSAGE" });
    expect(await sendFromPage(connectPage, { ...hello, state: "f".repeat(32) })).toEqual({ ok: false, error: "STATE_MISMATCH" });
    expect(await sendFromPage(connectPage, { type: "safeconduct:other", v: 1, state })).toEqual({ ok: false, error: "BAD_MESSAGE" });
    expect((await stored(popup))["connection"]).toBeUndefined();

    expect(await sendFromPage(connectPage, hello)).toEqual({ ok: true });
    expect(await stored(popup)).toEqual({
      connection: { apiKey: TEST_KEY, keyId: "key_test_1", keyName: "Chrome on Linux", connectedAt: expect.any(Number) },
    });

    // The popup was open all along: it shows the connected state without being asked.
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#balance")).toHaveText("$12.50");
    await expect(popup.locator("#key-name")).toHaveText("Chrome on Linux");
    expect(await popup.content()).not.toContain(TEST_KEY);

    // A state is good for one connect: the same message again, and a ping, find it gone.
    expect(await sendFromPage(connectPage, { ...hello, apiKey: OTHER_KEY })).toEqual({ ok: false, error: "STATE_MISMATCH" });
    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state })).toEqual({ ok: false, error: "STATE_MISMATCH" });
    expect((await stored(popup))["connection"]).toMatchObject({ apiKey: TEST_KEY });

    await page.goto(pageUrl("turnstile-explicit"));
    const detail = await waitForSolved(page);
    expect(detail.error).toBeNull();
    expect(server.api.authorizations.every((a) => a === `Bearer ${TEST_KEY}`)).toBe(true);
    expect(server.api.tasks).toHaveLength(1);
  });

  test("a state older than 30 minutes is no state", async ({ context, openPopup }) => {
    const popup = await openPopup();
    const connectPage = await openConnectPage(context, popup);
    const state = new URL(connectPage.url()).searchParams.get("state")!;
    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state })).toMatchObject({ ok: true });

    await popup.evaluate(async () => {
      const { pending } = (await chrome.storage.local.get("pending")) as { pending: { startedAt: number } };
      await chrome.storage.local.set({ pending: { ...pending, startedAt: Date.now() - 30 * 60_000 - 1000 } });
    });
    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state })).toEqual({ ok: false, error: "STATE_MISMATCH" });
    expect(await sendFromPage(connectPage, { type: "safeconduct:connect", v: 1, state, apiKey: TEST_KEY, key: { id: "k", name: "n" } })).toEqual({
      ok: false,
      error: "STATE_MISMATCH",
    });
    expect((await stored(popup))["connection"]).toBeUndefined();
    await expect(view(popup)).toHaveAttribute("data-view", "first");
  });

  test("no other site can talk to the extension, and no page can read the key it holds", async ({ context, openPopup, extensionId, page, pageUrl, server }) => {
    const popup = await openPopup();
    const connectPage = await connect(context, popup);

    // Any other site: the browser gives its pages no way to send the extension a message.
    for (const other of ["https://app.safeconduct.ai/connect/extension", "https://safeconduct.ai.example.com/", "http://safeconduct.ai/"]) {
      await page.route(other, (r) => r.fulfill({ contentType: "text/html", body: readFileSync(new URL("./fixtures/dashboard.html", import.meta.url), "utf8") }));
      await page.goto(other);
      expect(await sendFromPage(page, { type: "safeconduct:ping", v: 1, state: "0".repeat(32) }, extensionId), other).toEqual({
        unreachable: "this page has no way to message an extension",
      });
    }
    await page.goto(pageUrl("plain"));
    expect(await page.evaluate(() => typeof (globalThis as any).chrome?.runtime?.sendMessage)).toBe("undefined");

    // The site itself gets answers, and none of them holds the key; nor does its page.
    const replies = [
      await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state: "0".repeat(32) }),
      await sendFromPage(connectPage, { type: "safeconduct:connect", v: 1, state: "0".repeat(32), apiKey: OTHER_KEY, key: { id: "k", name: "n" } }),
      await sendFromPage(connectPage, { type: "safeconduct:whoami", v: 1, state: "0".repeat(32) }),
    ];
    expect(JSON.stringify(replies)).not.toContain("test-key");
    expect(await connectPage.content()).not.toContain("test-key");

    // And a page with a captcha, solved with the connected key, sees none of it.
    await page.goto(pageUrl("recaptcha-explicit"));
    await waitForSolved(page);
    expect(server.api.authorizations[0]).toBe(`Bearer ${TEST_KEY}`);
    const seen = await page.evaluate(async (id) => {
      const config = await fetch(`chrome-extension://${id}/config.json`).then((r) => r.text(), () => "blocked");
      return [document.documentElement.outerHTML, JSON.stringify((window as any).__events), JSON.stringify([{ ...localStorage }, document.cookie]), config].join("\n");
    }, extensionId);
    expect(seen).not.toContain("test-key");
    expect(seen).toContain("blocked");
  });

  test("Disconnect forgets the key in this browser", async ({ context, openPopup, page, pageUrl, server }) => {
    const popup = await openPopup();
    await connect(context, popup);
    await expect(view(popup)).toHaveAttribute("data-view", "idle");

    // Disconnect asks once (the popup's own tests read the question); then it forgets.
    await popup.locator("#disconnect").click();
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    expect((await stored(popup))["connection"]).toBeDefined();
    await popup.locator("#disconnect-yes").click();
    await expect(view(popup)).toHaveAttribute("data-view", "first");
    expect((await stored(popup))["connection"]).toBeUndefined();
    // The key itself is not removed from the account: that is done in the dashboard. Nothing was sent to the API for it.
    expect(server.api.keys.has(TEST_KEY)).toBe(true);
    const before = server.api.authorizations.length;

    await page.goto(pageUrl("turnstile-explicit"));
    const error = await waitForSolved(page).catch((e) => e);
    expect(error.code).toBe("NO_API_KEY");
    expect(server.api.authorizations).toHaveLength(before);
    expect(server.api.tasks).toHaveLength(0);
  });

  test("the connect page can have its tab closed when it is done; another page of the site cannot", async ({ context, openPopup }) => {
    const popup = await openPopup();
    const connectPage = await connect(context, popup);
    await expect(view(popup)).toHaveAttribute("data-view", "idle");

    // Another page of the site asks: refused, and it stays open.
    const keys = await context.newPage();
    await keys.goto(`${SITE}/keys`);
    expect(await sendFromPage(keys, { type: "safeconduct:close", v: 1 }, EXTENSION_ID)).toEqual({ ok: false, error: "BAD_MESSAGE" });
    expect(await sendFromPage(connectPage, { type: "safeconduct:close", v: 2 })).toEqual({ ok: false, error: "BAD_MESSAGE" });
    expect(keys.isClosed()).toBe(false);
    expect(connectPage.isClosed()).toBe(false);

    // The connect page asks: its tab goes, and only its tab. (The answer may not arrive: the page is gone.)
    await Promise.all([connectPage.waitForEvent("close"), sendFromPage(connectPage, { type: "safeconduct:close", v: 1 }).catch(() => null)]);
    expect(connectPage.isClosed()).toBe(true);
    expect(keys.isClosed()).toBe(false);
    expect(popup.isClosed()).toBe(false);
    // The connection is what it was.
    expect((await stored(popup))["connection"]).toMatchObject({ keyId: "key_test_1" });
  });

  test("connecting again names the key this browser had, so the site can give it back instead of making another", async ({ context, openPopup, server }) => {
    const popup = await openPopup();
    // The first connect has no key to name.
    const first = await openConnectPage(context, popup);
    expect(new URL(first.url()).searchParams.has("key")).toBe(false);
    const state = new URL(first.url()).searchParams.get("state");
    expect(await sendFromPage(first, { type: "safeconduct:connect", v: 1, state, apiKey: TEST_KEY, key: { id: "key_test_1", name: "Chrome on Linux" } })).toEqual({ ok: true });
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await first.close();

    // Disconnect forgets the secret and keeps the key's id.
    await popup.locator("#disconnect").click();
    await popup.locator("#disconnect-yes").click();
    await expect(view(popup)).toHaveAttribute("data-view", "first");
    expect(await stored(popup)).toEqual({ lastKeyId: "key_test_1" });
    expect(JSON.stringify(await stored(popup))).not.toContain(TEST_KEY);

    const again = await openConnectPage(context, popup);
    const asked = new URL(again.url()).searchParams;
    expect(asked.get("key")).toBe("key_test_1");
    expect(asked.get("v")).toBe("1");
    // The site answers as it always did: a secret with the key's id and name. Here, the same key with a new secret.
    expect(await sendFromPage(again, { type: "safeconduct:connect", v: 1, state: asked.get("state"), apiKey: OTHER_KEY, key: { id: "key_test_1", name: "Chrome on Linux" } })).toEqual({ ok: true });
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#key-name")).toHaveText("Chrome on Linux");
    // Connected: the hint has done its work.
    expect(await stored(popup)).toEqual({ connection: { apiKey: OTHER_KEY, keyId: "key_test_1", keyName: "Chrome on Linux", connectedAt: expect.any(Number) } });
    expect(server.api.keys.has(TEST_KEY)).toBe(true);
  });

  test("a key the API refused is not named again: it is gone, or another browser has it now", async ({ context, openPopup, server }) => {
    const setup = await openPopup();
    await connect(context, setup, { apiKey: OTHER_KEY });
    await expect(view(setup)).toHaveAttribute("data-view", "idle");
    await setup.close();
    server.api.keys.delete(OTHER_KEY);
    const popup = await openPopup();
    await expect(view(popup)).toHaveAttribute("data-view", "gone");
    const page = await openConnectPage(context, popup);
    expect(new URL(page.url()).searchParams.has("key")).toBe(false);
  });

  test("a key that was removed from the account: the first solve it fails forgets it", async ({ context, openPopup, page, pageUrl, server }) => {
    const popup = await openPopup();
    await connect(context, popup, { apiKey: OTHER_KEY });
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await popup.close();

    server.api.keys.delete(OTHER_KEY);
    await page.goto(pageUrl("turnstile-explicit"));
    const error = await waitForSolved(page).catch((e) => e);
    expect(error.code).toBe("UNAUTHORIZED");

    const again = await openPopup(page);
    await expect(view(again)).toHaveAttribute("data-view", "gone");
    expect(await stored(again)).toMatchObject({ gone: true });
    expect((await stored(again))["connection"]).toBeUndefined();

    // Connecting again clears it.
    await connect(context, again);
    await expect(view(again)).toHaveAttribute("data-view", /^(idle|failed)$/);
    expect((await stored(again))["gone"]).toBeUndefined();
  });

  test("\"Open the tab again\" goes back to the tab, or opens the page anew with the same state", async ({ context, openPopup }) => {
    const popup = await openPopup();
    const connectPage = await openConnectPage(context, popup);
    const state = new URL(connectPage.url()).searchParams.get("state")!;
    const count = context.pages().length;

    await popup.bringToFront();
    await popup.locator("#reopen").click();
    await expect.poll(() => connectPage.evaluate(() => document.visibilityState)).toBe("visible");
    expect(context.pages()).toHaveLength(count);

    await connectPage.close();
    await popup.bringToFront();
    const anew = await openConnectPage(context, popup, "#reopen");
    expect(new URL(anew.url()).searchParams.get("state")).toBe(state);
    expect(await sendFromPage(anew, { type: "safeconduct:ping", v: 1, state })).toMatchObject({ ok: true });
  });
});

test.describe("a script's browser: a key in config.json", () => {
  test("the key in config.json wins over a connected one, and the popup says whose key it is", async ({ openPopup, page, pageUrl, server }) => {
    const popup = await openPopup();
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#key-name")).toHaveText("Key from config.json");
    await expect(popup.locator("#disconnect")).toBeHidden();
    await expect(popup.locator("#keys")).toHaveAttribute("href", `${SITE}/keys`);

    // A connection made earlier in this profile (by hand, say) is still there.
    await popup.evaluate((key) => chrome.storage.local.set({ connection: { apiKey: key, keyId: "key_test_2", keyName: "Chrome on Linux", connectedAt: Date.now() } }), OTHER_KEY);
    await expect(popup.locator("#key-name")).toHaveText("Key from config.json");
    await expect(popup.locator("#disconnect")).toBeHidden();

    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    expect(server.api.authorizations.length).toBeGreaterThan(1);
    expect(server.api.authorizations.every((a) => a === `Bearer ${TEST_KEY}`)).toBe(true);
    await expect(state(page)).toHaveAttribute("data-safeconduct", "solved");
  });
});

// `make build DASHBOARD=...` makes an extension for a dashboard on another address.
test.describe("a development build", () => {
  let dir: string;
  test.beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "safeconduct-devbuild-"));
  });
  test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // Built for the test's own server: its address is only known now.
  const devTest = test.extend<{ devBuild: string }>({
    devBuild: async ({ server }, use) => {
      const out = join(dir, String(server.port));
      execFileSync("node", ["scripts/build.mjs", "--out", out], { env: { ...process.env, DASHBOARD: server.origin, API: server.origin }, stdio: "pipe" });
      await use(out);
    },
    extensionDir: async ({ devBuild }, use) => use(devBuild),
    settings: { apiKey: "" },
  });

  devTest("connects through its own dashboard on 127.0.0.1 with a port, and answers no other site", async ({ context, openPopup, server, devBuild, extensionId, page }) => {
    const manifest = JSON.parse(readFileSync(join(devBuild, "manifest.json"), "utf8"));
    expect(manifest.externally_connectable).toEqual({ matches: ["https://safeconduct.ai/*", `${server.origin}/*`] });
    expect(extensionId, "a development build has the same id").toBe(EXTENSION_ID);
    expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const popup = await openPopup();
    const connectPage = await openConnectPage(context, popup);
    const url = new URL(connectPage.url());
    expect(url.origin + url.pathname).toBe(`${server.origin}/connect/extension`);
    const state = url.searchParams.get("state")!;
    await expect(popup.locator("p").first()).toContainText(`Sign in on 127.0.0.1:${server.port}`);

    // The real site is in this build's manifest too, but it is not this build's dashboard: an empty answer.
    await page.goto(`${SITE}/connect/extension`);
    expect(await sendFromPage(page, { type: "safeconduct:ping", v: 1, state }, extensionId)).toEqual({ empty: true });
    expect(await sendFromPage(page, { type: "safeconduct:connect", v: 1, state, apiKey: OTHER_KEY, key: { id: "k", name: "n" } }, extensionId)).toEqual({ empty: true });
    // The same server under its other name is another site: not in the manifest.
    await page.goto(`http://localhost:${server.port}/connect/extension`);
    expect(await sendFromPage(page, { type: "safeconduct:ping", v: 1, state }, extensionId)).toEqual({ unreachable: "this page has no way to message an extension" });
    expect((await stored(popup))["connection"]).toBeUndefined();

    expect(await sendFromPage(connectPage, { type: "safeconduct:ping", v: 1, state })).toMatchObject({ ok: true });
    expect(await sendFromPage(connectPage, { type: "safeconduct:connect", v: 1, state, apiKey: TEST_KEY, key: { id: "k", name: "Dev browser" } })).toEqual({ ok: true });
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#balance")).toHaveText("$12.50");
    await expect(popup.locator("#keys")).toHaveAttribute("href", `${server.origin}/keys`);
  });
});
