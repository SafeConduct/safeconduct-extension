// A manual check against the vendors' real loader scripts. NOT part of `make check`
// or CI: it needs the internet, and what it finds depends on pages we do not control.
//
//   make live-probe
//   make live-probe URLS="https://example.com/login 'https://example.com/form|button[type=submit]'"
//
// It loads the built extension in headless Chromium, opens each page, and prints
// what the extension did there: the signal, the task it would have sent, and
// whether the response field was filled. An address may be followed by "|" and a
// CSS selector to click once the page has loaded.
//
// Nothing real is involved and nothing is submitted:
// - the API is a fake inside this script, the key is a fake, the token is a fake;
// - every request that would carry the fake token off the page (a form post, the
//   site's own verify call) is stopped and only noted.

import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { launchWithSafeConduct } from "@safeconduct/playwright";

const TOKEN = "PROBE-TOKEN-NOT-A-REAL-TOKEN-0123456789";
const KEY = "probe-key-not-real";
// A name for this machine that is not "localhost": hCaptcha does not render there.
const LOCAL_HOST = "local-probe.test";
const SETTLE_MS = 15_000;

// ---- the fake API, and two local pages around hCaptcha's real loader ---------------

// hCaptcha publishes this sitekey for integration tests.
const HCAPTCHA_TEST_KEY = "10000000-ffff-ffff-ffff-000000000001";
const LOCAL_PAGES = {
  "/hcaptcha-explicit.html": `<!doctype html><title>hCaptcha loader, explicit render</title>
<form><div id="box"></div></form><pre id="result"></pre>
<script>
  function onLoad() {
    hcaptcha.render("box", { sitekey: "${HCAPTCHA_TEST_KEY}", callback: function (t) { document.getElementById("result").textContent = "callback:" + t; } });
  }
</script>
<script src="https://js.hcaptcha.com/1/api.js?onload=onLoad&render=explicit" async defer></script>`,
  "/hcaptcha-compat.html": `<!doctype html><title>hCaptcha loader, reCAPTCHA-compatible markup</title>
<script>function onSolved(t) { document.getElementById("result").textContent = "callback:" + t; }</script>
<form><div class="g-recaptcha" data-sitekey="${HCAPTCHA_TEST_KEY}" data-callback="onSolved"></div></form><pre id="result"></pre>
<script src="https://js.hcaptcha.com/1/api.js" async defer></script>`,
};

const created = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const path = new URL(req.url, "http://x").pathname;
    if (LOCAL_PAGES[path]) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(LOCAL_PAGES[path]);
    }
    const json = (status, value) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    };
    const task = { reserved: "0.0010", createdAt: new Date().toISOString() };
    if (req.method === "POST" && path === "/v1/tasks") {
      const request = JSON.parse(body || "{}");
      created.push(request);
      return json(201, { ...task, id: `probe_${created.length}`, type: request.type, status: "queued" });
    }
    if (req.method === "GET" && path.startsWith("/v1/tasks/")) {
      const id = path.split("/").pop();
      const type = created[Number(id.split("_")[1]) - 1]?.type ?? "unknown";
      return json(200, { ...task, id, type, status: "ready", solution: { token: TOKEN }, provider: "probe", cost: "0.0010" });
    }
    if (path === "/v1/balance") return json(200, { balance: "1.00", currency: "USD" });
    return json(404, { error: { code: "NOT_FOUND", message: "no such route" } });
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const local = (path) => `http://${LOCAL_HOST}:${port}${path}`;

// ---- the pages ------------------------------------------------------------------------

// Only the vendors' own public demo pages, and local pages around a vendor's real loader.
const DEFAULT_PAGES = [
  { name: "reCAPTCHA v2 checkbox (Google demo)", url: "https://recaptcha-demo.appspot.com/recaptcha-v2-checkbox.php" },
  { name: "reCAPTCHA v2 checkbox, explicit render (Google demo)", url: "https://recaptcha-demo.appspot.com/recaptcha-v2-checkbox-explicit.php" },
  { name: "reCAPTCHA v2 invisible, click on its button (Google demo)", url: "https://recaptcha-demo.appspot.com/recaptcha-v2-invisible.php", click: "button.g-recaptcha, form button" },
  { name: "reCAPTCHA v3 (Google demo)", url: "https://recaptcha-demo.appspot.com/recaptcha-v3-request-scores.php" },
  // Lives under google.com/recaptcha/, beside the widget's own frames.
  { name: "reCAPTCHA v2 checkbox (Google's demo page on google.com)", url: "https://www.google.com/recaptcha/api2/demo" },
  { name: "Turnstile (Cloudflare demo)", url: "https://demo.turnstile.workers.dev/" },
  { name: "hCaptcha (hCaptcha demo)", url: "https://accounts.hcaptcha.com/demo" },
  { name: "hCaptcha loader, explicit render (local page, hCaptcha's test key)", url: local("/hcaptcha-explicit.html") },
  { name: "hCaptcha loader, reCAPTCHA-compatible markup (local page, hCaptcha's test key)", url: local("/hcaptcha-compat.html") },
];
const extra = process.argv.slice(2).map((arg) => {
  const [url, click] = arg.split("|");
  return { name: new URL(url).host + new URL(url).pathname, url, click };
});

const short = (text, n) => (String(text).length > n ? `${String(text).slice(0, n)}…` : String(text));

