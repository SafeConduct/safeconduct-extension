# What changed

**0.3.0**

- **Settings in the popup.** The gear opens them: the **routing policy** (the key's own, Balanced, Cheapest or Fastest) and the **captcha types** to solve, six rows with their icons. Kept in this browser. Open pages follow a change at once, without a reload.
- **config.json always wins.** A setting the file sets (not `null`) goes over Settings, which shows it locked: "Set in config.json". The shipped `config.json` now sets only `apiKey`, `apiBase` and `dashboardBase`, so nothing is locked for a person; the README lists every setting. The switch is still the popup's: it goes over the file's `enabled`.
- **The key's own policy, by name.** "Key's setting · Balanced". It comes from the API's balance (from SafeConduct's API of 21 Dec 2026); an older API does not say, and the popup then says only "Key's setting".
- **A note in the page's corner**: "Solving captcha…", "Captcha solved" with the type, the solver and the time, or "Captcha not solved" with why. On by default; `"notice": false` in `config.json` switches it off. It is in a closed shadow root, so the site's scripts cannot read it, but they can see an element was added.
- **"Found, not solved"**: a captcha whose type is switched off is shown on the page's tile, with "Turn on". Nothing is sent or charged.
- **A calmer popup.** The balance is one line, with the key, today's spending and Keys ↗ under it. The footer says what routing is in force ("Balanced (key) · 6 of 6 types") and opens Settings. Three recent solves instead of five; "All tasks ↗" has the rest.
- The Playwright and Puppeteer helpers take `notice`.

**0.2.8**

- **A solve that failed says why, in plain words**, and what to do: "No solver could solve this captcha. Reload the page to try again.", "Couldn't reach SafeConduct. Check your connection.", "The solver couldn't use your proxy. Check the proxy in config.json." No more bare codes like `EXTENSION_ERROR`. Problems with SafeConduct's own accounts at the solvers are ours to fix and read as "no solver", never by their code.
- **It says whether it was charged**: "Not charged" for a task that failed or a request that was refused; "May be charged" for a task whose end the extension did not see (it lost track, or no answer came in time). The recent list says the same where the price goes.
- **The solvers the task tried**, one line each: the solver, what happened, how long it took.
- **Every task is linked**, also one the extension lost track of: the task's id reaches the page as soon as the task exists, so the page's `failed` signal names it too.
- **The popup asks once how an unfinished task ended**, and shows it: "Solved too late, charged $0.0020", or "Not solved, not charged". A task solved after the page stopped waiting counts in today's spending.

**0.2.7**

- **Slow solves no longer fail with EXTENSION_ERROR.** Chrome stops an extension's background worker after 30 seconds without an extension call, and a solve that took longer (reCAPTCHA v2 Enterprise often does) lost its worker on the way. The worker now stays while a solve runs.

**0.2.6**

- **Cloudflare's "Just a moment..." page no longer loops.** With the extension on, the check reloaded the page again and again: Turnstile's loader there stops when it finds the name `turnstile` already on the page, which the extension had put there to watch for widgets. The extension now notices the check page before the loader runs and leaves it alone. It never solved that page; now it doesn't touch it either.
- **No more "Unchecked runtime.lastError ... back/forward cache" in the extension's errors.** Leaving a page during a solve closed its channel to the extension, and the background worker did not say it had seen why.

**0.2.5**

- **The popup says what is sent before you connect**: the page's address, the captcha's details and the browser's user agent go to SafeConduct and the solver.
- It no longer says that connecting creates an account.

**0.2.4**

- **The sitekey finder.** The popup lists the captchas of the page it is opened over: type, sitekey, and a button each to copy the sitekey or the whole request for the API. It works switched off and without an account, and solves nothing. See [The sitekey finder](https://docs.safeconduct.ai/extension#find-a-sitekey).
- **The page's tile says "Captcha found"** for a captcha that waits for the site to ask (reCAPTCHA v3 before its first check), where it said "No captcha on this page".
- No new permission. One listener of the content script now stays when the extension is switched off, in the extension's own world; see [What a switched-off extension still does](CONTRIBUTING.md#what-a-switched-off-extension-still-does).
- Run by hand on 2026-12-16 (`make find-probe`, headless Chromium on a server, the extension off): the right sitekey on 6 of the vendors' 7 demo pages (hCaptcha's refuses a headless browser) and on our own 9 test pages.

**0.2.3**

- **A small arrow button beside the page's result** ("Solved" or "Not solved") opens that task on the site. The recent lines, which already opened their task, now show the same arrow, so it can be seen before the pointer is over them.
- **The connect page can close its tab.** A third message, `safeconduct:close`, taken only from the connect page: the extension closes the tab that sent it. The ping's answer says `closes: true`, so the site shows its "Close this tab" button knowing it will work.

**0.2.2**

- **Connecting again does not have to mean another key.** After Disconnect the extension names the key it had (by id) to the connect page, so the site can give that key back with a new secret. The messages between the site and the extension are unchanged.
- "This browser is no longer connected" now says the key was removed or connected in another browser: the extension cannot tell which.

**0.2.1**

- **Recent solves, readable.** Five lines instead of three, none of them wrapping; a dot for solved or not; solvers by name; "4 min ago" instead of two bare times; a long site name keeps its end. A line opens the task on the site, and "All tasks ↗" the task log of this browser's key.
- **A footer that explains itself.** "Key" in front of the key's name, what it spent today, "Keys ↗" in place of "Dashboard" (it always opened Keys), the version, and a Disconnect that asks once and says the key stays in the account.
- **The balance in dollars and cents**, cut and never rounded up, instead of six decimals.
- One more request to the API: the public list of providers, for their names, without the key.

**0.2**

- **Connect instead of pasting a key.** "Connect your account" in the popup opens the SafeConduct site, where you sign in and create a key for this browser; the site hands it to the extension.
- **One id.** The manifest has a `key`, so the unpacked extension is `npohacglpoknbkknfpilckplhickjcbh` everywhere. An existing 0.1 installation gets this id when its folder is replaced and reloaded, and with the new id an empty profile for the extension: put the key into `config.json` again or connect.
- **The settings page is gone.** `config.json` is the settings, as before, with one new field, `dashboardBase`. A key that version 0.1's settings page saved in the browser profile is removed from it at the first start; the switch's position is kept.
- **One switch**, and off means off: open pages are let go of at once, and the page hook undoes itself (see [What a switched-off extension still does](CONTRIBUTING.md#what-a-switched-off-extension-still-does)). The same now happens on a site in `skipSites`.
- **A new popup** in the look of the SafeConduct site, dark and light, and a toolbar button that shows what happened on the tab.
- **Fixed**: the extension did nothing on Google's own reCAPTCHA demo page (`https://www.google.com/recaptcha/api2/demo`), because everything under `google.com/recaptcha/` was excluded. Only the widget's own frames are excluded now.
- The Playwright and Puppeteer helpers and the signal a script waits for are unchanged.

