// The popup: each of its ten screens, reached the way a person reaches it (the
// built extension, connected through the dashboard stand-in, pages with captchas
// against the fake API), and the toolbar button's dot. With `make shots` every
// screen is also saved as a picture, in the dark and the light theme.
import { waitForSolved } from "@safeconduct/playwright";
import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { connect, expect, openConnectPage, OTHER_KEY, shoot, SITE, test, TEST_KEY } from "./fixtures.ts";

const VERSION = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version as string;
const view = (popup: Page) => popup.locator("body");
const main = (popup: Page) => popup.locator("#main");
/** The popup's words, block by block. */
const words = async (popup: Page) => (await main(popup).locator(":scope > *").allInnerTexts()).map((t) => t.replace(/\s*\n\s*/g, " | "));

// A person's browser: the extension as loaded from its folder, connected by its button.
test.use({ settings: { apiKey: "", retries: 0 } });

test("1 first: not connected, one button", async ({ openPopup }) => {
  const popup = await openPopup();
  await expect(view(popup)).toHaveAttribute("data-view", "first");
  expect(await words(popup)).toEqual([
    "Captchas, solved in this browser",
    "Connect your SafeConduct account. Each captcha is sent to a solver that works for the site and paid from your balance.",
    "To solve a captcha, the extension sends SafeConduct and the solver the page's address, the captcha's details and your browser's user agent.",
    "Connect your account",
    "Solving needs a SafeConduct account.",
  ]);
  await expect(popup.locator("header b")).toHaveText("SafeConduct");
  await expect(popup.locator("header svg.mark path")).toHaveAttribute("d", /^m 200,192 a 6,6/);
  // No switch and no footer until there is a key; no balance is asked for.
  await expect(popup.locator("#power")).toBeHidden();
  await expect(popup.locator("#foot")).toBeHidden();
  await expect(popup.locator("button:visible")).toHaveCount(1); // Connect
  await shoot(popup, "01-first");
});