async function probe(context, { name, url, click }) {
  const before = created.length;
  const out = { name, url, http: "-", signal: "none", detail: null, tasks: [], fields: "-", stopped: [], notes: [] };
  const page = await context.newPage();
  page.on("pageerror", (err) => out.notes.push(`page error: ${short(err.message, 100)}`));

  // Nothing carrying the fake token leaves the page; a form post is stopped whatever it carries.
  await page.route("**/*", (route) => {
    const request = route.request();
    const carried = `${request.url()}\n${request.postData() ?? ""}`;
    const isFormPost = request.isNavigationRequest() && request.method() !== "GET";
    if (!isFormPost && !carried.includes(TOKEN)) return route.continue();
    const fields = [...new URLSearchParams(request.postData() ?? new URL(request.url()).search)]
      .filter(([, value]) => value === TOKEN)
      .map(([field]) => field);
    out.stopped.push(`${request.method()} ${new URL(request.url()).pathname} with our token in: ${fields.join(", ") || (carried.includes(TOKEN) ? "the body" : "nothing")}`);
    return route.abort();
  });

  // The page may navigate under us (a form that submits itself right after the
  // token arrives). So the page reports each signal itself, at the moment it is
  // set, and what was seen last before a navigation stands.
  const note = (text) => out.notes.includes(text) || out.notes.push(text);
  const take = (seen) => {
    if (seen.signal) {
      out.signal = seen.signal;
      out.detail = seen.detail;
    }
    if (seen.present.length) out.fields = seen.filled.length ? `filled: ${seen.filled.join(", ")}` : `not filled (${seen.present.join(", ")} present)`;
    if (seen.aliased) note("grecaptcha is hcaptcha here");
    if (seen.calledBack) note("the page's own callback received our token");
  };
  await page.exposeBinding("__probeSaw", (source, seen) => {
    if (source.frame === page.mainFrame()) take(seen);
  });
  await page.addInitScript((token) => {
    window.__probeLook = () => {
      const html = document.documentElement;
      const names = ["g-recaptcha-response", "h-captcha-response", "cf-turnstile-response"];
      return {
        signal: html.getAttribute("data-safeconduct"),
        detail: JSON.parse(html.getAttribute("data-safeconduct-detail") ?? "null"),
        filled: names.filter((name) => Array.from(document.getElementsByName(name)).some((field) => field.value === token)),
        present: names.filter((name) => document.getElementsByName(name).length > 0),
        aliased: typeof window.hcaptcha === "object" && window.grecaptcha === window.hcaptcha,
        calledBack: (document.getElementById("result")?.textContent ?? "").includes(token),
      };
    };
    for (const name of ["detected", "solved", "failed"]) {
      window.addEventListener(`safeconduct:${name}`, () => window.__probeSaw(window.__probeLook()));
    }
  }, TOKEN);
  const look = async () => {
    try {
      take(await page.evaluate(() => window.__probeLook()));
    } catch {
      // Mid-navigation, or a page that is not the site's: what was seen before stands.
    }
  };
  const settle = async (ms, until) => {
    for (let waited = 0; waited < ms; waited += 250) {
      await look();
      if (until()) return;
      await page.waitForTimeout(250).catch(() => {});
    }
  };
  const finished = () => out.signal === "solved" || out.signal === "failed";

  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    out.http = String(response?.status() ?? "-");
    if (click) {
      await settle(4_000, () => out.signal !== "none");
      await page.locator(click).first().click({ timeout: 5_000 }).then(
        () => out.notes.push(`clicked ${click}`),
        () => out.notes.push(`nothing to click for ${click}`),
      );
    }
    await settle(SETTLE_MS, finished);
    // A moment more: a site's callback may submit its form right after the token arrives.
    await settle(1_500, () => false);
  } catch (err) {
    out.notes.push(`error: ${short(err.message.split("\n")[0], 120)}`);
  }
  out.tasks = created.slice(before).map((t) =>
    [t.type, `key ${short(t.websiteKey, 8)}`, `action ${t.pageAction ?? "-"}`, `invisible ${t.type.startsWith("recaptcha_v2") ? t.isInvisible === true : "n/a"}`].join(", "),
  );
  await page.close().catch(() => {});
  return out;
}

// ---- run ----------------------------------------------------------------------------------

const context = await launchWithSafeConduct(chromium, {
  apiKey: KEY,
  apiBase: `http://127.0.0.1:${port}`,
  extensionPath: new URL("../dist", import.meta.url).pathname,
  retries: 0,
  launchOptions: { args: [`--host-resolver-rules=MAP ${LOCAL_HOST} 127.0.0.1`] },
});
const results = [];
for (const entry of [...DEFAULT_PAGES, ...extra]) {
  const r = await probe(context, entry);
  results.push(r);
  console.log(`\n== ${r.name}\n   ${r.url}`);
  console.log(`   HTTP ${r.http}; signal: ${r.signal}${r.detail?.error ? ` (${r.detail.error.code})` : ""}`);
  console.log(`   task${r.tasks.length === 1 ? "" : "s"} that would have been sent: ${r.tasks.length ? r.tasks.join(" | ") : "none"}`);
  console.log(`   response field: ${r.fields}`);
  for (const s of r.stopped) console.log(`   stopped, not sent: ${s}`);
  for (const n of r.notes) console.log(`   note: ${n}`);
}
await context.close();
server.close();

const cell = (text) => String(text).replaceAll("|", "\\|");
console.log("\n| Page | HTTP | Signal | Task | Response field | Stopped |");
console.log("|---|---|---|---|---|---|");
for (const r of results) {
  const signal = r.signal + (r.detail?.error ? ` (${r.detail.error.code})` : "");
  console.log(`| ${[r.name, r.http, signal, r.tasks.join("; ") || "none", r.fields, r.stopped.join("; ") || "-"].map(cell).join(" | ")} |`);
}
console.log("\nA fake API, a fake key and a fake token were used; nothing was submitted to any site.");
