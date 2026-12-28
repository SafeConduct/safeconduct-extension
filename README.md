# SafeConduct Captcha Solver

A Chrome extension that solves captchas on the page you are on. It finds the captcha, gets a token from [SafeConduct](https://safeconduct.ai) and puts it into the page. Made for automated browsers (Playwright, Puppeteer, Selenium, AI agents), and it works by hand too.

- Solves **reCAPTCHA** v2 and v3 (also Enterprise), **hCaptcha** and **Cloudflare Turnstile**.
- Each captcha goes to the solver that works best for that site. You pay only for solved ones.
- Finds a page's **sitekeys** for you, free and without an account.

**Status:** early version (0.3). Expect rough edges and [tell us](https://github.com/SafeConduct/safeconduct-extension/issues) what breaks.

## What you need

- **Chrome or another Chromium browser**, version 111 or newer.
- **A SafeConduct account with credit.** SafeConduct is invite-only for now: [join the waitlist](https://safeconduct.ai/signup).
- For scripts: **Chromium or Chrome for Testing**. Google Chrome no longer lets scripts load extensions.

## Install

1. Download [safeconduct-extension.zip](https://github.com/SafeConduct/safeconduct-extension/releases/latest/download/safeconduct-extension.zip) and unpack it.
2. Open `chrome://extensions` and switch on **Developer mode**.
3. Press **Load unpacked** and choose the unpacked folder.

## Use it by hand

1. Click the extension's icon, then **Connect your account**.
2. Sign in on safeconduct.ai and choose a key for this browser, with a daily spending limit.
3. Open a page with a captcha. A note in the page's corner says "Solving captcha…", then "Captcha solved", and the icon gets a green dot.

The switch in the popup turns it off. While it is on, captchas are solved, and paid for, on every site you open.

The gear in the popup opens **Settings**:

- **Routing**: how SafeConduct picks a solver for this browser. *Key's setting* (the default) uses what the key has on safeconduct.ai, and the popup names it; or choose *Balanced*, *Cheapest* or *Fastest*. Each one skips solvers that fail too often on the site.
- **Captchas to solve**: switch each of the six types on or off. A type that is off is still found, and the popup says so, but nothing is sent or charged.

Settings are kept in this browser. A setting written in `config.json` always wins: Settings shows it locked.

## Use it from a script

Put your API key in `config.json` in the unpacked folder:

```json
{ "apiKey": "sy_live_..." }
```

Load the folder and wait until the page says the captcha is solved:

```js
import { chromium } from "playwright";

const ext = "/path/to/safeconduct-extension";
const browser = await chromium.launchPersistentContext("", {
  channel: "chromium",
  args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
});
const page = await browser.newPage();
await page.goto("https://www.google.com/recaptcha/api2/demo");
await page.waitForSelector('html[data-safeconduct="solved"]', { state: "attached", timeout: 120_000 });
```

`data-safeconduct` on `<html>` goes `detected` → `solving` → `solved` or `failed`. Puppeteer, Selenium, the events and the error codes: [documentation](https://docs.safeconduct.ai/extension).

### Settings in `config.json`

All optional. A setting you write here always wins over the popup's Settings; one you leave out (or set to `null`) can be chosen there.

| Setting | Default | What it does |
|---|---|---|
| `apiKey` | `""` | Your SafeConduct API key. With one here, "Connect your account" is not needed. |
| `policy` | the key's own | `"balanced"`, `"cheapest"` or `"fastest"`. |
| `types` | all six | The captcha types to solve: `recaptcha_v2`, `recaptcha_v2_enterprise`, `recaptcha_v3`, `recaptcha_v3_enterprise`, `hcaptcha`, `turnstile`. |
| `notice` | `true` | The note in the page's corner. `false`: nothing of the extension is added to the page. |
| `providers` | `[]` | Solvers to try, in order; empty lets SafeConduct choose. |
| `fallback` | `false` | With `providers`: may SafeConduct go on to other solvers after them. |
| `proxy` | `null` | `scheme://user:pass@host:port` (http, https, socks4, socks5), sent with every task. |
| `skipSites` | `[]` | Never solve on these sites. |
| `onlySites` | `[]` | When not empty, solve only on these sites. |
| `retries` | `1` | How many more times a failed solve is tried (0 to 5). |
| `delayMs` | `0` | Wait this long after a captcha appears before solving it (up to 60000). |
| `enabled` | `true` | Off: nothing is solved. The popup's switch goes over it. |
| `apiBase`, `dashboardBase` | SafeConduct's | The API's and the site's addresses; leave them. |

## Good to know

- **Your key stays in the extension.** Web pages never see it.
- **What is sent:** to solve a captcha, the page's address, the captcha's details and your browser's user agent go to SafeConduct and the solver. Nothing else; no analytics. [Privacy policy](https://safeconduct.ai/privacy).
- **Limit what it can spend:** give the extension its own key with a daily cap, and in scripts list your sites in `onlySites`.
- **The note on the page** sits in a closed shadow root: the site's scripts cannot read it, but they can see that an element was added. Scripts that want the page untouched set `"notice": false`.
- **It does not solve** full-page checks like Cloudflare's "Just a moment...", or picture challenges inside the page.

## More

- [Documentation](https://docs.safeconduct.ai/extension): settings, the popup, scripts, limitations
- [CHANGELOG.md](CHANGELOG.md): what changed in each version
- [CONTRIBUTING.md](CONTRIBUTING.md): build, test and release
- [SECURITY.md](SECURITY.md): report a security problem privately

Use it only on sites where you are allowed to. Not affiliated with Google, hCaptcha or Cloudflare; their product names only say what the extension works with.

MIT licence, see [LICENSE](LICENSE). The popup's typeface, Plus Jakarta Sans, is under the SIL Open Font License.
