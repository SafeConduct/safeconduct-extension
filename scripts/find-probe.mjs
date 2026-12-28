// A manual check of the popup's sitekey finder against real pages. NOT part of
// `make check` or CI: it needs the internet, and what it finds depends on pages we
// do not control.
//
//   make find-probe
//   make find-probe URLS="https://example.com/login https://example.com/signup"
//
// It loads the built extension in headless Chromium, switched off, opens each page,
// waits for the page's scripts to bring their captcha, opens the popup about that
// tab and prints what the finder lists there: the type, the sitekey, the notes.
//
// Switched off on purpose: nothing is solved, nothing is put into a page, no page
// script is wrapped and nothing is sent anywhere. The pages are opened and read.
// That is also the finder's weakest case (it goes by the page alone), so what it
// finds here it finds switched on too.
//
// A headless browser on a server is not a person's browser: a site that refuses it
// here (HTTP 403, an empty page) says nothing about the finder.

import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { launchWithSafeConduct } from "@safeconduct/playwright";

const KEY = "probe-key-not-real";
/** How long a page gets to load its captcha after its own markup is there. */
const SETTLE_MS = Number(process.env["SETTLE_MS"] ?? 8_000);

// The popup reads the balance when it opens: answered here, so nothing leaves the machine for it.
const server = createServer((req, res) => {
  const json = (status, value) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const path = new URL(req.url, "http://x").pathname;
  if (path === "/v1/balance") return json(200, { balance: "1.00", currency: "USD" });
  if (path === "/v1/stats/providers") return json(200, { providers: [] });
  return json(404, { error: { code: "NOT_FOUND", message: "no such route" } });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

// The vendors' own public demo pages.
const DEFAULT_PAGES = [
  "https://recaptcha-demo.appspot.com/recaptcha-v2-checkbox.php",
  "https://recaptcha-demo.appspot.com/recaptcha-v2-checkbox-explicit.php",
  "https://recaptcha-demo.appspot.com/recaptcha-v2-invisible.php",
  "https://recaptcha-demo.appspot.com/recaptcha-v3-request-scores.php",
  "https://www.google.com/recaptcha/api2/demo",
  "https://demo.turnstile.workers.dev/",
  "https://accounts.hcaptcha.com/demo",
];
const urls = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_PAGES;

const context = await launchWithSafeConduct(chromium, {
  apiKey: KEY,
  apiBase: `http://127.0.0.1:${port}`,
  extensionPath: new URL("../dist", import.meta.url).pathname,
  enabled: false,
  retries: 0,
});
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
const popupUrl = `chrome-extension://${new URL(worker.url()).host}/popup.html`;
const short = (text, n) => (String(text).length > n ? `${String(text).slice(0, n)}…` : String(text));

async function probe(url) {
  const out = { url, http: "-", found: [], notes: [] };
  const page = await context.newPage();
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    out.http = String(response?.status() ?? "-");
    await page.waitForTimeout(SETTLE_MS);
    if (page.url() !== url) out.notes.push(`the page went on to ${short(page.url(), 90)}`);
    const popup = await context.newPage();
    try {
      await popup.goto(popupUrl);
      const tabId = await popup.evaluate(async (address) => (await chrome.tabs.query({})).find((tab) => tab.url === address)?.id, page.url());
      if (tabId === undefined) throw new Error("the page's tab was not found");
      await popup.goto(`${popupUrl}?tab=${tabId}`);
      await popup.waitForSelector("body[data-view]", { timeout: 10_000 });
      // The frames answer by themselves; a moment for the slow ones.
      await popup.waitForTimeout(1_500);
      out.found = await popup.locator("#found .cap").evaluateAll((caps) =>
        caps.map((cap) => ({
          title: cap.querySelector(".kind")?.textContent ?? "",
          sitekey: cap.querySelector(".sk")?.textContent ?? "",
          notes: Array.from(cap.querySelectorAll(".mut"), (n) => n.textContent ?? ""),
        })),
      );
    } finally {
      await popup.close().catch(() => {});
    }
  } catch (err) {
    out.notes.push(`error: ${short(String(err.message).split("\n")[0], 120)}`);
  }
  await page.close().catch(() => {});
  return out;
}

const results = [];
for (const url of urls) {
  const r = await probe(url);
  results.push(r);
  console.log(`\n== ${r.url}\n   HTTP ${r.http}`);
  if (!r.found.length) console.log("   found: nothing");
  for (const c of r.found) {
    console.log(`   found: ${c.title}  ${c.sitekey}`);
    for (const n of c.notes) console.log(`          ${n}`);
  }
  for (const n of r.notes) console.log(`   note: ${n}`);
}
await context.close();
server.close();

const cell = (text) => String(text).replaceAll("|", "\\|");
console.log("\n| Page | HTTP | Found |");
console.log("|---|---|---|");
for (const r of results) {
  console.log(`| ${[r.url, r.http, r.found.map((c) => `${c.title}: ${c.sitekey}`).join("; ") || "nothing"].map(cell).join(" | ")} |`);
}
console.log("\nThe extension was switched off: nothing was solved, and nothing was sent to any site beyond opening its page.");
