# Chrome Web Store listing

Pictures: `store/out/` (made by `store/render.mjs`, see its first lines).

| Field | Value | File |
|---|---|---|
| Store icon | 128x128, the mark 96x96 with 16 px of transparent space | `store-icon-128.png` |
| Screenshots (in this order) | 1280x800 JPEG | `screenshot-1-solves.jpg` … `screenshot-5-one-balance.jpg` |
| Small promo tile | 440x280 JPEG | `promo-small-440x280.jpg` |
| Marquee promo tile | 1400x560 JPEG | `promo-marquee-1400x560.jpg` |
| Category | Developer Tools | |
| Language | English | |
| Official URL | safeconduct.ai, once the site is verified in Google Search Console; until then leave empty | |
| Homepage URL | https://safeconduct.ai | |
| Support URL | https://github.com/SafeConduct/safeconduct-extension/issues | |
| Mature content | Off | |

## Description

```
SafeConduct solves captchas on the page you are on and puts the token in for you. It works for people browsing by hand and for automated browsers: Playwright, Puppeteer, Selenium and AI agent browsers.

WHAT IT SOLVES
• reCAPTCHA v2 (checkbox and invisible) and reCAPTCHA v3
• reCAPTCHA Enterprise
• hCaptcha
• Cloudflare Turnstile

HOW IT WORKS
SafeConduct is one API in front of many captcha solvers. Each captcha is sent to a solver that works on that site, and you pay from one balance. No account with each provider, no keys to juggle.

• Connect your SafeConduct account in one click. You never copy a key.
• A visible captcha is solved as soon as it appears. An invisible one is solved when the site asks for it, usually when you submit a form.
• A small note in the corner of the page says when the captcha is solved.
• The popup shows your balance, what happened on this page (solver, price, time), and your last solves, each linked to its receipt.
• You are charged only when a captcha is solved.

SETTINGS
• Routing: keep your key's own policy, or choose Balanced, Cheapest or Fastest for this browser.
• Captchas to solve: switch each type on or off. A type that is off is still found and shown, but nothing is sent and nothing is charged.
• An on/off switch: off means off. Nothing is solved and nothing is spent.

FOR SCRIPTS AND AGENTS
Put your API key and settings in config.json in the extension's folder, or use our Playwright and Puppeteer helpers. Your script waits for one signal: the attribute data-safeconduct="solved" on the page, or the safeconduct:solved event. The token and your key are never exposed to the page.

FIND A SITEKEY, FREE
To call the API yourself, the popup lists each captcha on the page with its type and sitekey, and can copy a ready API request. This works without an account and costs nothing.

PRIVACY
To solve a captcha the extension sends SafeConduct and the solver the page's address, the captcha's details and your browser's user agent. It has no analytics. Your key stays in the extension.

You need a SafeConduct account with credit to solve captchas: https://safeconduct.ai
Documentation: https://docs.safeconduct.ai/extension
```

## Privacy tab (asked when you submit)

- **Single purpose**: Solves captchas (reCAPTCHA, hCaptcha, Cloudflare Turnstile) on web pages through the SafeConduct API, and shows the result in its popup.
- **`storage`**: keeps the connected key, the on/off switch, the popup's settings, the last solves and today's spending in the browser profile.
- **Host permission (all sites)**: a captcha can be on any site; the extension has to find it on the page and put the token in.
- **Remote code**: No. All code ships in the package; it only calls the SafeConduct API for data.
- **Data collected**: Website content (the page's address and the captcha's details, to solve it) and Authentication information (the SafeConduct API key it stores). Not sold, not used for anything else than solving, not used for credit or lending.
