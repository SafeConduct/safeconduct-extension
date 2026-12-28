# Working on the extension

For people changing the code. To install and use the extension, see the [README](README.md) and the [documentation](https://docs.safeconduct.ai/extension).

Bug reports and ideas: [issues](https://github.com/SafeConduct/safeconduct-extension/issues). Security problems: [SECURITY.md](SECURITY.md).

## Development

Everything runs in a container; you need Docker and `make`, nothing else.

```sh
make build      # the extension into dist/, the helper packages into packages/*/dist
make test       # unit tests
make e2e        # the built extension in headless Chromium, against local fixtures
make typecheck  # also `make lint`
make zip        # release/safeconduct-extension-<version>.zip, and ...-store.zip
make check      # all of the above
make shots      # pictures of every popup screen (Settings too), dark and light, into shots/
```

`make zip` writes two files. `safeconduct-extension-<version>.zip` is the one to unpack and load: its manifest has the `key`, so the extension gets the id above. `safeconduct-extension-<version>-store.zip` is the same without `key`, for an upload to a browser store: a store gives an extension its own key and id, so a store's copy has a second id, which the SafeConduct site has to know too.

The key pair behind `key` was made once for this purpose and its private half was not kept: loading an unpacked folder needs only the public key.

**A development build** is for a SafeConduct site (and API) on another address, such as one running on your machine:

```sh
make build DASHBOARD=http://localhost:3000 API=http://localhost:8080
```

Its `config.json` has that `dashboardBase` (and `apiBase`, when `API` is given), and its manifest lets that site's pages message the extension, beside `https://safeconduct.ai`. Chromium takes `http://127.0.0.1:<port>/*` and `http://localhost:<port>/*` there, with or without the port (tried in Chromium 160); the two names are different sites, so use the one your dashboard is opened under. The extension answers only its `dashboardBase`. A development build has the same id. `make zip` refuses to pack one, and the plain `make build` lists only `https://safeconduct.ai/*`.

`make live-probe` is separate, run by hand, and not part of `make check` or CI. It opens the vendors' own public demo pages (Google's reCAPTCHA demos, among them the one on google.com itself, Cloudflare's Turnstile demo, hCaptcha's demo, and two local pages around hCaptcha's real loader) with the built extension, and prints for each: the signal, the task that would have been sent (type, start of the sitekey, action, invisible), and whether the response field was filled. It is for seeing whether detection and token placement still work against the vendors' current scripts. The API is a fake inside the script, the key and the token are fakes, and a request that would carry the token off the page (a form post, a site's verify call) is stopped and only noted, so nothing is submitted. More pages: `make live-probe URLS="https://example.com/login 'https://example.com/form|button[type=submit]'"` (after `|`, a CSS selector to click). Its results depend on pages we do not control: a page that changed or refuses a headless browser says nothing about the extension.

`make find-probe` is the same kind of check for the sitekey finder: by hand, with the network, not part of `make check` or CI. It opens each page with the built extension **switched off**, waits for the page to bring its captcha, opens the popup about that tab and prints what the list says. Nothing is solved and nothing is sent to a site beyond opening its page. Without `URLS` it opens the vendors' demo pages; `make find-probe URLS="https://example.com/login https://example.com/signup"` opens yours. A site that refuses a headless browser on a server (HTTP 403) says nothing about the finder in a person's browser.

Only `make deps` (the package install), `make live-probe` and `make find-probe` have network access. The build and every test run in a container without a network: the end-to-end tests serve stand-ins for the vendors' scripts and for the SafeConduct site's connect page under their real addresses, and use a local fake of the API written from the [public spec](https://api.safeconduct.ai/openapi.yaml).

```
src/hook.ts          runs in the page: wraps the vendors' APIs, keeps the site's callbacks; undoes itself when switched off
src/content.ts       finds widgets, asks for tokens, fills them in, sets the signal; reads the page for the sitekey finder
src/note.ts          the note in the page's corner while a captcha is solved (closed shadow root; `notice: false` turns it off)
src/background.ts    holds the key, calls the API, takes the key from the connect page, paints the toolbar button
src/shared/          settings, site matching, widget parameters, the sitekey finder (find.ts), the API client,
                     the connect messages, the solvers' names, today's spending,
                     the popup's screens and words (unit-tested)
src/popup.*          the popup
scripts/             the build (and its development variant), the icons, the zip, the two probes
packages/            the Playwright and Puppeteer helpers
test/unit, test/e2e  the tests; test/e2e/fixtures has the pages, the vendor stand-ins and the dashboard stand-in
```

## Releases

Every merge to `main` runs all the checks and publishes a new release with `safeconduct-extension.zip` (`.github/workflows/release.yml`). A merge that only changes `.md` files publishes nothing.

- **A new version**: raise it in `package.json`, both `packages/*/package.json` and the lock file, and describe the change under [CHANGELOG.md](CHANGELOG.md). The release is named after it, like `v0.2.5`.
- **The same version again**: the release is named `v0.2.5-build.<number>`. An earlier download is never replaced.
- **For a browser store**: the `-store.zip` is in the workflow run's artifacts. Raise the version first: a store refuses one it already has.

## How connecting works

"Connect your account" opens `<dashboardBase>/connect/extension?ext=<the extension's id>&state=<32 hex characters>&name=<a suggested key name, like "Chrome on macOS">&v=1`, and after a Disconnect also `&key=<the id of the key this browser had>`. The page talks to the extension with `chrome.runtime.sendMessage(ext, message, callback)`:

| The page sends | The extension answers |
|---|---|
| `{ type: "safeconduct:ping", v: 1, state }`, before it creates anything | `{ ok: true, name: "SafeConduct Captcha Solver", version, closes: true }` (`closes` from 0.2.3: this version takes the third message), or `{ ok: false, error: "STATE_MISMATCH" }` when the state is unknown, used or older than 30 minutes |
| `{ type: "safeconduct:connect", v: 1, state, apiKey, key: { id, name } }` | `{ ok: true }` after keeping the key, or `{ ok: false, error: "STATE_MISMATCH" \| "BAD_MESSAGE" }` |
| `{ type: "safeconduct:close", v: 1 }`, when it is done and the person presses "Close this tab" | `{ ok: true }`, and the tab that sent the message is closed; `{ ok: false, error: "BAD_MESSAGE" }` to any page that is not the connect page |

The third needs no state: the connect is over by then. It closes the sender's own tab and nothing else, and needs no `tabs` permission. A page cannot close a tab it did not open once the tab has been to another page (a sign-in), which is why it asks.

Anything else from the site gets `BAD_MESSAGE`. After a connect the state is forgotten. The extension answers `{ ok: true }` only after the key is stored, and stores nothing when it answers `{ ok: false }`.

## What a switched-off extension still does

A browser extension's page scripts are named in its manifest and are put into every page whether the extension's own switch is on or off; turning them off for real would need one more permission (`scripting`) and would make the first page of a freshly started browser a race. So, with the switch off:

- The two scripts still start in every frame. The one in the page's own world has to prepare before it can know the switch's position, because the page's scripts run next: it defines `grecaptcha`, `hcaptcha` and `turnstile` on `window` as properties that watch what gets assigned to them, and two events pass between the extension's two scripts before any script of the page runs.
- The content script asks the background worker once per frame whether the extension is on. On "off", everything is undone: the three properties are removed (or become the plain value the page assigned meanwhile, with the vendor's own functions), the listeners and timers are gone, and a function of the vendor that the page fetched in those first moments passes straight through. This takes one message there and back, usually a few milliseconds, longer when the browser has to wake the background worker first.
- After that the extension does nothing on the page: no attribute, no event, no field, no request, no observer.
- One thing is left, and it is not on the page: a listener in the extension's own world, which a page cannot see or reach, for the [sitekey finder](https://docs.safeconduct.ai/extension#find-a-sitekey). When you open the popup it reads the page's markup, frames and loaded addresses once and answers the popup. It writes nothing and wraps nothing, so a page cannot tell that it happened.

So a page can tell that the extension is installed only in those first moments, and only by looking for it. The tests check the state after them.