test("the popup is 360 px wide, in the site's typeface and colours, dark or light as the browser is", async ({ openPopup }) => {
  const popup = await openPopup();
  await expect(view(popup)).toHaveAttribute("data-view", "first");
  await popup.evaluate(() => document.fonts.ready);
  const look = () =>
    popup.evaluate(async () => {
      const css = (el: Element | null) => getComputedStyle(el!);
      const button = document.getElementById("connect");
      // Each weight's file is in the extension and loads: nothing is fetched from the web.
      const faces = await Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 14px "Plus Jakarta Sans"`)));
      return {
        width: document.body.getBoundingClientRect().width,
        family: css(document.body).fontFamily.split(",")[0],
        faces: faces.map((found) => found.map((f) => `${f.family} ${f.weight} ${f.status}`).join()),
        background: css(document.body).backgroundColor,
        text: css(document.body).color,
        button: css(button).backgroundColor,
        onButton: css(button).color,
      };
    });
  await popup.emulateMedia({ colorScheme: "dark" });
  expect(await look()).toEqual({
    width: 360,
    family: '"Plus Jakarta Sans"',
    faces: [400, 500, 600, 700].map((w) => `Plus Jakarta Sans ${w} loaded`),
    background: "rgb(12, 16, 13)",
    text: "rgb(241, 241, 236)",
    button: "rgb(200, 255, 0)",
    onButton: "rgb(12, 16, 13)",
  });
  await popup.emulateMedia({ colorScheme: "light" });
  expect(await look()).toMatchObject({
    background: "rgb(244, 244, 239)",
    text: "rgb(12, 16, 13)",
    button: "rgb(12, 16, 13)",
    onButton: "rgb(244, 244, 239)",
  });
});

test("2 waiting: the connect page is open in a tab", async ({ context, openPopup }) => {
  const popup = await openPopup();
  await openConnectPage(context, popup);
  await expect(view(popup)).toHaveAttribute("data-view", "waiting");
  expect(await words(popup)).toEqual([
    "Finish in the tab we opened",
    "Sign in on safeconduct.ai and create this browser's key. This window updates by itself when you are done.",
    "Open the tab again",
  ]);
  await expect(popup.locator("#power")).toBeHidden();
  await expect(popup.locator("#foot")).toBeHidden();
  await shoot(popup, "02-waiting");
});

test("3 idle: connected, no captcha on this page; the balance, the page, the recent solves, the footer", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup, { name: "Chrome on Linux" });
  await setup.close();
  // Three solves on three sites, the middle one failing.
  await page.goto(pageUrl("recaptcha-explicit", "shop.localhost"));
  await waitForSolved(page);
  server.api.script.failTasks = 2;
  await page.goto(pageUrl("hcaptcha-explicit", "login.localhost"));
  await waitForSolved(page).catch(() => {});
  await page.goto(pageUrl("turnstile-explicit", "tickets.localhost"));
  await waitForSolved(page);
  await page.goto(pageUrl("plain"));

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  await expect(popup.locator("#balance")).toHaveText("$12.50");
  // Solvers by the name the API's public list gives them, once it is read.
  await expect(popup.locator("#recent .item .b").first()).toHaveText("Turnstile · Fake Provider");
  expect(await words(popup)).toEqual([
    "$12.50 | balance | Add credits | Key Chrome on Linux | · $0.0024 today | Keys ↗",
    "localhost | No captcha on this page",
    "Recent solves | All tasks ↗ | tickets.localhost | $0.0012 | Turnstile · Fake Provider | just now | login.localhost | not charged | hCaptcha · no solver could solve it | just now | shop.localhost | $0.0012 | reCAPTCHA v2 · Fake Provider | just now",
  ]);
  await expect(popup.locator("#status-label")).toHaveClass(/\bidle\b/);
  await expect(popup.locator("#recent .item .b.bad")).toHaveText("hCaptcha · no solver could solve it");
  await expect(popup.locator("#recent .item .c.mut")).toHaveText("not charged");
  // A dot on every line says solved or not, in words too for a screen reader.
  expect(await popup.locator("#recent .item .dot").evaluateAll((dots) => dots.map((d) => `${d.className} / ${d.getAttribute("aria-label")}`))).toEqual([
    "dot good / Solved",
    "dot bad / Not solved",
    "dot good / Solved",
  ]);

  // The top bar's switch; the account: the key by name, what it spent today, Keys; the footer: the routing, the version and Disconnect.
  await expect(popup.locator("#switch")).toBeChecked();
  await expect(popup.locator("#power-word")).toHaveText("On");
  await expect(popup.locator("#keyline")).toHaveText(/^\s*Key\s+Chrome on Linux\s*· \$0\.0024 today\s*Keys ↗\s*$/);
  await expect(popup.locator("#spent")).toHaveAttribute("title", /since midnight UTC/);
  await expect(popup.locator("#foot-main")).toHaveText(new RegExp(`^\\s*Balanced \\(key\\) · 6 of 6 types\\s*v${VERSION.replaceAll(".", "\\.")}\\s*Disconnect\\s*$`));
  await expect(popup.locator("#confirm")).toBeHidden();
  // The links open the site in a new tab.
  await expect(popup.locator("#balance-tile .row a")).toHaveAttribute("href", `${SITE}/credits`);
  await expect(popup.locator("#keys")).toHaveAttribute("href", `${SITE}/keys`);
  await expect(popup.locator("#all-tasks")).toHaveAttribute("href", `${SITE}/tasks?key=key_test_1`);
  for (const a of await popup.locator("a").all()) await expect(a).toHaveAttribute("target", "_blank");
  const [credits] = await Promise.all([context.waitForEvent("page"), popup.locator("#balance-tile .row a").click()]);
  expect(credits.url()).toBe(`${SITE}/credits`);
  await credits.close();
  // The footer's and the account's links are big enough to hit.
  for (const id of ["#keys", "#disconnect", "#all-tasks", "#routing"]) expect((await popup.locator(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(24);
  expect(await popup.content()).not.toContain(TEST_KEY);
  // The list of names was read once, without the key.
  expect(server.api.providerReads).toEqual([""]);
  await shoot(popup, "03-idle");
});

test("the recent list: three lines of one height, a long site name cut from the left, each line opens its task", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup, { name: "Chrome on Linux" });
  await setup.close();
  const LONG = "www.captcha-test.a-long-project-name.checkout.localhost";
  // Six solves; the third fails; the last is on the page the popup is opened over.
  const visits: Array<[string, string]> = [
    ["recaptcha-explicit", "one.localhost"],
    ["turnstile-explicit", "two.localhost"],
    ["hcaptcha-explicit", "three.localhost"],
    ["recaptcha-explicit", LONG],
    ["turnstile-explicit", "five.localhost"],
    ["recaptcha-explicit", "six.localhost"],
  ];
  for (const [name, host] of visits) {
    server.api.script.failTasks = host === "three.localhost" ? server.api.tasks.length + 1 : 0;
    await page.goto(pageUrl(name, host));
    await waitForSolved(page).catch(() => {});
  }

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  await popup.evaluate(() => document.fonts.ready);
  const rows = popup.locator("#recent .item");
  // Three lines (0.3: fewer, so the popup does not grow with Settings); the rest are behind "All tasks".
  await expect(rows).toHaveCount(3);
  await expect(rows.locator(".a")).toHaveText(["six.localhost", "five.localhost", "…checkout.localhost"]);
  // The whole name is on the line's tooltip.
  await expect(rows.nth(2)).toHaveAttribute("title", new RegExp(`^${LONG.replaceAll(".", "\\.")} · reCAPTCHA v2 · Fake Provider · `));
  // No line wraps: all three are as tall as each other, two lines of text each.
  const heights = await rows.evaluateAll((items) => items.map((i) => Math.round(i.getBoundingClientRect().height)));
  expect(new Set(heights).size, heights.join()).toBe(1);
  expect(heights[0]).toBeLessThan(50);
  for (const cell of await popup.locator("#recent .item span").all()) {
    expect(await cell.evaluate((c) => getComputedStyle(c).whiteSpace)).toBe("nowrap");
  }
  // With the lines and a solved page the popup still fits the 600 px a browser gives it.
  expect(await popup.evaluate(() => document.body.getBoundingClientRect().height)).toBeLessThanOrEqual(590);

  // A line is a link to its task on the site; a solve that failed as a task has one too.
  // Each such line shows the mark of a link that leaves the popup, in a column of its own.
  await expect(rows.locator(".go")).toHaveCount(3);
  await expect(rows.nth(0).locator(".go")).toHaveAttribute("aria-label", "Open this task on SafeConduct");
  await expect(rows.nth(0)).toHaveAttribute("href", `${SITE}/tasks?task=tsk_6`);
  await expect(rows.nth(2)).toHaveAttribute("href", `${SITE}/tasks?task=tsk_4`);
  const [receipt] = await Promise.all([context.waitForEvent("page"), rows.nth(1).click()]);
  expect(receipt.url()).toBe(`${SITE}/tasks?task=tsk_5`);
  await receipt.close();
  const [log] = await Promise.all([context.waitForEvent("page"), popup.locator("#all-tasks").click()]);
  expect(log.url()).toBe(`${SITE}/tasks?key=key_test_1`);
  await log.close();
  // Five solved at $0.0012.
  await expect(popup.locator("#spent")).toHaveText("· $0.006 today");
  await shoot(popup, "03b-recent");
});

test("a solve that never became a task is a line without a link; the solvers' names failing to load leaves their ids", async ({ context, openPopup, page, pageUrl, server }) => {
  server.api.script.noProviderList = true;
  const setup = await openPopup();
  await connect(context, setup);
  await setup.close();
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);
  server.api.script.noBalance = true;
  await page.goto(pageUrl("turnstile-explicit", "shop.localhost"));
  await waitForSolved(page).catch(() => {});

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "nocredits");
  // The note's screen has no list; the idle screen of another tab does.
  const other = await context.newPage();
  await other.goto(pageUrl("plain"));
  const idle = await openPopup(other);
  await expect(view(idle)).toHaveAttribute("data-view", "idle");
  const rows = idle.locator("#recent .item");
  await expect(rows).toHaveCount(2);
  expect(await rows.evaluateAll((items) => items.map((i) => `${i.tagName} ${i.getAttribute("href")}`))).toEqual(["DIV null", `A ${SITE}/tasks?task=tsk_1`]);
  // No task, no mark; and the prices of both lines still end at the same place.
  expect(await rows.evaluateAll((items) => items.map((i) => i.querySelectorAll(".go").length))).toEqual([0, 1]);
  const ends = await rows.locator(".c").evaluateAll((cells) => cells.map((c) => Math.round(c.getBoundingClientRect().right)));
  expect(ends[0]).toBe(ends[1]);
  await expect(rows.nth(0).locator(".b")).toHaveText("Turnstile · balance too low");
  await expect(rows.nth(1).locator(".b")).toHaveText("reCAPTCHA v2 · fakeprovider");
  expect(server.api.providerReads.length).toBeGreaterThanOrEqual(1);
  expect(server.api.providerReads.every((a) => a === "")).toBe(true);
  // Opening the popup again does not ask again at once.
  const reads = server.api.providerReads.length;
  const again = await openPopup(other);
  await expect(again.locator("#recent .item")).toHaveCount(2);
  expect(server.api.providerReads).toHaveLength(reads);
});

test("Disconnect asks once, says what is left behind, and Cancel or Escape goes back", async ({ context, openPopup }) => {
  const popup = await openPopup();
  await connect(context, popup, { name: "Chrome on Linux" });
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  const connection = () => popup.evaluate(async () => Object.keys(await chrome.storage.local.get("connection")));

  await popup.locator("#disconnect").click();
  await expect(popup.locator("#confirm")).toBeVisible();
  await expect(popup.locator("#confirm")).toHaveText(/^\s*Disconnect this browser\?\s*The key “Chrome on Linux” stays in your account until you remove it under Keys\.\s*Cancel\s*Disconnect\s*$/);
  await expect(popup.locator("#confirm")).toHaveAttribute("role", "alertdialog");
  await expect(popup.locator("#foot-main")).toBeHidden();
  await expect(popup.locator("#foot-sub")).toBeHidden();
  // The safe answer has the focus; nothing is forgotten yet.
  await expect(popup.locator("#disconnect-no")).toBeFocused();
  expect(await connection()).toEqual(["connection"]);
  // The footer keeps to the bottom edge, so the question is in sight however long the popup is.
  expect(await popup.evaluate(() => getComputedStyle(document.getElementById("foot")!).position)).toBe("sticky");
  await shoot(popup, "12-disconnect");

  await popup.locator("#disconnect-no").click();
  await expect(popup.locator("#confirm")).toBeHidden();
  await expect(popup.locator("#foot-main")).toBeVisible();
  await expect(popup.locator("#disconnect")).toBeFocused();
  expect(await connection()).toEqual(["connection"]);

  await popup.locator("#disconnect").click();
  await popup.keyboard.press("Escape");
  await expect(popup.locator("#confirm")).toBeHidden();
  expect(await connection()).toEqual(["connection"]);

  // The question survives the popup drawing itself again (the switch moved).
  await popup.locator("#disconnect").click();
  await popup.locator("#switch").uncheck();
  await expect(view(popup)).toHaveAttribute("data-view", "off");
  await expect(popup.locator("#confirm")).toBeVisible();
  await popup.locator("#disconnect-yes").click();
  await expect(view(popup)).toHaveAttribute("data-view", "first");
  expect(await connection()).toEqual([]);
  await expect(popup.locator("#foot")).toBeHidden();

  // Connected again: the footer is back as it was, not the question.
  await connect(context, popup, { name: "Chrome on Linux" });
  await expect(popup.locator("#foot-main")).toBeVisible();
  await expect(popup.locator("#confirm")).toBeHidden();
});

test("3 idle, too: an invisible captcha that waits for the site to ask", async ({ context, openPopup, page, pageUrl }) => {
  const setup = await openPopup();
  await connect(context, setup);
  await page.goto(pageUrl("turnstile-execute"));
  await expect(page.locator("html")).toHaveAttribute("data-safeconduct", "detected");
  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  expect((await words(popup))[1]).toBe("localhost | Sitekeys | Captcha found | Turnstile");
});

test("4 solving: the page's captcha is being solved, with the seconds so far", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup);
  server.api.script.readyOnPoll = 5; // about ten seconds of polling
  await page.goto(pageUrl("recaptcha-explicit"));
  await expect(page.locator("html")).toHaveAttribute("data-safeconduct", "solving");

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solving");
  await expect(popup.locator("#status-label")).toHaveText("Solving");
  await expect(popup.locator("#status-label")).toHaveClass(/\bwarn\b/);
  await expect(popup.locator("#status-detail")).toHaveText(/^reCAPTCHA v2 · \d+ s so far$/);
  const seconds = async () => Number(/(\d+) s so far/.exec(await popup.locator("#status-detail").innerText())![1]);
  const before = await seconds();
  await expect.poll(seconds).toBeGreaterThan(before);
  await shoot(popup, "04-solving");

  // It ends while the popup is open: the popup follows.
  await expect(view(popup)).toHaveAttribute("data-view", "solved", { timeout: 20_000 });
});

test("5 solved: the type, who solved it, the price and the time; a green dot on the toolbar button", async ({ context, openPopup, page, pageUrl }) => {
  const setup = await openPopup();
  await connect(context, setup);
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  await expect(popup.locator("#status-detail")).toHaveText(/Fake Provider/);
  expect((await words(popup))[1]).toMatch(/^localhost \| Sitekeys \| Solved \| reCAPTCHA v2 · Fake Provider · \$0\.0012 · \d+\.\d s$/);
  await expect(popup.locator("#status-label")).toHaveClass(/\bgood\b/);
  await expect(popup.locator("#recent .item")).toHaveCount(1);
  // Beside "Solved", a small button to the task's page on the site; the recent line shows the same mark.
  const open = popup.locator("#status #open-task");
  await expect(open).toHaveAttribute("href", `${SITE}/tasks?task=tsk_1`);
  await expect(open).toHaveAttribute("aria-label", "Open this task on SafeConduct");
  await expect(open).toHaveAttribute("title", "Open this task on SafeConduct");
  const box = (await open.boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
  await expect(popup.locator("#recent a.item .go")).toHaveCount(1);
  await shoot(popup, "05-solved");
  const [receipt] = await Promise.all([context.waitForEvent("page"), open.click()]);
  expect(receipt.url()).toBe(`${SITE}/tasks?task=tsk_1`);
  await receipt.close();

  const tabId = Number(new URL(popup.url()).searchParams.get("tab"));
  const badge = () => popup.evaluate(async (id) => [await chrome.action.getBadgeText({ tabId: id }), (await chrome.action.getBadgeBackgroundColor({ tabId: id })).join()], tabId);
  expect(await badge()).toEqual([" ", "0,191,111,255"]);
  // Another tab has no dot.
  expect(await popup.evaluate(() => chrome.action.getBadgeText({}))).toBe("");

  // The tab goes to another page: the dot goes, and the popup says there is no captcha.
  await page.goto(pageUrl("plain"));
  await expect.poll(async () => (await badge())[0]).toBe("");
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
  expect((await words(popup))[1]).toBe("localhost | No captcha on this page");
  await expect(popup.locator("#open-task")).toHaveCount(0);
});

test("6 failed: not solved, in plain words; a red dot on the toolbar button", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup);
  server.api.script.failTasks = 1;
  await page.goto(pageUrl("hcaptcha-explicit"));
  await waitForSolved(page).catch(() => {});

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "failed");
  // Why, in plain words; that it cost nothing; and the solvers the task tried.
  expect((await words(popup))[1]).toBe(
    "localhost | Sitekeys | Not solved | Not charged | No solver could solve this captcha. | Reload the page to try again. | hCaptcha · solvers tried | 1. | Fake Provider | couldn't solve it | 1.8 s",
  );
  await expect(popup.locator("#charge")).toHaveClass(/\bok\b/);
  await expect(popup.locator("#status-label")).toHaveClass(/\bbad\b/);
  await expect(popup.locator("#note")).toHaveCount(0);
  // A task that failed has a page too: it says which solvers were tried.
  await expect(popup.locator("#status #open-task")).toHaveAttribute("href", `${SITE}/tasks?task=tsk_1`);
  await shoot(popup, "06-failed");

  const tabId = Number(new URL(popup.url()).searchParams.get("tab"));
  expect(await popup.evaluate(async (id) => [await chrome.action.getBadgeText({ tabId: id }), (await chrome.action.getBadgeBackgroundColor({ tabId: id })).join()], tabId)).toEqual([
    " ",
    "255,45,85,255",
  ]);

  // Reloading the page tries again; this time a solver gets through, and the dot turns green.
  await page.reload();
  await waitForSolved(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  expect(await popup.evaluate(async (id) => (await chrome.action.getBadgeBackgroundColor({ tabId: id })).join(), tabId)).toBe("0,191,111,255");
});

test("7 off: the switch is off", async ({ context, openPopup, page, pageUrl }) => {
  const setup = await openPopup();
  await connect(context, setup);
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page);

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "solved");
  await popup.locator("#switch").uncheck();
  await expect(view(popup)).toHaveAttribute("data-view", "off");
  expect(await words(popup)).toEqual([
    "The extension is off",
    "Captchas are left alone and nothing is spent. Switch it on to solve again.",
    "$12.50 | balance | Add credits | Key Chrome on Linux | · $0.0012 today | Keys ↗",
    // The page's sitekeys are still listed: reading them solves nothing (see find.spec.ts).
    "Sitekeys on this page | reCAPTCHA v2 | 6LcTEST-v2-explicitxxxxxxxxxxxxxxxxxxxxx | Copy sitekey | Copy as API request",
  ]);
  await expect(popup.locator("#power-word")).toHaveText("Off");
  await expect(popup.locator("#switch")).not.toBeChecked();
  await expect(popup.locator("#foot")).toBeVisible();
  // No tab keeps its dot.
  const tabId = Number(new URL(popup.url()).searchParams.get("tab"));
  await expect.poll(() => popup.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId)).toBe("");
  await shoot(popup, "07-off");

  // It stays off when the popup is opened again.
  const again = await openPopup(page);
  await expect(view(again)).toHaveAttribute("data-view", "off");
});

test("the worker is stopped mid-solve: the task is still linked, may be charged, and the popup asks once how it ended", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup);
  await setup.close();
  server.api.script.readyOnPoll = 10_000; // the task runs on
  await page.goto(pageUrl("hcaptcha-explicit"));
  await expect.poll(() => server.api.tasks[0]?.polls ?? 0).toBeGreaterThanOrEqual(1);

  // Stop the background worker, as Chrome does to one it thinks idle.
  const cdp = await context.newCDPSession(page);
  const { targetInfos } = await cdp.send("Target.getTargets");
  const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"));
  expect(worker).toBeTruthy();
  await cdp.send("Target.closeTarget", { targetId: worker!.targetId });

  const failed = await waitForSolved(page).then(
    () => null,
    (e: { code?: string; detail?: { taskId: string | null } }) => e,
  );
  expect(failed?.code).toBe("EXTENSION_ERROR");
  // The page's signal names the task too: it was told the id as soon as the task existed.
  expect(failed?.detail?.taskId).toBe("tsk_1");

  const popup = await openPopup(page);
  await expect(popup.locator("#status-label")).toHaveText("Lost track");
  await expect(popup.locator("#charge")).toHaveText("May be charged");
  await expect(popup.locator("#status-why")).toHaveText("The extension stopped watching before the solve ended. The task may still finish.");
  await expect(popup.locator("#status #open-task")).toHaveAttribute("href", `${SITE}/tasks?task=tsk_1`);
  await expect(popup.locator("#recent .item").first()).toContainText("hCaptcha · lost track");
  await expect(popup.locator("#recent .item .c.warn").first()).toHaveText("may be charged");
  await shoot(popup, "06b-lost-track");
  // It asked the API once how the task is doing.
  await expect.poll(() => server.api.tasks[0]!.polls).toBeGreaterThanOrEqual(2);
  await popup.close();

  // The task finished meanwhile: the popup, opened again, says so and what it cost.
  server.api.script.readyOnPoll = 0;
  const again = await openPopup(page);
  await expect(again.locator("#status-label")).toHaveText("Solved too late");
  await expect(again.locator("#charge")).toHaveText("Charged $0.0012");
  await expect(again.locator("#status-why")).toHaveText("Fake Provider solved it after the page stopped waiting, so the page didn't get the answer.");
  await expect(again.locator("#recent .item").first()).toContainText("hCaptcha · solved too late");
  await expect(again.locator("#spent")).toHaveText("· $0.0012 today");
  await shoot(again, "06c-solved-late");
  const reads = server.api.tasks[0]!.polls;
  await again.reload();
  await expect(again.locator("#status-label")).toHaveText("Solved too late");
  // Once it is known how the task ended, the API is not asked again.
  expect(server.api.tasks[0]!.polls).toBe(reads);
});

test("8 nocredits: the balance is too low; a red note with Add credits", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup);
  server.api.script.noBalance = true;
  server.api.script.balance = "0.00";
  await page.goto(pageUrl("recaptcha-explicit"));
  await waitForSolved(page).catch(() => {});

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "nocredits");
  await expect(popup.locator("#balance")).toHaveText("$0.00");
  expect(await words(popup)).toEqual([
    "Your balance is too low to solve | The captcha on this page was left alone. | Add credits",
    "$0.00 | balance | Add credits | Key Chrome on Linux | · $0.00 today | Keys ↗",
    "localhost | Sitekeys | Not solved | Not charged | reCAPTCHA v2",
  ]);
  await expect(popup.locator("#note")).toHaveClass(/\bbad\b/);
  await expect(popup.locator("#note a")).toHaveAttribute("href", `${SITE}/credits`);
  await expect(popup.locator("#note a")).toHaveAttribute("target", "_blank");
  await shoot(popup, "08-nocredits");
});

test("9 cap: today's spending limit is reached; an amber note with Change the limit, and no amount", async ({ context, openPopup, page, pageUrl, server }) => {
  const setup = await openPopup();
  await connect(context, setup);
  server.api.script.spendCap = true;
  await page.goto(pageUrl("turnstile-explicit"));
  const error = await waitForSolved(page).catch((e) => e);
  expect(error.code).toBe("SPEND_CAP_REACHED");

  const popup = await openPopup(page);
  await expect(view(popup)).toHaveAttribute("data-view", "cap");
  await expect(popup.locator("#balance")).toHaveText("$12.50");
  expect(await words(popup)).toEqual([
    "Today's spending limit is reached | Solving starts again at midnight UTC. You can raise the limit in the dashboard. | Change the limit",
    "$12.50 | balance | Add credits | Key Chrome on Linux | · $0.00 today | Keys ↗",
    "localhost | Sitekeys | Not solved | Not charged | Turnstile",
  ]);
  await expect(popup.locator("#note")).toHaveClass(/\bwarn\b/);
  await expect(popup.locator("#note")).not.toContainText("$");
  await expect(popup.locator("#note a")).toHaveAttribute("href", `${SITE}/keys`);
  await shoot(popup, "09-cap");
});

test("10 gone: the key was removed from the account; the popup finds out, forgets it and offers to connect again", async ({ context, openPopup, server }) => {
  const setup = await openPopup();
  await connect(context, setup, { apiKey: OTHER_KEY });
  await expect(view(setup)).toHaveAttribute("data-view", "idle");
  await setup.close();
  server.api.keys.delete(OTHER_KEY);

  // Opening the popup reads the balance: the API refuses the key.
  const popup = await openPopup();
  await expect(view(popup)).toHaveAttribute("data-view", "gone");
  expect(await words(popup)).toEqual([
    "This browser is no longer connected | Its key was removed from your account, or connected in another browser.",
    "Connect again",
    "You will create a new key for this browser.",
    "Connect your account",
  ]);
  await expect(popup.locator("#note")).toHaveClass(/\bbad\b/);
  await expect(popup.locator("#power")).toBeHidden();
  await expect(popup.locator("#foot")).toBeHidden();
  expect(await popup.evaluate(() => chrome.storage.local.get(["connection", "gone"]))).toEqual({ gone: true });
  await shoot(popup, "10-gone");

  // The button works as on the first open.
  await connect(context, popup);
  await expect(view(popup)).toHaveAttribute("data-view", "idle");
});

test.describe("a key from config.json", () => {
  test.use({ settings: { apiKey: TEST_KEY, retries: 0 } });

  test("shows the connected screens, names the key's source and has no Disconnect", async ({ openPopup, page, pageUrl }) => {
    await page.goto(pageUrl("turnstile-explicit"));
    await waitForSolved(page);
    const popup = await openPopup(page);
    await expect(view(popup)).toHaveAttribute("data-view", "solved");
    await expect(popup.locator("#keyline")).toHaveText(/^\s*Key from config\.json\s*· \$0\.0012 today\s*Keys ↗\s*$/);
    await expect(popup.locator("#disconnect")).toBeHidden();
    await expect(popup.locator("#version")).toHaveText(`v${VERSION}`);
    await expect(popup.locator("#keys")).toBeVisible();
    // Without a connected key the task log is not narrowed to one.
    await expect(popup.locator("#all-tasks")).toHaveAttribute("href", `${SITE}/tasks`);
    await expect(popup.locator("#switch")).toBeChecked();
    await shoot(popup, "11-config-key");
  });
});

test.describe("a key in config.json that the API refuses", () => {
  test.use({ settings: { apiKey: "test-key-that-is-wrong", retries: 0 } });

  test("is not forgotten (it is the file's), and the popup says what is wrong", async ({ openPopup }) => {
    const popup = await openPopup();
    await expect(view(popup)).toHaveAttribute("data-view", "idle");
    await expect(popup.locator("#balance")).toHaveText("—");
    await expect(popup.locator("#balance-note")).toHaveText("The API refused the key in config.json.");
    // Nothing of the key is kept in the profile (the solvers' names may be).
    const { providers: _names, ...kept } = await popup.evaluate(() => chrome.storage.local.get(null));
    expect(kept).toEqual({});
  });
});
